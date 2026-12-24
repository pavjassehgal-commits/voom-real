/** Deleting an account removes its stored files: real migrations, real worker, simulated Storage. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import test, { before, beforeEach } from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";
import { STORAGE_OBJECTS, objectStorage } from "./helpers/storage-objects.mjs";

const { eraseDeletedAccountStorage } = await import("../lib/account/storage-erasure.ts");
const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const FOLDERS = [["mara-media", "post-assets"], ["mara-media", "generated-base"], ["mara-media", "reel-assets"], ["mara-media", "mara-generated-videos"],
  ["mara-media", "native-video/x"], ["mara-media", "tiktok-uploads/b/d"], ["instagram-media", "a"], ["youtube-uploads", "youtube-uploads"], ["brand-kit", "logo"], ["voom-email-assets", ""]];
let s, hooks, db;
before(async () => {
  s = await startStressApp(); await s.db.exec(STORAGE_OBJECTS);
  db = { rpc: (...args) => hooks.rpc?.(...args) ?? app.admin.rpc(...args), storage: objectStorage(s.q, { beforeRemove: (...args) => hooks.beforeRemove?.(...args) }) };
});
beforeEach(async () => { hooks = {}; await s.q("delete from account_storage_erasures"); });
const put = (bucket, name) => s.q("insert into storage.objects(bucket_id,name) values($1,$2)", [bucket, name]);
const files = async (id) => (await s.q("select bucket_id,name from storage.objects where name like $1||'/%' order by 1,2", [id])).map((o) => `${o.bucket_id}:${o.name}`);
const job = async (id) => (await s.q("select * from account_storage_erasures where owner_user_id=$1", [id]))[0];
const due = (id) => s.q("update account_storage_erasures set next_attempt_at=now(),claimed_until=case when claim is null then null else now()-interval '1 second' end where owner_user_id=$1", [id]);
const age = (id, hours) => s.q("update account_storage_erasures set requested_at=requested_at-make_interval(hours=>$2),next_attempt_at=now() where owner_user_id=$1", [id, hours]);
const remove = (id) => s.q("delete from auth.users where id=$1", [id]);
async function account(copies = 1) {
  const owner = await s.customer();
  for (const [bucket, folder] of FOLDERS) for (let i = 0; i < copies; i++) await put(bucket, [owner.id, folder, `${randomUUID()}.bin`].filter(Boolean).join("/"));
  return owner;
}
const run = (options) => eraseDeletedAccountStorage(db, options);

test("every bucket is emptied for the deleted account and nobody else's file is touched", async () => {
  const gone = await account(30), other = await account();
  await put("mara-media", `shared/starter.png`); await put("mara-media", `x${gone.id}/not-theirs.png`);
  const kept = await files(other.id);
  assert.equal((await files(gone.id)).length, 300);
  assert.deepEqual(await run(), { accounts: 0, removed: 0, done: 0, waiting: 0, failed: 0 }, "no deletion, nothing to do");
  await remove(gone.id);
  assert.deepEqual(await run(), { accounts: 1, removed: 300, done: 0, waiting: 1, failed: 0 });
  assert.deepEqual(await files(gone.id), []); assert.deepEqual(await files(other.id), kept);
  assert.equal((await s.q("select count(*)::int n from storage.objects where name in ('shared/starter.png',$1)", [`x${gone.id}/not-theirs.png`]))[0].n, 2);
});

test("it is complete only after every upload link issued before the deletion has expired", async () => {
  const owner = await account(); await remove(owner.id); await run();
  assert.equal((await job(owner.id)).status, "settling");
  assert.equal((await run()).accounts, 0, "waits instead of polling");
  await put("mara-media", `${owner.id}/post-assets/late.png`);
  await age(owner.id, 27);
  assert.deepEqual(await run(), { accounts: 1, removed: 1, done: 1, waiting: 0, failed: 0 });
  const finished = await job(owner.id);
  assert.equal(finished.status, "done"); assert.ok(finished.completed_at); assert.equal(finished.objects_removed, FOLDERS.length + 1);
  await s.q("update account_storage_erasures set completed_at=now()-interval '31 days'"); await run();
  assert.equal(await job(owner.id), undefined, "the last identifier goes too");
});

test("a rolled-back deletion leaves no job, and a job can never touch an account that exists", async () => {
  const owner = await account(), before = await files(owner.id);
  await s.db.exec("begin"); await remove(owner.id); await s.db.exec("rollback");
  assert.equal(await job(owner.id), undefined);
  await s.q("insert into account_storage_erasures(owner_user_id) values($1)", [owner.id]);
  assert.equal((await run()).accounts, 0);
  const claim = randomUUID();
  await s.q("update account_storage_erasures set claim=$2,claimed_until=now()+interval '5 minutes' where owner_user_id=$1", [owner.id, claim]);
  await assert.rejects(s.q("select * from account_storage_erasure_objects($1,$2)", [owner.id, claim]), /account_storage_claim_lost/);
  assert.deepEqual(await files(owner.id), before);
});

test("interrupted cleanup resumes: outage, lost reply, crash and lost receipt", async () => {
  const owner = await account(25); await remove(owner.id);
  hooks.beforeRemove = () => "refuse";
  assert.equal((await run()).failed, 1);
  let state = await job(owner.id); assert.equal(state.last_error_code, "storage_refused"); assert.ok(new Date(state.next_attempt_at) > new Date());
  assert.equal((await files(owner.id)).length, 250);

  await due(owner.id); let calls = 0; hooks.beforeRemove = () => (++calls === 1 ? "lose-reply" : undefined);
  assert.equal((await run()).failed, 1); assert.ok((await files(owner.id)).length < 250);

  await due(owner.id); hooks = { rpc: (name) => (name === "finish_account_storage_erasure" ? Promise.reject(new TypeError("fetch failed")) : undefined), beforeRemove: () => undefined };
  assert.equal((await run({ budgetMs: 200_000 })).failed, 1);
  assert.ok((await job(owner.id)).claim, "still leased, so no one else starts");
  hooks = {}; assert.equal((await run()).accounts, 0);
  await due(owner.id); assert.equal((await run()).waiting, 1); assert.deepEqual(await files(owner.id), []);
});

test("a time limit stops cleanly and the rest is done next time", async () => {
  const owner = await account(25); await remove(owner.id);
  let clock = 0; hooks.beforeRemove = () => { clock += 60; };
  const first = await run({ budgetMs: 50, now: () => clock });
  assert.equal(first.failed, 0); assert.ok(first.removed > 0 && first.removed < 250);
  assert.equal((await job(owner.id)).status, "pending");
  await run(); assert.deepEqual(await files(owner.id), []);
});

test("Storage saying yes while removing nothing is a failure, not a completion or an endless loop", async () => {
  const owner = await account(); await remove(owner.id); await age(owner.id, 48); let calls = 0;
  hooks.beforeRemove = () => { calls++; return "ignore"; };
  assert.equal((await run()).failed, 1); assert.ok(calls <= 5);
  const state = await job(owner.id); assert.equal(state.last_error_code, "not_removed"); assert.notEqual(state.status, "done");
});

test("a file another live customer still uses is kept and reported", async () => {
  const gone = await account(), user = await s.customer(), draft = await s.post(user, { media: false });
  const shared = `${gone.id}/post-assets/${"b".repeat(16)}-${draft}.png`; await put("mara-media", shared);
  await s.q(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'p.png','image/png',1000,'uploaded_asset','uploaded')`, [user.id, draft, shared]);
  await remove(gone.id); await age(gone.id, 48); await run();
  assert.deepEqual(await files(gone.id), [`mara-media:${shared}`]);
  const state = await job(gone.id); assert.equal(state.status, "pending"); assert.equal(state.last_error_code, "shared_objects_kept");
  await remove(user.id); await due(gone.id); assert.equal((await run()).done >= 1, true); assert.deepEqual(await files(gone.id), []);
});

test("a path outside the owner's folder stops the worker before anything is removed", async () => {
  const owner = randomUUID(), removed = [], finished = [];
  for (const name of [`${randomUUID()}/a.png`, `${owner}/../other/a.png`, "a.png"]) {
    const fake = { rpc: async (fn, args) => fn.startsWith("claim") ? { data: [{ owner_user_id: owner, claim: "c" }] } : fn.endsWith("objects") ? { data: [{ bucket_id: "mara-media", name }] } : (finished.push(args.p_error), { data: "pending" }),
      storage: { from: () => ({ remove: async (names) => { removed.push(...names); return { data: names }; } }) } };
    assert.equal((await eraseDeletedAccountStorage(fake)).failed, 1);
  }
  assert.deepEqual(removed, []); assert.deepEqual(finished, Array(3).fill("path_outside_owner"));
});

test("an account that has published to TikTok can be deleted, while its history stays protected otherwise", async () => {
  const owner = await account(), draft = await s.post(owner), draft2 = await s.post(owner);
  const business = (await s.q("select id from businesses where owner_user_id=$1", [owner.id]))[0].id;
  await s.db.exec("set session_replication_role=replica");
  await s.q(`insert into tiktok_publish_queue(owner_user_id,draft_id,title,scheduled_at,idempotency_key,status,tiktok_publish_id,provider_status,published_at)
    values($1,$2,'t',now(),$3,'published',$4,'PUBLISH_COMPLETE',now())`, [owner.id, draft, `key-${draft}`, `pub-${draft.slice(0, 8)}`]);
  await s.q(`insert into postonce_tiktok_send_authorizations(owner_user_id,business_id,postonce_account_id,draft_id,approved_content_version,consent_fingerprint,expires_at,granted_by,revoked_at,revoked_reason)
    values($1,$2,'acc',$3,1,$4,now()+interval '1 hour','test',now(),'test')`, [owner.id, business, draft2, "a".repeat(64)]);
  const [{ id: sent }] = await s.q(`insert into postonce_tiktok_publish_queue(owner_user_id,postonce_account_id,draft_id,approved_content_version,idempotency_key,title,scheduled_at,status,first_sent_at,postonce_post_id,postonce_raw_status,platform_post_ref,published_at)
    values($1,'acc',$2,1,$3,'t',now(),'provider_processing',now(),'po_1','processing',null,null) returning id`, [owner.id, draft2, `voom-post-${"k".repeat(32)}`]);
  await s.db.exec("set session_replication_role=origin");
  await assert.rejects(s.q("delete from tiktok_publish_queue where owner_user_id=$1", [owner.id]), /tiktok_publish_already_published/);
  await assert.rejects(s.q("delete from mara_drafts where id=$1", [draft]), /tiktok_publish_already_published/);
  await assert.rejects(s.q("delete from postonce_tiktok_send_authorizations where owner_user_id=$1", [owner.id]), /postonce_send_authorization_immutable/);
  await assert.rejects(s.q("delete from businesses where id=$1", [business]), /postonce_send_authorization_immutable/);
  await assert.rejects(remove(owner.id), /send_in_flight|media_in_use/, "a post on its way out must finish first");
  assert.equal(await job(owner.id), undefined, "and the refused deletion leaves nothing half done"); assert.equal((await files(owner.id)).length, FOLDERS.length);
  await s.db.exec("set session_replication_role=replica");
  await s.q("update postonce_tiktok_publish_queue set status='published',platform_post_ref='ref',platform_ref_recorded_at=now(),published_at=now() where id=$1", [sent]);
  await s.db.exec("set session_replication_role=origin");
  await assert.rejects(s.q("delete from postonce_tiktok_publish_queue where id=$1", [sent]), /postonce_tiktok_already_published/);
  await remove(owner.id);
  for (const table of ["postonce_tiktok_publish_queue", "tiktok_publish_queue", "postonce_tiktok_send_authorizations", "mara_drafts", "businesses"]) assert.equal((await s.q(`select count(*)::int n from ${table} where owner_user_id=$1`, [owner.id]))[0].n, 0, table);
  await run(); assert.deepEqual(await files(owner.id), []);
});

test("the auth server's own restricted role can delete an account, published posts included", async () => {
  const owner = await account(), draft = await s.post(owner);
  await s.db.exec("set session_replication_role=replica");
  await s.q(`insert into tiktok_publish_queue(owner_user_id,draft_id,title,scheduled_at,idempotency_key,status,tiktok_publish_id,provider_status,published_at)
    values($1,$2,'t',now(),$3,'published',$4,'PUBLISH_COMPLETE',now())`, [owner.id, draft, `key-${draft}`, `pub-${draft.slice(0, 8)}`]);
  await s.db.exec("set session_replication_role=origin");
  await s.db.exec("create role auth_server_like nologin; grant usage on schema auth to auth_server_like; grant select,delete on auth.users to auth_server_like; set role auth_server_like");
  try { await remove(owner.id); } finally { await s.db.exec("reset role"); }
  assert.equal((await job(owner.id)).status, "pending"); await run(); assert.deepEqual(await files(owner.id), []);
});

test("customers cannot read, start or finish a cleanup", async () => {
  const id = randomUUID();
  for (const role of ["anon", "authenticated"]) for (const sql of ["select * from account_storage_erasures", "select * from claim_account_storage_erasures(1)",
    `select * from account_storage_erasure_objects('${id}','${id}')`, `select finish_account_storage_erasure('${id}','${id}',0)`, `select account_storage_object_shared('${id}','x')`]) {
    await s.db.exec(`set role ${role}`);
    try { await assert.rejects(s.q(sql), /permission denied/, `${role}: ${sql}`); } finally { await s.db.exec("reset role"); }
  }
});

test("the worker is authenticated, scheduled hourly and keeps its key server-side", () => {
  const route = read("app/api/cron/account-storage/route.ts");
  assert.ok(route.indexOf("bearerMatches(request, secret)") < route.indexOf("eraseDeletedAccountStorage(createAdminClient())"));
  assert.match(read("lib/account/storage-erasure.ts"), /^import "server-only";/);
  assert.deepEqual(JSON.parse(read("vercel.json")).crons.filter((c) => c.path === "/api/cron/account-storage"), [{ path: "/api/cron/account-storage", schedule: "17 * * * *" }]);
});

// Last: it removes the table the other tests use.
test("rollback refuses while files are outstanding, then restores the previous guards exactly", async () => {
  const sql = read("supabase/rollbacks/0117_account_storage_erasure.sql"), owner = await account(); await remove(owner.id);
  await assert.rejects(s.db.exec(sql), /unfinished account storage erasures/); await s.db.exec("rollback");
  await s.q("delete from account_storage_erasures");
  const guards = () => s.q("select md5(string_agg(pg_get_functiondef(p.oid),'' order by proname)) h from pg_proc p where proname in ('tiktok_publish_queue_guard','postonce_tiktok_queue_guard','postonce_send_authorizations_guard')");
  const applied = (await guards())[0].h; await s.db.exec(sql);
  const { createSupabaseLite } = await import("./helpers/pglite-supabase.mjs");
  const old = (await createSupabaseLite({ stopBefore: "0117" })).db;
  const original = (await old.query("select md5(string_agg(pg_get_functiondef(p.oid),'' order by proname)) h from pg_proc p where proname in ('tiktok_publish_queue_guard','postonce_tiktok_queue_guard','postonce_send_authorizations_guard')")).rows[0].h;
  assert.equal((await guards())[0].h, original); assert.notEqual(applied, original); await old.close();
});
