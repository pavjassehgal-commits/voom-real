/** Local-only integrated journey. PGlite migrations + real workflow/media/approval/
 * publish logic; external providers, object storage, plan persistence adapters,
 * connections and worker clock are simulated. No network or real credits. */
import './helpers/server-only-shim.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb, mp4 } from './helpers/native-video-db.mjs';
const { ensureRollingPlan } = await import('../lib/voom/workflow/rolling-plan.ts');
const { resolvePlanChannels } = await import('../lib/voom/workflow/channel-defaults.ts');
const { produceWorkflowMedia, ensureWorkflowMedia } = await import('../lib/voom/workflow/media.ts');
const { completeAutopilotAfterMediaArrival } = await import('../lib/voom/workflow/media-arrival.ts');
const { assertAutonomousWorkAllowed } = await import('../lib/voom/automation-safety.ts');
const { buildVideoGenerationPorts } = await import('../lib/mara/video-ports.ts');
const { startVideoGeneration, advanceVideoGeneration } = await import('../lib/mara/video-generation.ts');
const { startNativePlanVideo, nativeVideoPorts } = await import('../lib/social/video-generation.ts');
const { runPublishFlow } = await import('../lib/instagram/publish-flow.ts');
const { INSTAGRAM_PUBLISH_PERMISSION } = await import('../lib/instagram/publishing.ts');
const OWNER='aaaaaaaa-4444-4444-8444-aaaaaaaaaaaa';
// Tomorrow at 04:00 Dubai time: every slot is in the real safety window.
const NOW=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate()+1));

function png(w,h) {const p=Buffer.alloc(40);Buffer.from([137,80,78,71,13,10,26,10]).copy(p);p.write('IHDR',12);p.writeUInt32BE(w,16);p.writeUInt32BE(h,20);return p;}

