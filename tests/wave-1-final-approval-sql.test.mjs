import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {createSupabaseLite} from './helpers/pglite-supabase.mjs';
import {weeklyFixture,draft,review,approve,weeklyApprove,queue,cancel} from './helpers/weekly-approval-fixture.mjs';
let db;
test.before(async()=>{({db}=await createSupabaseLite());});
test.after(async()=>{await db?.close();});
test('0085 backfills old cancellation and prevents the exact 0080 rearm transition',async()=>{
 const h=await createSupabaseLite({stopBefore:'0085'});try{
 const f=await weeklyFixture(h.db);await approve(h.db,f);await queue(h.db,f);await cancel(h.db,f);
 await approve(h.db,f);assert.equal((await h.db.query('select status from instagram_publish_queue where draft_id=$1',[f.id])).rows[0].status,'failed','reproduce old unsafe rearm');
 await cancel(h.db,f);await h.applyPending();await assert.rejects(approve(h.db,f),/approval_version_revoked/);
 assert.equal((await h.db.query('select status from instagram_publish_queue where draft_id=$1',[f.id])).rows[0].status,'cancelled');
 }finally{await h.db.close();}
});
test('first-time weekly approval uses the existing authority and exact saved words',async()=>{
 const f=await weeklyFixture(db);await weeklyApprove(db,f);const d=await draft(db,f);assert.equal(d.status,'approved');assert.equal(d.approved_content_version,d.content_version);
});
test('cancelled same version cannot reapprove, rearm, or recreate a calendar mirror through old writers',async()=>{
 const f=await weeklyFixture(db);await approve(db,f);await queue(db,f);await cancel(db,f);
 for(const write of [()=>approve(db,f),()=>db.query("update mara_drafts set status='approved' where id=$1",[f.id]),()=>db.query("update instagram_publish_queue set status='scheduled',approval_content_version=999 where draft_id=$1",[f.id]),()=>db.query('select public.sync_reviewed_post_calendar($1,$2,$3)',[f.owner,f.id,f.version])])await assert.rejects(write,/approval_version_revoked/);
 await db.query('delete from instagram_publish_queue where draft_id=$1',[f.id]);await assert.rejects(approve(db,f),/approval_version_revoked/);
});
test('rejection fences the same version even if an old writer resets draft status',async()=>{
 const f=await weeklyFixture(db);await db.query('select public.reject_reviewed_post($1,$2)',[f.owner,f.id]);await db.query("update mara_drafts set status='draft' where id=$1",[f.id]);await assert.rejects(approve(db,f),/approval_version_revoked/);
 await db.query("update mara_drafts set content='New customer edit',status='draft' where id=$1",[f.id]);await review(db,f);await weeklyApprove(db,f);assert.equal((await draft(db,f)).status,'approved');
});
test('edit withdrawal records the OLD queued version and permits an explicitly reviewed new version',async()=>{
 const f=await weeklyFixture(db);await approve(db,f);await queue(db,f);const old=f.version;
 await db.query("update mara_drafts set content='New caption' where id=$1",[f.id]);await review(db,f);assert.ok(f.version>old);await approve(db,f);await queue(db,f);
 assert.equal((await db.query('select approval_content_version from instagram_publish_queue where draft_id=$1',[f.id])).rows[0].approval_content_version,f.version);
});
test('expired versions cannot be revived unchanged; new schedule and explicit review remain supported',async()=>{
 const f=await weeklyFixture(db);await approve(db,f);await queue(db,f);await db.query("update instagram_publish_queue set status='failed',failure_code='instagram_schedule_expired' where draft_id=$1",[f.id]);await assert.rejects(approve(db,f),/approval_version_revoked/);
 await db.query("update mara_drafts set proposed_publish_at='2099-01-02T12:00:00Z' where id=$1",[f.id]);await review(db,f);await approve(db,f);
});
test('weekly boundary refuses stale versions, same-version script edits and changed review fingerprints',async()=>{
 const f=await weeklyFixture(db);await db.query("update mara_drafts set content_meta=content_meta||'{\"script\":[\"Changed after review\"]}' where id=$1",[f.id]);assert.equal(Number((await draft(db,f)).content_version),f.version);await assert.rejects(weeklyApprove(db,f),/approval_content_changed/);
 await review(db,f);f.fingerprint='b'.repeat(64);await assert.rejects(weeklyApprove(db,f),/approval_content_changed/);
 await review(db,f);await db.query("update mara_drafts set content='Changed caption' where id=$1",[f.id]);await assert.rejects(weeklyApprove(db,f),/approval_content_changed/);
});
test('weekly approval refuses foreign owner, missing media, connection, schedule and native consent paths',async()=>{
 const f=await weeklyFixture(db);await assert.rejects(weeklyApprove(db,f,randomUUID()),/approval_content_changed/);
 await db.query('delete from post_draft_assets where draft_id=$1',[f.id]);await review(db,f);await assert.rejects(weeklyApprove(db,f),/approval_incomplete/);
 const g=await weeklyFixture(db);await db.query("update instagram_connections set status='disconnected' where owner_user_id=$1",[g.owner]);await assert.rejects(weeklyApprove(db,g),/approval_incomplete/);
 const h=await weeklyFixture(db);await db.query('update mara_drafts set proposed_publish_at=null where id=$1',[h.id]);await review(db,h);await assert.rejects(weeklyApprove(db,h),/approval_schedule_expired/);
 const i=await weeklyFixture(db);await db.query("update mara_drafts set kind='tiktok_video' where id=$1",[i.id]);await review(db,i);await assert.rejects(weeklyApprove(db,i),/approval_content_changed/);
});
test('revocation records cannot be erased by the service role or exposed to authenticated writers',async()=>{
 const permissions=(await db.query("select has_table_privilege('service_role','post_approval_revocations','delete') d,has_table_privilege('authenticated','post_approval_revocations','select') s,has_function_privilege('authenticated','approve_weekly_reviewed_post(uuid,uuid,bigint,text,jsonb)','execute') e")).rows[0];assert.deepEqual(permissions,{d:false,s:false,e:false});
});

