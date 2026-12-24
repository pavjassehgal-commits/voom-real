/** The bell's recent activity: real queries on the real schema, one line per post, own account only. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const { loadUpdates, loadCampaignReviews } = await import("../lib/voom/updates.ts");
const s = await startStressApp();
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const load = (owner) => loadUpdates(app.admin, owner.id);
async function media(owner, draft, status, { type = "image", hours = 1 } = {}) {
  await s.q(`insert into mara_media_generations(owner_user_id,conversation_id,draft_id,media_type,prompt,aspect_ratio,status,duration_seconds,idempotency_key,completed_at,storage_path,created_at,updated_at)
    values($1,$2,$3,$4,'SECRET prompt','9:16',$5,$6,$7,$8,$9,$10,$10)`, [owner.id, owner.conversation, draft, type, status, type === "video" ? 5 : null, `n-${randomUUID()}`,
    status === "completed" ? ago(hours) : null, status === "completed" ? `${owner.id}/x.png` : null, ago(hours)]);
}
/** History rows are written as they ended up; the publishing guards have their own tests. */
async function instagram(owner, draft, status, hours = 1) {
  await s.q("set session_replication_role=replica");
  try { await s.q(`insert into instagram_publish_queue(owner_user_id,draft_id,media_kind,caption,scheduled_at,status,idempotency_key,instagram_media_id,published_at,updated_at)
  values($1,$2,'image','SECRET caption',$3,$4,$5,$6,$7,$3)`, [owner.id, draft, ago(hours), status, `q-${randomUUID()}`, status === "published" ? `m${randomUUID()}` : null, status === "published" ? ago(hours) : null]); } finally { await s.q("set session_replication_role=origin"); }
}

test("a finished picture, a failed video and a published post are each reported once, linked to the post", async () => {
  const owner = await s.customer();
  const [done, failed, live] = [await s.post(owner), await s.post(owner), await s.post(owner)];
  await media(owner, done, "completed"); await media(owner, failed, "failed", { type: "video" });
  await media(owner, live, "completed", { hours: 5 }); await instagram(owner, live, "published", 1);
  const updates = await load(owner);
  const of = (id) => updates.filter((update) => update.draftId === id);
  assert.match(of(done)[0].detail, /finished the picture/); assert.equal(of(done)[0].tone, "good");
  assert.match(of(failed)[0].detail, /couldn't finish the video/); assert.equal(of(failed)[0].tone, "problem");
  assert.equal(of(live).length, 1, "one line per post"); assert.equal(of(live)[0].detail, "Published on Instagram.");
  assert.equal(of(live)[0].href, `/app/content/${live}`);
  assert.doesNotMatch(JSON.stringify(updates), /SECRET/, "no prompt or caption is read");
});

test("a retry that worked replaces the failure, and work in progress is not a failure", async () => {
  const owner = await s.customer(); const [fixed, busy] = [await s.post(owner), await s.post(owner)];
  await media(owner, fixed, "failed", { hours: 4 }); await media(owner, fixed, "completed", { hours: 1 });
  await instagram(owner, busy, "scheduled");
  const updates = await load(owner);
  assert.equal(updates.length, 1); assert.equal(updates[0].tone, "good");
});

test("a post that stopped is a problem; old news is left out", async () => {
  const owner = await s.customer(); const [stopped, old] = [await s.post(owner), await s.post(owner)];
  await instagram(owner, stopped, "failed", 100); await media(owner, old, "completed", { hours: 100 });
  const updates = await load(owner);
  assert.deepEqual(updates.map((update) => [update.draftId, update.tone]), [[stopped, "problem"]]);
});

test("another account's activity never appears", async () => {
  const [owner, other] = [await s.customer(), await s.customer()];
  const theirs = await s.post(other); await media(other, theirs, "completed"); await instagram(other, theirs, "failed");
  assert.deepEqual(await load(owner), []);
});

test("an expired connection asks to reconnect; a healthy one says nothing", async () => {
  const owner = await s.customer();
  assert.deepEqual(await load(owner), []);
  await s.q("update instagram_connections set status='expired' where owner_user_id=$1", [owner.id]);
  const [update] = await load(owner);
  assert.equal(update.title, "Reconnect Instagram"); assert.equal(update.href, "/app/instagram");
});

test("a read that fails is an error, never an empty list", async () => {
  const chain = new Proxy({}, { get: (_, key) => key === "then" ? (resolve) => resolve({ data: null, error: { message: "down" } }) : () => chain });
  await assert.rejects(loadUpdates({ from: () => chain }, randomUUID()));
  await assert.rejects(loadCampaignReviews({ from: () => chain }, randomUUID(), async () => new Map()));
});

test("campaign reviews use the campaign's own count and skip finished ones", async () => {
  const owner = await s.customer(), other = await s.customer(); const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
  const add = async (who, name, end) => (await s.q("insert into voom_campaigns(owner_user_id,kind,is_automated,name,goal,start_at,end_at,channels) values($1,'multi',true,$2,'awareness',$3,$4,array['instagram']) returning id", [who.id, name, day(-9), day(end)]))[0].id;
  const live = await add(owner, "Live", 5); await add(owner, "Over", -1); await add(other, "Theirs", 5);
  assert.deepEqual(await loadCampaignReviews(app.admin, owner.id, async (ids) => new Map(ids.map((id) => [id, 3]))), [{ id: live, name: "Live", waiting: 3 }]);
  assert.deepEqual(await loadCampaignReviews(app.admin, owner.id, async (ids) => new Map(ids.map((id) => [id, 0]))), []);
});
