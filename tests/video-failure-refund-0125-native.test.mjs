/**
 * Failed-video refunds on NATIVE PostgreSQL 17.6 through the repository's real
 * migrations, the real worker code and the real ledger. Every worker has its
 * own connection, so claims, failure marks and refunds genuinely race.
 *
 * Opt-in: VOOM_PG17_PREFIX (see post-draft-video-size-0107-native). A throwaway
 * cluster on a Unix socket, deleted afterwards. The provider is simulated; no
 * network, hosted database or real data is involved.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SCAFFOLD, migrationSql } from "./helpers/pglite-supabase.mjs";
import { nativeVideoDb, mp4 } from "./helpers/native-video-db.mjs";

const { MediaError } = await import("../lib/media/types.ts");
const { buildVideoGenerationPorts } = await import("../lib/mara/video-ports.ts");
const { advanceVideoGeneration } = await import("../lib/mara/video-generation.ts");
const { enforceVideoJobHardTimeout, latestVideoGeneration } = await import("../lib/mara/video-service.ts");
const { runVideoGenerationPoller } = await import("../lib/mara/video-poller.ts");
const { refundFailedVideos } = await import("../lib/mara/video-refund-sweep.ts");
const { settleCredits, refundCredits } = await import("../lib/billing/ledger.ts");

const PREFIX = process.env.VOOM_PG17_PREFIX;
const skip = !PREFIX && "set VOOM_PG17_PREFIX to run native PostgreSQL 17 validation";
const WORKERS = 8;
const MIN = 60_000;
let bin, dir, root;
const workers = [];

test.before(async () => {
  if (skip) return;
  const { Client } = createRequire(join(PREFIX, "package.json"))("pg");
  const platform = readdirSync(join(PREFIX, "node_modules/@embedded-postgres"))[0];
  bin = join(PREFIX, "node_modules/@embedded-postgres", platform, "native/bin");
  dir = mkdtempSync(join(tmpdir(), "pg17-0125-"));
  execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "supabase_admin", "--auth=trust", "-E", "UTF8", "--locale=C"], { stdio: "ignore" });
  execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-o", `-p 54331 -k ${dir} -c listen_addresses=''`, "-l", join(dir, "log"), "-w", "start"], { stdio: "ignore" });
  const connect = async () => {
    const client = new Client({ host: dir, port: 54331, user: "supabase_admin", database: "postgres" });
    await client.connect();
    return client;
  };
  root = await connect();
  assert.match((await root.query("select version() v")).rows[0].v, /^PostgreSQL 17\.6/);
  await root.query(SCAFFOLD);
  for (const file of readdirSync(new URL("../supabase/migrations/", import.meta.url)).sort()) {
    if (file.endsWith(".sql")) await root.query(migrationSql(file));
  }
  await root.query("grant usage on schema public to anon, authenticated, service_role");
  for (let i = 0; i < WORKERS; i += 1) {
    const client = await connect();
    const admin = nativeVideoDb({ query: (sql, args) => client.query(sql, args), exec: (sql) => client.query(sql) }, { standalone: true });
    // PostgREST returns a table function as an array of rows; the shared bridge returns single values.
    const rpc = admin.rpc;
    admin.rpc = async (name, args) => {
      if (name !== "list_unrefunded_failed_videos") return rpc(name, args);
      try { return { data: (await client.query("select * from public.list_unrefunded_failed_videos($1)", [args.p_limit])).rows, error: null }; }
      catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
    };
    workers.push({ client, admin });
  }
});
test.after(async () => {
  if (skip) return;
  for (const { client } of workers) await client.end().catch(() => {});
  await root?.end().catch(() => {});
  try { execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"], { stdio: "ignore" }); } finally { rmSync(dir, { recursive: true, force: true }); }
});

const q = async (sql, args = []) => (await root.query(sql, args)).rows;
const at = (minutes) => new Date(Date.now() - minutes * MIN).toISOString();

async function job({ status = "generating", ledger = "settled", ageMinutes = 10, errorCode = null, jobId = `job-${randomUUID()}`, providerStatus = "pending", diagnostic = null, idleMinutes = 5 } = {}) {
  const owner = randomUUID(), id = randomUUID();
  await q("insert into auth.users(id) values($1)", [owner]);
  await q("insert into businesses(owner_user_id,plan) values($1,'max') on conflict (owner_user_id) do update set plan='max'", [owner]);
  const [conv] = await q("insert into mara_conversations(owner_user_id) values($1) returning id", [owner]);
  const [draft] = await q(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'reel','instagram','instagram','reel','T','C',$3,'{"concept":"c"}') returning id`, [owner, conv.id, at(-1440)]);
  await q(`insert into mara_media_generations(id,owner_user_id,draft_id,conversation_id,media_type,generation_mode,prompt,aspect_ratio,status,error_code,provider,provider_job_id,provider_status,provider_diagnostic,idempotency_key,attempt_count,created_at,updated_at)
    values($1,$2,$3,$4,'video','text_to_video','synthetic','9:16',$5,$6,'openrouter',$7,$8,$9,$10,1,$11,$12)`,
    [id, owner, draft.id, conv.id, status, errorCode, jobId, providerStatus, diagnostic, `k-${id}`, at(ageMinutes), at(Math.min(ageMinutes, idleMinutes))]);
  if (ledger) await q("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,$2,'video',40,'user_request',$3)", [owner, id, ledger]);
  const balance = async () => (await q("select media_credit_balance($1,now()) b", [owner]))[0].b;
  return {
    owner, id, draftId: draft.id, balance,
    gen: async () => (await q("select status,error_code,provider_status,storage_path from mara_media_generations where id=$1", [id]))[0],
    ledger: async () => (await q("select status,credits from voom_credit_ledger where owner_user_id=$1 and generation_id=$2", [owner, id])),
    idle: () => root.query(`alter table mara_media_generations disable trigger user`).then(() => q("update mara_media_generations set updated_at=$2 where id=$1", [id, at(5)])).then(() => root.query(`alter table mara_media_generations enable trigger user`)),
  };
}
let polls = 0;
function ports(worker, poll) {
  const built = buildVideoGenerationPorts({
    admin: worker.admin,
    provider: { name: "openrouter", createVideoJob: async () => { throw new Error("must never submit"); }, pollVideoJob: async () => { throw new Error("replaced"); } },
    imageProvider: { name: "fake", generateImage: async () => { throw new Error("no"); } },
    brand: { name: "S", description: "t", industry: "t", targetCustomer: "t", mainGoal: "t", brandPersonality: "t" }, plan: null,
  });
  built.pollVideoJob = async () => { polls += 1; return poll(); };
  return built;
}
const race = (f, poll, options) => Promise.all(workers.map((w) => advanceVideoGeneration(ports(w, poll), f.owner, f.id, "reel", options)));
const REFUNDED = [{ status: "refunded", credits: 40 }], SETTLED = [{ status: "settled", credits: 40 }];
const failWith = (code, retryAfterMs) => async () => { throw new MediaError(code, null, retryAfterMs === undefined ? undefined : { retryAfterMs }); };
const finished = async () => ({ kind: "complete", media: { bytes: mp4(), mimeType: "video/mp4", model: "synthetic" }, providerStatus: "completed" });
/** Counts real reserved/settled -> refunded transitions, not calls. */
async function countTransitions(run) {
  await root.query(`create table if not exists refund_probe(generation_id text);
    create or replace function refund_probe_fn() returns trigger language plpgsql as $$ begin
      if old.status <> 'refunded' and new.status = 'refunded' then insert into refund_probe values(new.generation_id); end if; return new; end $$;
    truncate refund_probe; drop trigger if exists refund_probe_t on voom_credit_ledger;
    create trigger refund_probe_t after update on voom_credit_ledger for each row execute function refund_probe_fn()`);
  try { await run(); return (await q("select count(*)::int n from refund_probe"))[0].n; }
  finally { await root.query("drop trigger refund_probe_t on voom_credit_ledger"); }
}

