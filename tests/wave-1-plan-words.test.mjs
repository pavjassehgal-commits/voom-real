import assert from 'node:assert/strict';
import test,{beforeEach} from 'node:test';
import {registerHooks} from 'node:module';
import {importApp} from './helpers/rendered-surface.mjs';
registerHooks({resolve(s,c,next){const doubles={
  '@/lib/voom/server-data':'export async function getCurrentUser(){return globalThis.__wordsUser?{id:globalThis.__wordsUser}:null}',
  '@/utils/supabase/admin':'export function createAdminClient(){return globalThis.__wordsDb}',
};return doubles[s]?{url:'data:text/javascript,'+encodeURIComponent(doubles[s]),shortCircuit:true}:next(s,c)}});
const service=await importApp('lib/voom/workflow/words-service.ts');
const pure=await importApp('lib/voom/workflow/words.ts');
const route=await importApp('app/api/plan/items/[id]/words/route.ts');
const OWNER='77777777-7777-4777-8777-777777777777',OTHER='88888888-8888-4888-8888-888888888888',ID='11111111-1111-4111-8111-111111111111';
let row,plan,remaining,hasMedia,produceCalls,db,writes,clock,revoked;
const deps={credits:async()=>({remaining}),brand:async()=>({brandKit:null,brandName:'Bean & Co.'}),produce:async(_db,request,options)=>{
  produceCalls.push({request,options});hasMedia=true;row.content_version++;return {ok:true,state:'completed'};
}};
function client(){return {from(table){let filters=[],patch;const q={gte(){return q},select(){return q},eq(k,v){filters.push([k,v]);return q},order(){return q},limit(){return q},update(value){patch=value;return q},maybeSingle:async()=>{
  if(table==='post_approval_revocations')return {data:revoked?{content_version:row.content_version}:null,error:null};
  if(table==='businesses')return {data:{plan},error:null};
  if(table==='post_draft_assets')return {data:hasMedia?{id:'asset'}:null,error:null};
  if(table!=='mara_drafts')return {data:null,error:null};
  if(!filters.every(([key,value])=>row[key]===value))return {data:null,error:null};
  if(patch){writes++;const changed=['title','content','media_brief'].some(key=>key in patch&&patch[key]!==row[key]);Object.assign(row,structuredClone(patch));if(changed)row.content_version++;row.updated_at=String(++clock);}
  return {data:structuredClone(row),error:null};
}};return q}}}
beforeEach(()=>{clock=1;revoked=false;row={id:ID,owner_user_id:OWNER,source_plan_id:'plan-1',source_plan_item_key:'2026-12-03|instagram_post',kind:'instagram_post',social_channel:'instagram',social_format:'post',title:'Terrace',content:'The terrace opens on Saturday.',media_brief:'Our sunny terrace',content_meta:{futureField:'keep'},content_version:1,status:'draft',updated_at:'1',conversation_id:'conv'};plan='pro';remaining=20;hasMedia=false;produceCalls=[];writes=0;db=client();globalThis.__wordsDb=db;globalThis.__wordsUser=OWNER;});
const act=input=>service.actOnPlanWords(db,OWNER,ID,input,deps);
const read=()=>service.readPlanWords(db,OWNER,ID,deps);
const review=()=>act({action:'review',version:row.content_version,fingerprint:service.wordsFingerprint(row)});

