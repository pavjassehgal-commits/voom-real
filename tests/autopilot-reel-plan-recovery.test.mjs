// Counts a full week from today, so it starts at noon; tests/late-evening-plan.test.mjs covers the last hour of the day.
import "./helpers/fixed-clock.mjs?at=2026-12-24T12:00:00Z";
import assert from 'node:assert/strict';
const REPO=process.cwd(); await import(`${REPO}/tests/helpers/server-only-shim.mjs`);
const {createSupabaseLite}=await import(`${REPO}/tests/helpers/pglite-supabase.mjs`); const {nativeVideoDb}=await import(`${REPO}/tests/helpers/native-video-db.mjs`);
const {buildVideoGenerationPorts}=await import(`${REPO}/lib/mara/video-ports.ts`); const {startVideoGeneration}=await import(`${REPO}/lib/mara/video-generation.ts`);
const {ensureWorkflowMedia}=await import(`${REPO}/lib/voom/workflow/media.ts`); const {ensureRollingPlan}=await import(`${REPO}/lib/voom/workflow/rolling-plan.ts`);
const {db}=await createSupabaseLite(); const q=async(s,a=[])=>(await db.query(s,a)).rows; const O='aaaaaaaa-0000-4000-8000-000000000001';
await q('insert into auth.users(id) values($1)',[O]);await q("insert into businesses(owner_user_id,plan,automation_level,allow_automatic_paid_media) values($1,'max','autopilot',true)",[O]);
const conv=(await q('insert into mara_conversations(owner_user_id) values($1) returning id',[O]))[0].id; const d=(await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,status) values($1,$2,'reel','instagram','T','C','draft') returning id",[O,conv]))[0].id;
const admin=nativeVideoDb(db,{standalone:true}); let bad=true,plans=0,jobs=0;
const startVideo=async(a)=>{const ports=buildVideoGenerationPorts({admin,provider:{name:'openrouter',createVideoJob:async()=>{jobs++;return{providerJobId:'j'}},pollVideoJob:async()=>({kind:'pending'})},imageProvider:{name:'f',generateImage:async()=>{throw Error('x')}},brand:{name:'t',description:'',industry:'',targetCustomer:'',mainGoal:'',brandPersonality:''},plan:null});
 ports.planMedia=async()=>{plans++;if(bad)throw Object.assign(new Error('malformed'),{code:'malformed_response'});return{concept:'t',visualPrompt:'s',motionDirection:'m',durationSeconds:8,overlayJson:null,cta:null}};
 const r=await startVideoGeneration(ports,{ownerId:O,draftId:d,conversationId:conv,scope:'post',kind:'reel',concept:'t',script:'t',brief:'t',idempotencyKey:a.idempotencyKey??`video:post:${d}:${crypto.randomUUID()}`,generationId:a.generationId,sourceAsset:null,providerName:'openrouter',supportsImageToVideo:false,estimatedCostUsd:.5,monthlySpendLimitUsd:null,source:'autopilot'});
 return r.ok?{ok:true,status:200,generation:r.generation}:{status:r.status,error:r.message,code:r.errorCode??r.code,generation:null}};