for (const [name, poll, code] of [
  ["the provider reports a failed job", async () => ({ kind: "failed", code: "rejected", providerStatus: "failed" }), "rejected"],
  ["the provider cancelled the job", async () => ({ kind: "failed", code: "unavailable", providerStatus: "cancelled" }), "unavailable"],
  ["the provider says the job expired", async () => ({ kind: "failed", code: "provider_timeout", providerStatus: "expired" }), "provider_expired"],
  ["the finished file is refused", failWith("rejected"), "rejected"],
  ["the finished file is empty or too large", failWith("invalid_output"), "invalid_output"],
  ["the answer is unreadable", failWith("malformed_response"), "malformed_response"],
  ["the finished file is not a usable video", async () => ({ kind: "complete", media: { bytes: new Uint8Array(64), mimeType: "video/mp4", model: "x" }, providerStatus: "completed" }), "invalid_output"],
]) {
  test(`${name}: ${WORKERS} simultaneous workers and repeated notices refund exactly once`, { skip }, async () => {
    const f = await job();
    const before = (await f.balance()).remaining;
    const transitions = await countTransitions(async () => {
      await race(f, poll);
      await race(f, poll);
      await Promise.all(workers.map((w) => latestVideoGeneration(w.admin, f.owner, f.draftId)));
      await Promise.all(workers.map((w) => refundFailedVideos(w.admin)));
    });
    assert.equal(transitions, 1, "one real refund");
    assert.deepEqual(await f.ledger(), REFUNDED);
    assert.equal((await f.gen()).status, "failed");
    assert.equal((await f.gen()).error_code, code);
    assert.equal((await f.balance()).remaining - before, 40, "the balance rises by the charge, once");
  });
}