test('review records only the exact saved words; does not approve, schedule or spend',async()=>{
  const result=await review();assert.equal(result.words.reviewed,true);assert.equal(row.status,'draft');assert.equal(row.content_version,1);
  assert.equal(row.content_meta.futureField,'keep');assert.equal(produceCalls.length,0);assert.equal(result.words.credits,5);
});
test('text edits invalidate word review and save only the requested text without schedule changes',async()=>{
  await review();const result=await act({action:'save',version:1,words:{title:'New title',caption:'Customer edited caption.',mediaBrief:'Customer picture idea'}});
  assert.equal(result.words.reviewed,false);assert.equal(row.content_version,2);assert.equal(row.content,'Customer edited caption.');assert.equal(row.content_meta.futureField,'keep');assert.equal(row.status,'draft');assert.equal(produceCalls.length,0);
  await assert.rejects(()=>act({action:'review',version:1}),/changed/);
});
test('a stale or unreviewed picture request cannot reach production',async()=>{
  await assert.rejects(()=>act({action:'image',version:1,credits:5}),/Review/);
  await review();row.content_version++;row.content='Changed by another editor';
  await assert.rejects(()=>act({action:'image',version:1,credits:5}),/changed/);
  assert.equal((await read()).reviewed,false);assert.equal(produceCalls.length,0);
});
test('typed corrections return a proposal only and use current saved customer edits',async()=>{
  row.content='My saved custom caption.';let sent;
  const local={...deps,provider:{structured:async request=>{sent=JSON.parse(request.messages[1].content);return request.parse({title:'Oat milk',caption:'Try our new oat milk.',mediaBrief:'Oat milk on the terrace'});}}};
  const result=await service.actOnPlanWords(db,OWNER,ID,{action:'suggest',version:1,instruction:'Make it about oat milk'},local);
  assert.equal(sent.current.caption,'My saved custom caption.');assert.equal(sent.instruction,'Make it about oat milk');assert.equal(row.content,'My saved custom caption.');assert.equal(writes,0);assert.equal(result.suggestion.title,'Oat milk');
});
test('failed regeneration and changed-during-regeneration leave customer text intact and remain retryable',async()=>{
  const request={action:'suggest',version:1,instruction:'Shorter please'};
  await assert.rejects(()=>service.actOnPlanWords(db,OWNER,ID,request,{...deps,provider:{structured:async()=>{throw Error('provider unavailable')}}}),/unavailable/);
  assert.equal(row.content,'The terrace opens on Saturday.');assert.equal(writes,0);
  const changing={structured:async request=>{row.content='Saved in another tab';row.content_version++;return request.parse({title:'Terrace',caption:'Short caption',mediaBrief:'Terrace'});}};
  await assert.rejects(()=>service.actOnPlanWords(db,OWNER,ID,request,{...deps,provider:changing}),/changed/);
  assert.equal(row.content,'Saved in another tab');assert.equal(writes,0);
});
test('cost, entitlement and balance are checked before the generation operation',async()=>{
  await review();await assert.rejects(()=>act({action:'image',version:1,credits:2}),/credit requirement changed/);
  remaining=0;await assert.rejects(()=>act({action:'image',version:1,credits:5}),/requires 5 credits/);
  remaining=20;plan='free';await assert.rejects(()=>act({action:'image',version:1,credits:5}),/requires 5 credits/);
  assert.equal(produceCalls.length,0);
});
test('explicit image handoff preserves reviewed caption and requires a separate final approval',async()=>{
  await review();const before=row.content;
  const result=await act({action:'image',version:1,credits:5});
  assert.equal(produceCalls.length,1);assert.equal(produceCalls[0].request.expectedContentVersion,1);assert.equal(produceCalls[0].options.explicit,true);assert.equal(produceCalls[0].request.approvedCaption,before);
  assert.equal(row.content,before);assert.equal(row.status,'draft');assert.equal(result.words.hasMedia,true);assert.match(result.message,/final approval separately/);
  await act({action:'image',version:2,credits:5});assert.equal(produceCalls.length,1,'existing image retry is not another paid generation');
});
test('failed image generation keeps the same words and review for an explicit retry',async()=>{
  await review();const failure={...deps,produce:async()=>({ok:false,code:'provider_unavailable'})};
  await assert.rejects(()=>service.actOnPlanWords(db,OWNER,ID,{action:'image',version:1,credits:5},failure),/saved words remain unchanged/);
  assert.equal((await read()).reviewed,true);assert.equal(row.status,'draft');
});
test('LinkedIn text review needs no image or media entitlement',async()=>{
  Object.assign(row,{kind:'linkedin_text',social_channel:'linkedin',social_format:'text',source_plan_item_key:'2026-12-03|linkedin_text'});plan='free';remaining=0;
  const result=await review();assert.equal(result.words.reviewed,true);assert.equal(result.words.imageSupported,false);assert.equal(result.words.credits,0);
  await assert.rejects(()=>act({action:'image',version:1,credits:0}),/does not need/);assert.equal(produceCalls.length,0);
});
test('approved or rejected legacy items cannot be silently overwritten',async()=>{
  for(const status of ['approved','rejected']){row.status=status;await assert.rejects(()=>act({action:'save',version:1,words:{title:'Overwrite',caption:'Overwrite',mediaBrief:''}}),/existing editor/);}
  assert.equal(writes,0);
});
test('another owner, missing plan identity and malformed requests fail closed',async()=>{
  await assert.rejects(()=>service.readPlanWords(db,OTHER,ID,deps),/not found/);assert.equal(writes,0);
  row.source_plan_id=null;await assert.rejects(read,/not found/);
  for(const body of [{action:'review'},{action:'image',version:1,credits:5,approved:true},{action:'save',version:1,words:{title:'OK',caption:'OK',mediaBrief:'',scheduledAt:'2030-01-01'}}])assert.equal(service.wordsRequestSchema.safeParse(body).success,false);
});
test('API rejects a missing session or changed owner before creating an admin client',async()=>{
  const params=Promise.resolve({id:ID});globalThis.__wordsUser=null;
  assert.equal((await route.GET(new Request('http://local/api'),{params})).status,401);
  globalThis.__wordsUser=OWNER;
  assert.equal((await route.GET(new Request('http://local/api',{headers:{'X-VOOM-Owner':OTHER}}),{params})).status,409);
  assert.equal(writes,0);
});
test('client dirty/stale-state gates cannot request a picture before confirming saved words',()=>{
  const saved={title:'Idea',caption:'Caption',mediaBrief:'Image',reviewed:true,version:3,imageSupported:true,hasMedia:false,entitled:true,credits:5,remaining:5};
  assert.equal(pure.canMakePlanPicture(saved,saved,3),true);
  assert.equal(pure.canMakePlanPicture(saved,{...saved,caption:'Unsaved typing'},3),false);
  assert.equal(pure.canMakePlanPicture(saved,saved,2),false);
  assert.equal(pure.canMakePlanPicture({...saved,reviewed:false},saved,3),false);
});