test('cancelled decision cards fence their exact snapshot without a queue; obsolete cards leave new versions reviewable',async()=>{
 const f=await weeklyFixture(db);
 await db.query("insert into mara_pending_actions(owner_user_id,conversation_id,tool_name,summary,sanitized_arguments,idempotency_key,status) values($1,$2,'approve_draft','Review',$3::jsonb,$4,'cancelled')",[f.owner,f.conv,JSON.stringify({draftId:f.id,contentVersion:f.version}),'cancel-'+f.id]);
 await assert.rejects(approve(db,f),/approval_version_revoked/);await assert.rejects(weeklyApprove(db,f),/approval_version_revoked/);
 await db.query("update mara_drafts set content='Fresh edit after cancellation' where id=$1",[f.id]);await review(db,f);await weeklyApprove(db,f);assert.equal((await draft(db,f)).status,'approved');
});

test('receipt-only metadata may record a skipped cancelled approval without authorizing it',async()=>{
 const f=await weeklyFixture(db);await approve(db,f);await queue(db,f);await cancel(db,f);
 await db.query("update mara_drafts set content_meta=content_meta||'{\"planWeeklyBatches\":{\"attempt\":{\"state\":\"done\"}}}' where id=$1",[f.id]);
 await assert.rejects(approve(db,f),/approval_version_revoked/);
 await assert.rejects(db.query("update mara_drafts set content_meta=content_meta||'{\"planWordsReview\":{\"version\":999}}' where id=$1",[f.id]),/approval_version_revoked/);
});

test('weekly authority checks current publishing permission and token expiry inside the transaction',async()=>{
 const f=await weeklyFixture(db);await db.query("update instagram_connections set scopes='{}' where owner_user_id=$1",[f.owner]);await assert.rejects(weeklyApprove(db,f),/approval_incomplete/);
 const g=await weeklyFixture(db);await db.query("update instagram_connections set token_expires_at=now()-interval '1 minute' where owner_user_id=$1",[g.owner]);await assert.rejects(weeklyApprove(db,g),/approval_incomplete/);
});

test('weekly approval refuses unpublishable assets and unresolved media work',async()=>{
 const f=await weeklyFixture(db);await db.query("update post_draft_assets set mime_type='image/webp' where draft_id=$1",[f.id]);await review(db,f);await assert.rejects(weeklyApprove(db,f),/approval_incomplete/);
 const g=await weeklyFixture(db);await db.query("insert into mara_media_generations(owner_user_id,conversation_id,draft_id,media_type,prompt,aspect_ratio,status,idempotency_key) values($1,$2,$3,'image','Synthetic prompt','1:1','processing',$4)",[g.owner,g.conv,g.id,'inflight-'+g.id]);await assert.rejects(weeklyApprove(db,g),/approval_incomplete/);
});
