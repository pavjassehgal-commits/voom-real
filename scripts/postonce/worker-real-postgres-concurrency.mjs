// PostOnce TikTok WORKER — real PostgreSQL concurrency (opt-in, local only).
//
// Runs the real lib/postonce/tiktok-publish-worker.ts on SEPARATE PostgreSQL
// connections against a throwaway embedded cluster with every migration
// (0095 + 0096) and SYNTHETIC data, with an in-memory PostOnce. No network
// beyond 127.0.0.1; no PostOnce/TikTok call; temp data directories are removed.
//
//   VOOM_PG_MODULES=/path/to/dir-with-embedded-postgres-and-pg \
//     node scripts/postonce/worker-real-postgres-concurrency.mjs
//
// Exits 1 on any violation. Not part of `npm test`.
import '../../tests/helpers/server-only-shim.mjs';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeVideoDb } from '../../tests/helpers/native-video-db.mjs';

if (!process.env.VOOM_PG_MODULES) { console.error('Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed.'); process.exit(2); }
globalThis.fetch = async () => { throw new Error('network is forbidden in this script'); };
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, 'package.json'));
const EmbeddedPostgres = req('embedded-postgres').default ?? req('embedded-postgres');
const { Client } = req('pg');
const { runPostOnceTikTokPublishWorker } = await import('../../lib/postonce/tiktok-publish-worker.ts');
const { SYNTHETIC_MEDIA_ORIGIN, testMediaSigner } = await import('../../tests/helpers/postonce-media.mjs');
const { PostOnceApiError } = await import('../../lib/postonce/client.ts');

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SCAFFOLD = readFileSync(`${REPO}/tests/helpers/pglite-supabase.mjs`, 'utf8').match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
// 0095–0097 semantics; 0098 (single-send authorization) has its own script.
const MIGRATIONS = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql') && f < '0098').sort();
const migSql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
const dir = mkdtempSync(path.join(tmpdir(), 'voom-worker-pg-'));
const PORT = 55471;
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'local-only', port: PORT, persistent: false,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
await pg.initialise(); await pg.start();
const conn = async () => { const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'local-only', database: 'postgres' }); c.on('error', () => {}); await c.connect(); return c; };
const admin = await conn();
await admin.query('create extension if not exists pgcrypto');
await admin.query(SCAFFOLD);
for (const f of MIGRATIONS) await admin.query(migSql(f));
// Test-only bridge: PostgREST returns a set-returning RPC as an array.
await admin.query(`create function public.test_claim_due_postonce_json(p_limit integer, p_now timestamptz, p_max_attempts integer, p_stale_after interval)
  returns jsonb language sql as $$ select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
    from public.claim_due_postonce_tiktok_jobs(p_limit, p_now, p_max_attempts, p_stale_after) x $$`);

/** One PostgREST-shaped client on its OWN connection (autocommit per request). */
async function workerDb() {
  const c = await conn();
  const db = nativeVideoDb({ exec: (sql) => c.query(sql), query: (sql, v) => c.query(sql, v) }, { standalone: true });
  const rpc = db.rpc.bind(db);
  db.rpc = (name, args) => rpc(name === 'claim_due_postonce_tiktok_jobs' ? 'test_claim_due_postonce_json' : name, args);
  db.end = () => c.end();
  return db;
}

const AT = '2099-01-01T12:00:00.000Z';
const RUN = new Date('2100-01-01T00:00:00Z');
const later = (m) => new Date(RUN.getTime() + m * 60_000);
const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (creator, fp = 'a') => ({ version: 1, creatorOpenId: creator, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: fp.repeat(64), settings });
const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
const hex = (i, len) => String(i).padStart(len, '0');
let n = 0, k = 0, postSeq = 0;
const q = async (sql, args = []) => (await admin.query(sql, args)).rows;

