/**
 * What an impatient customer does to a post around the moment it publishes,
 * through the real actions and routes over the real migrations. No provider is
 * contacted: every "Instagram" answer is a stand-in.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const actions = await import("../lib/voom/workflow/actions-server.ts");
const postRoute = await import("../app/api/posts/[id]/route.ts");
const assetRoute = await import("../app/api/posts/[id]/asset/route.ts");
const generateRoute = await import("../app/api/posts/[id]/generate/route.ts");
const { runPublishFlow } = await import("../lib/instagram/publish-flow.ts");
const { buildPorts, runInstagramPublishing } = await import("../lib/instagram/publish-worker.ts");
const s = await startStressApp();
const owner = await s.customer();

const version = async (id) => Number((await s.draft(id)).content_version);
const params = (id) => ({ params: Promise.resolve({ id }) });
const patch = async (id, body) => {
  const response = await postRoute.PATCH(new Request("https://voom.invalid", { method: "PATCH", body: JSON.stringify(body) }), params(id));
  return { status: response.status, body: await response.json() };
};
const STATES = {
  published: "status='published',instagram_media_id='17900000000000001',container_id='C1',published_at=now()",
  publishing: "status='publishing',claimed_at=now(),attempts=1",
  // Sent, but the answer was lost.
  unconfirmed: "status='scheduled',failure_code='publish_failed',container_id='C1',attempts=1",
};
async function approved(state, options) {
  app.user = { id: owner.id }; app.fail = null;
  const id = await s.post(owner, options);
  assert.equal((await actions.approvePlanItem(id, await version(id))).ok, true);
  if (state) await s.q(`update instagram_publish_queue set ${STATES[state]} where draft_id=$1`, [id]);
  return id;
}
async function untouched(id, status) {
  assert.equal((await s.draft(id)).status, "approved", "the approval record stays");
  assert.equal((await s.queue(id)).status, status);
  assert.equal((await s.calendar(id)).length, 1, "the calendar record stays");
}

for (const [state, says] of [["published", /already on Instagram/], ["publishing", /publishing this post right now/]]) {
  test(`a ${state} post cannot be cancelled, edited or stripped of its media`, async () => {
    const id = await approved(state);
    const plan = await actions.cancelPlanItemSchedule(id);
    assert.equal(plan.ok, false); assert.match(plan.error, says);
    for (const body of [{ action: "cancel" }, { action: "reject" }, { action: "save", caption: "Changed" }]) {
      const result = await patch(id, body);
      assert.equal(result.status, 409, JSON.stringify(body)); assert.match(result.body.error, says);
    }
    const removed = await assetRoute.DELETE(new Request("https://voom.invalid", { method: "DELETE" }), params(id));
    assert.equal(removed.status, 409);
    const generated = await generateRoute.POST(new Request("https://voom.invalid", { method: "POST", body: "{}" }), params(id));
    assert.equal(generated.status, 409, "refused before any credit is reserved");
    assert.equal((await s.q("select count(*)::int n from voom_credit_ledger where owner_user_id=$1 and status in ('reserved','settled','refunded')", [owner.id]))[0].n, 0);
    await untouched(id, state);
  });
}

test("cancelling an unconfirmed send stops it, says so, and it can never be sent twice", async () => {
  for (const cancel of [(id) => actions.cancelPlanItemSchedule(id), async (id) => {
    const result = await patch(id, { action: "cancel" });
    return { ok: result.status === 200, message: result.body.message };
  }]) {
    const id = await approved("unconfirmed");
    const result = await cancel(id);
    assert.equal(result.ok, true); assert.match(result.message, /Instagram may already have it/);
    const queue = await s.queue(id);
    assert.equal(queue.status, "cancelled"); assert.equal(queue.container_id, "C1", "the submission id survives");
    await s.q("update mara_drafts set content='New words' where id=$1", [id]);
    const again = await actions.approvePlanItem(id, await version(id));
    assert.equal(again.ok, false); assert.match(again.error, /won't send it again/);
    assert.equal((await s.queue(id)).status, "cancelled", "no second publishing job");
  }
});

test("an unconfirmed post cannot be edited, stripped or deleted while Voom is checking it", async () => {
  const id = await approved("unconfirmed");
  assert.equal((await patch(id, { action: "save", caption: "Changed" })).status, 409);
  assert.equal((await assetRoute.DELETE(new Request("https://voom.invalid", { method: "DELETE" }), params(id))).status, 409);
  assert.equal((await postRoute.DELETE(new Request("https://voom.invalid", { method: "DELETE" }), params(id))).status, 409);
  await untouched(id, "scheduled");
});

test("a picture Instagram rejected can be replaced and approved again", async () => {
  const id = await approved(null);
  await s.q("update instagram_publish_queue set status='failed',failure_code='container_error',container_id='BAD' where draft_id=$1", [id]);
  await s.q("update post_draft_assets set storage_path=replace(storage_path,'aaaaaaaaaaaaaaaa','bbbbbbbbbbbbbbbb') where draft_id=$1", [id]);
  const result = await actions.approvePlanItem(id, await version(id));
  assert.equal(result.ok, true, result.error);
  const queue = await s.queue(id);
  assert.equal(queue.status, "scheduled"); assert.equal(queue.container_id, null);
});

test("a cancel that cannot be confirmed is never reported as cancelled", async () => {
  const id = await approved(null);
  app.fail = (kind, name) => name === "cancel_instagram_publish_queue_item";
  const result = await actions.cancelPlanItemSchedule(id);
  app.fail = null;
  assert.equal(result.ok, false);
  await untouched(id, "scheduled");
});

test("reschedule and Post now never claim a post is queued when it is not, and a retry heals it", async () => {
  const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  for (const act of [
    async (id) => actions.reschedulePlanItem(id, day, "10:00", await version(id)),
    async (id) => actions.postPlanItemNow(id, await version(id)),
  ]) {
    const id = await approved(null);
    app.fail = (kind, name) => name === "enqueue_reviewed_instagram_post";
    const failed = await act(id);
    assert.equal(failed.ok, false, failed.message); assert.match(failed.error, /not queued/);
    app.fail = null;
    const retried = await act(id);
    assert.equal(retried.ok, true, retried.error);
    assert.equal((await s.queue(id)).status, "scheduled");
  }
});

test("one brief queueing blip is healed without the customer noticing", async () => {
  const id = await approved(null);
  let blips = 1;
  app.fail = (kind, name) => name === "enqueue_reviewed_instagram_post" && blips-- > 0;
  const result = await actions.postPlanItemNow(id, await version(id));
  app.fail = null;
  assert.equal(result.ok, true, result.error);
  assert.equal((await s.queue(id)).status, "scheduled");
});

test("a file type Instagram refuses is stopped at approval, not silently never published", async () => {
  app.user = { id: owner.id };
  const id = await s.post(owner);
  await s.q("update post_draft_assets set mime_type='image/webp' where draft_id=$1", [id]);
  const plan = await actions.approvePlanItem(id, await version(id));
  assert.equal(plan.ok, false); assert.match(plan.error, /JPEG or PNG/);
  const editor = await patch(id, { action: "approve", contentVersion: await version(id) });
  assert.equal(editor.status, 409); assert.match(editor.body.error, /JPEG or PNG/);
  assert.equal((await s.draft(id)).status, "draft");
});

test("approving in two tabs at once makes one publishing job", async () => {
  app.user = { id: owner.id };
  const id = await s.post(owner);
  const v = await version(id);
  const results = await Promise.all([actions.approvePlanItem(id, v), actions.approvePlanItem(id, v), patch(id, { action: "approve", contentVersion: v })]);
  assert.ok(results[0].ok && results[1].ok && results[2].status === 200);
  assert.equal((await s.q("select count(*)::int n from instagram_publish_queue where draft_id=$1", [id]))[0].n, 1);
});

test("an edit after approval withdraws it, and the old version cannot be approved", async () => {
  const id = await approved(null);
  const before = await version(id);
  const saved = await patch(id, { action: "save", caption: "Edited after approval", contentVersion: before });
  assert.equal(saved.status, 200); assert.equal(saved.body.post.status, "draft");
  assert.equal((await s.queue(id)).status, "cancelled");
  assert.equal((await actions.approvePlanItem(id, before)).ok, false);
  assert.equal((await actions.approvePlanItem(id, await version(id))).ok, true);
});

test("another account and a signed-out visitor get nothing", async () => {
  const id = await approved(null);
  app.user = { id: (await s.customer()).id };
  const v = await version(id);
  for (const result of [await actions.approvePlanItem(id, v), await actions.cancelPlanItemSchedule(id), await actions.postPlanItemNow(id, v)]) assert.equal(result.ok, false);
  assert.equal((await patch(id, { action: "cancel" })).status, 404);
  assert.equal((await postRoute.GET(new Request("https://voom.invalid"), params(id))).status, 404);
  app.user = null;
  assert.equal((await patch(id, { action: "cancel" })).status, 401);
  assert.equal((await actions.cancelPlanItemSchedule(id)).ok, false);
  await untouched(id, "scheduled");
});

// ── The publishing worker when the database blinks after Instagram said yes ──

const config = { appId: "synthetic", appSecret: "synthetic", redirectUri: "https://example.invalid/i", encryptionKey: "k".repeat(40), graphVersion: "v23.0" };
function instagram(log) {
  return {
    createImageContainer: async () => { log.push("create"); return "C-live"; },
    getContainerStatus: async () => ({ statusCode: log.includes("publish") ? "PUBLISHED" : "FINISHED" }),
    publishContainer: async () => { log.push("publish"); return "17900000000000777"; },
    findRecentMediaId: async () => { log.push("recover"); return "17900000000000777"; },
  };
}

test("a live post whose confirmation could not be saved is confirmed later, never re-sent or called failed", async () => {
  const id = await approved(null, { at: new Date(Date.now() + 3_600_000) });
  await s.q("update mara_drafts set status='approved' where id=$1", [id]);
  const row = await s.queue(id);
  const log = [];
  const ports = (now) => ({ ...buildPorts(app.admin, instagram(log), config, async () => {}, { now }), loadCredentials: async () => ({ igUserId: "1", accessToken: "synthetic" }) });
  const at = Date.now() + 3_600_000 + 60_000;
  const item = { id: row.id, ownerUserId: owner.id, draftId: id, mediaKind: "image", caption: row.caption, attempts: 1, containerId: null, instagramMediaId: null };
  await s.q("update instagram_publish_queue set status='publishing',claimed_at=now(),attempts=1 where id=$1", [row.id]);
  const down = { ...ports(() => at), markPublished: async () => { throw new Error("connection reset"); } };
  assert.deepEqual(await runPublishFlow({ ...item }, down, at), { outcome: "retrying", code: "publish_failed" });
  const parked = await s.queue(id);
  assert.equal(parked.status, "scheduled"); assert.equal(parked.container_id, "C-live");
  await s.q("update instagram_publish_queue set status='publishing',claimed_at=now(),attempts=2 where id=$1", [row.id]);
  const outcome = await runPublishFlow({ ...item, attempts: 2, containerId: "C-live" }, ports(() => at), at);
  assert.equal(outcome.outcome, "published");
  assert.equal((await s.queue(id)).status, "published");
  assert.deepEqual(log.filter((entry) => entry !== "recover"), ["create", "publish"], "one container, one publish");
});

test("a single dropped confirmation is saved on the next try", async () => {
  let tries = 0, waits = 0;
  const outcome = await runPublishFlow({ id: "q", ownerUserId: "o", draftId: "d", mediaKind: "image", caption: "c", attempts: 1, containerId: "C", instagramMediaId: null }, {
    loadDraft: async () => ({ status: "approved", content: "c" }),
    loadConnection: async () => ({ status: "connected", scopes: ["instagram_business_basic", "instagram_business_content_publish"], tokenExpiresAt: null }),
    loadCredentials: async () => ({ igUserId: "1", accessToken: "synthetic" }),
    loadAsset: async () => ({ storagePath: "p", mimeType: "image/png", status: "uploaded" }),
    signMediaUrl: async () => "https://signed.invalid", containerStatus: async () => "FINISHED", publishContainer: async () => "M",
    markPublished: async () => { if (++tries < 2) throw new Error("blip"); }, markFailed: async () => assert.fail("a live post is never failed"),
    findPublishedMediaId: async () => null, sleep: async () => { waits++; },
  });
  assert.equal(outcome.outcome, "published"); assert.equal(tries, 2); assert.equal(waits, 1);
});

test("nothing is claimed while Instagram is not configured", async () => {
  assert.equal((await runInstagramPublishing({ db: app.admin, config: null })).claimed, 0);
});
