// Migration 0097 — real PostgreSQL concurrency + rollback checks (opt-in, local only).
//
// Throwaway embedded PostgreSQL on 127.0.0.1, SYNTHETIC data only, every
// migration applied (0095 + 0096 + 0097). Real connections race each 0097
// invariant (forced interleavings with open transactions, then free-running
// rounds), then the 0097 rollback is checked on a fresh cluster under a
// concurrent worker: refused while a sending lease is live, applied once
// every lease is stale. Signed URLs are synthetic (fake signature, non-resolving
// host). No network beyond localhost; temp directories are removed.
//
//   VOOM_PG_MODULES=/path/to/dir-with-embedded-postgres-and-pg \
//     node scripts/postonce/0097-real-postgres-concurrency.mjs
//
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
// 0095–0097 semantics; 0098 (single-send authorization) has its own script.
const MIGRATIONS = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql') && f < '0098').sort();
const migSql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
const ROLLBACK_0097 = readFileSync(`${REPO}/supabase/rollbacks/0097_postonce_durable_media.sql`, 'utf8');
const dirs = [];
const tempDir = () => { const d = mkdtempSync(path.join(tmpdir(), 'voom-0097-pg-')); dirs.push(d); return d; };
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

const R = {};
let violations = 0;
const bump = (name, key) => { R[name] ??= {}; R[name][key] = (R[name][key] ?? 0) + 1; if (/VIOLATION/.test(key)) violations++; };
const AT = '2099-01-01T12:00:00.000Z';
const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (acct) => ({ version: 1, creatorOpenId: 'postonce:' + acct, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: 'a'.repeat(64), settings });
const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
const hex = (i, len) => String(i).padStart(len, '0');
const BIND = 'select * from bind_postonce_tiktok_media($1,$2,$3,$4,$5,$6,$7::timestamptz)';
const GATE = 'select * from begin_postonce_tiktok_send($1,$2,$3)';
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
  /** Synced and claimed; not yet bound. */
  async function claimed(o) {
    const d = (await admin.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
      values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [o.id, o.conv, AT])).rows[0];
    const p = `${o.id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
    await admin.query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [o.id, d.id, p]);
    await admin.query(`update mara_drafts set status='approved', approval_origin='user', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consentFor(o.acct))]);
    const dv = (await admin.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
    await admin.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [o.id, d.id, dv.content_version, AT, dv.content, fieldsFor(consentFor(o.acct)), 'voom-post-' + hex(++k, 32)]);
    // Calendar mirrors are RESTRICT-protected already; remove them so draft deletes reach the cascade.
    await admin.query('delete from content_calendar_items where source_draft_id=$1', [d.id]);
    const job = (await admin.query("select * from claim_due_postonce_tiktok_jobs(1000, '2100-01-01'::timestamptz) where draft_id=$1", [d.id])).rows[0];
    return { d, job, path: p };
  }
  const bindArgs = (o, job, p, token = job.claim_token, salt = 0) => {
    const exp = Date.now() + 72 * H - salt * 1000;
    return [job.id, o.id, token, p, 100, fakeSignedUrl(p, exp), new Date(exp).toISOString()];
  };
  return { owner, claimed, bindArgs };
}

