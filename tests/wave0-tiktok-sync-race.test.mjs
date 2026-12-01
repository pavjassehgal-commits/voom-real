import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createSupabaseLite, migrationSql } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
const { updateSocialDraft, syncSocialDraftToTikTokQueue } = await import('../lib/social/server-drafts.ts');
const { tiktokConsentFingerprint } = await import('../lib/tiktok/post-consent.ts');
const { tiktokPostFields } = await import('../lib/tiktok/post-settings.ts');

// These are deterministic service/SQL interleavings on embedded PostgreSQL.
// They do NOT claim independent connections or concurrent lock coverage.
const OWNER='11111111-1111-4111-8111-111111111111';
const OTHER='22222222-2222-4222-8222-222222222222';
const AT='2099-01-01T12:00:00.000Z';
const consent={version:1,creatorOpenId:'synthetic-creator',creatorNickname:null,
  declaration:'music',consentedAt:'2026-12-01T08:00:00Z',videoDurationSec:6,fingerprint:'a'.repeat(64),
  settings:{privacy:'SELF_ONLY',allowComment:true,allowDuet:false,allowStitch:false,
    commercial:false,yourBrand:false,brandedContent:false,aiGenerated:false}};
let db;
test.before(async()=>{({db}=await createSupabaseLite());});
test.after(()=>db?.close());
const rows=async(sql,args=[])=>(await db.query(sql,args)).rows;
async function fixture(t,existingQueue=false){
  await db.exec('begin');
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async()=>{throw Error('External HTTP is forbidden in race tests');};
  t.after(async()=>{globalThis.fetch=oldFetch;await db.exec('rollback');});
  await rows('insert into auth.users(id) values($1),($2)',[OWNER,OTHER]);
  await rows("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai')",[OWNER]);
  const [conv]=await rows('insert into mara_conversations(owner_user_id) values($1) returning id',[OWNER]);
  const [d]=await rows(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,
    social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','Reviewed title','Reviewed caption',$3,
      '{"script":["Keep this script"],"concept":"Reviewed concept"}') returning *`,[OWNER,conv.id,AT]);
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'original.mp4','video/mp4',100,'uploaded_existing','uploaded')`,
    [OWNER,d.id,`${OWNER}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`]);
  if(existingQueue) await rows(`insert into tiktok_publish_queue(owner_user_id,draft_id,title,scheduled_at,status,idempotency_key)
    values($1,$2,'Old caption',$3,'failed',$4)`,[OWNER,d.id,AT,`race-existing-${d.id}`]);
  return {id:d.id,admin:nativeVideoDb(db)};
}
async function state(id){
  const [draft]=await rows('select * from mara_drafts where id=$1',[id]);
  const queue=await rows('select * from tiktok_publish_queue where draft_id=$1',[id]);
  const calendar=await rows('select * from content_calendar_items where source_draft_id=$1',[id]);
  return {draft,queue,calendar};
}
async function attach(id){
  const {draft}=await state(id);
  const [result]=await rows('select attach_tiktok_uploaded_video($1,$2,$3,$4,$5,$6) ok',
    [OWNER,id,draft.content_version,`${OWNER}/post-assets/bbbbbbbbbbbbbbbb-${id}.mp4`,'replacement.mp4',120]);
  assert.equal(result.ok,true);
}
async function approve(admin,id,confirmation=consent){
  const {draft}=await state(id);
  return updateSocialDraft(admin,OWNER,id,{decision:'approved',contentVersion:Number(draft.content_version),tiktokPostConsent:confirmation});
}
function confirmation(id,allowComment,consentedAt){
  const settings={...consent.settings,allowComment};
  return {...consent,settings,consentedAt,fingerprint:tiktokConsentFingerprint({
    draftId:id,creatorOpenId:consent.creatorOpenId,title:'Reviewed caption',...tiktokPostFields(settings),
    assetStoragePath:`${OWNER}/post-assets/aaaaaaaaaaaaaaaa-${id}.mp4`,assetByteSize:100,videoDurationSec:6,
  })};
}
async function approvedRecord(id,token=null){
  await rows(`update mara_drafts set status='approved',content_meta=content_meta
    ||jsonb_build_object('tiktokPrivacy','SELF_ONLY')
    ||case when $2::jsonb is null then '{}'::jsonb else jsonb_build_object('tiktokPost',$2::jsonb) end
    where id=$1`,[id,token?JSON.stringify(token):null]);
}
function snapshot(draft,token){
  return {status:'approved',scheduledAt:AT,title:draft.title,caption:draft.content,
    contentVersion:Number(draft.content_version),tiktokPost:token};
}
function afterApprovalWrite(admin,barrier){
  return {...admin,from(table){
    const query=admin.from(table);let approving=false;
    const proxy=new Proxy(query,{get(target,key){
      if(key==='then') return (resolve,reject)=>Promise.resolve(target).then(async result=>{
        if(approving && !result.error && result.data) await barrier(result.data);
        return result;
      }).then(resolve,reject);
      return (...args)=>{if(key==='update' && table==='mara_drafts' && args[0].status==='approved') approving=true;
        target[key](...args);return proxy;};
    }});
    return proxy;
  }};
}
for(const existingQueue of [false,true]){
  for(const reverse of [false,true]) test(`same-version confirmations ${reverse?'B then delayed A':'A then B'}; existing queue=${existingQueue}`,async t=>{
    const {id,admin}=await fixture(t,existingQueue);
    await approvedRecord(id);
    const original=(await state(id)).draft;
    const a=confirmation(id,true,'2026-12-01T08:00:00Z');
    const b=confirmation(id,false,'2026-12-01T08:01:00Z');
    assert.notEqual(a.fingerprint,b.fingerprint);
    let afterB;
    if(reverse){
      const delayed=afterApprovalWrite(admin,async written=>{
        assert.equal(Number(written.content_version),Number(original.content_version));
        await approve(admin,id,b);
        afterB=await state(id);
      });
      await assert.rejects(approve(delayed,id,a),/social_draft_changed/);
      assert.deepEqual(await state(id),afterB,'stale A changes neither the queue nor Calendar after B commits');
    }else{
      await approve(admin,id,a);
      assert.equal((await state(id)).queue[0].disable_comment,false);
      await approve(admin,id,b);
    }
    const final=await state(id);
    assert.equal(final.draft.content_version,original.content_version,'consent changes do not advance the content version');
    assert.deepEqual(final.draft.content_meta.tiktokPost,b);
    assert.equal(final.queue.length,1);assert.equal(final.queue[0].status,'scheduled');
    assert.equal(final.queue[0].disable_comment,true,'only B settings remain scheduled');
    assert.equal(final.calendar.length,1);assert.equal(final.queue[0].calendar_item_id,final.calendar[0].id);
  });
  test(`new confirmation saved but not yet synchronized rejects old confirmation; existing queue=${existingQueue}`,async t=>{
    const {id,admin}=await fixture(t,existingQueue);await approvedRecord(id);
    const a=confirmation(id,true,'2026-12-01T08:00:00Z'),b=confirmation(id,false,'2026-12-01T08:01:00Z');
    const delayedA=afterApprovalWrite(admin,async writtenA=>{
      const savedA=(await state(id)).draft;
      const delayedB=afterApprovalWrite(admin,async writtenB=>{
        assert.equal(Number(writtenA.content_version),Number(writtenB.content_version));
        const before=await state(id);
        assert.equal(before.queue.length,existingQueue?1:0);
        await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,snapshot(savedA,a)),/social_draft_changed/);
        assert.deepEqual(await state(id),before,'stale A cannot create or update either mirror while B waits');
      });
      await approve(delayedB,id,b);
    });
    await assert.rejects(approve(delayedA,id,a),/social_draft_changed/);
    const final=await state(id);
    assert.equal(final.queue[0].disable_comment,true);assert.equal(final.calendar.length,1);
    assert.equal(final.queue[0].calendar_item_id,final.calendar[0].id);
  });
  test(`synchronization wins before attachment; existing queue=${existingQueue}`,async t=>{
    const {id,admin}=await fixture(t,existingQueue);
    await approve(admin,id);
    const synced=await state(id);
    assert.equal(synced.draft.status,'approved');
    assert.equal(synced.draft.approved_content_version,synced.draft.content_version);
    assert.equal(synced.queue.length,1);assert.equal(synced.queue[0].status,'scheduled');
    assert.equal(synced.calendar.length,1);assert.equal(synced.queue[0].calendar_item_id,synced.calendar[0].id);
    await attach(id);
    const final=await state(id);
    assert.equal(final.draft.status,'draft');assert.equal(final.draft.approved_content_version,null);
    assert.equal(final.queue[0].status,'cancelled');assert.equal(final.queue[0].calendar_item_id,null);
    assert.equal(final.calendar.length,0);
  });
  test(`attachment revokes approval before saved approval synchronization resumes; existing queue=${existingQueue}`,async t=>{
    const {id,admin}=await fixture(t,existingQueue);let barriers=0;
    const delayed=afterApprovalWrite(admin,async()=>{
      barriers++;
      assert.equal((await state(id)).draft.status,'approved','approval really committed before replacement');
      await attach(id);
    });
    let failure;
    try{await approve(delayed,id);}catch(error){failure=error;}
    const final=await state(id);
    assert.equal(barriers,1);assert.equal(final.draft.status,'draft');
    assert.equal(final.draft.approved_content_version,null);assert.equal(final.draft.content_meta.tiktokPost,undefined);
    assert.equal(final.calendar.length,0,'stale approval cannot recreate Calendar');
    assert.equal(final.queue.length,existingQueue?1:0,'stale approval cannot insert absent queue work');
    if(existingQueue) assert.equal(final.queue[0].status,'cancelled');
    assert.equal(failure?.message,'social_draft_changed');
  });
}
test('a revoked or rejected approval, stale version, wrong owner and changed schedule write no mirrors',async t=>{
  const {id,admin}=await fixture(t);
  const snapshot={status:'approved',scheduledAt:AT,title:'Reviewed title',caption:'Reviewed caption',tiktokPost:consent};
  const version=Number((await state(id)).draft.content_version);
  for(const status of ['draft','rejected']){
    await rows('update mara_drafts set status=$2 where id=$1',[id,status]);
    await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,{...snapshot,contentVersion:version}),/social_draft_changed/);
  }
  await rows("update mara_drafts set status='approved' where id=$1",[id]);
  for(const [owner,input] of [[OTHER,{...snapshot,contentVersion:version}],
    [OWNER,{...snapshot,contentVersion:version-1}],[OWNER,{...snapshot,contentVersion:version,scheduledAt:'2099-01-02T12:00:00Z'}]]){
    await assert.rejects(syncSocialDraftToTikTokQueue(admin,owner,id,input),/social_draft_changed/);
  }
  const final=await state(id);assert.equal(final.queue.length,0);assert.equal(final.calendar.length,0);
});
test('same fingerprint with a newer persisted confirmation revision still rejects the old revision',async t=>{
  const {id,admin}=await fixture(t);
  const a=confirmation(id,true,'2026-12-01T08:00:00Z'),b={...a,consentedAt:'2026-12-01T08:01:00Z'};
  await approvedRecord(id,b);
  const before=await state(id);
  await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,snapshot(before.draft,a)),/social_draft_changed/);
  assert.deepEqual(await state(id),before);
});
test('SQL refuses mismatched queue fields even with the current confirmation token',async t=>{
  const {id,admin}=await fixture(t);const b=confirmation(id,false,'2026-12-01T08:01:00Z');
  await approvedRecord(id,b);const before=await state(id);
  const result=await admin.rpc('sync_approved_tiktok_draft',{p_owner:OWNER,p_draft:id,
    p_version:Number(before.draft.content_version),p_scheduled_at:AT,p_title:'Reviewed caption',
    p_fields:{...tiktokPostFields(b.settings),disableComment:false,consent:b}});
  assert.equal(result.error,null);assert.equal(result.data,false);assert.deepEqual(await state(id),before);
});
test('legacy synchronization without an explicit consent snapshot cannot schedule work',async t=>{
  const {id,admin}=await fixture(t);await approvedRecord(id);const before=await state(id);
  const result=await admin.rpc('sync_approved_tiktok_draft',{p_owner:OWNER,p_draft:id,
    p_version:Number(before.draft.content_version),p_scheduled_at:AT,p_title:'Reviewed caption',p_fields:null});
  assert.equal(result.error,null);assert.equal(result.data,false);assert.deepEqual(await state(id),before);
});
test('cancelled approval cannot recreate mirrors; a fresh explicit approval of the replacement can schedule',async t=>{
  const {id,admin}=await fixture(t);
  await approve(admin,id);
  const approved=(await state(id)).draft;
  await attach(id);
  await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,{status:'approved',scheduledAt:AT,
    title:approved.title,caption:approved.content,tiktokPost:consent,contentVersion:Number(approved.content_version)}),/social_draft_changed/);
  const cancelled=await state(id);
  assert.equal(cancelled.queue[0].status,'cancelled');assert.equal(cancelled.calendar.length,0);
  await approve(admin,id);
  const fresh=await state(id);
  assert.equal(fresh.draft.status,'approved');assert.equal(fresh.queue[0].status,'scheduled');
  assert.equal(fresh.calendar.length,1);assert.equal(fresh.queue[0].calendar_item_id,fresh.calendar[0].id);
});
test('synchronization preserves provider-owned rows and paused Autopilot cancellations',async t=>{
  const {id,admin}=await fixture(t,true);
  await approvedRecord(id,consent);
  const snapshot={status:'approved',scheduledAt:AT,title:'Reviewed title',caption:'Reviewed caption',
    tiktokPost:consent,contentVersion:Number((await state(id)).draft.content_version)};
  for(const status of ['posting','provider_processing','failed']){
    await rows("update tiktok_publish_queue set status=$2,tiktok_publish_id='synthetic-provider-id' where draft_id=$1",[id,status]);
    const before=await state(id);
    await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,snapshot),/social_draft_changed/);
    assert.deepEqual(await state(id),before);
  }
  await rows("update tiktok_publish_queue set status='cancelled',tiktok_publish_id=null where draft_id=$1",[id]);
  await rows("update mara_drafts set approval_origin='autopilot' where id=$1",[id]);
  const before=await state(id);
  await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,snapshot),/social_draft_changed/);
  assert.deepEqual(await state(id),before);
});
test('failed queue synchronization rolls back its Calendar write and preserves draft approval',async t=>{
  const {id,admin}=await fixture(t);
  await approvedRecord(id,consent);
  const before=await state(id);
  await db.exec(`create function pg_temp.refuse_sync_queue() returns trigger language plpgsql as $$
    begin raise exception 'queue sync fixture failure'; end $$;
    create trigger fixture_sync_failure before insert on tiktok_publish_queue for each row execute function pg_temp.refuse_sync_queue()`);
  await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,{status:'approved',scheduledAt:AT,
    title:'Reviewed title',caption:'Reviewed caption',tiktokPost:consent,contentVersion:Number(before.draft.content_version)}),/tiktok_publish_enqueue_failed/);
  assert.deepEqual(await state(id),before);
});
test('owner rescheduling synchronizes the exact newly returned approved version',async t=>{
  const {id,admin}=await fixture(t);
  await approve(admin,id);
  const before=(await state(id)).draft;
  const at='2099-01-02T12:00:00.000Z';
  await updateSocialDraft(admin,OWNER,id,{scheduledAt:at,contentVersion:Number(before.content_version)});
  const final=await state(id);
  assert.equal(final.draft.status,'approved');assert.ok(final.draft.content_version>before.content_version);
  assert.equal(final.draft.content_version,final.draft.approved_content_version);
  assert.equal(final.queue[0].scheduled_at.toISOString(),at);
  assert.equal(final.calendar[0].publish_at.toISOString(),at);
  assert.equal(final.queue[0].calendar_item_id,final.calendar[0].id);
});
test('missing sync migration fails closed without recreating Calendar or queue work',async t=>{
  const {id,admin}=await fixture(t);
  await rows("update mara_drafts set status='approved' where id=$1",[id]);
  const before=await state(id);
  await db.exec('drop function public.sync_approved_tiktok_draft(uuid,uuid,bigint,timestamptz,text,jsonb)');
  await assert.rejects(syncSocialDraftToTikTokQueue(admin,OWNER,id,{status:'approved',scheduledAt:AT,
    title:'Reviewed title',caption:'Reviewed caption',tiktokPost:consent,contentVersion:Number(before.draft.content_version)}),/tiktok_publish_enqueue_failed/);
  assert.deepEqual(await state(id),before);
});
test('sync RPC remains service-only; rollback and reapplication change only its capability',async()=>{
  const local=await createSupabaseLite();try{
    for(const role of ['anon','authenticated','service_role']){
      const result=await local.db.query("select has_function_privilege($1,'public.sync_approved_tiktok_draft(uuid,uuid,bigint,timestamptz,text,jsonb)','execute') ok",[role]);
      assert.equal(result.rows[0].ok,role==='service_role');
    }
    await local.db.exec(await readFile(new URL('../supabase/rollbacks/0084_tiktok_approval_sync.sql',import.meta.url),'utf8'));
    assert.equal((await local.db.query("select to_regprocedure('public.sync_approved_tiktok_draft(uuid,uuid,bigint,timestamptz,text,jsonb)') f")).rows[0].f,null);
    assert.notEqual((await local.db.query("select to_regprocedure('public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)') f")).rows[0].f,null);
    await local.db.exec(migrationSql('0084_tiktok_approval_sync.sql'));
  }finally{await local.db.close();}
});
