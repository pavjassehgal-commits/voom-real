// Migration 0098 — real PostgreSQL concurrency + rollback checks (opt-in, local only).
//
// Throwaway embedded PostgreSQL on 127.0.0.1, SYNTHETIC data only, every
// migration applied (0095–0098). Real connections race the 0098 invariants:
//   A  8 connections claim the ONE authorized row at once: exactly one claim.
//   B  8 connections grant 8 different eligible rows at once: exactly one live grant.
//   C  emergency stop vs a send gate in progress: the stop waits for the gate's
//      commit, then every later gate and claim is refused.
//   D  revocation vs a send gate in progress: same ordering on the authorization.
//   E  the general claim across an authorized and an unauthorized tenant: only
//      the authorized row is claimed; a forced lease on the other is refused at
//      the gate, concurrently with the authorized send.
//   F  free-running: 8 workers claim → bind → gate the authorized row in a loop:
//      the row is marked sent exactly once.
//   H  8 connections loop the GENERAL claim → bind → gate (stop released, one
//      live authorization, claim times far past every stale and retry window):
//      every unauthorized row in the cluster stays byte-identical.
// Then the 0098 rollback on a fresh cluster: refused under a live lease,
// applied once the lease is stale, restoring the 0097 gate.
// No network beyond localhost; temp directories are removed.
//
//   VOOM_PG_MODULES=/path/to/dir-with-embedded-postgres-and-pg \
//     node scripts/postonce/0098-real-postgres-concurrency.mjs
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
const MIGRATIONS = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql')).sort();
const migSql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
const ROLLBACK_0098 = readFileSync(`${REPO}/supabase/rollbacks/0098_postonce_single_send_authorization.sql`, 'utf8');
const dirs = [];
const tempDir = () => { const d = mkdtempSync(path.join(tmpdir(), 'voom-0098-pg-')); dirs.push(d); return d; };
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

