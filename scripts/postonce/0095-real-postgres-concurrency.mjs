// Migration 0095 — real PostgreSQL concurrency + rollback checks (opt-in, local only).
//
// Runs a throwaway embedded PostgreSQL on 127.0.0.1 with SYNTHETIC data only,
// applies every migration, races two real connections through each 0095 safety
// invariant, then verifies the rollback script on two fresh clusters.
// No network beyond localhost; nothing outside the temp data directories.
//
//   VOOM_PG_MODULES=/path/to/dir-with-embedded-postgres-and-pg \
//     node scripts/postonce/0095-real-postgres-concurrency.mjs
//
// Exits 1 on any invariant violation. Not part of `npm test` (needs a native
// PostgreSQL binary from the embedded-postgres package, not a repo dependency).
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
if (!process.env.VOOM_PG_MODULES) { console.error('Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed.'); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, 'package.json'));
const EmbeddedPostgres = req('embedded-postgres').default ?? req('embedded-postgres');
const { Client } = req('pg');
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const tempDir = () => mkdtempSync(path.join(tmpdir(), 'voom-0095-pg-'));
const SCAFFOLD = readFileSync(`${REPO}/tests/helpers/pglite-supabase.mjs`, 'utf8').match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
const dir = tempDir();
const PORT = 55441;
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'local-only', port: PORT, persistent: false,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
await pg.initialise(); await pg.start();
const conn = async () => { const c = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'local-only', database: 'postgres' }); c.on('error', () => {}); await c.connect(); return c; };
const R = {};
const bump = (name, key) => { R[name] ??= {}; R[name][key] = (R[name][key] ?? 0) + 1; };
try {
  const admin = await conn();
  await admin.query('create extension if not exists pgcrypto');
  await admin.query(SCAFFOLD);
  // 0095 exactly as installed on staging: later migrations (0096+) have their own script.
  for (const f of readdirSync(`${REPO}/supabase/migrations`).sort()) if (f.endsWith('.sql') && f < '0096')
    await admin.query(readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, ''));
  const AT = '2099-01-01T12:00:00.000Z';
  const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
  const consentFor = (acct) => ({ version: 1, creatorOpenId: 'postonce:' + acct, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: 'a'.repeat(64), settings });
  const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
  let n = 0;
  const hex = (i, len) => String(i).padStart(len, '0');
  async function owner() {
    const i = ++n, id = randomUUID(), acct = 'acct_' + i;
    await admin.query('insert into auth.users(id) values($1)', [id]);
    const b = (await admin.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id])).rows[0];
    await admin.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + hex(i, 32), acct]);
    const conv = (await admin.query('insert into mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0];
    return { id, i, acct, b: b.id, conv: conv.id };
  }
  async function draft(o, origin = 'user') {
    const d = (await admin.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
      values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [o.id, o.conv, AT])).rows[0];
    await admin.query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [o.id, d.id, `${o.id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`]);
    await admin.query(`update mara_drafts set status='approved', approval_origin=$3, content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consentFor(o.acct)), origin]);
    return (await admin.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
  }
  let k = 0;
  const key = () => 'voom-post-' + hex(++k, 32);
  const syncPO = (o, d, kk) => (c) => c.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok', [o.id, d.id, d.content_version, AT, d.content, fieldsFor(consentFor(o.acct)), kk]).then((r) => r.rows[0].ok);
  const syncDirect = (o, d) => (c) => c.query('select sync_approved_tiktok_draft($1,$2,$3,$4,$5,$6) ok', [o.id, d.id, d.content_version, AT, d.content, fieldsFor(consentFor(o.acct))]).then((r) => r.rows[0].ok);
  const rawDirect = (o, d) => (c) => c.query(`insert into tiktok_publish_queue(owner_user_id,draft_id,title,scheduled_at,status,idempotency_key) values($1,$2,'t',$3,'scheduled',$4)`, [o.id, d.id, AT, 'ttpub_race_' + hex(++k, 10)]).then(() => true);
  async function queued(o, d) {
    await syncPO(o, d, key())(admin);
    return (await admin.query("select * from claim_due_postonce_tiktok_jobs(100, '2100-01-01'::timestamptz) where draft_id=$1", [d.id])).rows[0]
      ?? (await admin.query("select * from postonce_tiktok_publish_queue where draft_id=$1", [d.id])).rows[0];
  }
  const c1 = await conn(), c2 = await conn();
  async function race(first, second) {
    await c1.query('begin'); await c2.query('begin');
    const settle = (p) => p.then((r) => ({ ok: true, r }), (e) => ({ ok: false, e: e.message }));
    const p1 = settle(first(c1)); await new Promise((r) => setTimeout(r, 5)); const p2 = settle(second(c2));
    const r1 = await p1; await c1.query(r1.ok ? 'commit' : 'rollback');
    const r2 = await p2; await c2.query(r2.ok ? 'commit' : 'rollback');
    return [r1, r2];
  }
  const swap = (flip, a, b) => (flip ? [b, a] : [a, b]);
  const po = async (d) => (await admin.query('select * from postonce_tiktok_publish_queue where draft_id=$1 order by created_at', [d.id])).rows;
  async function exclusivity(name, d) {
    const claim = (await admin.query('select provider from draft_tiktok_provider_claims where draft_id=$1', [d.id])).rows[0]?.provider ?? null;
    const dq = (await admin.query("select count(*)::int n from tiktok_publish_queue where draft_id=$1 and status<>'cancelled'", [d.id])).rows[0].n;
    const pq = (await admin.query("select count(*)::int n from postonce_tiktok_publish_queue where draft_id=$1 and status not in ('cancelled','failed')", [d.id])).rows[0].n;
    bump(name, dq && pq ? 'BOTH (violation)' : !dq && !pq ? 'neither' : dq ? 'direct won' : 'postonce won');
    if ((dq && claim !== 'direct') || (pq && claim !== 'postonce')) bump(name, 'claim mismatch (violation)');
  }
  for (let r = 0; r < 40; r++) {
    const flip = r % 2 === 1;
    let o = await owner(), d = await draft(o);
    await race(...swap(flip, syncDirect(o, d), syncPO(o, d, key()))); await exclusivity('A approval sync vs approval sync', d);
    d = await draft(o);
    await race(...swap(flip, rawDirect(o, d), syncPO(o, d, key()))); await exclusivity('B raw direct insert vs PostOnce sync', d);
    d = await draft(o); const kk = key();
    await race(syncPO(o, d, kk), syncPO(o, d, kk));
    bump('C duplicate PostOnce sync', (await po(d)).length === 1 ? 'exactly one row' : 'DUPLICATE (violation)');

    // E: Pause all vs begin-send on an Autopilot row.
    o = await owner(); d = await draft(o, 'autopilot');
    let job = await queued(o, d);
    const [pe1, pe2] = await race(...swap(flip,
      (c) => c.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, o.id, job.claim_token]),
      (c) => c.query('select pause_all_automation($1,$2)', [o.id, 'pause-' + hex(r, 16)])));
    const sendRes = flip ? pe2 : pe1;
    let row = (await po(d))[0];
    if (row.status === 'cancelled' && row.first_sent_at) bump('E pause vs send', 'CANCELLED AFTER SEND (violation)');
    else if (sendRes.ok && row.first_sent_at && row.status === 'sending') bump('E pause vs send', 'send won, row kept (in flight)');
    else if (!sendRes.ok && row.status === 'cancelled' && !row.first_sent_at) bump('E pause vs send', 'pause won, nothing sent');
    else bump('E pause vs send', `OTHER ${sendRes.ok} ${row.status}`);

    // F: stale worker's accepted evidence vs current worker's definitive failure.
    d = await draft(o = await owner());
    const w1 = await queued(o, d);
    const w2 = (await admin.query("select * from claim_due_postonce_tiktok_jobs(100, '2101-01-01'::timestamptz) where draft_id=$1", [d.id])).rows[0];
    await admin.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [w2.id, o.id, w2.claim_token]);
    await race(...swap(flip,
      (c) => c.query("select record_postonce_tiktok_accepted($1,$2,$3,'processing')", [w1.id, o.id, 'po_' + hex(r, 8)]),
      (c) => c.query("select fail_postonce_tiktok_send($1,$2,$3,'validation')", [w2.id, o.id, w2.claim_token])));
    row = (await po(d))[0];
    bump('F stale accepted vs current fail', row.postonce_post_id === 'po_' + hex(r, 8) && row.status === 'provider_processing'
      ? 'accepted evidence kept' : `LOST (violation) ${row.status} ${row.postonce_post_id}`);
    // F2: stale worker's fail/uncertain cannot touch the current lease.
    d = await draft(o);
    const s1 = await queued(o, d);
    const s2 = (await admin.query("select * from claim_due_postonce_tiktok_jobs(100, '2101-01-01'::timestamptz) where draft_id=$1", [d.id])).rows[0];
    await admin.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [s2.id, o.id, s2.claim_token]);
    await race((c) => c.query("select fail_postonce_tiktok_send($1,$2,$3,'validation')", [s1.id, o.id, s1.claim_token]),
      (c) => c.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [s1.id, o.id, s1.claim_token]));
    row = (await po(d))[0];
    bump('F2 expired lease fail+uncertain', row.status === 'sending' && row.claim_token === s2.claim_token ? 'current lease untouched' : `CHANGED (violation) ${row.status}`);

    // G: in-place account change vs begin-send.
    o = await owner(); d = await draft(o);
    job = await queued(o, d);
    const [g1, g2] = await race(...swap(flip,
      (c) => c.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, o.id, job.claim_token]),
      (c) => c.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [o.id, o.b, 'voom-b-' + hex(o.i, 32), 'acct_new_' + o.i])));
    const gs = flip ? g2 : g1;
    row = (await po(d))[0];
    if (gs.ok && gs.r.rows[0].postonce_account_id !== o.acct) bump('G account change vs send', 'REDIRECTED (violation)');
    else if (gs.ok) bump('G account change vs send', 'send won, to consented account');
    else if (row.status === 'reconnect_required' && !row.first_sent_at) bump('G account change vs send', 'change won, row parked unsent');
    else bump('G account change vs send', `OTHER ${row.status}`);

    // I: approval revoked (edit) vs begin-send.
    d = await draft(o = await owner());
    job = await queued(o, d);
    const [i1, i2] = await race(...swap(flip,
      (c) => c.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, o.id, job.claim_token]),
      (c) => c.query("update mara_drafts set content='edited' where id=$1", [d.id])));
    const is = flip ? i2 : i1;
    row = (await po(d))[0];
    if (row.status === 'cancelled' && row.first_sent_at) bump('I revoke vs send', 'CANCELLED AFTER SEND (violation)');
    else if (is.ok && row.first_sent_at) bump('I revoke vs send', 'send won (in flight, left to reconciliation)');
    else if (!is.ok && row.status === 'cancelled') bump('I revoke vs send', 'revoke won, nothing sent');
    else bump('I revoke vs send', `OTHER ${is.ok} ${row.status}`);

    // J: Pause all vs a worker returning its claim as failed BEFORE any send;
    // a definitively failed (sent) Autopilot row must survive the pause.
    o = await owner();
    const dj = await draft(o, 'autopilot'), dsent = await draft(o, 'autopilot');
    const jj = await queued(o, dj), js = await queued(o, dsent);
    await admin.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [js.id, o.id, js.claim_token]);
    await admin.query("select fail_postonce_tiktok_send($1,$2,$3,'validation')", [js.id, o.id, js.claim_token]);
    await race(...swap(flip,
      (c) => c.query("select return_postonce_tiktok_claim($1,$2,$3,'failed','media_invalid')", [jj.id, o.id, jj.claim_token]),
      (c) => c.query('select pause_all_automation($1,$2)', [o.id, 'pausej-' + hex(r, 16)])));
    await admin.query('update businesses set automation_paused_at=null where owner_user_id=$1', [o.id]);
    const resynced = await syncPO(o, dj, 'voom-post-' + hex(++k, 32))(admin);
    const rj = (await po(dj))[0], rs = (await po(dsent))[0];
    const claimable = (await admin.query("select draft_id from claim_due_postonce_tiktok_jobs(100, '2103-01-01'::timestamptz) where draft_id = any($1)", [[dj.id, dsent.id]])).rows;
    if (rs.status !== 'failed' || !rs.first_sent_at) bump('J pause vs pre-send failure', `SENT ROW CHANGED (violation) ${rs.status}`);
    else if (rj.status === 'cancelled' && !resynced && claimable.length === 0) bump('J pause vs pre-send failure', 'unsent cancelled, not re-armed; sent failure kept');
    else bump('J pause vs pre-send failure', `RE-ARMED (violation) ${rj.status} ${resynced} ${claimable.length}`);
  }
  // D: parallel workers.
  const due = (c) => c.query("select id from claim_due_postonce_tiktok_jobs(1000, '2104-01-01'::timestamptz, 25, interval '1 second')").then((r) => r.rows.map((x) => x.id));
  const [w1r, w2r] = await race(due, due);
  const ids = [...w1r.r, ...w2r.r];
  R['D parallel workers'] = { claimed: ids.length, distinct: new Set(ids).size };
  // H: 10 parallel connect-state creations per owner, 5 owners.
  const many = await Promise.all(Array.from({ length: 10 }, conn));
  for (let r = 0; r < 5; r++) {
    const o = await owner();
    await Promise.all(many.map((c, j) => c.query('select create_postonce_connect_state($1,$2,300)', [o.id, (hex(r, 2) + hex(j, 2)).padEnd(64, 'a')]).catch(() => null)));
    const count = (await admin.query('select count(*)::int n from postonce_connect_states where owner_user_id=$1', [o.id])).rows[0].n;
    bump('H 10 parallel state creates', count <= 5 ? `capped at ${count}` : `OVER LIMIT ${count} (violation)`);
  }
  for (const c of many) await c.end();

  // K: rollback stage 1 vs a PostOnce send in progress. If the send committed,
  // the direct-queue guard and that draft's claim must survive stage 1; the
  // direct path must refuse the draft. Each round re-applies 0095 afterwards.
  const RB = readFileSync(`${REPO}/supabase/rollbacks/0095_postonce_tiktok_provider.sql`, 'utf8');
  const stage1 = RB.slice(0, RB.indexOf('-- ===================== STAGE 2')).replace(/^begin;$|^commit;$/gm, '');
  const mig0095 = readFileSync(`${REPO}/supabase/migrations/0095_postonce_tiktok_provider.sql`, 'utf8');
  await admin.query("update postonce_tiktok_publish_queue set status='cancelled', claimed_at=null, claim_token=null, parked_status=null where first_sent_at is null and postonce_post_id is null and status not in ('cancelled','failed')");
  await admin.query('delete from postonce_tiktok_publish_queue where first_sent_at is not null or postonce_post_id is not null');
  await admin.query("delete from draft_tiktok_provider_claims where provider='postonce'");
  for (let r = 0; r < 20; r++) {
    const flip = r % 2 === 1;
    const o = await owner(); const d = await draft(o);
    const job = await queued(o, d);
    const send = (c) => c.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, o.id, job.claim_token]);
    const rollback1 = (c) => c.query(stage1);
    const [k1, k2] = await race(...swap(flip, send, rollback1));
    const sres = flip ? k2 : k1, rres = flip ? k1 : k2;
    const row = (await po(d))[0];
    const guard = (await admin.query("select count(*)::int n from pg_trigger where tgname='tiktok_publish_queue_provider_guard'")).rows[0].n;
    const cl = (await admin.query('select provider from draft_tiktok_provider_claims where draft_id=$1', [d.id])).rows[0]?.provider ?? null;
    let direct = 'n/a';
    if (row.first_sent_at) {
      direct = await syncDirect(o, d)(admin).then(() => 'ACCEPTED', (e) => (/claimed_by_postonce/.test(e.message) ? 'refused' : e.message));
    }
    if (!rres.ok) bump('K rollback stage 1 vs send', `ROLLBACK ERROR ${rres.e}`);
    else if (row.first_sent_at && (guard !== 1 || cl !== 'postonce' || direct !== 'refused')) bump('K rollback stage 1 vs send', `EXCLUSIVITY LOST (violation) g=${guard} c=${cl} d=${direct}`);
    else if (row.first_sent_at && sres.ok) bump('K rollback stage 1 vs send', 'send won; guard+claim kept; direct refused');
    else if (!row.first_sent_at && !sres.ok && row.status === 'cancelled' && guard === 0) bump('K rollback stage 1 vs send', 'rollback won; nothing sent; guard released');
    else bump('K rollback stage 1 vs send', `OTHER ${sres.ok} ${row.status} g=${guard}`);
    // Reset for the next round: clear this round's PostOnce state, re-apply 0095.
    await admin.query('delete from tiktok_publish_queue where draft_id=$1', [d.id]);
    await admin.query('delete from postonce_tiktok_publish_queue where draft_id=$1', [d.id]);
    await admin.query('delete from draft_tiktok_provider_claims where draft_id=$1', [d.id]);
    await admin.query(mig0095);
  }
  await c1.end(); await c2.end(); await admin.end();
} catch (e) { R.FIRST_ERROR = e.message; } finally { await pg.stop().catch(() => {}); }
console.log(JSON.stringify(R, null, 1));
let violations = JSON.stringify(R).match(/violation|OTHER|FIRST_ERROR/g)?.length ?? 0;
if (R['D parallel workers'] && R['D parallel workers'].claimed !== R['D parallel workers'].distinct) violations++;

// ---------------- rollback on real PostgreSQL ----------------
const ROLLBACK = readFileSync(`${REPO}/supabase/rollbacks/0095_postonce_tiktok_provider.sql`, 'utf8');
const out = {};
for (const [label, sendIt, port] of [['nothing sent', false, 55443], ['accepted row exists', true, 55444]]) {
  const pg = new EmbeddedPostgres({ databaseDir: tempDir(), user: 'postgres', password: 'local-only', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
  await pg.initialise(); await pg.start();
  const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'local-only', database: 'postgres' }); c.on('error', () => {}); await c.connect();
  try {
    await c.query('create extension if not exists pgcrypto'); await c.query(SCAFFOLD);
    const files = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql')).sort();
    const sql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
    for (const f of files) if (f < '0095') await c.query(sql(f));
    const snap = async () => (await c.query(`select (select string_agg(p.oid::regprocedure::text, ',' order by 1) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public') f,
      (select string_agg(tgrelid::regclass::text||':'||tgname, ',' order by 1) from pg_trigger where not tgisinternal) t,
      (select string_agg(table_name, ',' order by 1) from information_schema.tables where table_schema='public') tb`)).rows[0];
    const pre = await snap();
    await c.query(sql('0095_postonce_tiktok_provider.sql'));
    const id = randomUUID();
    await c.query('insert into auth.users(id) values($1)', [id]);
    const b = (await c.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id])).rows[0];
    await c.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + 'z'.repeat(32), 'acct_rb']);
    const conv = (await c.query('insert into mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0];
    const consent = { creatorOpenId: 'postonce:acct_rb', fingerprint: 'a'.repeat(64), settings: { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false } };
    const d = (await c.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta) values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c','2099-01-01T12:00:00Z','{}') returning id`, [id, conv.id])).rows[0];
    await c.query(`update mara_drafts set status='approved', content_meta = jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent)]);
    const dv = (await c.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
    const fields = JSON.stringify({ consent, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
    await c.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [id, d.id, dv.content_version, '2099-01-01T12:00:00Z', 'c', fields, 'voom-post-' + 'r'.repeat(32)]);
    if (sendIt) {
      await c.query("update postonce_tiktok_publish_queue set status='scheduled'");
      const [j] = (await c.query("select * from claim_due_postonce_tiktok_jobs(10,'2100-01-01'::timestamptz)")).rows;
      await c.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [j.id, id, j.claim_token]);
      await c.query("select record_postonce_tiktok_accepted($1,$2,'po_rb','processing')", [j.id, id]);
    }
    let err = null;
    try { await c.query(ROLLBACK); } catch (e) { err = e.message; await c.query('rollback').catch(() => {}); }
    const post = await snap();
    const stage1 = (await c.query("select count(*)::int n from pg_trigger where tgname in ('tiktok_publish_queue_provider_guard','mara_drafts_withdraw_unapproved_postonce_jobs','businesses_pause_postonce_tiktok_jobs')")).rows[0].n;
    const rowsLeft = err ? (await c.query('select status, postonce_post_id from postonce_tiktok_publish_queue')).rows : null;
    const guardKept = (await c.query("select count(*)::int n from pg_trigger where tgname='tiktok_publish_queue_provider_guard'")).rows[0].n === 1;
    out[label] = { rollbackError: err, existingTableTriggersLeft: stage1, guardKept, otherTriggersLeft: stage1 - (guardKept ? 1 : 0), catalogEqualsPre0095: post.f === pre.f && post.t === pre.t && post.tb === pre.tb, keptRows: rowsLeft };
  } catch (e) { out[label] = { FIRST_ERROR: e.message }; } finally { await c.end(); await pg.stop().catch(() => {}); }
}
console.log(JSON.stringify(out, null, 1));
const okNone = out['nothing sent'] && out['nothing sent'].rollbackError === null && out['nothing sent'].catalogEqualsPre0095 && out['nothing sent'].existingTableTriggersLeft === 0;
const okSent = out['accepted row exists'] && /postonce_rollback_blocked/.test(out['accepted row exists'].rollbackError ?? '')
  && out['accepted row exists'].guardKept === true && out['accepted row exists'].otherTriggersLeft === 0
  && out['accepted row exists'].keptRows?.length === 1;
if (!okNone || !okSent) violations++;
console.log(violations ? `FAIL: ${violations} violation(s)` : 'PASS: no violations');
process.exit(violations ? 1 : 0);