const main = await cluster(55491);
{
  const { admin, conn } = main;
  const F = fixtures(admin);
  const c1 = await conn(), c2 = await conn();
  // The URL lives only in the service-only binding table; join it back for checks.
  const row = async (id) => (await admin.query(`select q.*, u.url as media_url from postonce_tiktok_publish_queue q
    left join postonce_tiktok_media_urls u on u.queue_id = q.id where q.id=$1`, [id])).rows[0];
  const asset = async (draft) => (await admin.query('select * from post_draft_assets where draft_id=$1', [draft])).rows[0];
  const pool = await Promise.all(Array.from({ length: 8 }, conn));

  for (let r = 0; r < 12; r++) {
    // A. 8 concurrent binds under the SAME claim with different URLs: one stored, all see it.
    {
      const o = await F.owner(); const { job, path: p } = await F.claimed(o);
      const res = await Promise.all(pool.map((c, i) => settle(c.query(BIND, F.bindArgs(o, job, p, job.claim_token, i)))));
      const stored = (await row(job.id)).media_url;
      bump('A 8 binds, same claim', res.every((x) => x.ok && x.r.rows[0].url === stored) ? 'one URL stored; all returned it' : `VIOLATION ${JSON.stringify(res.map((x) => x.ok ? 'ok' : x.e))}`);
    }
    // B. A superseded claim and the current claim bind concurrently: only the current one can.
    {
      const o = await F.owner(); const { job, path: p } = await F.claimed(o);
      await admin.query("update postonce_tiktok_publish_queue set claimed_at = '2099-12-31' where id=$1", [job.id]);
      const fresh = (await admin.query("select * from claim_due_postonce_tiktok_jobs(1000, '2100-01-01'::timestamptz) where id=$1", [job.id])).rows[0];
      const [old, cur] = await Promise.all([settle(c1.query(BIND, F.bindArgs(o, job, p))), settle(c2.query(BIND, F.bindArgs(o, fresh, p, fresh.claim_token, 1)))]);
      const q = await row(job.id);
      bump('B stale vs current claim bind', !old.ok && /not_claimed/.test(old.e) && cur.ok && q.media_bound_claim_token === fresh.claim_token
        ? 'only the current claim bound' : `VIOLATION old=${JSON.stringify(old)} cur=${cur.ok}`);
      const gateOld = await settle(c1.query(GATE, [job.id, o.id, job.claim_token]));
      bump('B stale claim at the gate', !gateOld.ok && /not_claimed/.test(gateOld.e) ? 'refused' : `VIOLATION ${JSON.stringify(gateOld)}`);
    }
    // C1. Gate holds its transaction; an asset replacement waits, then is refused (the send happened).
    {
      const o = await F.owner(); const { d, job, path: p } = await F.claimed(o);
      await admin.query(BIND, F.bindArgs(o, job, p));
      await c1.query('begin');
      await c1.query(GATE, [job.id, o.id, job.claim_token]);
      const replace = settle(c2.query('update post_draft_assets set storage_path=$2 where draft_id=$1', [d.id, p.replace('aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb')]));
      await sleep(30);
      await c1.query('commit');
      const rep = await replace; const q = await row(job.id); const a = await asset(d.id);
      bump('C1 gate first, then replacement', !rep.ok && /media_in_use/.test(rep.e) && q.first_sent_at && a.storage_path === q.media_storage_path
        ? 'replacement refused; sent media intact' : `VIOLATION ${JSON.stringify(rep)} ${a.storage_path === q.media_storage_path}`);
    }
    // C2. Replacement holds its transaction; the gate waits, then refuses (nothing marked sent).
    {
      const o = await F.owner(); const { d, job, path: p } = await F.claimed(o);
      await admin.query(BIND, F.bindArgs(o, job, p));
      await c2.query('begin');
      await c2.query('update post_draft_assets set storage_path=$2 where draft_id=$1', [d.id, p.replace('aaaaaaaaaaaaaaaa', 'cccccccccccccccc')]);
      const gate = settle(c1.query(GATE, [job.id, o.id, job.claim_token]));
      await sleep(30);
      await c2.query('commit');
      const g = await gate; const q = await row(job.id);
      bump('C2 replacement first, then gate', !g.ok && /not_claimed|approval_changed|media_changed/.test(g.e) && !q.first_sent_at
        ? 'gate refused; nothing sent' : `VIOLATION ${JSON.stringify(g)} first_sent=${q.first_sent_at}`);
    }
    // D. Gate vs draft delete, free-running: never a deleted row that may have been sent.
    {
      const o = await F.owner(); const { d, job, path: p } = await F.claimed(o);
      await admin.query(BIND, F.bindArgs(o, job, p));
      const [g, del] = await Promise.all([settle(c1.query(GATE, [job.id, o.id, job.claim_token])), settle(c2.query('delete from mara_drafts where id=$1', [d.id]))]);
      const q = await row(job.id);
      if (g.ok && !del.ok && /send_in_flight|media_in_use/.test(del.e) && q?.first_sent_at) bump('D gate vs draft delete', 'sent; delete refused');
      else if (!g.ok && del.ok && !q) bump('D gate vs draft delete', 'deleted before any send');
      else bump('D gate vs draft delete', `VIOLATION gate=${JSON.stringify(g)} del=${JSON.stringify(del)} row=${!!q}`);
    }
    // E. Bind vs replacement, free-running, then the gate: never sent with media other than the asset.
    {
      const o = await F.owner(); const { d, job, path: p } = await F.claimed(o);
      const [eb, er] = await Promise.all([settle(c1.query(BIND, F.bindArgs(o, job, p))),
        settle(c2.query('update post_draft_assets set storage_path=$2 where draft_id=$1', [d.id, p.replace('aaaaaaaaaaaaaaaa', 'dddddddddddddddd')]))]);
      // Same lock order as a replacement (asset before queue row): never a deadlock.
      if ([eb, er].some((x) => !x.ok && /deadlock/.test(x.e))) bump('E bind vs replacement, then gate', 'VIOLATION deadlock');
      const g = await settle(admin.query(GATE, [job.id, o.id, job.claim_token]));
      const q = await row(job.id); const a = await asset(d.id);
      bump('E bind vs replacement, then gate', (!g.ok && !q.first_sent_at) || (g.ok && q.media_storage_path === a.storage_path)
        ? (g.ok ? 'sent with the current asset' : 'refused; nothing sent') : `VIOLATION gate=${g.ok} media=${q.media_storage_path} asset=${a.storage_path}`);
    }
    // E2. Gate vs replacement, free-running: serialized, never a deadlock, never sent with stale media.
    {
      const o = await F.owner(); const { d, job, path: p } = await F.claimed(o);
      await admin.query(BIND, F.bindArgs(o, job, p));
      const [g, rp] = await Promise.all([settle(c1.query(GATE, [job.id, o.id, job.claim_token])),
        settle(c2.query('update post_draft_assets set storage_path=$2 where draft_id=$1', [d.id, p.replace('aaaaaaaaaaaaaaaa', 'eeeeeeeeeeeeeeee')]))]);
      const q = await row(job.id); const a = await asset(d.id);
      if ([g, rp].some((x) => !x.ok && /deadlock/.test(x.e))) bump('E2 gate vs replacement', 'VIOLATION deadlock');
      else if (g.ok && !rp.ok && /media_in_use/.test(rp.e) && q.media_storage_path === a.storage_path) bump('E2 gate vs replacement', 'sent; replacement refused');
      else if (!g.ok && rp.ok && !q.first_sent_at) bump('E2 gate vs replacement', 'replaced; gate refused, nothing sent');
      else bump('E2 gate vs replacement', `VIOLATION gate=${JSON.stringify(g)} replace=${JSON.stringify(rp)}`);
    }
    // F. Retry vs a would-be re-bind: after a possible send the stored URL never changes.
    {
      const o = await F.owner(); const { job, path: p } = await F.claimed(o);
      const first = (await admin.query(BIND, F.bindArgs(o, job, p))).rows[0];
      await admin.query(GATE, [job.id, o.id, job.claim_token]);
      await admin.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [job.id, o.id, job.claim_token]);
      const retry = (await admin.query("select * from claim_due_postonce_tiktok_jobs(1000, '2100-01-01T00:30:00Z'::timestamptz) where id=$1", [job.id])).rows[0];
      const res = await Promise.all(pool.slice(0, 4).map((c, i) => settle(c.query(BIND, F.bindArgs(o, retry, p, retry.claim_token, 10 + i)))));
      const g = await settle(admin.query(GATE, [job.id, o.id, retry.claim_token]));
      bump('F rebind attempts after a send', res.every((x) => x.ok && x.r.rows[0].url === first.url) && g.ok && (await row(job.id)).media_url === first.url
        ? 'stored URL returned; never replaced' : `VIOLATION ${JSON.stringify(res.map((x) => x.ok ? x.r.rows[0].url === first.url : x.e))}`);
    }
  }
  for (const c of [c1, c2, ...pool]) await c.end();
  await admin.end();
  await main.pg.stop();
}
console.log(JSON.stringify(R, null, 1));

