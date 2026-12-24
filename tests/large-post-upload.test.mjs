/**
 * A phone Reel is usually bigger than the 4.5 MB the host lets a request carry.
 * Real browser helper, real routes, real migrations; storage is in memory and
 * the host's limit is enforced by the stand-in network below.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";

const asset = await import("../app/api/posts/[id]/asset/route.ts");
const direct = await import("../app/api/posts/[id]/asset/upload/route.ts");
const { uploadPostAsset } = await import("../lib/post/upload-client.ts");
const s = await startStressApp();
const MB = 1024 * 1024, HOST_LIMIT = 4.5 * MB;
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
const photo = (size) => { const bytes = new Uint8Array(size); bytes.set(PNG); return bytes; };
let sent = [];
const network = async (url, init) => {
  sent.push(String(url));
  if (String(url).startsWith("https://upload.invalid/")) {
    if (app.dropUpload) return new Response("", { status: 500 });
    app.files.set(String(url).slice("https://upload.invalid/".length), new Uint8Array(await init.body.arrayBuffer()));
    return new Response("{}");
  }
  const request = new Request(new URL(url, "https://voom.invalid"), init);
  if ((await request.clone().arrayBuffer()).byteLength > HOST_LIMIT) return new Response("Request Entity Too Large", { status: 413 });
  const [, id, upload] = /\/api\/posts\/([^/]+)\/asset(\/upload)?$/.exec(String(url));
  return (upload ? direct : asset).POST(request, { params: Promise.resolve({ id }) });
};
const send = async (id, bytes, name = "photo.png") => {
  sent = [];
  const response = await uploadPostAsset(id, new File([bytes], name), "own_asset", network);
  return { status: response.status, body: await response.json() };
};
const temporary = () => [...app.files.keys()].filter((path) => path.includes("/post-uploads/"));
const stored = async (id) => (await s.q("select storage_path,byte_size from post_draft_assets where draft_id=$1", [id]))[0];

test("a file over the host's request limit is stored, checked and leaves no temporary copy", async () => {
  const owner = await s.customer(); app.user = { id: owner.id }; const id = await s.post(owner, { media: false });
  const result = await send(id, photo(9 * MB));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(Number((await stored(id)).byte_size), 9 * MB);
  assert.ok((await stored(id)).storage_path.startsWith(`${owner.id}/post-assets/`));
  assert.deepEqual(temporary(), []);
});

test("a small file still travels in one request", async () => {
  const owner = await s.customer(); app.user = { id: owner.id }; const id = await s.post(owner, { media: false });
  assert.equal((await send(id, PNG)).status, 200);
  assert.deepEqual(sent, [`/api/posts/${id}/asset`]);
});

test("a large file that isn't what its name says is refused, and nothing is kept", async () => {
  const owner = await s.customer(); app.user = { id: owner.id }; const id = await s.post(owner, { media: false });
  const result = await send(id, new Uint8Array(6 * MB).fill(60));
  assert.equal(result.status, 400); assert.equal(typeof result.body.error, "string");
  assert.equal(await stored(id), undefined); assert.deepEqual(temporary(), []);
});

test("over 20 MB and unsupported names are refused before anything is sent", async () => {
  const owner = await s.customer(); app.user = { id: owner.id }; const id = await s.post(owner, { media: false });
  assert.equal((await send(id, photo(20 * MB + 1))).status, 413); assert.deepEqual(sent, []);
  assert.equal((await send(id, photo(6 * MB), "clip.avi")).status, 400); assert.deepEqual(sent, []);
});

test("an interrupted upload says so and changes nothing", async () => {
  const owner = await s.customer(); app.user = { id: owner.id }; const id = await s.post(owner);
  const before = await stored(id); app.dropUpload = true;
  try { const result = await send(id, photo(6 * MB)); assert.equal(result.status, 502); assert.match(result.body.error, /Nothing changed/); } finally { app.dropUpload = false; }
  assert.deepEqual(await stored(id), before);
});

test("nobody can start on, or finish with, another customer's post or upload", async () => {
  const [owner, other] = [await s.customer(), await s.customer()];
  const [mine, theirs] = [await s.post(owner, { media: false }), await s.post(other, { media: false })];
  const call = async (id, body) => (await direct.POST(new Request("https://voom.invalid", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })).status;
  const uploadId = randomUUID(); app.files.set(`${owner.id}/post-uploads/${uploadId}`, photo(6 * MB));
  app.user = { id: other.id };
  assert.equal(await call(mine, { action: "start", size: 6 * MB }), 404);
  assert.equal(await call(theirs, { action: "complete", uploadId, name: "photo.png", origin: "own_asset" }), 409);
  assert.ok(app.files.has(`${owner.id}/post-uploads/${uploadId}`), "the owner's upload is untouched");
  app.user = null;
  assert.equal(await call(mine, { action: "start", size: 6 * MB }), 401);
  app.files.delete(`${owner.id}/post-uploads/${uploadId}`);
});

test("an abandoned upload is swept by the owner's next one; a recent one is not", async () => {
  const owner = await s.customer(); app.user = { id: owner.id }; const id = await s.post(owner, { media: false });
  const [old, recent] = [`${owner.id}/post-uploads/${randomUUID()}`, `${owner.id}/post-uploads/${randomUUID()}`];
  app.files.set(old, PNG); app.files.set(recent, PNG); app.fileTimes = { [old]: new Date(Date.now() - 3 * 3600_000).toISOString() };
  assert.equal((await send(id, photo(6 * MB))).status, 200);
  assert.equal(app.files.has(old), false); assert.equal(app.files.has(recent), true);
  app.files.delete(recent);
});
