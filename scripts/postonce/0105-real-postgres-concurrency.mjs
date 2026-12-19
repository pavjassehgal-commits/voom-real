// Migration 0105 — native PostgreSQL concurrency + rollback proof (opt-in, local only).
// Throwaway embedded PostgreSQL 17.6 on 127.0.0.1, SYNTHETIC data only, every migration applied.
//   A  ceiling race: 8 connections claim+bind+gate 8 due rows of ONE released business at once;
//      exactly `ceiling` first sends (1 and 2), every other gate refused with daily_send_limit.
//   B  released vs unreleased tenant under the same race: the unreleased rows stay byte-identical.
//   C  revoking a release waits for a gate in progress, then later gates are refused.
//   D  with the stop engaged, concurrent routine claims return nothing.
//   E  the 0105 rollback on a fresh cluster restores the 0103/0098 bodies verbatim.
//   VOOM_PG_MODULES=/dir-with-embedded-postgres-and-pg node scripts/postonce/0105-real-postgres-concurrency.mjs
// Exits 1 on any invariant violation. Not part of `npm test`.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeSignedUrl } from '../../tests/helpers/postonce-media.mjs';
if (!process.env.VOOM_PG_MODULES) { console.error('Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed.'); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, 'package.json'));
const EmbeddedPostgres = req('embedded-postgres').default ?? req('embedded-postgres');
const { Client } = req('pg');
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SCAFFOLD = readFileSync(`${REPO}/tests/helpers/pglite-supabase.mjs`, 'utf8').match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
const MIGRATIONS = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql')).sort();
const migSql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
const ROLLBACK_0105 = readFileSync(`${REPO}/supabase/rollbacks/0105_postonce_customer_release.sql`, 'utf8');
const dirs = [];
const tempDir = () => { const d = mkdtempSync(path.join(tmpdir(), 'voom-0105-pg-')); dirs.push(d); return d; };
const H = 3600 * 1000;

async function cluster(port) {
  const pg = new EmbeddedPostgres({ databaseDir: tempDir(), user: 'postgres', password: 'local-only', port, persistent: false,
    initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
  await pg.initialise(); await pg.start();
  const conn = async () => { const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'local-only', database: 'postgres' }); c.on('error', () => {}); await c.connect(); return c; };
  const admin = await conn();
  await admin.query('create extension if not exists pgcrypto');
  await admin.query(SCAFFOLD);
  for (const f of MIGRATIONS) await admin.query(migSql(f));
  return { pg, conn, admin };
}