test("a brief download outage keeps the job, then the finished video is delivered and stays charged", { skip }, async () => {
  const f = await job();
  polls = 0;
  await race(f, failWith("unavailable"));
  assert.equal(polls, 1, "one worker asks the provider");
  assert.deepEqual(await f.gen(), { status: "generating", error_code: null, provider_status: "retry_wait", storage_path: null });
  assert.deepEqual(await f.ledger(), SETTLED);
  await race(f, finished);
  assert.equal(polls, 1, "the two-minute gap still applies");
  await f.idle();
  await race(f, finished);
  const g = await f.gen();
  assert.equal(g.status, "completed");
  assert.deepEqual(await f.ledger(), SETTLED);
  assert.equal((await q("select count(*)::int n from post_draft_assets where draft_id=$1", [f.draftId]))[0].n, 1);
  await Promise.all(workers.map((w) => refundFailedVideos(w.admin)));
  assert.deepEqual(await f.ledger(), SETTLED, "a delivered video is never refunded");
});

test("Retry-After is still honoured and refunds nothing", { skip }, async () => {
  const f = await job();
  await race(f, failWith("rate_limited", 10 * MIN));
  assert.equal((await f.gen()).status, "generating");
  await f.idle();
  polls = 0;
  await race(f, finished);
  assert.equal(polls, 0);
  assert.deepEqual(await f.ledger(), SETTLED);
});

test("an outage that lasts past the timeout ends in one refund", { skip }, async () => {
  const f = await job({ ageMinutes: 31 });
  await race(f, failWith("unavailable"), { reconcile: true });
  assert.equal((await f.gen()).status, "generating");
  await Promise.all(workers.map((w) => enforceVideoJobHardTimeout(w.admin, f.owner, f.id)));
  assert.equal((await f.gen()).error_code, "provider_timeout");
  assert.deepEqual(await f.ledger(), SETTLED, "the video may still be collected");
  await f.idle();
  const n = await countTransitions(() => race(f, failWith("unavailable"), { reconcile: true }));
  assert.equal(n, 1);
  assert.deepEqual(await f.ledger(), REFUNDED);
});

test("a timed-out video that finishes late is delivered, charged, and never refunded", { skip }, async () => {
  const f = await job({ status: "failed", errorCode: "provider_timeout", ageMinutes: 24 * 60 - 5 });
  await Promise.all(workers.map((w) => refundFailedVideos(w.admin)));
  assert.deepEqual(await f.ledger(), SETTLED, "not refunded while recoverable");
  await Promise.all([...workers.slice(0, 4).map((w) => advanceVideoGeneration(ports(w, finished), f.owner, f.id, "reel", { reconcile: true })),
    ...workers.slice(4).map((w) => refundFailedVideos(w.admin))]);
  assert.equal((await f.gen()).status, "completed");
  assert.deepEqual(await f.ledger(), SETTLED);
});