test('eligible weekly multichannel plan: real media/approval boundaries, simulated publish and safe recovery',async t=>{
  const {db}=await createSupabaseLite();t.after(()=>db.close());
  const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
  await q('insert into auth.users(id) values($1)',[OWNER]);
  const [business]=await q("insert into businesses(owner_user_id,plan,automation_level,allow_automatic_paid_media,timezone) values($1,'max','autopilot',true,'Asia/Dubai') returning id",[OWNER]);
  const [conv]=await q('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const admin=nativeVideoDb(db,{standalone:true});
  let imageCalls=0,videoCalls=0,publicationCalls=0,containerCalls=0,failFirst=true;
  const video=buildVideoGenerationPorts({admin,provider:{name:'openrouter',createVideoJob:async()=>{videoCalls++;return {providerJobId:`simulated-video-${videoCalls}`};},pollVideoJob:async()=>({kind:'completed',media:{bytes:mp4(),mimeType:'video/mp4',extension:'mp4'}})},imageProvider:{name:'fake',generateImage:async()=>{throw new Error('not used');}},brand:{name:'Test',description:'',industry:'',targetCustomer:'',mainGoal:'',brandPersonality:''},plan:null});
  video.planMedia=async()=>({concept:'Calm local work',visualPrompt:'Natural light',motionDirection:'Slow pan',durationSeconds:6,overlayJson:null,cta:null});
  video.now=()=>Date.now()+120000;
  const startVideo=async args=>{
    const result=await startVideoGeneration(video,{ownerId:OWNER,draftId:args.post.id,conversationId:conv.id,scope:'post',kind:'reel',concept:args.post.concept,script:'',brief:args.brief,idempotencyKey:`video:post:${args.post.id}:${args.idempotencyToken}`,generationId:args.generationId,sourceAsset:null,providerName:'openrouter',supportsImageToVideo:false,estimatedCostUsd:0.1,monthlySpendLimitUsd:10,source:args.source});
    return result.ok?{status:202}:{status:result.status,error:result.message,code:result.code};
  };
  const image=async({aspectRatio})=>{imageCalls++;if(failFirst){failFirst=false;throw new Error('simulated uncertain provider response');}return {provider:'mock',bytes:aspectRatio==='1:1'?png(512,512):png(360,640)};};
  const req=item=>({ownerId:OWNER,draftId:item.draftId,conversationId:conv.id,contentType:item.contentType,concept:item.concept,visualBrief:'Clean natural light',planId:'max',allowAutomaticPaidMedia:true,mode:'autopilot'});
  const toItem=r=>({draftId:r.id,slotKey:r.source_plan_item_key,channel:r.social_channel,format:r.social_format,contentType:r.social_channel==='instagram'?r.social_format:'video',concept:r.title,caption:r.content,publishAt:new Date(r.proposed_publish_at).toISOString(),status:r.status,contentVersion:Number(r.content_version)});
  const approvalDeps={
    async approve(_admin,owner,id,version){
      await q('select approve_autopilot_media_post($1,$2,$3)',[owner,id,version]);
      await q('select sync_reviewed_post_calendar($1,$2,$3)',[owner,id,version]);
      const [d]=await q('select * from mara_drafts where id=$1',[id]);
      const [cal]=await q('select id from content_calendar_items where source_draft_id=$1',[id]);
      await q('select upsert_instagram_publish_queue_item($1,$2,$3,$4,$5,$6,$7)',[owner,id,cal.id,d.kind==='reel'?'reel':d.kind==='story'?'story':'image',d.kind==='story'?'':d.content,d.proposed_publish_at,false]);
    },
    async recordAudit(){}, async openApprovalCard(){throw new Error('unexpected review hold');},
  };
  const approve=async item=>{
    const [current]=await q('select status from mara_drafts where id=$1',[item.draftId]);
    if(current.status==='approved')return {approved:true};
    const result=await completeAutopilotAfterMediaArrival(admin,OWNER,item.draftId,NOW,approvalDeps);
    return result==='approved'?{approved:true}:{approved:false,reason:result==='no_media'?'autopilot_awaiting_media':result};
  };
  const ports={
    async ensurePlan({validFrom,validUntil,selectedChannels}){
      const old=await q('select id from marketing_plans where owner_user_id=$1',[OWNER]);if(old.length)return old[0].id;
      return (await q("insert into marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,selected_channels,content_frequency,valid_from,valid_until) values($1,$2,'awareness','local strategy',$3,7,$4,$5) returning id",[OWNER,business.id,selectedChannels,validFrom,validUntil]))[0].id;
    },
    async listItems(planId){return (await q('select * from mara_drafts where source_plan_id=$1 order by source_plan_item_key',[planId])).map(toItem);},
    async assertStillAuthorized(){await assertAutonomousWorkAllowed(admin,OWNER);},
    async generateContent(slot){return {concept:`A calm ${slot.contentType} idea`,caption:'A calm look at our local work. Visit us this week.',cta:'Visit us',hashtags:['#local'],visualBrief:'Natural light'};},
    async createDraft({planId,slot,content}){
      const kind=slot.channel==='instagram'?(slot.format==='post'?'instagram_post':slot.format):'tiktok_video';
      const meta=slot.channel==='instagram'?{autopilotAwaitingMedia:{since:NOW.toISOString(),contentVersion:1}}:{script:['A simple scene']};
      const [row]=await q("insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,content_meta,source_plan_id,source_plan_item_key,social_channel,social_format,proposed_publish_at,status) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$4,$10,$11,'draft') returning *",[OWNER,conv.id,kind,slot.channel,content.concept,content.caption,JSON.stringify(meta),planId,slot.slotKey,slot.format,slot.publishAt]);return toItem(row);
    },
    async ensureMedia(item){return ensureWorkflowMedia(admin,req(item),{deps:{generateImage:image,startVideo}});},
    async requestApproval(){throw new Error('unexpected review card');},
    autoApproveAndSchedule:approve,
    async savePlanItems(planId,items){await q('update marketing_plans set planned_posts=$2 where id=$1',[planId,JSON.stringify(items.map(x=>({draftId:x.draftId,slotDate:x.slotKey})))]);},
  };
  const selected=resolvePlanChannels([],[],[{channel:'instagram',connected:true,configured:true},{channel:'tiktok',connected:true,configured:true}]);
  assert.deepEqual(selected,['instagram','tiktok']);
  const input={now:NOW,timeZone:'Asia/Dubai',cadence:'daily',mode:'autopilot',goal:'awareness',selectedChannels:selected};
  const first=await ensureRollingPlan(ports,input);
  assert.equal(first.created,7,JSON.stringify(first));assert.equal(first.failures.length,1,JSON.stringify(first));assert.equal(first.failures[0].code,'image_submission_uncertain');
  const items=await ports.listItems(first.planId);assert.equal(items.filter(x=>x.channel==='tiktok').length,3);
  assert.equal((await q("select count(*)::int n from tiktok_publish_queue"))[0].n,0,'native channels do not inherit Instagram approval or publish authorization');
  const failed=items.find(x=>x.channel==='instagram' && x.contentType==='post');
  const [autoImage]=await q(`select d.status,d.approval_origin,d.content_version,d.approved_content_version,q.status queue_status
    from mara_drafts d join instagram_publish_queue q on q.draft_id=d.id
    where d.owner_user_id=$1 and d.kind='instagram_post' and d.id<>$2`,[OWNER,failed.draftId]);
  assert.equal(autoImage.status,'approved');assert.equal(autoImage.approval_origin,'autopilot');
  assert.equal(autoImage.content_version,autoImage.approved_content_version);assert.equal(autoImage.queue_status,'scheduled');
  const callsBeforeReplay=[imageCalls,videoCalls];
  const rerun=await ensureRollingPlan(ports,input);assert.equal(rerun.created,0);assert.equal(rerun.reused,7);
  assert.deepEqual([imageCalls,videoCalls],callsBeforeReplay,'replenishment never resubmits uncertain or existing jobs');
  const [held]=await q("select id,updated_at::text stamp from mara_media_generations where draft_id=$1",[failed.draftId]);
  assert.equal((await q('select status from voom_credit_ledger where generation_id=$1',[held.id]))[0].status,'reserved');
  const before=imageCalls;assert.equal((await ensureWorkflowMedia(admin,req(failed),{deps:{generateImage:image,startVideo}})).state,'exists');assert.equal(imageCalls,before,'uncertainty cannot submit again');
  // Simulated operator has verified the failed response did not deliver an image.
  assert.equal((await q("select reconcile_media_attempt($1,$2,$3,'refund_undelivered_image','operator-test','simulated-evidence-12345',null,null) ok",[OWNER,held.id,held.stamp]))[0].ok,true);
  assert.equal((await q('select status from voom_credit_ledger where generation_id=$1',[held.id]))[0].status,'refunded');
  // Explicit owner recovery, not a background replay of historical failure.
  assert.equal((await produceWorkflowMedia(admin,req(failed),{explicit:true,idempotencyToken:randomUUID(),deps:{generateImage:image,startVideo}})).state,'completed');
  // Owner-requested replacement cannot borrow the original autonomous receipt.
  assert.equal((await approve(failed)).approved,false);
  const reel=items.find(x=>x.channel==='instagram' && x.contentType==='reel');
  const [generation]=await q('select id from mara_media_generations where draft_id=$1',[reel.draftId]);
  const done=await advanceVideoGeneration(video,OWNER,generation.id,'reel');assert.equal(done.attached,true,JSON.stringify(done));
  assert.equal((await approve(reel)).approved,true);
  assert.equal(videoCalls,1);
  // A different connected channel needs its own explicit media request; it
  // is not silently approved or published by Instagram Autopilot.
  const native=items.find(x=>x.channel==='tiktok');
  const service={admin,ownerId:OWNER,ports:video,videoConfig:{provider:'openrouter',model:'fake',supportsImageToVideo:false,durationSeconds:6}};
  const nativeStart=await startNativePlanVideo(admin,OWNER,native.draftId,randomUUID(),{buildService:async()=>service});
  assert.equal(nativeStart.status,202,JSON.stringify(nativeStart));
  const nativeDone=await advanceVideoGeneration(nativeVideoPorts(admin,video,nativeStart.generation.id),OWNER,nativeStart.generation.id,'tiktok_video');
  assert.equal(nativeDone.attached,true,JSON.stringify(nativeDone));assert.equal(videoCalls,2);
  const [nativeDraft]=await q('select status,approved_content_version from mara_drafts where id=$1',[native.draftId]);
  assert.equal(nativeDraft.status,'draft');assert.equal(nativeDraft.approved_content_version,null);
  assert.equal((await q('select count(*)::int n from tiktok_publish_queue'))[0].n,0);
  const [schedule]=await q("select * from instagram_publish_queue where draft_id=$1",[reel.draftId]);assert.equal(schedule.status,'scheduled');
  const due=Date.parse(schedule.scheduled_at)+1000;
  const flowItem={id:schedule.id,ownerUserId:OWNER,draftId:reel.draftId,mediaKind:'reel',caption:schedule.caption,attempts:0,containerId:null,instagramMediaId:null};
  let recovered=false;
  const publishPorts={
    now:()=>due,
    async loadDraft(_owner,id){const [d]=await q('select * from mara_drafts where id=$1',[id]);return {status:d.status,content:d.content,contentVersion:Number(d.content_version),publishAt:new Date(d.proposed_publish_at).toISOString()};},
    async approvalStillCurrent(_owner,id,version){const [d]=await q('select status,content_version,approved_content_version from mara_drafts where id=$1',[id]);return d.status==='approved' && Number(d.content_version)===version && Number(d.approved_content_version)===version;},
    async loadConnection(){return {status:'connected',scopes:[INSTAGRAM_PUBLISH_PERMISSION],tokenExpiresAt:null};},async loadCredentials(){return {igUserId:'simulated',accessToken:'simulated'};},
    async loadAsset(_owner,id){const [a]=await q('select * from post_draft_assets where draft_id=$1',[id]);return a?{storagePath:a.storage_path,mimeType:a.mime_type,status:a.status}:null;},
    async signMediaUrl(){return 'https://example.invalid/simulated';},async createContainer(){containerCalls++;return 'simulated-container';},async containerStatus(){return 'FINISHED';},
    async publishContainer(){publicationCalls++;throw new Error('simulated lost acknowledgement');},async findPublishedMediaId(){recovered=true;return 'simulated-published-id';},
    async persistContainerId(item,id){await q('update instagram_publish_queue set container_id=$2 where id=$1',[item.id,id]);},
    async markPublished(item,id,container){await q("update instagram_publish_queue set status='published',instagram_media_id=$2,container_id=$3,published_at=now() where id=$1",[item.id,id,container]);},
    async markFailed(){throw new Error('unexpected publish failure');},async sleep(){},
  };
  assert.equal((await runPublishFlow(flowItem,publishPorts)).outcome,'published');assert.equal(recovered,true);assert.equal(publicationCalls,1);assert.equal(containerCalls,1);
  const [published]=await q('select * from instagram_publish_queue where id=$1',[schedule.id]);assert.equal(published.instagram_media_id,'simulated-published-id');
  assert.equal((await runPublishFlow({...flowItem,instagramMediaId:published.instagram_media_id},publishPorts)).outcome,'published');assert.equal(publicationCalls,1);
});
