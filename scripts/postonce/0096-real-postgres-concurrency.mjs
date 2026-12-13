// Migration 0096 — real PostgreSQL concurrency + rollback checks (opt-in, local only).
//
// Runs a throwaway embedded PostgreSQL on 127.0.0.1 with SYNTHETIC data only,
// applies every migration (0095 + 0096), races real connections through each
// 0096 invariant, then verifies the 0096 rollback on fresh clusters.
// No network beyond localhost; nothing outside the temp data directories,
// which are removed afterwards.
//
//   VOOM_PG_MODULES=/path/to/dir-with-embedded-postgres-and-pg \
//     node scripts/postonce/0096-real-postgres-concurrency.mjs
//
// Exits 1 on any invariant violation. Not part of `npm test`.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
if (!process.env.VOOM_PG_MODULES) { console.error('Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed.'); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, 'package.json'));
const EmbeddedPostgres = req('embedded-postgres').default ?? req('embedded-postgres');
const { Client } = req('pg');
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SCAFFOLD = readFileSync(`${REPO}/tests/helpers/pglite-supabase.mjs`, 'utf8').match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
const MIGRATIONS = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql')).sort();
const migSql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
const ROLLBACK_0096 = readFileSync(`${REPO}/supabase/rollbacks/0096_postonce_partner_contract.sql`, 'utf8');
const dirs = [];
const tempDir = () => { const d = mkdtempSync(path.join(tmpdir(), 'voom-0096-pg-')); dirs.push(d); return d; };

async function cluster(port, before = '0097') { // 0097 has its own script (0097-real-postgres-concurrency.mjs)
  const pg = new EmbeddedPostgres({ databaseDir: tempDir(), user: 'postgres', password: 'local-only', port, persistent: false,
    initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
  await pg.initialise(); await pg.start();
  const conn = async () => { const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'local-only', database: 'postgres' }); c.on('error', () => {}); await c.connect(); return c; };
  const admin = await conn();
  await admin.query('create extension if not exists pgcrypto');
  await admin.query(SCAFFOLD);
  for (const f of MIGRATIONS) if (f < before) await admin.query(migSql(f));
  return { pg, conn, admin };
}

const R = {};
const bump = (name, key) => { R[name] ??= {}; R[name][key] = (R[name][key] ?? 0) + 1; };
const AT = '2099-01-01T12:00:00.000Z';
const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (acct) => ({ version: 1, creatorOpenId: 'postonce:' + acct, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: 'a'.repeat(64), settings });
const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
const hex = (i, len) => String(i).padStart(len, '0');