test("simultaneous worker runs never time out a video another run is downloading", { skip }, async () => {
  for (const [poll, status, ledger] of [[finished, "completed", SETTLED], [failWith("unavailable"), "failed", REFUNDED]]) {
    const f = await job({ status: "failed", errorCode: "provider_timeout", ageMinutes: 60 });
    const [row] = await q("select *, created_at::text created_at, updated_at::text updated_at from mara_media_generations where id=$1", [f.id]);
    polls = 0;
    const slow = async () => { await new Promise((done) => setTimeout(done, 150)); return poll(); };
    await Promise.all(workers.map((w) => runVideoGenerationPoller({ admin: w.admin, jobs: [{ row, kind: "reel" }], ports: ports(w, slow), provider: { name: "openrouter" }, syncCalendar: async () => {}, logger: () => {} })));
    assert.equal(polls, 1, "one run asks the provider");
    assert.equal((await f.gen()).status, status);
    assert.notEqual((await f.gen()).error_code, "provider_timeout", "the check that was under way decides");
    assert.deepEqual(await f.ledger(), ledger);
  }
});

test("a timed-out video past its recovery window is refunded once by competing sweeps", { skip }, async () => {
  const f = await job({ status: "failed", errorCode: "provider_timeout", ageMinutes: 25 * 60 + 1 });
  const n = await countTransitions(() => Promise.all(workers.map((w) => refundFailedVideos(w.admin))));
  assert.equal(n, 1);
  assert.deepEqual(await f.ledger(), REFUNDED);
});

test("a refund lost to a crash is swept up once, before or after the settlement landed", { skip }, async () => {
  for (const ledger of ["settled", "reserved"]) {
    const f = await job({ status: "failed", errorCode: "rejected", ledger });
    const n = await countTransitions(() => Promise.all(workers.map((w, i) => i % 2 ? settleCredits(w.admin, f.owner, f.id) : refundFailedVideos(w.admin))));
    assert.equal(n, 1, ledger);
    assert.deepEqual(await f.ledger(), REFUNDED, "a late settlement cannot take the refund back");
  }
});

test("proven refusals are swept; uncertain, active and delivered jobs are not", { skip }, async () => {
  const refused = await job({ status: "failed", errorCode: "rejected", jobId: null, ledger: "reserved", idleMinutes: 11, ageMinutes: 20 });
  const abandoned = await job({ status: "failed", errorCode: "provider_timeout", jobId: null, ledger: "reserved", idleMinutes: 11, ageMinutes: 20, diagnostic: { reason: "abandoned_before_submission" } });
  const held = [
    await job({ status: "queued", jobId: null, ledger: "reserved", providerStatus: "submission_uncertain", errorCode: "submission_uncertain", ageMinutes: 3000, idleMinutes: 2000 }),
    await job({ status: "failed", jobId: null, ledger: "reserved", errorCode: "submission_uncertain", ageMinutes: 3000, idleMinutes: 2000 }),
    await job({ status: "failed", jobId: null, ledger: "reserved", errorCode: "planning_submission_uncertain", ageMinutes: 3000, idleMinutes: 2000 }),
    await job({ status: "failed", jobId: null, ledger: "reserved", errorCode: "provider_timeout", ageMinutes: 3000, idleMinutes: 2000 }),
    await job({ status: "generating" }), await job({ status: "processing" }), await job({ status: "completed" }),
  ];
  const beforeHeld = await Promise.all(held.map((f) => f.ledger()));
  await Promise.all(workers.map((w) => refundFailedVideos(w.admin)));
  assert.deepEqual(await refused.ledger(), REFUNDED);
  assert.deepEqual(await abandoned.ledger(), REFUNDED);
  assert.deepEqual(await Promise.all(held.map((f) => f.ledger())), beforeHeld);
});

