import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
const { buildVideoGenerationPorts } = await import('../lib/mara/video-ports.ts');
const { startVideoGeneration } = await import('../lib/mara/video-generation.ts');
const { enforceVideoJobHardTimeout } = await import('../lib/mara/video-service.ts');
const OWNER='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

test('video claim fences same-draft starts and atomically caps concurrent estimated spend before paid planning',async t=>{
  const {db}=await createSupabaseLite(); t.after(()=>db.close());
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  await q('insert into auth.users(id) values($1)',[OWNER]);
  await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'pro','assisted')",[OWNER]);
  const [conv]=await q('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const drafts=[];
  for(let i=0;i<3;i++) drafts.push((await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','Reel','Caption','draft') returning id",[OWNER,conv.id]))[0].id);
  const admin=nativeVideoDb(db,{standalone:true}); let plans=0,submits=0;
  const ports=buildVideoGenerationPorts({admin,provider:{name:'fake',createVideoJob:async()=>{submits++;return {providerJobId:'synthetic-job'};},pollVideoJob:async()=>({kind:'pending'})},
    imageProvider:{name:'fake',generateImage:async()=>{throw new Error('not used');}},brand:{name:'test',description:'',industry:'',targetCustomer:'',mainGoal:'',brandPersonality:''},plan:null});
  ports.planMedia=async()=>{plans++;return {concept:'test',visualPrompt:'scene',motionDirection:'slow',durationSeconds:8,overlayJson:null,cta:null};};
  const start=(draftId,key=randomUUID())=>startVideoGeneration(ports,{ownerId:OWNER,draftId,conversationId:conv.id,scope:'post',kind:'reel',concept:'test',script:'test',brief:'test',idempotencyKey:`video:post:${draftId}:${key}`,sourceAsset:null,providerName:'fake',supportsImageToVideo:false,estimatedCostUsd:0.75,monthlySpendLimitUsd:1,source:'user_request'});
  const results=await Promise.all([start(drafts[0]),start(drafts[1])]);
  assert.equal(results.filter(r=>r.ok).length,1,JSON.stringify(results));
  assert.equal(results.filter(r=>!r.ok && r.errorCode==='spend_limit').length,1,JSON.stringify(results));
  assert.equal(plans,1);assert.equal(submits,1);
  assert.equal((await q('select count(*)::int n from video_provider_spend_claims'))[0].n,1);
  assert.deepEqual((await q("select status,credits from voom_credit_ledger where media_type='video' order by status")).map(r=>[r.status,r.credits]),[['refunded',40],['settled',40]]);
  const active=results.find(r=>r.ok).generation;
  const repeat=await start(active.draft_id);
  assert.equal(repeat.ok,false);assert.equal(repeat.code,'active');assert.equal(plans,1);assert.equal(submits,1);
  const priv=await q("select has_function_privilege('authenticated','public.claim_video_preparation(uuid,uuid,uuid,text,uuid,text,numeric,numeric,boolean,text)','execute') as browser,has_function_privilege('service_role','public.claim_video_preparation(uuid,uuid,uuid,text,uuid,text,numeric,numeric,boolean,text)','execute') as service");
  assert.equal(priv[0].browser,false);assert.equal(priv[0].service,true);
});

test('an expired preparation retains the active barrier and credits; age is not a provider outcome',async t=>{
  const {db}=await createSupabaseLite();t.after(()=>db.close());
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  await q('insert into auth.users(id) values($1)',[OWNER]);await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'pro','assisted')",[OWNER]);
  const [conv]=await q('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const [draft]=await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','Reel','Caption','draft') returning id",[OWNER,conv.id]);
  const id=randomUUID();await q("select reserve_media_credits($1,$2,'video',40,'user_request')",[OWNER,id]);
  assert.equal((await q('select claim_video_preparation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as v',[OWNER,draft.id,id,`video:post:${draft.id}:${id}`,conv.id,'user_request',0.25,1,false,'openrouter']))[0].v,'claimed');
  const admin=nativeVideoDb(db,{standalone:true});
  await q("update mara_media_generations set created_at=now()-interval '2 hours',updated_at=now()-interval '2 hours' where id=$1",[id]);
  const result=await enforceVideoJobHardTimeout(admin,OWNER,id,{now:Date.now()+3*60*60*1000});
  assert.equal(result.enforced,false);
  assert.equal((await q('select status,provider_status from mara_media_generations where id=$1',[id]))[0].provider_status,'preparing');
  assert.equal((await q('select status from voom_credit_ledger where generation_id=$1',[id]))[0].status,'reserved');
});

test('two standard Reel starts cannot both enter paid planning for the same draft',async t=>{
  const {db}=await createSupabaseLite();t.after(()=>db.close());
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  await q('insert into auth.users(id) values($1)',[OWNER]);await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'pro','assisted')",[OWNER]);
  const [conv]=await q('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const [draft]=await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','Reel','Caption','draft') returning id",[OWNER,conv.id]);
  const admin=nativeVideoDb(db,{standalone:true});let plans=0,jobs=0,entered;
  const enteredPlan=new Promise(resolve=>{entered=resolve;});let release;
  const wait=new Promise(resolve=>{release=resolve;});
  const ports=buildVideoGenerationPorts({admin,provider:{name:'fake',createVideoJob:async()=>{jobs++;return {providerJobId:'job-1'};},pollVideoJob:async()=>({kind:'pending'})},imageProvider:{name:'fake',generateImage:async()=>{throw new Error('unexpected');}},brand:{name:'test',description:'',industry:'',targetCustomer:'',mainGoal:'',brandPersonality:''},plan:null});
  ports.planMedia=async()=>{plans++;entered();await wait;return {concept:'test',visualPrompt:'scene',motionDirection:'slow',durationSeconds:8,overlayJson:null,cta:null};};
  const start=()=>startVideoGeneration(ports,{ownerId:OWNER,draftId:draft.id,conversationId:conv.id,scope:'post',kind:'reel',concept:'test',script:'test',brief:'test',idempotencyKey:`video:post:${draft.id}:${randomUUID()}`,sourceAsset:null,providerName:'fake',supportsImageToVideo:false,estimatedCostUsd:0.75,monthlySpendLimitUsd:10,source:'user_request'});
  const first=start();await enteredPlan;const second=await start();
  assert.equal(second.ok,false);assert.equal(second.code,'active');assert.equal(plans,1);assert.equal(jobs,0);
  release();assert.equal((await first).ok,true);assert.equal(plans,1);assert.equal(jobs,1);
  assert.deepEqual((await q("select status from voom_credit_ledger where media_type='video' order by status")).map(r=>r.status),['settled']);
});