const main = await cluster(55498);
{
  const { admin, conn } = main;
  const F = fixtures(admin);
  const c1 = await conn(), c2 = await conn();
  const pool = await Promise.all(Array.from({ length: 8 }, conn));
  const release = () => admin.query("select set_postonce_tiktok_emergency_stop(false,'test_release')");
  await release();

  for (let r = 0; r < 10; r++) {
    // A. 8 concurrent targeted claims of the one authorized row: exactly one claim.
    {
      const q = await F.queued(await F.owner()); const id = await F.grantOnly(q);
      const res = await Promise.all(pool.map((c) => settle(c.query(CLAIM_AUTH, [id, NOW]))));
      const claims = res.filter((x) => x.ok && x.r.rows.length === 1).length;
      bump('A 8 targeted claims', claims === 1 && res.every((x) => x.ok) && (await row(admin, q.row.id)).attempts === 1
        ? 'exactly one claim' : `VIOLATION claims=${claims} ${JSON.stringify(res.filter((x) => !x.ok).map((x) => x.e))}`);
    }
    // B. 8 concurrent grants for 8 eligible rows: exactly one live authorization.
    {
      await admin.query("select revoke_postonce_tiktok_send_authorization(id,'round_reset') from postonce_tiktok_send_authorizations where revoked_at is null");
      const qs = [];
      for (let i = 0; i < 8; i++) qs.push(await F.queued(await F.owner()));
      const res = await Promise.all(pool.map((c, i) => settle(c.query(GRANT, F.grantArgs(qs[i])))));
      const live = (await admin.query('select count(*)::int n from postonce_tiktok_send_authorizations where revoked_at is null')).rows[0].n;
      const ok = res.filter((x) => x.ok).length;
      bump('B 8 concurrent grants', ok === 1 && live === 1 && res.filter((x) => !x.ok).every((x) => /authorization_exists/.test(x.e))
        ? 'exactly one live grant' : `VIOLATION ok=${ok} live=${live} ${JSON.stringify(res.filter((x) => !x.ok).map((x) => x.e))}`);
    }
    // C. Emergency stop vs a gate in progress (forced interleaving).
    {
      const q = await F.queued(await F.owner()); const id = await F.grantOnly(q);
      const job = (await admin.query(CLAIM_AUTH, [id, NOW])).rows[0];
      await admin.query(BIND, F.bindArgs(q, job));
      await c1.query('begin');
      const gate = await settle(c1.query(GATE, [job.id, q.o.id, job.claim_token]));
      const stop = await blocked(c2.query("select set_postonce_tiktok_emergency_stop(true,'test_engage')"));
      await c1.query('commit');
      const stopped = await settle(stop.out);
      const q2 = await F.queued(await F.owner()); const id2 = await F.grantOnly(q2);
      const claimAfter = await settle(admin.query(CLAIM_AUTH, [id2, NOW]));
      const gateAfter = await settle(admin.query(GATE, [job.id, q.o.id, job.claim_token]));
      bump('C stop vs gate in progress', gate.ok && stop.waiting && stopped.ok && (await row(admin, job.id)).first_sent_at
        && !claimAfter.ok && /emergency_stop/.test(claimAfter.e) && !gateAfter.ok && /emergency_stop/.test(gateAfter.e)
        ? 'stop waited for the commit, then refused everything' : `VIOLATION gate=${gate.ok} waiting=${stop.waiting} after=${claimAfter.e}/${gateAfter.e}`);
      await release();
    }
    // D. Revocation vs a gate in progress (forced interleaving).
    {
      const q = await F.queued(await F.owner()); const id = await F.grantOnly(q);
      const job = (await admin.query(CLAIM_AUTH, [id, NOW])).rows[0];
      await admin.query(BIND, F.bindArgs(q, job));
      await c1.query('begin');
      const gate = await settle(c1.query(GATE, [job.id, q.o.id, job.claim_token]));
      const rev = await blocked(c2.query("select revoke_postonce_tiktok_send_authorization($1,'test_revoke') ok", [id]));
      await c1.query('commit');
      const revoked = await settle(rev.out);
      const a = (await admin.query('select * from postonce_tiktok_send_authorizations where id=$1', [id])).rows[0];
      const retry = await settle(admin.query(GATE, [job.id, q.o.id, job.claim_token]));
      bump('D revoke vs gate in progress', gate.ok && rev.waiting && revoked.ok && a.queue_id === job.id && a.revoked_at
        && !retry.ok && /send_not_authorized/.test(retry.e)
        ? 'revoke waited; bound then revoked; retry refused' : `VIOLATION gate=${gate.ok} waiting=${rev.waiting} retry=${retry.e}`);
    }
    // E. General claim across tenants + a forced lease on the unauthorized row, gated concurrently.
    {
      const qa = await F.queued(await F.owner()); const qb = await F.queued(await F.owner());
      await F.grantOnly(qa);
      const before = await snap(admin, qb.row.id);
      const claimed = (await admin.query('select * from claim_due_postonce_tiktok_jobs(1000,$1::timestamptz)', [NOW])).rows;
      const untouched = (await snap(admin, qb.row.id)) === before;
      // Force a lease on B as a rogue worker would (superuser, triggers off), then race both gates.
      await admin.query('set session_replication_role = replica');
      const jb = (await admin.query("update postonce_tiktok_publish_queue set status='sending', claim_token=gen_random_uuid(), claimed_at=now() where id=$1 returning *", [qb.row.id])).rows[0];
      await admin.query('set session_replication_role = origin');
      const ja = claimed.find((j) => j.id === qa.row.id);
      await admin.query(BIND, F.bindArgs(qa, ja)); await admin.query(BIND, F.bindArgs(qb, jb));
      const [ra, rb] = await Promise.all([settle(pool[0].query(GATE, [ja.id, ja.owner_user_id, ja.claim_token])), settle(pool[1].query(GATE, [jb.id, jb.owner_user_id, jb.claim_token]))]);
      const a = await row(admin, qa.row.id), b = await row(admin, qb.row.id);
      bump('E authorized vs unauthorized tenant', claimed.length === 1 && claimed[0].id === qa.row.id && untouched
        && ra.ok && a.first_sent_at && !rb.ok && /send_not_authorized/.test(rb.e) && !b.first_sent_at
        ? 'only the authorized row claimed and sent' : `VIOLATION claimed=${claimed.map((j) => j.id)} untouched=${untouched} b=${rb.e}`);
      await admin.query('set session_replication_role = replica');
      await admin.query("update postonce_tiktok_publish_queue set status='cancelled', claim_token=null, claimed_at=null where id=$1", [qb.row.id]);
      await admin.query('set session_replication_role = origin');
    }
    // F. Free-running: 8 workers claim → bind → gate the authorized row.
    {
      const q = await F.queued(await F.owner()); const id = await F.grantOnly(q);
      const passes = await Promise.all(pool.map(async (c) => {
        const claimed = await settle(c.query(CLAIM_AUTH, [id, NOW]));
        if (!claimed.ok || !claimed.r.rows[0]) return 0;
        const job = claimed.r.rows[0];
        const bound = await settle(c.query(BIND, F.bindArgs(q, job)));
        if (!bound.ok) return 0;
        return (await settle(c.query(GATE, [job.id, q.o.id, job.claim_token]))).ok ? 1 : 0;
      }));
      const x = await row(admin, q.row.id);
      const total = passes.reduce((s, v) => s + v, 0);
      bump('F 8 free-running workers', total === 1 && x.send_count === 1 ? 'marked sent exactly once' : `VIOLATION passes=${total} send_count=${x.send_count}`);
    }
  }
  // H. Every unauthorized row in the cluster (hundreds, from all rounds above, in every
  // state: scheduled, sending, send_uncertain, provider_processing, cancelled...) stays
  // byte-identical while 8 connections loop the GENERAL claim → bind → gate.
  {
    // Give some unauthorized rows the states the old 0096 global housekeeping would have rewritten.
    const extra = [];
    for (let i = 0; i < 4; i++) extra.push(await F.queued(await F.owner()));
    await admin.query('set session_replication_role = replica');
    await admin.query("update postonce_tiktok_publish_queue set status='send_uncertain', first_sent_at=now()-interval '21 hours', send_count=1 where id=$1", [extra[0].row.id]);
    await admin.query("update postonce_tiktok_publish_queue set status='sending', claim_token=gen_random_uuid(), claimed_at=now()-interval '3 hours', attempts=5 where id=$1", [extra[1].row.id]);
    await admin.query("update postonce_tiktok_publish_queue set status='send_uncertain', first_sent_at=now()-interval '1 hour', send_count=1, attempts=5 where id=$1", [extra[2].row.id]);
    await admin.query('set session_replication_role = origin');
    const q = await F.queued(await F.owner()); await F.grantOnly(q);
    const all = async () => (await admin.query('select id, to_jsonb(x)::text j from postonce_tiktok_publish_queue x where id <> $1 order by id', [q.row.id])).rows;
    const before = await all();
    const claimedIds = new Set();
    let gatesPassed = 0;
    await Promise.all(pool.map(async (c, w) => {
      for (let i = 0; i < 10; i++) {
        const at = new Date(Date.parse(NOW) + (w * 10 + i) * 20 * 60 * 1000).toISOString();
        const claimed = await settle(c.query('select * from claim_due_postonce_tiktok_jobs(1000,$1::timestamptz)', [at]));
        if (!claimed.ok) continue;
        for (const job of claimed.r.rows) {
          claimedIds.add(job.id);
          if ((await settle(c.query(BIND, F.bindArgs(q, job)))).ok && (await settle(c.query(GATE, [job.id, q.o.id, job.claim_token]))).ok) gatesPassed++;
        }
      }
    }));
    const after = await all();
    const changed = after.filter((r, i) => r.id !== before[i]?.id || r.j !== before[i].j).length;
    bump('H unauthorized rows under 8 looping general workers', after.length === before.length && changed === 0
      && [...claimedIds].every((id) => id === q.row.id) && gatesPassed >= 1
      ? `all ${before.length} unauthorized rows byte-identical; only the authorized row claimed`
      : `VIOLATION changed=${changed} claimed=${[...claimedIds].length} gates=${gatesPassed}`);
  }
  for (const c of [c1, c2, ...pool]) await c.end();
  await admin.end();
  await main.pg.stop();
}

