import assert from 'node:assert/strict';
import test,{beforeEach} from 'node:test';
import {registerHooks} from 'node:module';
import {importApp} from './helpers/rendered-surface.mjs';
registerHooks({resolve(s,c,next){const doubles={
  '@/lib/voom/server-data':'export async function getCurrentUser(){return globalThis.__weeklyUser?{id:globalThis.__weeklyUser}:null}',
  '@/utils/supabase/admin':'export function createAdminClient(){return globalThis.__weeklyDb}',
  '@/lib/rate-limit':'export async function consumeAiRateLimit(){return true} export function rateLimitedResponse(){return new Response("",{status:429})}',
};return doubles[s]?{url:'data:text/javascript,'+encodeURIComponent(doubles[s]),shortCircuit:true}:next(s,c)}});
const service=await importApp('lib/voom/workflow/weekly-review-service.ts');
const pure=await importApp('lib/voom/workflow/weekly-review.ts');
const {getCreditSummary}=await importApp('lib/billing/ledger.ts');
const route=await importApp('app/api/plan/weekly/route.ts');
const OWNER='77777777-7777-4777-8777-777777777777',OTHER='88888888-8888-4888-8888-888888888888';
const IDS=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
const BATCH='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let rows,words,items,actions,writes,clock,failImage,denyFinish,db,revokedIds;
function client(){return {from(table){let filters=[],patch;const q={gte(){return q},limit(){return q},select(){return q},eq(k,v){filters.push([k,v]);return q},update(value){patch=value;return q},maybeSingle:async()=>{
  if(table==='post_approval_revocations')return {data:revokedIds.has(filters.find(([key])=>key==='draft_id')?.[1])?{content_version:1}:null,error:null};
  if(table!=='mara_drafts')throw Error('unexpected table '+table);
  const row=rows.find(row=>filters.every(([k,v])=>row[k]===v));if(!row)return {data:null,error:null};
  if(patch){
    const latest=patch.content_meta?.planWeeklyBatches;
    if(denyFinish&&Object.values(latest??{}).some(receipt=>receipt.state==='done'))return {data:null,error:{code:'unavailable'}};
    writes++;Object.assign(row,structuredClone(patch));row.updated_at=String(++clock);
  }
  return {data:structuredClone(row),error:null};
}};return q}}}
const deps={confirm:async(admin,owner,id,seen,batchId)=>{
  const row=rows.find(row=>row.id===id&&row.owner_user_id===owner);
  assert.ok(row);if(row.content_version!==seen.version||words[id].version!==seen.version||words[id].fingerprint!==seen.fingerprint)throw Error('This post changed after review.');
  if(revokedIds.has(id))throw Error('This version was withdrawn.');
  assert.equal(row.content_meta.planWeeklyBatches[batchId].state,'started');
  return (await deps.act(admin,owner,id,{action:'review',version:seen.version,fingerprint:seen.fingerprint})).message;
},approve:async(_db,owner,seen)=>{assert.equal(owner,OWNER);actions.push({id:seen.id,action:'approve'});items.find(item=>item.draftId===seen.id).approvalGranted=true;return 'Final approval saved.';},snapshot:async()=>({today:'2030-01-01',planValidUntil:'2030-01-07',items:structuredClone(items)}),readWords:async(_db,owner,id)=>{
  const row=rows.find(row=>row.id===id&&row.owner_user_id===owner);if(!row)throw Error('not found');return structuredClone(words[id]);
},act:async(_db,owner,id,input)=>{
  const row=rows.find(row=>row.id===id&&row.owner_user_id===owner);assert.ok(row);assert.equal(row.content_version,input.version);
  actions.push({id,action:input.action});
  if(input.action==='image'&&id===failImage)throw Error('Provider failed; verify before a new explicit request.');
  if(input.action==='review')words[id].reviewed=true;
  if(input.action==='image'){words[id].hasMedia=true;items.find(item=>item.draftId===id).hasMedia=true;row.content_version++;words[id].version=row.content_version;items.find(item=>item.draftId===id).contentVersion=row.content_version;}
  return {words:structuredClone(words[id]),message:input.action==='image'?'Picture generated. Final approval remains separate.':'Words confirmed.'};
}};
const selection=()=>items.map(item=>({id:item.draftId,version:words[item.draftId].version,fingerprint:words[item.draftId].fingerprint}));
const request=(action='words',overrides={})=>({action,batchId:BATCH,items:selection(),totalCredits:action==='pictures'?15:0,...overrides});
beforeEach(()=>{
  clock=1;revokedIds=new Set();rows=IDS.map(id=>({id,owner_user_id:OWNER,content_version:1,updated_at:'1',status:'draft',content_meta:{keep:'existing'}}));
  items=IDS.map((id,index)=>({draftId:id,contentVersion:1,concept:'Post '+index,caption:'Saved customer words '+index,channel:'instagram',format:'post',localDate:'2030-01-02',publishAt:'2030-01-02T10:00:00Z',hasMedia:false,approvalGranted:false,status:'planned',queueStatus:null,connectionReady:true,failedStage:null,mediaPreviewUrl:null}));
  words=Object.fromEntries(IDS.map(id=>[id,{id,version:1,fingerprint:'a'.repeat(64),title:id,caption:'Saved customer words',mediaBrief:'Image idea',description:'',script:[],channel:'instagram',reviewed:false,imageSupported:true,hasMedia:false,credits:5,remaining:20,entitled:true}]));
  actions=[];writes=0;failImage=null;denyFinish=false;db=client();globalThis.__weeklyDb=db;globalThis.__weeklyUser=OWNER;
});