test("a post deleted while its video was being made is closed and refunded once, after the timeout", { skip }, async () => {
  const [fresh, old, unaccepted] = [await job({ ageMinutes: 10 }), await job({ ageMinutes: 31 }), await job({ status: "queued", jobId: null, ledger: "reserved", providerStatus: "submission_uncertain", ageMinutes: 31 })];
  const kept = await job({ ageMinutes: 31 });
  await q("delete from mara_drafts where id = any($1)", [[fresh.draftId, old.draftId, unaccepted.draftId]]);
  const n = await countTransitions(() => Promise.all(workers.map((w) => refundFailedVideos(w.admin))));
  assert.equal(n, 1);
  assert.deepEqual([(await old.gen()).error_code, await old.ledger()], ["post_deleted", REFUNDED]);
  assert.deepEqual([(await fresh.gen()).status, await fresh.ledger()], ["generating", SETTLED]);
  assert.deepEqual([(await unaccepted.gen()).status, await unaccepted.ledger()], ["queued", [{ status: "reserved", credits: 40 }]], "an uncertain submission stays held");
  assert.deepEqual([(await kept.gen()).status, await kept.ledger()], ["generating", SETTLED], "a job with its post is left to the worker");
});

test("a failed replacement refunds only itself and leaves the delivered video alone", { skip }, async () => {
  const f = await job();
  await race(f, finished);
  const [asset] = await q("select * from post_draft_assets where draft_id=$1", [f.draftId]);
  assert.ok(asset);
  const second = randomUUID();
  await q(`insert into mara_media_generations(id,owner_user_id,draft_id,conversation_id,media_type,generation_mode,prompt,aspect_ratio,status,provider,provider_job_id,provider_status,idempotency_key,attempt_count,created_at,updated_at)
    select $2,owner_user_id,draft_id,conversation_id,'video','text_to_video','again','9:16','generating','openrouter','job-2','pending',$3,1,$4,$4 from mara_media_generations where id=$1`, [f.id, second, `k-${second}`, at(4)]);
  await q("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,$2,'video',40,'user_request','settled')", [f.owner, second]);
  await race({ ...f, id: second }, failWith("rejected"));
  assert.deepEqual(await q("select generation_id,status from voom_credit_ledger where owner_user_id=$1 and status <> 'granted' order by status", [f.owner]),
    [{ generation_id: second, status: "refunded" }, { generation_id: f.id, status: "settled" }]);
  assert.deepEqual((await q("select * from post_draft_assets where draft_id=$1", [f.draftId]))[0], asset, "the existing video is untouched");
});

test("another customer can neither advance nor refund the job, and browsers cannot call the sweep", { skip }, async () => {
  const f = await job({ status: "failed", errorCode: "rejected" });
  const other = randomUUID();
  assert.deepEqual(await advanceVideoGeneration(ports(workers[0], finished), other, f.id, "reel"), { ok: false, notFound: true });
  assert.equal((await refundCredits(workers[0].admin, other, f.id)).refunded, false);
  assert.deepEqual(await f.ledger(), SETTLED);
  const [acl] = await q(`select p.provolatile v, has_function_privilege('anon',p.oid,'execute') a, has_function_privilege('authenticated',p.oid,'execute') u,
    has_function_privilege('service_role',p.oid,'execute') s from pg_proc p where p.oid='public.list_unrefunded_failed_videos(integer)'::regprocedure`);
  assert.deepEqual(acl, { v: "s", a: false, u: false, s: true });
});

test("without 0125 the sweep reports itself unavailable and direct refunds still work", { skip }, async () => {
  await root.query(readFileSync(new URL("../supabase/rollbacks/0125_failed_video_refund_sweep.sql", import.meta.url), "utf8"));
  try {
    assert.deepEqual(await refundFailedVideos(workers[0].admin), { checked: 0, refunded: 0, pending: 0, available: false });
    const f = await job();
    assert.equal(await countTransitions(() => race(f, failWith("rejected"))), 1);
    assert.deepEqual(await f.ledger(), REFUNDED);
  } finally {
    await root.query(migrationSql("0125_failed_video_refund_sweep.sql"));
  }
});