// ---------------------------------------------------------------------------
// Rollback under a concurrent worker (fresh cluster)
const rb = await cluster(55492);
{
  const { admin, conn } = rb;
  const F = fixtures(admin);
  const o = await F.owner();
  const sentRows = [];
  for (let i = 0; i < 4; i++) {
    const s = await F.claimed(o);
    await admin.query(BIND, F.bindArgs(o, s.job, s.path));
    await admin.query(GATE, [s.job.id, o.id, s.job.claim_token]);
    if (i % 2) await admin.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [s.job.id, o.id, s.job.claim_token]);
    sentRows.push(s.job.id);
  }
  const fresh = await F.claimed(o); // a worker is mid-attempt on a never-sent row
  await admin.query(BIND, F.bindArgs(o, fresh.job, fresh.path));
  const w = await conn(), r = await conn();
  const catalog = async () => JSON.stringify((await admin.query(`select
      (select count(*) from information_schema.columns where table_name='postonce_tiktok_publish_queue' and column_name like 'media%') as cols,
      (select count(*) from pg_class where relname='postonce_tiktok_media_urls') as url_table,
      (select count(*) from pg_proc where proname in ('bind_postonce_tiktok_media','read_postonce_tiktok_media_binding','postonce_stored_media_url')) as fns`)).rows[0]);
  const state = async () => JSON.stringify((await admin.query('select id, status, failure_code, send_count, claim_token from postonce_tiktok_publish_queue order by id')).rows);
  const ageLeases = () => admin.query("update postonce_tiktok_publish_queue set claimed_at = now() - interval '2 hours' where status='sending'");
  const refused = (x) => !x.ok && /postonce_rollback_refused_active_lease/.test(x.e);
  // The rollback file runs in one transaction; a refused run leaves the session
  // aborted until it is rolled back (psql -v ON_ERROR_STOP=1 simply exits).
  const runRollback = async () => { const x = await settle(r.query(ROLLBACK_0097)); if (!x.ok) await r.query('rollback'); return x; };
  // Possibly-delivered rows only: a never-sent row may legitimately be sent after a rollback.
  const sendCounts = async () => JSON.stringify((await admin.query('select id, send_count from postonce_tiktok_publish_queue where id = any($1) order by id', [sentRows])).rows);

  // G1. Live sending leases (a worker is running): the rollback refuses and changes nothing.
  {
    const [cat0, st0] = [await catalog(), await state()];
    const x = await runRollback();
    const ok = refused(x) && await catalog() === cat0 && await state() === st0;
    bump('G1 rollback with a live worker lease', ok ? 'refused; catalog and rows unchanged' : `VIOLATION ${JSON.stringify(x)}`);
  }
  // G2. Leases stale, but a worker races the rollback: either the rollback runs first
  // (the worker then re-sends nothing) or the worker's fresh lease makes the rollback
  // refuse with nothing changed. Never a half-applied rollback. (A worker that wins
  // may legitimately repeat an identical in-window send: 0096's designed retry.)
  {
    await ageLeases();
    const [cat0] = [await catalog()];
    const worker = settle((async () => {
      await sleep(5);
      const claimedNow = (await w.query("select * from claim_due_postonce_tiktok_jobs(1000, '2100-01-01T01:00:00Z'::timestamptz)")).rows;
      for (const j of claimedNow) await settle(w.query(GATE, [j.id, o.id, j.claim_token]));
      return claimedNow.map((j) => j.id);
    })());
    const before = await sendCounts();
    const [claimedRes, rbRes] = await Promise.all([worker, runRollback()]);
    const ok = rbRes.ok ? (await catalog()) !== cat0 && await sendCounts() === before
      : refused(rbRes) && (await catalog()) === cat0;
    bump('G2 rollback racing a worker', ok ? (rbRes.ok ? 'rollback first; no possibly-delivered row re-sent' : 'worker first; rollback refused cleanly')
      : `VIOLATION rb=${rbRes.ok ? 'applied' : rbRes.e} worker=${JSON.stringify(claimedRes)}`);
  }
  // G3. Workers stopped (every lease stale): the rollback runs; no possibly-delivered row re-sendable.
  {
    if ((await admin.query("select 1 from pg_class where relname='postonce_tiktok_media_urls'")).rows.length) {
      await ageLeases();
      const x = await runRollback();
      if (!x.ok) bump('G3 rollback with workers stopped', `VIOLATION ${JSON.stringify(x)}`);
    }
    const countsAtRollback = await sendCounts();
    const after = (await admin.query('select id, status, failure_code, send_count from postonce_tiktok_publish_queue where id = any($1)', [sentRows])).rows;
    const reclaimed = (await admin.query("select * from claim_due_postonce_tiktok_jobs(1000, '2100-02-01'::timestamptz)")).rows.map((j) => j.id);
    const ok = after.every((x) => x.status === 'unresolved') && await sendCounts() === countsAtRollback
      && !reclaimed.some((id) => sentRows.includes(id))
      && (await admin.query("select 1 from information_schema.columns where table_name='postonce_tiktok_publish_queue' and column_name like 'media%'")).rows.length === 0
      && (await admin.query("select 1 from pg_class where relname='postonce_tiktok_media_urls'")).rows.length === 0;
    bump('G3 rollback with workers stopped', ok ? 'applied; no possibly-delivered row re-sent or re-claimable; columns + URL table gone'
      : `VIOLATION after=${JSON.stringify(after)} reclaimed=${reclaimed.length}`);
  }
  await w.end(); await r.end(); await admin.end();
  await rb.pg.stop();
}
console.log(JSON.stringify(Object.fromEntries(Object.entries(R).filter(([k]) => k.startsWith('G'))), null, 1));
for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(violations ? `FAIL: ${violations} violation(s)` : 'PASS: no violations');
process.exit(violations ? 1 : 0);
