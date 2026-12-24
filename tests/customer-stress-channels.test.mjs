/**
 * TikTok, YouTube and LinkedIn: what a customer can still change once a
 * provider has, or may have, the post. Real migrations; no provider call.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const { updateSocialDraft } = await import("../lib/social/server-drafts.ts");
const s = await startStressApp();
const at = new Date(Date.now() + 86_400_000).toISOString();

async function video(owner, kind, status) {
  const [channel, format] = { tiktok_video: ["tiktok", "video"], youtube_short: ["youtube", "short"], youtube_video: ["youtube", "video"] }[kind];
  const id = (await s.q(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at)
    values($1,$2,$3,$4,$4,$5,'A clip','Words',$6) returning id`, [owner.id, owner.conversation, kind, channel, format, at]))[0].id;
  const extra = channel === "youtube" ? ["youtube_format,title", `'${format}','A clip'`] : ["title", "'A clip'"];
  await s.q(`insert into ${channel}_publish_queue(owner_user_id,draft_id,${extra[0]},scheduled_at,status,idempotency_key)
    values($1,$2,${extra[1]},$3,'scheduled',$4)`, [owner.id, id, at, `stress_key_${id}`]);
  if (status !== "scheduled") {
    // Replication mode skips the approval triggers: only the stored state matters here.
    await s.q("select set_config('session_replication_role','replica',false)");
    try { await s.q(`update ${channel}_publish_queue set status=$2 where draft_id=$1`, [id, status]); }
    finally { await s.q("select set_config('session_replication_role','origin',false)"); }
  }
  return { id, channel, status: async () => (await s.q(`select status from ${channel}_publish_queue where draft_id=$1`, [id]))[0].status };
}

for (const [kind, states] of [["tiktok_video", ["posting", "provider_processing"]], ["youtube_short", ["uploading", "provider_processing"]], ["youtube_video", ["uploading"]]]) {
  for (const state of states) test(`${kind}: nothing changes while the provider has it (${state})`, async () => {
    const owner = await s.customer(); app.user = { id: owner.id };
    const clip = await video(owner, kind, state);
    for (const input of [{ decision: "draft" }, { decision: "rejected" }, { caption: "Changed" }, { scheduledAt: null }]) {
      await assert.rejects(() => updateSocialDraft(app.admin, owner.id, clip.id, input), /social_draft_provider_owned/, JSON.stringify(input));
    }
    assert.equal(await clip.status(), state);
    assert.equal((await s.draft(clip.id)).content, "Words");
  });
  test(`${kind}: a waiting post can be cancelled, and never by another account`, async () => {
    const owner = await s.customer(); const other = await s.customer();
    const clip = await video(owner, kind, "scheduled");
    assert.equal(await updateSocialDraft(app.admin, other.id, clip.id, { decision: "rejected" }), null);
    assert.equal(await clip.status(), "scheduled");
    assert.ok(await updateSocialDraft(app.admin, owner.id, clip.id, { decision: "rejected" }));
    assert.equal(await clip.status(), "cancelled");
  });
}

async function linkedin(owner) {
  const business = (await s.q("select id from businesses where owner_user_id=$1", [owner.id]))[0].id;
  const connection = (await s.q(`insert into linkedin_connections(owner_user_id,business_id,member_sub,display_name,scopes,status,token_expires_at)
    values($1,$2,$3,'Synthetic',array['w_member_social'],'connected',now()+interval '30 days') returning id`, [owner.id, business, `m${owner.id.replaceAll("-", "")}`]))[0].id;
  const id = (await s.q(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at)
    values($1,$2,'linkedin_text','LinkedIn','linkedin','text','Update','Hello',$3) returning id`, [owner.id, owner.conversation, at]))[0].id;
  const approve = async (v) => s.q("select approve_linkedin_draft($1,$2,$3,$4,$5,$6) id", [owner.id, id, v ?? Number((await s.draft(id)).content_version), connection, `m${owner.id.replaceAll("-", "")}`, at]);
  const job = async () => (await s.q("select * from linkedin_publish_queue where draft_id=$1", [id]))[0];
  return { id, connection, approve, job };
}

test("LinkedIn: repeated approval makes one job, and an uncertain send is never sent again", async () => {
  const owner = await s.customer(); const post = await linkedin(owner);
  const version = Number((await s.draft(post.id)).content_version);
  await Promise.all([post.approve(version), post.approve(version), post.approve(version)]);
  assert.equal((await s.q("select count(*)::int n from linkedin_publish_queue where draft_id=$1", [post.id]))[0].n, 1);
  await s.q("update linkedin_publish_queue set scheduled_at=now()-interval '1 minute',next_attempt_at=now()-interval '1 minute' where draft_id=$1", [post.id]);
  const [claimed] = await s.q("select * from claim_linkedin_jobs(5)");
  assert.equal(claimed.draft_id, post.id);
  await s.q("update linkedin_publish_queue set status='submitting',claimed_at=now()-interval '10 minutes' where draft_id=$1", [post.id]);
  assert.deepEqual(await s.q("select * from claim_linkedin_jobs(5)"), [], "an interrupted submission is never reclaimed");
  assert.equal((await post.job()).status, "uncertain");
  await assert.rejects(async () => {
    await s.q("update mara_drafts set content='Changed' where id=$1", [post.id]);
    await post.approve();
  }, /linkedin_provider_owned/);
});

test("LinkedIn: a disconnected or expired account cannot be approved for, and nothing is lost", async () => {
  const owner = await s.customer(); const post = await linkedin(owner);
  await s.q("update linkedin_connections set token_expires_at=now()-interval '1 day' where id=$1", [post.connection]);
  await assert.rejects(() => post.approve(), /linkedin_reconnect/);
  assert.equal((await s.draft(post.id)).content, "Hello");
  await s.q("update linkedin_connections set token_expires_at=now()+interval '30 days' where id=$1", [post.connection]);
  await post.approve();
  assert.equal((await post.job()).status, "scheduled");
});