test('weekly review exposes one current set and exact review tokens without writes',async()=>{
  const view=await service.loadWeeklyReview(db,OWNER,deps);assert.equal(view.rows.length,3);assert.deepEqual(pure.reviewedItem(view.rows[0]),selection()[0]);assert.equal(writes,0);
});
test('bulk words confirmation requires exact reviewed versions and never changes final approval',async()=>{
  const result=await service.executeWeeklyReview(db,OWNER,request(),deps);
  assert.ok(result.results.every(item=>item.state==='succeeded'));assert.equal(actions.length,3);assert.ok(actions.every(item=>item.action==='review'));
  assert.ok(rows.every(row=>row.status==='draft'&&row.content_version===1&&row.content_meta.keep==='existing'));
});
test('stale reviewed text blocks the request before confirmation or spending, with item-specific results',async()=>{
  const input=request('pictures');words[IDS[1]].version=2;rows[1].content_version=2;items[1].contentVersion=2;
  const result=await service.executeWeeklyReview(db,OWNER,input,deps);assert.equal(actions.length,0);assert.ok(result.results.every(row=>row.state==='blocked'));
  assert.match(result.results.find(row=>row.id===IDS[1]).message,/reviewed version changed/);
});
test('mixed picture, text-only and existing-visual selection charges only the required picture',async()=>{
  words[IDS[1]].imageSupported=false;words[IDS[1]].channel='linkedin';items[1].channel='linkedin';
  words[IDS[2]].hasMedia=true;items[2].hasMedia=true;
  const input=request('pictures',{totalCredits:5}),view=await service.loadWeeklyReview(db,OWNER,deps);
  assert.equal(pure.selectedPictureCost(view.rows,input.items),5);
  const result=await service.executeWeeklyReview(db,OWNER,input,deps);assert.ok(result.results.every(row=>row.state==='succeeded'));
  assert.deepEqual(actions.filter(row=>row.action==='image').map(row=>row.id),[IDS[0]]);
});
test('insufficient aggregate credits block every provider call and replay stays blocked after balance changes',async()=>{
  Object.values(words).forEach(word=>word.remaining=5);const input=request('pictures');
  const result=await service.executeWeeklyReview(db,OWNER,input,deps);assert.ok(result.results.every(row=>row.state==='blocked'));assert.equal(actions.length,0);
  Object.values(words).forEach(word=>word.remaining=100);
  const again=await service.executeWeeklyReview(db,OWNER,input,deps);assert.equal(again.replayed,true);assert.equal(actions.length,0);
});
test('wrong aggregate price or missing entitlement cannot start a paid batch',async()=>{
  let result=await service.executeWeeklyReview(db,OWNER,request('pictures',{totalCredits:10}),deps);assert.ok(result.results.every(row=>row.state==='blocked'));assert.equal(actions.length,0);
  words[IDS[0]].entitled=false;result=await service.executeWeeklyReview(db,OWNER,request('pictures',{batchId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}),deps);assert.equal(actions.length,0);assert.ok(result.results.every(row=>row.state==='blocked'));
});
test('partial image failures preserve successes and duplicate requests never repeat failed paid operations',async()=>{
  failImage=IDS[1];const input=request('pictures');
  const result=await service.executeWeeklyReview(db,OWNER,input,deps);assert.deepEqual(result.results.map(row=>row.state),['succeeded','failed','succeeded']);assert.equal(words[IDS[1]].reviewed,true);
  const calls=actions.length,again=await service.executeWeeklyReview(db,OWNER,input,deps);
  assert.equal(again.replayed,true);assert.deepEqual(again.results,result.results);assert.equal(actions.length,calls);
});
test('concurrent duplicate requests claim once, never submit a second set of images',async()=>{
  const input=request('pictures');await Promise.all([service.executeWeeklyReview(db,OWNER,input,deps),service.executeWeeklyReview(db,OWNER,input,deps)]);
  assert.equal(actions.filter(row=>row.action==='image').length,3);
});
test('an interrupted receipt remains unknown and blocks new paid batches without automatic retry',async()=>{
  denyFinish=true;const input=request('pictures');await service.executeWeeklyReview(db,OWNER,input,deps);const count=actions.length;
  const replay=await service.readWeeklyRequestStatus(db,OWNER,input);assert.ok(replay.results.every(row=>row.state==='unknown'));assert.equal(actions.length,count);
  await assert.rejects(()=>service.executeWeeklyReview(db,OWNER,request('pictures',{batchId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',totalCredits:0}),deps),/earlier operation needs verification/);
  assert.equal(actions.length,count);
});
test('status checks are read-only even when the original request never reached the server',async()=>{
  const result=await service.readWeeklyRequestStatus(db,OWNER,request('pictures'));assert.ok(result.results.every(row=>row.state==='unknown'));assert.equal(writes,0);assert.equal(actions.length,0);
});
test('reusing a batch identity with a changed selection or price fails closed',async()=>{
  const input=request();await service.executeWeeklyReview(db,OWNER,input,deps);const calls=actions.length;
  await assert.rejects(()=>service.executeWeeklyReview(db,OWNER,{...input,totalCredits:1},deps),/another selection/);assert.equal(actions.length,calls);
});
test('foreign-owner and outside-week drafts are rejected before any receipt write',async()=>{
  await assert.rejects(()=>service.executeWeeklyReview(db,OTHER,request(),deps),/read safely/);assert.equal(writes,0);
  items=items.slice(0,2);const input={...request(),items:[...selection(),{id:IDS[2],version:1,fingerprint:'a'.repeat(64)}]};
  await assert.rejects(()=>service.executeWeeklyReview(db,OWNER,input,deps),/current week/);assert.equal(writes,0);
});
test('cancelled queue items and unavailable data cannot be confirmed or regenerated in bulk',async()=>{
  items[1].queueStatus='cancelled';const result=await service.executeWeeklyReview(db,OWNER,request(),deps);assert.ok(result.results.every(row=>row.state==='blocked'));assert.equal(actions.length,0);
});
test('final bulk approval is an explicit action; native consent remains individual',async()=>{
  assert.equal(service.weeklyRequestSchema.safeParse({...request(),action:'approve'}).success,true);
  const row={item:{...items[0],channel:'tiktok'},words:{...words[IDS[0]],reviewed:true}};
  assert.match(pure.finalApprovalUnavailable(row),/individual channel editor/);
});
test('strict credit summaries fail closed on unavailable or ambiguous ledger reads while legacy behavior stays compatible',async()=>{
  const broken={from(){const q={select(){return q},eq(){return q},gte:async()=>({data:null,error:{code:'offline'}})};return q},rpc:async()=>({data:null,error:{code:'offline'}})};
  await assert.rejects(()=>getCreditSummary(broken,OWNER,'pro',new Date(),{strict:true}),error=>error?.code==='offline'||/credit_summary_unavailable/.test(error?.message));
  // An unread balance is never shown as a full one.
  const legacy=await getCreditSummary(broken,OWNER,'pro');assert.equal(legacy.remaining,0);assert.equal(legacy.imageRemaining,0);assert.match(legacy.label,/Credits unavailable/);
  const good={allowance:150,additional:0,used:5,ordinaryRemaining:145,starterRemaining:0,starterEligible:false,adminCreditEligible:false,bonusGranted:0,bonusUsed:0,bonusRemaining:0,remaining:145,imageRemaining:145};
  const answering=data=>({rpc:async()=>({data,error:null})});
  assert.equal((await getCreditSummary(answering(good),OWNER,'pro',new Date(),{strict:true})).remaining,145);
  for(const bad of [{...good,remaining:150},{...good,used:-1},{...good,starterEligible:undefined},{...good,starterRemaining:5},{...good,bonusRemaining:9},{}])
    await assert.rejects(()=>getCreditSummary(answering(bad),OWNER,'pro',new Date(),{strict:true}),/credit_summary_unavailable/,JSON.stringify(bad));
});
test('API denies absent or changed accounts and status never submits an unrecorded request',async()=>{
  globalThis.__weeklyUser=null;assert.equal((await route.GET(new Request('http://local/api'))).status,401);
  globalThis.__weeklyUser=OWNER;assert.equal((await route.GET(new Request('http://local/api',{headers:{'X-VOOM-Owner':OTHER}}))).status,409);
  const response=await route.POST(new Request('http://local/api',{method:'POST',headers:{'Content-Type':'application/json','X-VOOM-Owner':OWNER},body:JSON.stringify({action:'status',request:request('pictures')})}));
  assert.equal(response.status,200);assert.equal(actions.length,0);assert.equal(writes,0);
});
test('duplicate selections and arbitrary consent/status fields are rejected',()=>{
  assert.equal(service.weeklyRequestSchema.safeParse(request('words',{items:[selection()[0],selection()[0]]})).success,false);
  assert.equal(service.weeklyRequestSchema.safeParse({...request(),approved:true,tiktokConsent:true}).success,false);
});


test('unresolved attempts remain visible after refresh, while their own executing request can continue',()=>{
  const row={item:items[0],words:{...words[IDS[0]],pendingBatchIds:[BATCH]}};
  assert.match(pure.weeklyUnavailable(row),/earlier request needs individual verification/);
  assert.equal(pure.weeklyUnavailable(row,BATCH),null);
});


test('a media job failing after quotation cannot add an unquoted paid retry to the batch',async()=>{
  items[0].mediaStatus='processing';let reads=0;
  const changing={...deps,snapshot:async()=>{if(++reads>1)items[0].mediaStatus='failed';return {today:'2030-01-01',planValidUntil:'2030-01-07',items:structuredClone(items)}}};
  const result=await service.executeWeeklyReview(db,OWNER,request('pictures',{totalCredits:10}),changing);
  assert.ok(result.results.every(row=>row.state==='succeeded'));
  assert.deepEqual(actions.filter(row=>row.action==='image').map(row=>row.id),[IDS[1],IDS[2]]);
});


test('slow batches leave unstarted paid items explicitly blocked rather than silently retrying them',async()=>{
  const times=[0,1000,1000,46000];const timed={...deps,now:()=>times.shift()??46000};
  const input=request('pictures');const result=await service.executeWeeklyReview(db,OWNER,input,timed);
  assert.deepEqual(result.results.map(row=>row.state),['succeeded','blocked','blocked']);
  assert.equal(actions.filter(row=>row.action==='image').length,1);
  const count=actions.length;await service.executeWeeklyReview(db,OWNER,input,timed);assert.equal(actions.length,count);
});


test('a corrupted prior receipt cannot be treated as a missing attempt and charged again',async()=>{
  rows[0].content_meta.planWeeklyBatches={[BATCH]:null};
  await assert.rejects(()=>service.executeWeeklyReview(db,OWNER,request('pictures'),deps),/previous request could not be verified/);
  assert.equal(actions.length,0);assert.equal(writes,0);
});

function readyForFinal(){Object.values(words).forEach(word=>{word.reviewed=true;word.hasMedia=true;});items.forEach(item=>{item.hasMedia=true;item.mediaPreviewUrl='https://example.invalid/visual.png';});}
test('mixed final approval only submits individually eligible reviewed Instagram versions',async()=>{
 readyForFinal();items[1].channel='linkedin';words[IDS[1]].channel='linkedin';words[IDS[2]].reviewed=false;
 const input=request('approve'),result=await service.executeWeeklyReview(db,OWNER,input,deps);
 assert.deepEqual(result.results.map(row=>row.state),['succeeded','skipped','skipped']);assert.deepEqual(actions,[{id:IDS[0],action:'approve'}]);
 assert.equal(input.totalCredits,0);
});
test('final approval skips changed versions and missing media without inferring confirmation',async()=>{
 readyForFinal();const input=request('approve');words[IDS[1]].version++;items[2].hasMedia=false;
 const result=await service.executeWeeklyReview(db,OWNER,input,deps);assert.deepEqual(result.results.map(row=>row.state),['succeeded','skipped','skipped']);assert.equal(actions.length,1);
});
test('final approvals keep partial success and never replay failed or successful items',async()=>{
 readyForFinal();const input=request('approve');const boundary={...deps,approve:async(admin,owner,seen)=>{if(seen.id===IDS[1])throw Error('approval_version_revoked');return deps.approve(admin,owner,seen);}};
 const first=await service.executeWeeklyReview(db,OWNER,input,boundary);assert.deepEqual(first.results.map(row=>row.state),['succeeded','failed','succeeded']);
 const replay=await service.executeWeeklyReview(db,OWNER,input,boundary);assert.equal(replay.replayed,true);assert.deepEqual(replay.results,first.results);assert.equal(actions.length,2);
});
test('concurrent duplicate final requests cannot approve the same reviewed posts twice',async()=>{
 readyForFinal();const input=request('approve');await Promise.all([service.executeWeeklyReview(db,OWNER,input,deps),service.executeWeeklyReview(db,OWNER,input,deps)]);assert.equal(actions.length,3);
});
test('cancelled, expired, disconnected and queued posts never reach the bulk authority',async()=>{
 readyForFinal();items[0].queueStatus='cancelled';items[1].connectionReady=false;items[2].publishAt='2000-01-01T10:00:00Z';
 const result=await service.executeWeeklyReview(db,OWNER,request('approve'),deps);assert.ok(result.results.every(row=>row.state==='skipped'));assert.equal(actions.length,0);
});

test('revocation history excludes a withdrawn version even when its old queue was deleted',()=>{
 readyForFinal();const row={item:items[0],words:words[IDS[0]],revoked:true};assert.match(pure.finalApprovalUnavailable(row),/withdrawn/);assert.match(pure.weeklyUnavailable(row),/new content or schedule/);
});

test('words confirmation loads the full week once and does not rebuild unused per-item quotes',async()=>{
 let snapshots=0,wordReads=0;
 const measured={...deps,snapshot:async(...args)=>{snapshots++;return deps.snapshot(...args);},readWords:async(...args)=>{wordReads++;return deps.readWords(...args);}};
 const result=await service.executeWeeklyReview(db,OWNER,request(),measured);
 assert.ok(result.results.every(row=>row.state==='succeeded'));assert.equal(snapshots,1);assert.equal(wordReads,items.length);assert.equal(actions.length,items.length);
 const calls=wordReads;await service.executeWeeklyReview(db,OWNER,request(),measured);assert.equal(wordReads,calls,'duplicate uses durable receipts without re-reading/reconfirming the week');
});
test('targeted words reads still refuse a version changed between confirmations',async()=>{
 const changing={...deps,confirm:async(...args)=>{const result=await deps.confirm(...args);if(args[2]===IDS[0]){words[IDS[1]].version++;rows[1].content_version++;}return result;}};
 const result=await service.executeWeeklyReview(db,OWNER,request(),changing);
 assert.deepEqual(result.results.map(row=>row.state),['succeeded','failed','succeeded']);assert.equal(actions.filter(row=>row.id===IDS[1]).length,0);
});
test('targeted words reads still refuse a newly withdrawn version between confirmations',async()=>{
 const cancelling={...deps,confirm:async(...args)=>{const result=await deps.confirm(...args);if(args[2]===IDS[0])revokedIds.add(IDS[1]);return result;}};
 const result=await service.executeWeeklyReview(db,OWNER,request(),cancelling);
 assert.deepEqual(result.results.map(row=>row.state),['succeeded','failed','succeeded']);assert.match(result.results[1].message,/withdrawn/);assert.equal(actions.filter(row=>row.id===IDS[1]).length,0);
});