const req={ownerId:O,draftId:d,conversationId:conv,contentType:'reel',concept:'t',visualBrief:'b',mode:'autopilot',planId:'max',allowAutomaticPaidMedia:true};
let cards=0; const slotItem={draftId:d,channel:'instagram',format:'reel',contentType:'reel',concept:'t',caption:'C',status:'draft'}; let items=[];
const ports={async ensurePlan(){return'p'},async listItems(){return items},async savePlanItems(){},async generateContent(){return{concept:'t',caption:'C'}},async createDraft({slot}){const i={...slotItem,slotKey:slot.slotKey,publishAt:slot.publishAt,format:slot.format,contentType:slot.contentType};items=[i];return i},async requestApproval(){cards++},ensureMedia:()=>ensureWorkflowMedia(admin,req,{deps:{startVideo}}),async autoApproveAndSchedule(){return{approved:false,reason:'autopilot_awaiting_media'}}};
const input={now:new Date(),timeZone:'UTC',cadence:'weekly',mode:'autopilot',goal:'g',selectedChannels:['instagram']};
for(let run=1;run<=2;run++){
 if(run===2) {
   const [g]=await q('select id from mara_media_generations where draft_id=$1',[d]);
   assert.equal((await q('select can_retry_refunded_video_plan($1,$2,$3) as allowed',[O,d,g.id]))[0].allowed,false,'retry delay is enforced');
   await q("update mara_media_generations set autopilot_plan_retry_after=now()-interval '1 second' where draft_id=$1",[d]);
   assert.equal((await q('select can_retry_refunded_video_plan($1,$2,$3) as allowed',[O,d,g.id]))[0].allowed,true);
   await q("update voom_credit_ledger set status='reserved' where owner_user_id=$1 and generation_id=$2",[O,g.id]);
   assert.equal((await q('select can_retry_refunded_video_plan($1,$2,$3) as allowed',[O,d,g.id]))[0].allowed,false,'unconfirmed refund forbids retry');
   await q("update voom_credit_ledger set status='refunded' where owner_user_id=$1 and generation_id=$2",[O,g.id]);
   await q("update mara_media_generations set provider_job_id='existing-job' where id=$1",[g.id]);
   assert.equal((await q('select can_retry_refunded_video_plan($1,$2,$3) as allowed',[O,d,g.id]))[0].allowed,false,'provider handle forbids retry');
   await q("update mara_media_generations set provider_job_id=null where id=$1",[g.id]);
   for(let i=0;i<2;i++) await q(`insert into mara_media_generations(id,owner_user_id,draft_id,conversation_id,media_type,prompt,aspect_ratio,status,provider_status,error_code,idempotency_key,spend_source,autopilot_plan_retry_eligible,autopilot_plan_retry_after)
      values(gen_random_uuid(),$1,$2,$3,'video','placeholder','9:16','failed','preparation_failed','preparation_failed',$4,'autopilot',true,now()-interval '1 second')`,[O,d,conv,`fake-prior-plan-failure-${i}`]);
   assert.equal((await q('select can_retry_refunded_video_plan($1,$2,$3) as allowed',[O,d,g.id]))[0].allowed,false,'three planning failures exhaust the bounded retry budget');
   await q("delete from mara_media_generations where draft_id=$1 and id<>$2",[d,g.id]);
   await q("update businesses set automation_plan_channel_opt_outs=array['instagram'] where owner_user_id=$1",[O]);
   assert.equal((await ensureWorkflowMedia(admin,req,{deps:{startVideo}})).ok,false,'opt-out stops retry');
   await q("update businesses set automation_plan_channel_opt_outs=array[]::text[],automation_paused_at=now() where owner_user_id=$1",[O]);
   assert.equal((await ensureWorkflowMedia(admin,req,{deps:{startVideo}})).ok,false,'pause stops retry');
   await q("update businesses set automation_paused_at=null,automation_level='assisted' where owner_user_id=$1",[O]);
   assert.equal((await ensureWorkflowMedia(admin,req,{deps:{startVideo}})).ok,false,'mode downgrade stops retry');
   await q("update businesses set automation_level='autopilot' where owner_user_id=$1",[O]);
   assert.equal(plans,1);assert.equal(jobs,0);
 }
 const r=await ensureRollingPlan(ports,input);
 const ledger=await q("select status,credits from voom_credit_ledger where media_type='video' order by created_at");
 if(run===1){assert.deepEqual(r.failures.map(f=>f.stage+':'+f.code),['media:plan_failed']);assert.equal(plans,1);assert.equal(jobs,0);assert.deepEqual(ledger.map(x=>[x.status,x.credits]),[['refunded',40]]);}
 else {assert.equal(r.failures.length,0);assert.equal(plans,2);assert.equal(jobs,1);assert.deepEqual(ledger.map(x=>[x.status,x.credits]),[['refunded',40],['settled',40]],'accepted video has one settled, not duplicated, 40-credit ledger row');}

 bad=false;}
await db.close();