const main = await cluster(55451);
let n = 0, k = 0;
function fixtures(admin) {
  async function owner() {
    const i = ++n, id = randomUUID(), acct = 'acct_' + i;
    await admin.query('insert into auth.users(id) values($1)', [id]);
    const b = (await admin.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id])).rows[0];
    await admin.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + hex(i, 32), acct]);
    const conv = (await admin.query('insert into mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0];
    return { id, i, acct, conv: conv.id };
  }
  /** A row synced, claimed and through the send gate (first_sent_at set). */
  async function sent(o) {
    const d = (await admin.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
      values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [o.id, o.conv, AT])).rows[0];
    await admin.query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [o.id, d.id, `${o.id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`]);
    await admin.query(`update mara_drafts set status='approved', approval_origin='user', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consentFor(o.acct))]);
    const dv = (await admin.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
    await admin.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [o.id, d.id, dv.content_version, AT, dv.content, fieldsFor(consentFor(o.acct)), 'voom-post-' + hex(++k, 32)]);
    const job = (await admin.query("select * from claim_due_postonce_tiktok_jobs(1000, '2100-01-01'::timestamptz) where draft_id=$1", [d.id])).rows[0];
    await admin.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, o.id, job.claim_token]);
    return { d, job };
  }
  const uncertainRow = async (o) => {
    const s = await sent(o);
    await admin.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [s.job.id, o.id, s.job.claim_token]);
    return s;
  };
  const acceptedRow = async (o, post) => {
    const s = await sent(o);
    await admin.query("select record_postonce_tiktok_accepted($1,$2,$3,'queued')", [s.job.id, o.id, post]);
    return s;
  };
  const age = async (id, interval) => {
    await admin.query('set session_replication_role = replica');
    await admin.query('update postonce_tiktok_publish_queue set first_sent_at = now() - $2::interval where id=$1', [id, interval]);
    await admin.query('set session_replication_role = origin');
  };
  const row = async (id) => (await admin.query('select * from postonce_tiktok_publish_queue where id=$1', [id])).rows[0];
  return { owner, sent, uncertainRow, acceptedRow, age, row };
}

const { admin, conn } = main;
try {
  const { owner, sent, uncertainRow, acceptedRow, age, row } = fixtures(admin);
  const c1 = await conn(), c2 = await conn();
  async function race(first, second) {
    await c1.query('begin'); await c2.query('begin');
    const settle = (p) => p.then((r) => ({ ok: true, r }), (e) => ({ ok: false, e: e.message }));
    const p1 = settle(first(c1)); await new Promise((r) => setTimeout(r, 5)); const p2 = settle(second(c2));
    const r1 = await p1; await c1.query(r1.ok ? 'commit' : 'rollback');
    const r2 = await p2; await c2.query(r2.ok ? 'commit' : 'rollback');
    return [r1, r2];
  }
  const claimIds = (now) => (c) => c.query('select id from claim_due_postonce_tiktok_jobs(1000, $1::timestamptz)', [now]).then((r) => r.rows.map((x) => x.id));

  for (let r = 0; r < 30; r++) {
    const flip = r % 2 === 1;
    // A: two workers race for an uncertain send just inside the window.
    let o = await owner();
    const a = await uncertainRow(o);
    await age(a.job.id, '19 hours 58 minutes');
    const [a1, a2] = await race(claimIds('2100-01-01'), claimIds('2100-01-01'));
    const got = [...(a1.r ?? []), ...(a2.r ?? [])].filter((id) => id === a.job.id).length;
    bump('A two workers, inside window', got === 1 ? 'exactly one claim' : `CLAIMED ${got}x (violation)`);

    // B: two workers race for an uncertain send past the window.
    o = await owner();
    const b = await uncertainRow(o);
    await age(b.job.id, '20 hours 2 minutes');
    const [b1, b2] = await race(claimIds('2100-01-01'), claimIds('2100-01-01'));
    const gotB = [...(b1.r ?? []), ...(b2.r ?? [])].filter((id) => id === b.job.id).length;
    const rb = await row(b.job.id);
    bump('B two workers, past window', gotB === 0 && rb.status === 'unresolved' && rb.failure_code === 'retry_window_expired' && rb.send_count === 1
      ? 'never claimed; unresolved once' : `VIOLATION claimed=${gotB} ${rb.status} ${rb.failure_code}`);

    // C: lease holder at the gate vs the window closing (gate is the final check).
    o = await owner();
    const cRow = await uncertainRow(o);
    const lease = (await admin.query("select * from claim_due_postonce_tiktok_jobs(1000, '2100-01-01'::timestamptz) where id=$1", [cRow.job.id])).rows[0];
    await age(cRow.job.id, '20 hours');
    const gate = await admin.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [lease.id, o.id, lease.claim_token]).then(() => 'SENT (violation)', (e) => e.message);
    bump('C gate after window', /retry_window_expired/.test(gate) ? 'gate refused' : gate);

    // D: concurrent target reads: published vs failed for the same row.
    o = await owner();
    const dRow = await acceptedRow(o, 'po_d_' + r);
    const pub = (c) => c.query("select record_postonce_tiktok_target_outcome($1,$2,$3,$4,'published')", [dRow.job.id, o.id, 'po_d_' + r, o.acct]);
    const fail = (c) => c.query("select record_postonce_tiktok_target_outcome($1,$2,$3,$4,'failed')", [dRow.job.id, o.id, 'po_d_' + r, o.acct]);
    await race(...(flip ? [fail, pub] : [pub, fail]));
    const rd = await row(dRow.job.id);
    if (rd.status === 'published' && rd.publish_evidence === 'target_published' && rd.postonce_target_status === 'published') bump('D published vs failed', 'published (consistent)');
    else if (rd.status === 'failed' && rd.publish_evidence === null && rd.failure_code === 'provider_failed') bump('D published vs failed', 'failed (consistent)');
    else bump('D published vs failed', `INCONSISTENT (violation) ${rd.status} ${rd.publish_evidence}`);

    // D2: wrong-target 'published' vs correct-target 'processing'.
    o = await owner();
    const d2 = await acceptedRow(o, 'po_d2_' + r);
    const wrong = (c) => c.query("select record_postonce_tiktok_target_outcome($1,$2,$3,'acct_other','published')", [d2.job.id, o.id, 'po_d2_' + r]);
    const right = (c) => c.query("select record_postonce_tiktok_target_outcome($1,$2,$3,$4,'processing')", [d2.job.id, o.id, 'po_d2_' + r, o.acct]);
    const [w1, w2] = await race(...(flip ? [right, wrong] : [wrong, right]));
    const wres = flip ? w2 : w1;
    const rd2 = await row(d2.job.id);
    bump('D2 wrong target vs right target', !wres.ok && /target_account_mismatch/.test(wres.e) && rd2.status === 'provider_processing'
      ? 'wrong target refused; still processing' : `VIOLATION ${wres.ok} ${rd2.status}`);

    // E: two different late references race; F: the same reference twice.
    o = await owner();
    const e = await acceptedRow(o, 'po_e_' + r);
    await admin.query("select record_postonce_tiktok_target_outcome($1,$2,$3,$4,'published')", [e.job.id, o.id, 'po_e_' + r, o.acct]);
    const ref = (id) => (c) => c.query('select attach_postonce_tiktok_platform_ref($1,$2,$3,$4,$5,null) s', [e.job.id, o.id, 'po_e_' + r, o.acct, id]).then((x) => x.rows[0].s);
    const [e1, e2] = await race(ref('73000000000000001' + hex(r, 2)), ref('73000000000000002' + hex(r, 2)));
    const re = await row(e.job.id);
    const winners = [e1, e2].filter((x) => x.ok && x.r === 'attached').length;
    const conflicts = [e1, e2].filter((x) => !x.ok && /platform_ref_conflict/.test(x.e)).length;
    bump('E different late refs', winners === 1 && conflicts === 1 && [e1, e2].some((x) => x.ok && re.platform_post_ref)
      ? 'one attached, other conflict' : `VIOLATION w=${winners} c=${conflicts} ${re.platform_post_ref}`);
    const [f1, f2] = await race(ref(re.platform_post_ref), ref(re.platform_post_ref));
    bump('F same late ref twice', f1.ok && f2.ok && [f1.r, f2.r].every((x) => x === 'unchanged') ? 'both unchanged' : `VIOLATION ${JSON.stringify([f1, f2])}`);

    // G: published proof vs a stale worker's late acceptance replay.
    o = await owner();
    const g = await acceptedRow(o, 'po_g_' + r);
    await race(
      (c) => c.query("select record_postonce_tiktok_target_outcome($1,$2,$3,$4,'published')", [g.job.id, o.id, 'po_g_' + r, o.acct]),
      (c) => c.query("select record_postonce_tiktok_accepted($1,$2,$3,'queued')", [g.job.id, o.id, 'po_g_' + r]));
    const rg = await row(g.job.id);
    bump('G publish vs acceptance replay', rg.status === 'published' && rg.postonce_post_id === 'po_g_' + r ? 'published, post id kept' : `VIOLATION ${rg.status}`);
  }

  // H: 12 deliveries of the same webhook event at once, 10 events.
  const many = await Promise.all(Array.from({ length: 12 }, conn));
  const claimOn = (c, id, type) => c.query("select result, lease_token from claim_postonce_webhook_event($1,$2,now())", [id, type])
    .then((x) => x.rows[0], (er) => ({ result: 'ERR ' + er.message }));
  const finishOn = (c, id, token, outcome, owner = null, post = null, account = null) =>
    c.query('select finish_postonce_webhook_event($1,$2,$3,$4,$5,$6) ok', [id, token, outcome, owner, post, account])
      .then(() => 'finished', (er) => er.message);
  for (let e = 0; e < 10; e++) {
    const id = 'evt_race_' + e;
    const res = await Promise.all(many.map((c) => claimOn(c, id, 'post.published')));
    const news = res.filter((x) => x.result === 'new');
    bump('H 12 concurrent deliveries of one event', news.length === 1 && news[0].lease_token
      && res.every((x) => ['new', 'in_progress'].includes(x.result)) && res.filter((x) => x.lease_token).length === 1
      ? 'exactly one lease' : `VIOLATION ${res.map((x) => x.result).join(',')}`);
    // All 12 try to finish with their own (mostly null) tokens: only the lease holder succeeds.
    const fin = await Promise.all(many.map((c, i) => finishOn(c, id, res[i].lease_token, 'outcome_' + i)));
    const okCount = fin.filter((x) => x === 'finished').length;
    const outcome = (await admin.query('select outcome from postonce_webhook_events where event_id=$1', [id])).rows[0].outcome;
    bump('H only the lease holder finishes', okCount === 1 && outcome === 'outcome_' + res.findIndex((x) => x.result === 'new')
      ? 'one outcome, from the holder' : `VIOLATION ok=${okCount} ${outcome}`);
    const again = await Promise.all(many.slice(0, 4).map((c) => claimOn(c, id, 'post.published')));
    bump('H redelivery after processing', again.every((x) => x.result === 'duplicate' && !x.lease_token) ? 'all duplicate' : `VIOLATION ${again.map((x) => x.result).join(',')}`);
  }
  // I: lease expiry: 8 concurrent redeliveries of an unfinished event re-claim it exactly once, with a new token.
  for (let e = 0; e < 5; e++) {
    const id = 'evt_lease_' + e;
    const first = await claimOn(admin, id, 'post.failed');
    await admin.query("update postonce_webhook_events set claimed_at = now() - interval '10 minutes' where event_id=$1", [id]);
    const res = await Promise.all(many.slice(0, 8).map((c) => claimOn(c, id, 'post.failed')));
    const retries = res.filter((x) => x.result === 'retry');
    bump('I lease expired, 8 redeliveries', retries.length === 1 && retries[0].lease_token !== first.lease_token
      && res.every((x) => ['retry', 'in_progress'].includes(x.result)) ? 'exactly one re-claim, new token' : `VIOLATION ${res.map((x) => x.result).join(',')}`);
    const stale = await finishOn(admin, id, first.lease_token, 'stale_outcome');
    bump('I stale holder after takeover', /claim_stale/.test(stale) ? 'refused' : `VIOLATION ${stale}`);
  }
  // K: lease takeover race — stale worker A finishes while a redelivery re-claims.
  for (let e = 0; e < 30; e++) {
    const id = 'evt_take_' + e;
    const first = await claimOn(admin, id, 'post.published');
    await admin.query("update postonce_webhook_events set claimed_at = now() - interval '10 minutes' where event_id=$1", [id]);
    const aFinish = (c) => c.query('select finish_postonce_webhook_event($1,$2,$3) ok', [id, first.lease_token, 'from_a']);
    const bClaim = (c) => c.query("select result, lease_token from claim_postonce_webhook_event($1,'post.published',now())", [id]).then((x) => x.rows[0]);
    const [k1, k2] = await race(...(e % 2 ? [bClaim, aFinish] : [aFinish, bClaim]));
    const aRes = e % 2 ? k2 : k1, bRes = e % 2 ? k1 : k2;
    const ev = (await admin.query('select outcome, processed_at, claim_token from postonce_webhook_events where event_id=$1', [id])).rows[0];
    if (aRes.ok && bRes.ok && bRes.r.result === 'duplicate' && ev.outcome === 'from_a') bump('K stale finish vs re-claim', 'A finished first; B sees duplicate');
    else if (!aRes.ok && /claim_stale/.test(aRes.e) && bRes.ok && bRes.r.result === 'retry' && ev.processed_at === null && ev.claim_token === bRes.r.lease_token) bump('K stale finish vs re-claim', 'B took over; A refused');
    else bump('K stale finish vs re-claim', `VIOLATION a=${JSON.stringify(aRes)} b=${JSON.stringify(bRes)} ${ev.outcome}`);
  }
  // L: cross-tenant attribution races: A's post + B's account never binds; the legitimate finish wins alone.
  for (let e = 0; e < 20; e++) {
    const oa = await owner(), ob = await owner();
    await acceptedRow(oa, 'po_ten_' + e);
    const id = 'evt_ten_' + e;
    const lease = await claimOn(admin, id, 'post.published');
    const mixed = (c) => c.query('select finish_postonce_webhook_event($1,$2,$3,$4,$5,$6) ok', [id, lease.lease_token, 'mixed', e % 2 ? ob.id : oa.id, 'po_ten_' + e, ob.acct]);
    const legit = (c) => c.query('select finish_postonce_webhook_event($1,$2,$3,$4,$5,$6) ok', [id, lease.lease_token, 'legit', oa.id, 'po_ten_' + e, oa.acct]);
    const [l1, l2] = await race(...(e % 2 ? [legit, mixed] : [mixed, legit]));
    const mRes = e % 2 ? l2 : l1, gRes = e % 2 ? l1 : l2;
    const ev = (await admin.query('select outcome, owner_user_id, postonce_account_id from postonce_webhook_events where event_id=$1', [id])).rows[0];
    bump('L mixed-tenant vs legitimate finish', !mRes.ok && /owner_mismatch|already_processed/.test(mRes.e) && gRes.ok
      && ev.outcome === 'legit' && ev.owner_user_id === oa.id && ev.postonce_account_id === oa.acct
      ? 'mixed refused; owner A bound to A only' : `VIOLATION m=${JSON.stringify(mRes)} ${JSON.stringify(ev)}`);
  }
  for (const c of many) await c.end();
  // J: two full worker runs in parallel over many due rows: no row claimed twice.
  for (let i = 0; i < 40; i++) { const o = await owner(); const s = await uncertainRow(o); if (i % 3 === 0) await age(s.job.id, '20 hours 5 minutes'); }
  // Creating each row claimed the earlier ones; their leases lapse by the next run.
  const [j1, j2] = await race(claimIds('2100-01-02'), claimIds('2100-01-02'));
  const ids = [...j1.r, ...j2.r];
  const expiredClaimed = (await admin.query("select count(*)::int n from postonce_tiktok_publish_queue where id = any($1) and failure_code='retry_window_expired'", [ids])).rows[0].n;
  R['J parallel worker runs'] = { claimed: ids.length, distinct: new Set(ids).size, expiredClaimed };
  await c1.end(); await c2.end();
} catch (e) { R.FIRST_ERROR = e.message; } finally { await admin.end().catch(() => {}); await main.pg.stop().catch(() => {}); }
console.log(JSON.stringify(R, null, 1));
let violations = JSON.stringify(R).match(/violation|VIOLATION|INCONSISTENT|OTHER|FIRST_ERROR|SENT \(/g)?.length ?? 0;
if (!R['J parallel worker runs'] || R['J parallel worker runs'].claimed !== R['J parallel worker runs'].distinct || R['J parallel worker runs'].expiredClaimed !== 0) violations++;

// ---------------- 0096 rollback on real PostgreSQL ----------------
const snapshot = async (c) => (await c.query(`select
  (select string_agg(x, '|' order by x) from (select p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text,'') x
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f') s) f,
  (select string_agg(x, '|' order by x) from (select tgrelid::regclass::text||':'||tgname x from pg_trigger where not tgisinternal) s) t,
  (select string_agg(x, '|' order by x) from (select table_name::text x from information_schema.tables where table_schema='public') s) tb,
  (select string_agg(x, '|' order by x) from (select column_name||':'||data_type||':'||is_nullable x from information_schema.columns where table_name='postonce_tiktok_publish_queue') s) qc,
  (select string_agg(x, '|' order by x) from (select conname||' '||pg_get_constraintdef(oid) x from pg_constraint where conrelid=to_regclass('public.postonce_tiktok_publish_queue')) s) qk`)).rows[0];
const out = {};
try {
  const base = await cluster(55452, '0096');
  const expected = await snapshot(base.admin);
  await base.admin.end(); await base.pg.stop();
  const clean = await cluster(55453);
  await clean.admin.query(ROLLBACK_0096);
  const got = await snapshot(clean.admin);
  out['clean rollback equals 0095 catalog'] = Object.keys(expected).every((key) => expected[key] === got[key]);
  if (process.env.DEBUG_CATALOG) for (const key of Object.keys(expected)) if (expected[key] !== got[key]) {
    const a = new Set(String(expected[key]).split('|')), b = new Set(String(got[key]).split('|'));
    out['diff_' + key] = { onlyIn0095: [...a].filter((x) => !b.has(x)), onlyAfterRollback: [...b].filter((x) => !a.has(x)) };
  }
  // Re-applying 0096 after rollback works (forward again).
  await clean.admin.query(migSql('0096_postonce_partner_contract.sql'));
  out['re-apply after rollback'] = true;
  await clean.admin.end(); await clean.pg.stop();
} catch (e) { out.FIRST_ERROR = e.message; }
// M: rollback with possibly-delivered sends present, raced against a worker claim.
try {
  for (let round = 0; round < 6; round++) {
    const cl = await cluster(55454 + round);
    const f = fixtures(cl.admin);
    const o = await f.owner();
    const acc = await f.acceptedRow(o, 'po_m_' + round);
    const old = await f.uncertainRow(o);
    const fresh = await f.uncertainRow(o);
    const live = await f.sent(o);
    // Settle rows re-claimed by later setup claims back to send_uncertain, then age one past 24 h.
    for (const s of [old, fresh]) {
      const r = await f.row(s.job.id);
      if (r.status === 'sending') await cl.admin.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [r.id, o.id, r.claim_token]);
    }
    await f.age(old.job.id, '25 hours');
    const claimsBefore = (await cl.admin.query('select draft_id, provider from draft_tiktok_provider_claims order by 1')).rows;
    const w = await cl.conn(), rb = await cl.conn();
    const worker = w.query("select id, owner_user_id, claim_token, first_sent_at from claim_due_postonce_tiktok_jobs(1000, '2200-01-01'::timestamptz)").then((x) => x.rows, (e) => 'ERR ' + e.message);
    const rollback = round % 2 ? rb.query(ROLLBACK_0096).then(() => 'ok', (e) => e.message) : new Promise((r) => setTimeout(r, 3)).then(() => rb.query(ROLLBACK_0096)).then(() => 'ok', (e) => e.message);
    const [claimed, rbRes] = await Promise.all([worker, rollback]);
    // After the rollback, 0095's worker at any clock.
    const after = [];
    for (const now of ['2100-01-01', '2100-01-03', '2200-01-01']) {
      after.push(...(await cl.admin.query('select id, first_sent_at from claim_due_postonce_tiktok_jobs(1000, $1::timestamptz)', [now])).rows);
    }
    const states = {};
    for (const [k, s] of Object.entries({ old, fresh, live })) { const r = await f.row(s.job.id); states[k] = `${r.status}/${r.failure_code}`; }
    const accRow = await f.row(acc.job.id);
    const claimsAfter = (await cl.admin.query('select draft_id, provider from draft_tiktok_provider_claims order by 1')).rows;
    const reclaimed = after.filter((x) => x.first_sent_at !== null).length;
    // A worker that claimed just before the rollback can no longer pass the send gate.
    let gateOpened = 0;
    for (const j of Array.isArray(claimed) ? claimed.filter((x) => x.first_sent_at !== null) : []) {
      await cl.admin.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [j.id, j.owner_user_id, j.claim_token]).then(() => { gateOpened++; }, () => {});
    }
    const ok = rbRes === 'ok' && reclaimed === 0 && gateOpened === 0
      && Object.values(states).every((v) => v === 'unresolved/rollback_retry_disabled' || v === 'unresolved/retry_window_expired')
      && accRow.status === 'provider_processing' && accRow.postonce_post_id === 'po_m_' + round
      && JSON.stringify(claimsAfter) === JSON.stringify(claimsBefore);
    bump('M rollback vs worker, sends present (incl. 25 h old)', ok ? 'no re-send possible; evidence kept'
      : `VIOLATION rb=${rbRes} reclaimed=${reclaimed} gate=${gateOpened} ${JSON.stringify(states)} acc=${accRow.status} claimedDuring=${Array.isArray(claimed) ? claimed.length : claimed}`);
    await w.end(); await rb.end(); await cl.admin.end(); await cl.pg.stop();
  }
} catch (e) { out.M_FIRST_ERROR = e.message; }
out.M = R['M rollback vs worker, sends present (incl. 25 h old)'];
console.log(JSON.stringify(out, null, 1));
if (out['clean rollback equals 0095 catalog'] !== true || out['re-apply after rollback'] !== true) violations++;
if (out.M_FIRST_ERROR || !out.M || Object.keys(out.M).some((k) => /VIOLATION/.test(k)) || out.M['no re-send possible; evidence kept'] !== 6) violations++;
for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(violations ? `FAIL: ${violations} violation(s)` : 'PASS: no violations');
process.exit(violations ? 1 : 0);
