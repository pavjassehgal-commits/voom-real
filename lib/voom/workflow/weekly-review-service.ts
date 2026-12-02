import 'server-only';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { approvePostDraft, type AdminClient } from '@/lib/post/server-data';
import { approvalConflictMessage } from '@/lib/post/approval-safety';
import { getCreditSummary } from '@/lib/billing/ledger';
import { loadWorkflowSnapshot } from './read';
import { marketingPlanSnapshot } from './marketing-plan';
import { actOnPlanWords, confirmPlanWords, readPlanWords, WordsError, wordsFingerprint, type WordsDeps } from './words-service';
import { finalApprovalUnavailable, selectedPictureCost, weeklyPictureRequired, weeklyUnavailable, type WeeklyItem, type WeeklyResult } from './weekly-review';

const KEY='planWeeklyBatches';
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const reviewedSchema=z.object({id:z.string().uuid(),version:z.number().int().positive(),fingerprint:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const weeklyRequestSchema=z.object({action:z.enum(['words','pictures','approve']),batchId:z.string().uuid(),items:z.array(reviewedSchema).min(1).max(20),totalCredits:z.number().int().nonnegative()}).strict().refine(value=>new Set(value.items.map(item=>item.id)).size===value.items.length,{message:'Duplicate post selection'}).refine(value=>value.action==='pictures'||value.totalCredits===0,{message:'This action spends no generation credits'});
type Request=z.infer<typeof weeklyRequestSchema>;
export type WeeklyDeps={
  confirm?:typeof confirmPlanWords; approve?:typeof approveFinal; now?:()=>number; snapshot?:typeof loadWorkflowSnapshot; readWords?:typeof readPlanWords; act?:typeof actOnPlanWords; words?:WordsDeps;
};
const strictWords:WordsDeps={credits:(db,owner,plan,now)=>getCreditSummary(db,owner,plan,now,{strict:true})};
export async function loadWeeklyReview(admin:AdminClient,ownerId:string,deps:WeeklyDeps={}) {
  const snapshot=marketingPlanSnapshot(await (deps.snapshot??loadWorkflowSnapshot)(admin,ownerId));
  const rows=await Promise.all(snapshot.items.map(item=>loadWeeklyItem(admin,ownerId,item,deps)));
  return {rows,today:snapshot.today,until:snapshot.planValidUntil,timeZone:snapshot.timeZone};
}
/** Refresh just this item's review/withdrawal state; mutation still uses the existing CAS. */
async function loadWeeklyItem(admin:AdminClient,ownerId:string,item:WeeklyItem['item'],deps:WeeklyDeps):Promise<WeeklyItem> {
    try{
      const revocation=await admin.from('post_approval_revocations').select('content_version').eq('owner_user_id',ownerId)
        .eq('draft_id',item.draftId).gte('content_version',item.contentVersion).limit(1).maybeSingle();
      if(revocation.error)throw new WordsError('Approval history could not be verified. Refresh before continuing.');
      return {item,revoked:Boolean(revocation.data),words:await (deps.readWords??readPlanWords)(admin,ownerId,item.draftId,deps.words??strictWords)};
    }
    catch(reason){return {item,words:null,error:reason instanceof Error?(reason.message==='credit_summary_unavailable'?'Your credit balance could not be verified. Refresh before choosing pictures.':reason.message):'Post unavailable.'};}
}
async function approveFinal(admin:AdminClient,ownerId:string,seen:Request['items'][number]) {
  const saved=await admin.from('mara_drafts').select('id,title,content,media_brief,kind,content_meta,content_version')
    .eq('owner_user_id',ownerId).eq('id',seen.id).maybeSingle();
  if(saved.error||!saved.data||saved.data.content_version!==seen.version||wordsFingerprint(saved.data)!==seen.fingerprint)
    throw new WordsError('This post changed after review. Nothing was approved.');
  const d=saved.data,meta=record(d.content_meta);
  const view=await approvePostDraft(admin,ownerId,seen.id,{expectedContentVersion:seen.version,
    weeklyReview:{fingerprint:seen.fingerprint,words:[d.title,d.content,d.media_brief??'',d.kind,meta.description??'',meta.script??[]]}});
  if(!view)throw new WordsError('Approval could not be verified. Refresh this post individually.');
  const queue=await admin.from('instagram_publish_queue').select('status').eq('owner_user_id',ownerId).eq('draft_id',seen.id).maybeSingle();
  if(queue.error||!queue.data||!['scheduled','publishing','published'].includes(queue.data.status))
    throw new WordsError('Approval was saved, but scheduling is not verified. Refresh and inspect this post individually; no retry was submitted.');
  return 'Final approval saved and publishing queue verified for the reviewed version. Nothing was published by this action.';
}
async function draft(admin:AdminClient,ownerId:string,id:string){
  const result=await admin.from('mara_drafts').select('id,content_meta,content_version,updated_at,status').eq('owner_user_id',ownerId).eq('id',id).maybeSingle();
  if(result.error||!result.data|| (result.data.content_meta!=null&&(typeof result.data.content_meta!=='object'||Array.isArray(result.data.content_meta))))throw new WordsError('This post could not be read safely.');return result.data;
}
type Receipt={manifest:string;state:'started'|'done';result?:WeeklyResult};
function receipt(meta:unknown,id:string):Receipt|undefined{
  const history=record(record(meta)[KEY]);if(!Object.hasOwn(history,id))return undefined;
  const value=record(history[id]);
  if(typeof value.manifest!=='string'||!/^[a-f0-9]{64}$/.test(value.manifest)||!['started','done'].includes(String(value.state)))throw new WordsError('The previous request could not be verified. Review this item individually; no retry was submitted.');
  return value as Receipt;
}
async function claim(admin:AdminClient,ownerId:string,id:string,batchId:string,manifest:string){
  const row=await draft(admin,ownerId,id),meta=record(row.content_meta),history=record(meta[KEY]);
  const prior=receipt(meta,batchId);
  if(prior){if(prior.manifest!==manifest)throw new WordsError('This request identity already belongs to another selection.');return false;}
  if(Object.values(history).some(value=>record(value).state==='started'))throw new WordsError('An earlier operation needs verification. Review this post individually; no retry was submitted.');
  if(Object.keys(history).length>=100)throw new WordsError('This post needs individual review before another bulk action.');
  const {data,error}=await admin.from('mara_drafts').update({content_meta:{...meta,[KEY]:{...history,[batchId]:{manifest,state:'started'}}}})
    .eq('owner_user_id',ownerId).eq('id',id).eq('content_version',row.content_version).eq('updated_at',row.updated_at).select('id').maybeSingle();
  if(error||!data)throw new WordsError('This post changed or another operation claimed it. Refresh before continuing.');return true;
}
async function finish(admin:AdminClient,ownerId:string,batchId:string,result:WeeklyResult){
  // A failed receipt write leaves started in place: duplicates must report unknown, never rerun.
  try{
    const row=await draft(admin,ownerId,result.id),meta=record(row.content_meta),history=record(meta[KEY]);
    if(!history[batchId])return;
    await admin.from('mara_drafts').update({content_meta:{...meta,[KEY]:{...history,[batchId]:{...record(history[batchId]),state:'done',result}}}})
      .eq('owner_user_id',ownerId).eq('id',result.id).eq('content_version',row.content_version).eq('updated_at',row.updated_at).select('id').maybeSingle();
  }catch{/* Claim remains durable. */}
}
async function replay(admin:AdminClient,ownerId:string,input:Request,manifest:string){
  return Promise.all(input.items.map(async seen=>{
    const row=await draft(admin,ownerId,seen.id),prior=receipt(row.content_meta,input.batchId);
    if(prior&&prior.manifest!==manifest)throw new WordsError('This request identity belongs to another selection.');
    return prior?.result??{id:seen.id,state:'unknown' as const,message:'This request was already started. Refresh and verify individually; no retry was submitted.'};
  }));
}
export async function readWeeklyRequestStatus(admin:AdminClient,ownerId:string,input:Request) {
  const ordered=[...input.items].sort((a,b)=>a.id.localeCompare(b.id));
  const manifest=createHash('sha256').update(JSON.stringify({action:input.action,items:ordered,totalCredits:input.totalCredits})).digest('hex');
  return {results:await replay(admin,ownerId,input,manifest),replayed:true};
}
export async function executeWeeklyReview(admin:AdminClient,ownerId:string,input:Request,deps:WeeklyDeps={}) {
  // Leave room for the existing provider submission + download timeouts inside this request.
  const now=deps.now??Date.now, startDeadline=now()+45_000;
  const ordered=[...input.items].sort((a,b)=>a.id.localeCompare(b.id));
  const manifest=createHash('sha256').update(JSON.stringify({action:input.action,items:ordered,totalCredits:input.totalCredits})).digest('hex');
  // The first sorted item is the durable request claim. A duplicate cannot resume a partial batch.
  const anchor=await draft(admin,ownerId,ordered[0].id);
  if(receipt(anchor.content_meta,input.batchId))return {results:await replay(admin,ownerId,input,manifest),replayed:true};
  const view=await loadWeeklyReview(admin,ownerId,deps),byId=new Map(view.rows.map(row=>[row.item.draftId,row]));
  // Do not let a stale selection turn into writes against unrelated, historical or foreign drafts.
  for(const seen of input.items)if(!byId.has(seen.id))throw new WordsError('A selected post is no longer in this owner’s current week. Refresh the review.');
  try{if(!await claim(admin,ownerId,ordered[0].id,input.batchId,manifest))return {results:await replay(admin,ownerId,input,manifest),replayed:true};}
  catch(reason){const current=await draft(admin,ownerId,ordered[0].id);if(receipt(current.content_meta,input.batchId))return {results:await replay(admin,ownerId,input,manifest),replayed:true};throw reason;}
  const results:WeeklyResult[]=[];
  if(input.action==='approve') {
    if(input.totalCredits!==0)throw new WordsError('Final approval spends no generation credits.');
    for(const seen of input.items){
      let result:WeeklyResult;
      try{
        if(seen.id!==ordered[0].id&&!await claim(admin,ownerId,seen.id,input.batchId,manifest))throw new WordsError('This item already belongs to this request. Verify it individually.');
        const current=await loadWeeklyReview(admin,ownerId,deps),row=current.rows.find(value=>value.item.draftId===seen.id);
        if(!row?.words||row.words.version!==seen.version||row.words.fingerprint!==seen.fingerprint)result={id:seen.id,state:'skipped',message:'This reviewed version changed. Review the current post before final approval.'};
        else {
          const reason=finalApprovalUnavailable(row,now(),input.batchId);
          result=reason?{id:seen.id,state:'skipped',message:reason}:{id:seen.id,state:'succeeded',message:await (deps.approve??approveFinal)(admin,ownerId,seen)};
        }
      }catch(reason){result={id:seen.id,state:'failed',message:`${reason instanceof Error?(approvalConflictMessage(reason.message)??reason.message):'The operation could not finish.'} Verify the current post individually; no retry was submitted.`};}
      results.push(result);await finish(admin,ownerId,input.batchId,result);
    }
    return {results,replayed:false};
  }
  const claimed=new Set([ordered[0].id]);
  let preflightError='';
  const itemErrors=new Map<string,string>();
  for(const seen of ordered){
    const row=byId.get(seen.id)!;
    const mismatch=!row.words||row.words.version!==seen.version||row.words.fingerprint!==seen.fingerprint;
    const unavailable=weeklyUnavailable(row);
    if(mismatch||unavailable){const reason=mismatch?'This reviewed version changed. Refresh and review before continuing.':unavailable!;itemErrors.set(seen.id,reason);preflightError||=reason;}
    if(!claimed.has(seen.id))try{if(await claim(admin,ownerId,seen.id,input.batchId,manifest))claimed.add(seen.id);else preflightError||='An item already belongs to this request. Verify it before continuing.';}catch(reason){preflightError||=reason instanceof Error?reason.message:'A post could not be claimed.';}
  }
  const total=selectedPictureCost(view.rows,input.items);
  const pictureCosts=new Map(view.rows.filter(weeklyPictureRequired).map(row=>[row.item.draftId,row.words!.credits]));
  if(input.action==='pictures'){
    if(total!==input.totalCredits)preflightError||='The selected picture cost changed. Refresh and explicitly confirm the new total.';
    const pictures=input.items.map(seen=>byId.get(seen.id)!).filter(weeklyPictureRequired);
    if(pictures.some(row=>!row.words!.entitled||row.words!.remaining<total))preflightError||=`The selected pictures require ${total} credits and an eligible plan. Nothing was generated.`;
  }else if(input.totalCredits!==0)preflightError||='This action spends no media credits.';
  if(preflightError){
    for(const seen of input.items){const result:WeeklyResult={id:seen.id,state:'blocked',message:itemErrors.get(seen.id)??`No work started: ${preflightError}`};results.push(result);if(claimed.has(seen.id))await finish(admin,ownerId,input.batchId,result);}
    return {results,replayed:false};
  }
  // Each selected item uses the existing atomic media-reservation boundary. No automatic retry.
  for(const seen of input.items){
    if(now()>=startDeadline){
      const result:WeeklyResult={id:seen.id,state:'blocked',message:'Not started before this request’s time limit. Select it again for a new explicit request; no charge was requested for this item.'};
      results.push(result);await finish(admin,ownerId,input.batchId,result);continue;
    }
    let result:WeeklyResult;
    try{
      if(input.action==='words') {
        result={id:seen.id,state:'succeeded',message:await (deps.confirm??confirmPlanWords)(admin,ownerId,seen.id,seen,input.batchId)};
        results.push(result);await finish(admin,ownerId,input.batchId,result);continue;
      }
      const row=(await loadWeeklyReview(admin,ownerId,deps)).rows.find(value=>value.item.draftId===seen.id);
      if(!row?.words||row.words.version!==seen.version||row.words.fingerprint!==seen.fingerprint)throw new WordsError('This post changed after review. No operation was submitted for it.');
        const reason=weeklyUnavailable(row,input.batchId);if(reason)throw new WordsError(reason);
        const act=deps.act??actOnPlanWords;
        await act(admin,ownerId,seen.id,{action:'review',version:seen.version,fingerprint:seen.fingerprint},deps.words??strictWords);
        if(input.action==='pictures'&&pictureCosts.has(seen.id)&&weeklyPictureRequired(row)){
          if(row.words.credits!==pictureCosts.get(seen.id))throw new WordsError('The picture cost changed. Review and confirm it again.');
          if(now()>=startDeadline)result={id:seen.id,state:'blocked',message:'Words confirmed. Picture not started before this request’s time limit; no charge was requested for it.'};
          else {
            const generated=await act(admin,ownerId,seen.id,{action:'image',version:seen.version,credits:row.words.credits},deps.words??strictWords);
            result={id:seen.id,state:'succeeded',message:generated.message};
          }
        }else result={id:seen.id,state:'succeeded',message:row.words.imageSupported?'Words confirmed. Existing visual or media operation kept; no new picture request.':'Words confirmed. No picture requested for this format; use its own final-review controls.'};
    }catch(reason){result={id:seen.id,state:'failed',message:(reason instanceof Error?reason.message:'This item could not finish. Verify its current state; no retry was submitted.')};}
    results.push(result);await finish(admin,ownerId,input.batchId,result);
  }
  return {results,replayed:false};
}