async function owner() {
  const i = ++n, id = randomUUID(), acct = 'acct_' + i;
  await q('insert into auth.users(id) values($1)', [id]);
  const [b] = await q("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id]);
  await q('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + hex(i, 32), acct]);
  const [conv] = await q('insert into mara_conversations(owner_user_id) values($1) returning id', [id]);
  return { id, acct, conv: conv.id };
}
async function queuedRow(o, origin = 'user') {
  const [d] = await q(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [o.id, o.conv, AT]);
  await q(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [o.id, d.id, `${o.id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`]);
  const consent = consentFor('postonce:' + o.acct);
  await q(`update mara_drafts set status='approved', approval_origin=$3, content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent), origin]);
  const [dv] = await q('select * from mara_drafts where id=$1', [d.id]);
  await q('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [o.id, d.id, dv.content_version, AT, dv.content, fieldsFor(consent), 'voom-post-' + hex(++k, 32)]);
  const [row] = await q('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id]);
  return { d: dv, row };
}
const row = async (id) => (await q('select * from postonce_tiktok_publish_queue where id=$1', [id]))[0];
const age = async (id, interval) => {
  await q('set session_replication_role = replica');
  await q('update postonce_tiktok_publish_queue set first_sent_at = now() - $2::interval where id=$1', [id, interval]);
  await q('set session_replication_role = origin');
};

/** In-memory PostOnce shared by all workers; counts create-post requests per key. */
function fakePostOnce() {
  const posts = new Map(); const sends = new Map(); const plan = new Map(); const stall = new Map();

  return {
    posts, sends, plan, stall,
    async verifyAccount() {},
    async createPost({ media, authorize }) {
      const hold = stall.get(media.storagePath); if (hold) { stall.delete(media.storagePath); await hold(); }
      const r = await authorize();
      sends.set(r.idempotencyKey, (sends.get(r.idempotencyKey) ?? 0) + 1);
      const step = plan.get(r.idempotencyKey); plan.delete(r.idempotencyKey);
      if (step === 'timeout') throw new PostOnceApiError('create_internal_draft', 'timeout', null, null);
      let post = posts.get(r.idempotencyKey); const replayed = Boolean(post);
      if (!post) { post = { postId: `po_${++postSeq}`, body: JSON.stringify(r) }; posts.set(r.idempotencyKey, post); }
      else if (post.body !== JSON.stringify(r)) throw new PostOnceApiError('create_internal_draft', 'idempotency_conflict', 409, 'idempotency_key_reused');
      return { postId: post.postId, rawStatus: 'queued', replayed };
    },
  };
}
const R = {};
const bump = (name, key) => { R[name] ??= {}; R[name][key] = (R[name][key] ?? 0) + 1; };
// 0097: one synthetic signed URL per attempt (test signer; nothing leaves localhost).
const work = (db, po, now = RUN, opts = {}) => runPostOnceTikTokPublishWorker({ db, sender: po, now, limit: 1000, signMedia: testMediaSigner(), mediaOrigin: SYNTHETIC_MEDIA_ORIGIN, ...opts });
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { wait: () => p, open }; };

const ROUNDS = Number(process.env.ROUNDS ?? 15);
const [w1, w2, w3] = [await workerDb(), await workerDb(), await workerDb()];
try {
  for (let r = 0; r < ROUNDS; r++) {
    // A: three workers race for one due post.
    let po = fakePostOnce(); let o = await owner(); let s = await queuedRow(o);
    await Promise.all([work(w1, po), work(w2, po), work(w3, po)]);
    let x = await row(s.row.id);
    bump('A three workers, one post', po.sends.get(x.idempotency_key) === 1 && x.status === 'provider_processing' && po.posts.size === 1
      ? 'one send, accepted' : `VIOLATION sends=${po.sends.get(x.idempotency_key)} ${x.status}`);

    // B: stalled worker vs lease takeover (old claim token).
    po = fakePostOnce(); o = await owner(); s = await queuedRow(o);
    let g = gate(); let entered = gate();
    po.stall.set(`${o.id}/post-assets/aaaaaaaaaaaaaaaa-${s.d.id}.mp4`, async () => { entered.open(); await g.wait(); });
    const slow = work(w1, po);
    await entered.wait();
    const take = await work(w2, po, later(16));
    g.open();
    const slowRes = await slow;
    x = await row(s.row.id);
    bump('B stall + lease takeover', Object.values(slowRes.outcomes)[0] === 'lease_lost' && Object.values(take.outcomes)[0] === 'accepted'
      && po.sends.get(x.idempotency_key) === 1 && x.status === 'provider_processing'
      ? 'stalled worker refused; one send' : `VIOLATION slow=${JSON.stringify(slowRes.outcomes)} take=${JSON.stringify(take.outcomes)} sends=${po.sends.get(x.idempotency_key)}`);

    // C: two workers race to retry an uncertain send inside the window.
    po = fakePostOnce(); o = await owner(); s = await queuedRow(o);
    po.plan.set(s.row.idempotency_key, 'timeout');
    await work(w1, po);
    await age(s.row.id, '19 hours 58 minutes');
    await Promise.all([work(w1, po, later(1)), work(w2, po, later(1))]);
    x = await row(s.row.id);
    bump('C racing retries inside window', po.sends.get(x.idempotency_key) === 2 && po.posts.size === 1 && x.status === 'provider_processing'
      ? 'one retry, same key' : `VIOLATION sends=${po.sends.get(x.idempotency_key)} ${x.status}`);

    // D: two workers race to retry an uncertain send past the window.
    po = fakePostOnce(); o = await owner(); s = await queuedRow(o);
    po.plan.set(s.row.idempotency_key, 'timeout');
    await work(w1, po);
    await age(s.row.id, '20 hours 1 minute');
    await Promise.all([work(w1, po, later(1)), work(w2, po, later(1))]);
    x = await row(s.row.id);
    bump('D racing retries past window', po.sends.get(x.idempotency_key) === 1 && x.status === 'unresolved' && x.failure_code === 'retry_window_expired'
      ? 'never re-sent; unresolved' : `VIOLATION sends=${po.sends.get(x.idempotency_key)} ${x.status} ${x.failure_code}`);

    // E: Pause all on another connection while an Autopilot send is stalled.
    po = fakePostOnce(); o = await owner(); s = await queuedRow(o, 'autopilot');
    g = gate(); entered = gate();
    po.stall.set(`${o.id}/post-assets/aaaaaaaaaaaaaaaa-${s.d.id}.mp4`, async () => { entered.open(); await g.wait(); });
    const paused = work(w1, po);
    await entered.wait();
    await w3.rpc('pause_all_automation', { p_owner_user_id: o.id, p_idempotency_key: 'pause-wrk-' + hex(r, 16) });
    g.open(); await paused;
    x = await row(s.row.id);
    bump('E Pause all during stall', !po.sends.size && x.status === 'cancelled' && x.first_sent_at === null
      ? 'refused, never sent' : `VIOLATION sends=${po.sends.size} ${x.status}`);

    // F: cancellation during a stall.
    po = fakePostOnce(); o = await owner(); s = await queuedRow(o);
    g = gate(); entered = gate();
    po.stall.set(`${o.id}/post-assets/aaaaaaaaaaaaaaaa-${s.d.id}.mp4`, async () => { entered.open(); await g.wait(); });
    const cancelled = work(w1, po);
    await entered.wait();
    await w3.rpc('cancel_postonce_tiktok_publish_queue_item', { p_owner: o.id, p_draft: s.d.id });
    g.open(); const cRes = await cancelled;
    x = await row(s.row.id);
    bump('F cancellation during stall', !po.sends.size && x.status === 'cancelled' && Object.values(cRes.outcomes)[0] === 'lease_lost'
      ? 'refused, never sent' : `VIOLATION sends=${po.sends.size} ${x.status}`);

    // G: direct TikTok re-sync while the PostOnce send is past its gate (in flight).
    po = fakePostOnce(); o = await owner(); s = await queuedRow(o);
    po.plan.set(s.row.idempotency_key, 'timeout');
    await work(w1, po);
    const direct = consentFor('synthetic-creator', 'b');
    await q(`update mara_drafts set content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [s.d.id, JSON.stringify(direct)]);
    const [dv] = await q('select * from mara_drafts where id=$1', [s.d.id]);
    const directRes = await w3.rpc('sync_approved_tiktok_draft', { p_owner: o.id, p_draft: s.d.id, p_version: dv.content_version,
      p_scheduled_at: AT, p_title: dv.content, p_fields: JSON.parse(fieldsFor(direct)) });
    const live = await q("select count(*)::int n from tiktok_publish_queue where draft_id=$1 and status<>'cancelled'", [s.d.id]);
    const [claim] = await q('select provider from draft_tiktok_provider_claims where draft_id=$1', [s.d.id]);
    bump('G no cross-provider duplicate', directRes.error && live[0].n === 0 && claim?.provider === 'postonce'
      ? 'direct refused while PostOnce may have it' : `VIOLATION direct=${JSON.stringify(directRes)} live=${live[0].n} claim=${claim?.provider}`);
  }
} finally {
  await w1.end(); await w2.end(); await w3.end(); await admin.end(); await pg.stop();
  rmSync(dir, { recursive: true, force: true });
}
console.log(JSON.stringify(R, null, 1));
const violations = Object.values(R).flatMap((v) => Object.keys(v)).filter((key) => /VIOLATION/.test(key)).length
  + (Object.keys(R).length === 7 && Object.values(R).every((v) => Object.values(v)[0] === ROUNDS) ? 0 : 1);
console.log(violations ? `FAIL: ${violations} violation(s)` : 'PASS: no violations');
process.exit(violations ? 1 : 0);