test('operator cancellation during planning fences the resumed worker before video submission',async t=>{
  const {db}=await createSupabaseLite();t.after(()=>db.close());
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  await q('insert into auth.users(id) values($1)',[OWNER]);
  await q("insert into businesses(owner_user_id,plan,automation_level) values($1,'pro','assisted')",[OWNER]);
  const [conv]=await q('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const [draft]=await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','Reel','Caption','draft') returning id",[OWNER,conv.id]);
  const admin=nativeVideoDb(db,{standalone:true});let jobs=0,entered,release;
  const reached=new Promise(resolve=>{entered=resolve;}); const pause=new Promise(resolve=>{release=resolve;});
  const ports=buildVideoGenerationPorts({admin,provider:{name:'openrouter',createVideoJob:async()=>{jobs++;return {providerJobId:'job-1'};},pollVideoJob:async()=>({kind:'pending'})},imageProvider:{name:'fake',generateImage:async()=>{throw new Error('unexpected');}},brand:{name:'test',description:'',industry:'',targetCustomer:'',mainGoal:'',brandPersonality:''},plan:null});
  ports.planMedia=async()=>{entered();await pause;return {concept:'test',visualPrompt:'scene',motionDirection:'slow',durationSeconds:8,overlayJson:null,cta:null};};
  const id=randomUUID();
  const running=startVideoGeneration(ports,{ownerId:OWNER,draftId:draft.id,conversationId:conv.id,scope:'post',kind:'reel',concept:'test',script:'test',brief:'test',idempotencyKey:`video:post:${draft.id}:${id}`,generationId:id,sourceAsset:null,providerName:'openrouter',supportsImageToVideo:false,estimatedCostUsd:0.75,monthlySpendLimitUsd:10,source:'user_request'});
  await reached;
  const [{stamp}]=await q('select updated_at::text as stamp from mara_media_generations where id=$1',[id]);
  assert.equal((await q("select reconcile_media_attempt($1,$2,$3,'cancel_video_preparation','operator-42','case-evidence-123456',null,null) as ok",[OWNER,id,stamp]))[0].ok,true);
  release();assert.equal((await running).ok,false);assert.equal(jobs,0);
  assert.equal((await q('select status from voom_credit_ledger where generation_id=$1',[id]))[0].status,'refunded');
  assert.equal((await q('select status from mara_media_generations where id=$1',[id]))[0].status,'failed');
});