test('form payloads retain only editable words, never quote/owner/review metadata',()=>{
  assert.deepEqual(pure.wordsForm({title:'Title',caption:'Caption',mediaBrief:'Picture',version:9,reviewed:true,credits:5}),{title:'Title',caption:'Caption',mediaBrief:'Picture'});
});


test('missing versions or malformed metadata cannot be normalized into writable review state',async()=>{
  row.content_version=null;await assert.rejects(read,/read safely/);row.content_version=1;row.content_meta=['unexpected'];await assert.rejects(read,/read safely/);assert.equal(writes,0);
});


test('a script metadata change without a publishable version bump cannot confirm unseen words',async()=>{
  const seen=await read();row.content_meta.script=['Changed while the review was open'];row.updated_at='2';
  await assert.rejects(()=>act({action:'review',version:seen.version,fingerprint:seen.fingerprint}),/script changed/);
  assert.equal(writes,0);assert.equal(row.status,'draft');
});

const batch='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function claimWords(){row.content_meta.planWeeklyBatches={[batch]:{state:'started',manifest:'b'.repeat(64)}};}
const confirm=()=>service.confirmPlanWords(db,OWNER,ID,{version:row.content_version,fingerprint:service.wordsFingerprint(row)},batch);
test('words-only confirmation makes only an owned read, withdrawal read and guarded write',async()=>{
 claimWords();const tables=[];const measured={from(table){tables.push(table);return db.from(table);}};
 await service.confirmPlanWords(measured,OWNER,ID,{version:1,fingerprint:service.wordsFingerprint(row)},batch);
 assert.deepEqual(tables,['mara_drafts','post_approval_revocations','mara_drafts']);assert.equal(row.content_meta.planWordsReview.version,1);assert.equal(row.status,'draft');assert.equal(produceCalls.length,0);
});
test('words-only confirmation refuses foreign owners, stale versions/fingerprints, withdrawal and unresolved batches',async()=>{
 claimWords();const input={version:1,fingerprint:service.wordsFingerprint(row)};
 await assert.rejects(()=>service.confirmPlanWords(db,OTHER,ID,input,batch),/not found/);
 await assert.rejects(()=>service.confirmPlanWords(db,OWNER,ID,{...input,version:2},batch),/changed/);
 await assert.rejects(()=>service.confirmPlanWords(db,OWNER,ID,{...input,fingerprint:'f'.repeat(64)},batch),/changed/);
 revoked=true;await assert.rejects(confirm,/withdrawn/);revoked=false;
 row.content_meta.planWeeklyBatches.other={state:'started'};await assert.rejects(confirm,/verification/);delete row.content_meta.planWeeklyBatches.other;
 delete row.content_meta.planWeeklyBatches[batch];await assert.rejects(confirm,/verification/);assert.equal(writes,0);
});
test('words-only confirmation retains CAS protection against a concurrent metadata/content edit',async()=>{
 claimWords();const input={version:1,fingerprint:service.wordsFingerprint(row)};
 const racing={from(table){const q=db.from(table);if(table==='post_approval_revocations')q.maybeSingle=async()=>{row.updated_at='newer';row.content='Customer edit during confirmation';return {data:null,error:null};};return q;}};
 await assert.rejects(()=>service.confirmPlanWords(racing,OWNER,ID,input,batch),/changed while saving/);assert.equal(writes,0);assert.equal(row.content_meta.planWordsReview,undefined);assert.equal(row.content,'Customer edit during confirmation');
});


test('eligible Free starter pictures quote only image funds and retain separate final approval',async()=>{
  plan='free';remaining=115;
  const trialDeps={...deps,credits:async()=>({remaining,starterEligible:true,starterRemaining:15,imageRemaining:15})};
  const quote=await service.readPlanWords(db,OWNER,ID,trialDeps);assert.equal(quote.entitled,true);assert.equal(quote.remaining,15);assert.equal(quote.credits,5);
  await review();const result=await service.actOnPlanWords(db,OWNER,ID,{action:'image',version:1,credits:5},trialDeps);
  assert.equal(produceCalls.length,1);assert.equal(row.status,'draft');assert.match(result.message,/final approval separately/);
  hasMedia=false;const empty={...trialDeps,credits:async()=>({remaining:100,starterEligible:true,starterRemaining:0,imageRemaining:0})};
  await assert.rejects(()=>service.actOnPlanWords(db,OWNER,ID,{action:'image',version:row.content_version,credits:5},empty),/requires 5 credits/);
  assert.equal(produceCalls.length,1,'ordinary funds cannot extend Free picture generation');
});