// Rollback on a fresh cluster: refused under a live lease; applied once stale.
{
  const fresh = await cluster(55499);
  const { admin, conn } = fresh;
  const F = fixtures(admin);
  await admin.query("select set_postonce_tiktok_emergency_stop(false,'test_release')");
  const q = await F.queued(await F.owner()); const id = await F.grantOnly(q);
  await admin.query("update postonce_tiktok_publish_queue set scheduled_at = now() - interval '1 minute' where id=$1", [q.row.id]);
  const job = (await admin.query('select * from claim_authorized_postonce_tiktok_send($1)', [id])).rows[0];
  const r = await conn();
  const first = await settle(r.query(ROLLBACK_0098));
  if (!first.ok) await r.query('rollback');
  const stillThere = (await admin.query("select count(*)::int n from pg_class where relname='postonce_tiktok_send_authorizations'")).rows[0].n;
  bump('G rollback under a live lease', !first.ok && /active_lease/.test(first.e) && stillThere === 1 ? 'refused; nothing changed' : `VIOLATION ${JSON.stringify(first)}`);
  await admin.query("update postonce_tiktok_publish_queue set claimed_at = now() - interval '2 hours' where id=$1", [job.id]);
  const second = await settle(r.query(ROLLBACK_0098));
  const gone = (await admin.query("select count(*)::int n from pg_proc where proname in ('begin_postonce_tiktok_send_0097','claim_due_postonce_tiktok_jobs_0096','claim_authorized_postonce_tiktok_send')")).rows[0].n;
  bump('G rollback once stale', second.ok && gone === 0 ? 'applied; 0097 gate and 0096 claim restored' : `VIOLATION ${JSON.stringify(second)} gone=${gone}`);
  await r.end(); await admin.end(); await fresh.pg.stop();
}

for (const d of dirs) rmSync(d, { recursive: true, force: true });
console.log(JSON.stringify(R, null, 2));
console.log(violations ? `VIOLATIONS: ${violations}` : 'NO VIOLATIONS');
process.exit(violations ? 1 : 0);