const AT = '2099-01-01T12:00:00.000Z';
const NOW = '2100-01-01T00:00:00Z';
const settings = { privacy: 'SELF_ONLY', allowComment: false, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const FP = 'a'.repeat(64);
const consentFor = (acct) => ({ version: 1, creatorOpenId: 'postonce:' + acct, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: FP, settings });
const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: true, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
const hex = (i, len) => String(i).padStart(len, '0');
const BIND = 'select * from bind_postonce_tiktok_media($1,$2,$3,$4,$5,$6,$7::timestamptz)';
const GATE = 'select * from begin_postonce_tiktok_send($1,$2,$3)';
const CLAIM_AUTH = 'select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)';
const GRANT = 'select grant_postonce_tiktok_send_authorization($1,$2,$3,$4,$5,$6,$7) id';
const settle = (p) => p.then((r) => ({ ok: true, r }), (e) => ({ ok: false, e: String(e.message) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fixtures(admin) {
  let n = 0, k = 0;
  async function owner() {
    const i = ++n, id = randomUUID(), acct = 'acct_' + i;
    await admin.query('insert into auth.users(id) values($1)', [id]);
    const b = (await admin.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id])).rows[0];
    await admin.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + hex(i, 32), acct]);
    const conv = (await admin.query('insert into mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0];
    return { id, acct, conv: conv.id };
  }
  /** Approved, consented and queued (SELF_ONLY, all interactions off); not claimed. */
  async function queued(o) {
    const d = (await admin.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
      values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [o.id, o.conv, AT])).rows[0];
    const p = `${o.id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
    await admin.query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [o.id, d.id, p]);
    await admin.query(`update mara_drafts set status='approved', approval_origin='user', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consentFor(o.acct))]);
    const dv = (await admin.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
    const ok = (await admin.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok', [o.id, d.id, dv.content_version, AT, dv.content, fieldsFor(consentFor(o.acct)), 'voom-post-' + hex(++k, 32)])).rows[0].ok;
    if (!ok) throw new Error('fixture sync failed');
    const row = (await admin.query('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id])).rows[0];
    return { d: dv, row, path: p, o };
  }
  const grantArgs = (q) => [q.o.id, q.d.id, q.d.content_version, FP, q.o.acct, new Date(Date.now() + H).toISOString(), 'concurrency.test'];
  async function grantOnly(q) {
    await admin.query("select revoke_postonce_tiktok_send_authorization(id,'round_reset') from postonce_tiktok_send_authorizations where revoked_at is null");
    return (await admin.query(GRANT, grantArgs(q))).rows[0].id;
  }
  const bindArgs = (q, job) => {
    const exp = Date.now() + 72 * H;
    return [job.id, q.o.id, job.claim_token, q.path, 100, fakeSignedUrl(q.path, exp), new Date(exp).toISOString()];
  };
  return { owner, queued, grantArgs, grantOnly, bindArgs };
}
const snap = async (admin, id) => (await admin.query('select to_jsonb(q)::text j from postonce_tiktok_publish_queue q where id=$1', [id])).rows[0]?.j ?? null;
const row = async (admin, id) => (await admin.query('select * from postonce_tiktok_publish_queue where id=$1', [id])).rows[0];
/** Is `query` still waiting for a lock after `ms`? */
async function blocked(promise, ms = 300) {
  let done = false;
  const out = promise.then((v) => { done = true; return v; }, (e) => { done = true; throw e; });
  await sleep(ms);
  return { waiting: !done, out };
}


const R = {};
let violations = 0;
const bump = (name, key) => { R[name] ??= {}; R[name][key] = (R[name][key] ?? 0) + 1; if (/VIOLATION/.test(key)) violations++; };
const CLAIM = 'select * from claim_due_postonce_tiktok_jobs($1,$2::timestamptz)';
const RELEASE_BIZ = "select release_postonce_tiktok_business((select id from businesses where owner_user_id=$1),$2,'concurrency_test')";
const sentCount = async (admin, owner) => Number((await admin.query('select count(*) n from postonce_tiktok_publish_queue where owner_user_id=$1 and first_sent_at is not null', [owner])).rows[0].n);

const main = await cluster(55505);
{
  const { admin, conn } = main;
  const F = fixtures(admin);
  const pool = await Promise.all(Array.from({ length: 8 }, conn));
  await admin.query("select set_postonce_tiktok_emergency_stop(false,'test_release')");
  /** One connection: claim one row, bind it, then pass the gate. */
  const claimBindGate = async (c, byRow) => {
    const job = (await c.query(CLAIM, [1, NOW])).rows[0];
    if (!job) return { claimed: false };
    const q = byRow.get(job.id);
    await c.query(BIND, F.bindArgs(q, job));
    return settle(c.query(GATE, [job.id, q.o.id, job.claim_token])).then((g) => ({ claimed: true, ...g }));
  };

  for (let r = 0; r < 10; r++) {
    // A. ceiling race: 8 due rows of ONE released business, 8 connections claim+gate at once.
    for (const ceiling of [1, 2]) {
      const o = await F.owner();
      const qs = await Promise.all(Array.from({ length: 8 }, () => F.queued(o)));
      await admin.query(RELEASE_BIZ, [o.id, ceiling]);
      const byRow = new Map(qs.map((q) => [q.row.id, q]));
      const res = await Promise.all(pool.map((c) => claimBindGate(c, byRow)));
      const passed = res.filter((x) => x.ok).length;
      const refused = res.filter((x) => x.claimed && !x.ok);
      const badRefusal = refused.filter((x) => !/postonce_tiktok_daily_send_limit/.test(x.e));
      const sent = await sentCount(admin, o.id);
      bump(`A ceiling ${ceiling}: 8 parallel gates, one business`, passed === ceiling && sent === ceiling && badRefusal.length === 0
        ? `exactly ${ceiling} first send(s)` : `VIOLATION passed=${passed} sent=${sent} ${JSON.stringify(badRefusal.map((x) => x.e))}`);
    }
    // B. tenant isolation: released (ceiling 1) vs UNRELEASED business, 8 connections.
    {
      const a = await F.owner(), b = await F.owner();
      const qa = await Promise.all(Array.from({ length: 4 }, () => F.queued(a)));
      const qb = await Promise.all(Array.from({ length: 4 }, () => F.queued(b)));
      await admin.query(RELEASE_BIZ, [a.id, 1]);
      const before = await Promise.all(qb.map((q) => snap(admin, q.row.id)));
      const byRow = new Map([...qa, ...qb].map((q) => [q.row.id, q]));
      await Promise.all(pool.map((c) => claimBindGate(c, byRow)));
      const after = await Promise.all(qb.map((q) => snap(admin, q.row.id)));
      bump('B released vs unreleased tenant', (await sentCount(admin, a.id)) === 1 && JSON.stringify(before) === JSON.stringify(after)
        ? 'released sends 1; unreleased byte-identical' : 'VIOLATION isolation');
    }
    // C. revoke vs a gate in progress: revoke waits for the gate's commit; later gates refused.
    {
      const o = await F.owner();
      const q1 = await F.queued(o), q2 = await F.queued(o);
      await admin.query(RELEASE_BIZ, [o.id, 5]);
      const byRow = new Map([[q1.row.id, q1], [q2.row.id, q2]]);
      const [c1, c2, c3] = pool;
      const j1 = (await c1.query(CLAIM, [1, NOW])).rows[0], j2 = (await c3.query(CLAIM, [1, NOW])).rows[0];
      await c1.query(BIND, F.bindArgs(byRow.get(j1.id), j1)); await c3.query(BIND, F.bindArgs(byRow.get(j2.id), j2));
      await c1.query('begin');
      await c1.query(GATE, [j1.id, o.id, j1.claim_token]);
      const rv = await blocked(c2.query("select revoke_postonce_tiktok_business_release((select id from businesses where owner_user_id=$1),'concurrency_close') r", [o.id]));
      await c1.query('commit');
      const revoked = (await rv.out).rows[0].r;
      const late = await settle(c3.query(GATE, [j2.id, o.id, j2.claim_token]));
      bump('C revoke vs gate in progress', rv.waiting && revoked === true && !late.ok && /postonce_tiktok_send_not_authorized/.test(late.e)
        ? 'revoke waited; later gate refused' : `VIOLATION waiting=${rv.waiting} revoked=${revoked} late=${late.e ?? 'ok'}`);
    }
  }
  // D. stop engaged: 8 concurrent routine claims return nothing.
  {
    const o = await F.owner(); await F.queued(o); await admin.query(RELEASE_BIZ, [o.id, 3]);
    await admin.query("select set_postonce_tiktok_emergency_stop(true,'test_engage')");
    const res = await Promise.all(pool.map((c) => c.query(CLAIM, [5, NOW])));
    bump('D stop engaged', res.every((x) => x.rows.length === 0) ? 'no claims' : 'VIOLATION claimed under stop');
  }
  for (const c of pool) await c.end();
  await admin.end(); await main.pg.stop();
}
// E. rollback on a fresh cluster restores the 0103/0098 bodies verbatim (stop engaged).
{
  const fresh = await cluster(55506);
  const md5s = async () => (await fresh.admin.query(`select proname, md5(prosrc) m from pg_proc where pronamespace='public'::regnamespace
    and proname in ('begin_postonce_tiktok_send','claim_due_postonce_tiktok_jobs') order by proname`)).rows.map((x) => `${x.proname}:${x.m}`);
  await fresh.admin.query(ROLLBACK_0105);
  const got = await md5s();
  const gone = (await fresh.admin.query("select to_regclass('public.postonce_tiktok_business_releases') t")).rows[0].t === null;
  bump('E rollback', JSON.stringify(got) === JSON.stringify(['begin_postonce_tiktok_send:621fefce95c4135b1ee62d6e4cd76681', 'claim_due_postonce_tiktok_jobs:dae6dd65b62eb54f41b3c0933b0b2df2']) && gone
    ? 'restored 0103/0098 exactly' : `VIOLATION ${JSON.stringify(got)} gone=${gone}`);
  await fresh.admin.end(); await fresh.pg.stop();
}
const version = 'PostgreSQL ' + JSON.parse(readFileSync(path.join(process.env.VOOM_PG_MODULES, 'node_modules/embedded-postgres/package.json'), 'utf8')).version;
for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(JSON.stringify({ version, results: R, violations }, null, 1));
process.exit(violations ? 1 : 0);
