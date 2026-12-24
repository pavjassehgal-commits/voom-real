/**
 * Impatient customers, media and credits: double confirms, retries, failed and
 * interrupted generations, invalid amounts, downgrades and bad files. Real
 * routes and real migrations; the paid provider is a counting stand-in.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const media = await import("../app/api/mara/media/[id]/route.ts");
const asset = await import("../app/api/posts/[id]/asset/route.ts");
const { MediaError } = await import("../lib/media/types.ts");
const s = await startStressApp();
const params = (id) => ({ params: Promise.resolve({ id }) });
const call = async (id, action, extra = {}) => {
  const response = await media.POST(new Request("https://voom.invalid", { method: "POST", body: JSON.stringify({ action, ...extra }) }), params(id));
  return { status: response.status, body: await response.json() };
};
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
let calls = 0;
const provider = (over = {}) => ({
  generateImage: async () => { calls++; await new Promise((r) => setTimeout(r, 15)); return { kind: "completed", bytes: PNG, mimeType: "image/png" }; },
  generateVideo: async () => { calls++; return { kind: "pending", providerJobId: "job-1" }; },
  pollVideo: async () => ({ kind: "pending" }), ...over,
});
async function generation(owner, type = "image") {
  calls = 0; app.user = { id: owner.id }; app.fail = null; app.provider = provider();
  return (await s.q(`insert into mara_media_generations(owner_user_id,conversation_id,media_type,prompt,aspect_ratio,status,duration_seconds,idempotency_key)
    values($1,$2,$3,'A cafe table','9:16',$4,$5,$6) returning id`,
  [owner.id, owner.conversation, type, type === "video" ? "pending_confirmation" : "queued", type === "video" ? 5 : null, `stress-${randomUUID()}`]))[0].id;
}
const ledger = async (id) => (await s.q("select status,credits from voom_credit_ledger where generation_id=$1", [id]))[0];
const row = async (id) => (await s.q("select * from mara_media_generations where id=$1", [id]))[0];
const reserve = async (owner, credits, { id = randomUUID(), type = "image", source = "user_request" } = {}) =>
  (await s.q("select reserve_media_credits($1,$2,$3,$4,$5) r", [owner, id, type, credits, source]))[0].r;

test("pressing Generate many times at once pays and generates once", async () => {
  const owner = await s.customer(); const id = await generation(owner);
  const results = await Promise.all(Array.from({ length: 5 }, () => call(id, "generate")));
  assert.equal(calls, 1, "one provider call");
  assert.equal(results.filter((r) => r.status === 200 && r.body.media?.status === "completed").length, 1);
  assert.equal((await ledger(id)).status, "settled", "the finished picture is paid for, not refunded by a losing request");
});

test("a finished generation cannot be re-run or reset under its first charge", async () => {
  const owner = await s.customer(); const id = await generation(owner);
  assert.equal((await call(id, "generate")).status, 200);
  const before = await row(id);
  for (const [action, extra] of [["regenerate", {}], ["edit", { prompt: "Something else" }]]) {
    const result = await call(id, action, extra);
    assert.equal(result.status, 409, action);
  }
  assert.equal(calls, 1, "no unpaid provider call");
  const after = await row(id);
  assert.equal(after.storage_path, before.storage_path, "the paid picture is still there");
  assert.equal(after.status, "completed");
});

test("a failed, malformed or timed-out picture is refunded", async () => {
  for (const generateImage of [
    async () => { throw new MediaError("rejected"); }, async () => { throw new MediaError("unavailable"); },
    async () => { throw new TypeError("socket hang up"); }, async () => ({ kind: "completed", bytes: new Uint8Array(), mimeType: "image/png" }),
  ]) {
    const owner = await s.customer(); const id = await generation(owner);
    app.provider = provider({ generateImage });
    const result = await call(id, "generate");
    assert.ok(result.status >= 429); assert.equal(typeof result.body.error, "string");
    assert.doesNotMatch(result.body.error, /socket|TypeError/);
    assert.equal((await row(id)).status, "failed");
    assert.equal((await ledger(id)).status, "refunded");
  }
});

test("a video survives a dropped status check, settles when ready, and is refunded when it truly fails", async () => {
  const owner = await s.customer({ plan: "max" });
  const get = async (id) => (await media.GET(new Request("https://voom.invalid"), params(id))).json();
  const good = await generation(owner, "video");
  assert.equal((await call(good, "confirm")).status, 202);
  app.provider = provider({ pollVideo: async () => { throw new MediaError("unavailable"); } });
  assert.equal((await get(good)).media.status, "processing", "a network blip is not a failure");
  assert.equal((await ledger(good)).status, "reserved");
  app.provider = provider({ pollVideo: async () => ({ kind: "completed", bytes: PNG, mimeType: "video/mp4" }) });
  assert.equal((await get(good)).media.status, "completed");
  assert.equal((await ledger(good)).status, "settled");

  const bad = await generation(owner, "video");
  await call(bad, "confirm");
  app.provider = provider({ pollVideo: async () => { throw new MediaError("rejected"); } });
  assert.equal((await get(bad)).media.status, "failed");
  assert.equal((await ledger(bad)).status, "refunded");
});

test("another account cannot see or run a generation", async () => {
  const owner = await s.customer(); const id = await generation(owner);
  app.user = { id: (await s.customer()).id };
  assert.equal((await call(id, "generate")).status, 404);
  app.user = null;
  assert.equal((await call(id, "generate")).status, 401);
  assert.equal(calls, 0);
});

test("credits refuse invalid amounts, sources, types and replays from another account", async () => {
  const owner = await s.customer(); const other = await s.customer();
  for (const credits of [0, -5, -2147483648, null]) assert.equal((await reserve(owner.id, credits)).ok, false, String(credits));
  assert.equal((await reserve(owner.id, 2147483647)).reason, "insufficient_credits");
  assert.equal((await reserve(owner.id, 5, { type: "audio" })).ok, false);
  assert.equal((await reserve(owner.id, 5, { source: "gift" })).ok, false);
  const id = randomUUID();
  assert.equal((await reserve(owner.id, 5, { id })).ok, true);
  assert.equal((await reserve(other.id, 5, { id })).ok, false);
  assert.equal((await reserve(owner.id, 10, { id })).ok, false, "the same attempt cannot change price");
  const refund = (await s.q("select refund_media_credits($1,$2) r", [other.id, id]))[0].r;
  assert.notEqual(refund.refunded, true);
  assert.equal((await ledger(id)).status, "reserved");
});

test("a downgrade stops new paid work and keeps a running reservation intact", async () => {
  const owner = await s.customer({ plan: "max" });
  const id = randomUUID();
  assert.equal((await reserve(owner.id, 5, { id })).ok, true);
  await s.q("update businesses set plan='free' where owner_user_id=$1", [owner.id]);
  assert.equal((await reserve(owner.id, 40, { type: "video" })).ok, false);
  await s.q("select settle_media_credits($1,$2)", [owner.id, id]);
  assert.equal((await ledger(id)).status, "settled");
  assert.equal((await reserve(owner.id, 5, { source: "autopilot" })).ok, false);
});

async function upload(id, bytes, name, type) {
  const form = new FormData(); form.set("file", new File([bytes], name, { type })); form.set("origin", "own_asset");
  const response = await asset.POST(new Request("https://voom.invalid", { method: "POST", body: form }), params(id));
  return { status: response.status, body: await response.json() };
}

test("empty, corrupted, disguised, unsupported and oversized files change nothing", async () => {
  const owner = await s.customer(); app.user = { id: owner.id }; app.fail = null;
  const id = await s.post(owner);
  const before = (await s.q("select storage_path from post_draft_assets where draft_id=$1", [id]))[0].storage_path;
  const text = new TextEncoder().encode("<script>alert(1)</script>".repeat(20));
  for (const [bytes, name, type, status] of [
    [new Uint8Array(), "empty.png", "image/png", 400], [text, "photo.png", "image/png", 400], [text, "x.svg", "image/svg+xml", 400],
    [new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]), "a.gif", "image/gif", 400],
    [new Uint8Array(20 * 1024 * 1024 + 1), "big.png", "image/png", 413],
  ]) {
    const result = await upload(id, bytes, name, type);
    assert.equal(result.status, status, name); assert.equal(typeof result.body.error, "string");
  }
  assert.equal((await s.q("select storage_path from post_draft_assets where draft_id=$1", [id]))[0].storage_path, before);
  assert.equal((await s.draft(id)).status, "draft");
});

test("an unusual file name is stored safely, and uploading twice keeps one picture", async () => {
  const owner = await s.customer(); app.user = { id: owner.id };
  const id = await s.post(owner, { media: false });
  const name = `../../${"é".repeat(300)}\u202e<b>.png`;
  const results = await Promise.all([upload(id, PNG, name, "image/png"), upload(id, PNG, name, "image/png")]);
  assert.ok(results.every((r) => r.status === 200), JSON.stringify(results.map((r) => r.body.error)));
  const rows = await s.q("select storage_path,display_name from post_draft_assets where draft_id=$1", [id]);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].storage_path.startsWith(`${owner.id}/post-assets/`) && !rows[0].storage_path.includes(".."));
  assert.ok(app.files.has(rows[0].storage_path));
});
