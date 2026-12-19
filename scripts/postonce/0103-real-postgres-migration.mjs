// Migration 0103 — real PostgreSQL forward + rollback checks (opt-in, local only).
//
// Throwaway embedded PostgreSQL on 127.0.0.1, SYNTHETIC data only. History is
// Production's order: 0001–0100, then 0101 (QA-SEC-001; its exact statements
// are reproduced below because the file exists only in the Production ledger),
// then 0102 (Instagram granted scopes). Then:
//   1  0103's guards: refused (no change) with the stop released, and on a
//      drifted function definition.
//   2  0103 forward: ONLY the two functions' bodies change (md5(prosrc) equals
//      the builder's); every other function, ACL, table, column, constraint,
//      policy, trigger and index is byte-identical — including 0101's
//      businesses privileges and 0102's objects.
//   3  behaviour: public / followers / friends rows with interactions on and
//      commercial disclosures are grantable; a missing setting of any kind and
//      branded content + private are refused; begin_postonce_tiktok_send
//      refuses a row whose settings went missing after the grant.
//   4  rollback guards: refused under a live authorization, with the stop
//      released, and on drift.
//   5  rollback: the schema is byte-identical to before 0103; a
//      possibly-delivered public row becomes 'unresolved'; public grants are
//      refused again. Re-applying 0103 reproduces the post-0103 schema.
//
//   VOOM_PG_MODULES=/path/to/dir-with-embedded-postgres-and-pg \
//     node scripts/postonce/0103-real-postgres-migration.mjs
//
// Exit 0 = every check passed; 1 = a check failed; 2 = setup error. Not part of `npm test`.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HASHES } from './build-0103.mjs';
import { fakeSignedUrl } from '../../tests/helpers/postonce-media.mjs';

if (!process.env.VOOM_PG_MODULES) { console.error('Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed.'); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, 'package.json'));
const EmbeddedPostgres = req('embedded-postgres').default ?? req('embedded-postgres');
const { Client } = req('pg');
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SCAFFOLD = readFileSync(`${REPO}/tests/helpers/pglite-supabase.mjs`, 'utf8').match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
const MIGRATIONS = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql')).sort();
const migSql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
const M0103 = '0103_postonce_public_send_authorization.sql';
const ROLLBACK_0103 = readFileSync(`${REPO}/supabase/rollbacks/${M0103}`, 'utf8');
// 0101_businesses_authenticated_privileges.sql as applied to Production (sha256 bf4503f3…).
const SQL_0101 = `BEGIN;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
ON TABLE public.businesses FROM authenticated;
COMMIT;`;

const dirs = [];
const results = [];
const check = (name, ok, detail = '') => { results.push({ ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };
const codeOf = async (p) => { try { await p; return 'ok'; } catch (e) { return String(e.message); } };
const H = 3600 * 1000;
const AT = '2099-01-01T12:00:00.000Z';
const FP = 'a'.repeat(64);
const GRANT = 'select grant_postonce_tiktok_send_authorization($1,$2,$3,$4,$5,$6,$7) id';
const port = 55500 + Math.floor(Math.random() * 300);
const pg = new EmbeddedPostgres({ databaseDir: (() => { const d = mkdtempSync(path.join(tmpdir(), 'voom-0103-pg-')); dirs.push(d); return d; })(),
  user: 'postgres', password: 'local-only', port, persistent: false,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });

/** Everything 0103 could conceivably touch, in a stable text form. */
const SNAPSHOT = `
  select 'fn:' || p.oid::regprocedure::text k,
         md5(p.prosrc) || '|' || coalesce(p.proacl::text, '') || '|' || p.prosecdef || '|' || coalesce(array_to_string(p.proconfig, ','), '')
           || '|' || pg_get_userbyid(p.proowner) v
    from pg_proc p where p.pronamespace = 'public'::regnamespace
  union all select 'rel:' || c.relname, c.relkind::text || '|' || coalesce(c.relacl::text, '') || '|' || c.relrowsecurity || '|' || pg_get_userbyid(c.relowner)
    from pg_class c where c.relnamespace = 'public'::regnamespace
  union all select 'col:' || c.relname || '.' || a.attname, format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
    from pg_attribute a join pg_class c on c.oid = a.attrelid left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped
  union all select 'con:' || conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace
  union all select 'pol:' || tablename || '.' || policyname, coalesce(qual, '') || '|' || coalesce(with_check, '') || '|' || array_to_string(roles, ',') || '|' || cmd
    from pg_policies where schemaname = 'public'
  union all select 'trg:' || tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal and tgrelid::regclass::text not like '%.%'
  union all select 'idx:' || indexname, indexdef from pg_indexes where schemaname = 'public'
  order by 1`;
const snapshot = async (c) => new Map((await c.query(SNAPSHOT)).rows.map((r) => [r.k, r.v]));
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();

let exitCode = 0;
try {
  await pg.initialise(); await pg.start();
  const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'local-only', database: 'postgres' });
  c.on('error', () => {});
  await c.connect();
  await c.query('create extension if not exists pgcrypto');
  await c.query(SCAFFOLD);
  for (const f of MIGRATIONS.filter((f) => f < '0101')) await c.query(migSql(f));
  await c.query(SQL_0101);
  for (const f of MIGRATIONS.filter((f) => f > '0101' && f < '0103')) await c.query(migSql(f));
  check('history applied: 0001–0100, 0101 (QA-SEC-001), 0102; 0103 is the only newer migration',
    JSON.stringify(MIGRATIONS.filter((f) => f >= '0103')) === JSON.stringify([M0103]), MIGRATIONS.filter((f) => f >= '0103').join(','));
  const bizAcl = async () => (await c.query("select relacl::text a from pg_class where oid='public.businesses'::regclass")).rows[0].a;
  const biz0101 = await bizAcl();
  check('0101 in effect: authenticated has no DELETE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on businesses',
    !/authenticated=[a-zA-Z]*[dDxtm]/.test(biz0101.match(/authenticated=[a-zA-Z]*/)?.[0] ?? ''), biz0101);
  const fnHash = async () => JSON.stringify((await c.query(`select proname, md5(prosrc) h from pg_proc where pronamespace='public'::regnamespace
    and proname in ('grant_postonce_tiktok_send_authorization','begin_postonce_tiktok_send') order by proname`)).rows.map((r) => [r.proname, r.h]));
  const expect = (hashes) => JSON.stringify(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b)));
  check('pre-0103 function bodies equal 0098 (the hashes Production and staging report)', (await fnHash()) === expect(HASHES.hash0098));

  // ---------------------------------------------------------------- fixtures
  let n = 0, k = 0;
  async function owner() {
    const i = ++n, id = randomUUID(), acct = 'acct_' + i;
    await c.query('insert into auth.users(id) values($1)', [id]);
    const b = (await c.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id])).rows[0];
    await c.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + String(i).padStart(32, '0'), acct]);
    const conv = (await c.query('insert into mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0];
    return { id, acct, conv: conv.id };
  }
  const PRIVATE = { privacyLevel: 'SELF_ONLY', disableComment: true, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false };
  async function queued(o, over = {}) {
    const f = { ...PRIVATE, ...over };
    const settings = { privacy: f.privacyLevel, allowComment: !f.disableComment, allowDuet: !f.disableDuet, allowStitch: !f.disableStitch,
      commercial: f.brandContentToggle || f.brandOrganicToggle, yourBrand: f.brandOrganicToggle, brandedContent: f.brandContentToggle, aiGenerated: f.isAigc };
    const consent = { version: 1, creatorOpenId: 'postonce:' + o.acct, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: FP, settings };
    const d = (await c.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
      values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [o.id, o.conv, AT])).rows[0];
    const p = `${o.id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
    await c.query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [o.id, d.id, p]);
    await c.query(`update mara_drafts set status='approved', approval_origin='user', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent)]);
    const dv = (await c.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
    const ok = (await c.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
      [o.id, d.id, dv.content_version, AT, dv.content, JSON.stringify({ consent, ...f }), 'voom-post-' + String(++k).padStart(32, '0')])).rows[0].ok;
    if (!ok) throw new Error('fixture sync failed ' + JSON.stringify(over));
    const row = (await c.query('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id])).rows[0];
    return { d: dv, row, o, path: p };
  }
  const grantArgs = (q) => [q.o.id, q.d.id, q.d.content_version, FP, q.o.acct, new Date(Date.now() + H).toISOString(), 'migration.0103.test'];
  const tryGrant = async (q) => {
    const r = await codeOf(c.query(GRANT, grantArgs(q)));
    await c.query("select revoke_postonce_tiktok_send_authorization(id,'test_reset') from postonce_tiktok_send_authorizations where revoked_at is null");
    return r;
  };
  const forced = async (sql, params) => { await c.query('set session_replication_role = replica'); try { await c.query(sql, params); } finally { await c.query('set session_replication_role = origin'); } };
  const stop = (engaged) => c.query('select set_postonce_tiktok_emergency_stop($1,$2)', [engaged, engaged ? 'test_engage' : 'test_release']);

  const O = await owner();
  const priv = await queued(O);
  const pub = await queued(O, { privacyLevel: 'PUBLIC_TO_EVERYONE', disableComment: false, disableDuet: false, disableStitch: false });
  check('BEFORE 0103: private row grantable; public row refused (0098 private-only)',
    (await tryGrant(priv)) === 'ok' && /queue_mismatch/.test(await tryGrant(pub)));
  const before = await snapshot(c);

  // ---------------------------------------------------------------- 1 forward guards
  await stop(false);
  check('0103 REFUSED with the emergency stop released (nothing changed)',
    /postonce_0103_requires_engaged_stop/.test(await codeOf(c.query(`begin; ${migSql(M0103)} commit;`))) && (await c.query('rollback'), diff(before, await snapshot(c)).length === 0));
  await stop(true);
  const drifted = readFileSync(`${REPO}/supabase/migrations/0098_postonce_single_send_authorization.sql`, 'utf8')
    .match(/create or replace function public\.begin_postonce_tiktok_send\([\s\S]*?end \$\$;/)[0].replace('begin\n', 'begin\n  perform 1;\n');
  await c.query('begin'); await c.query(drifted);
  const driftCode = await codeOf(c.query(migSql(M0103)));
  await c.query('rollback');
  check('0103 REFUSED on a drifted function definition', /postonce_0103_unexpected_definition/.test(driftCode), driftCode);
  const afterStopToggle = await snapshot(c);
  check('guard probes left the schema unchanged', diff(before, afterStopToggle).length === 0, diff(before, afterStopToggle).join(','));

  // ---------------------------------------------------------------- 2 forward
  await c.query(`begin; ${migSql(M0103)} commit;`);
  const after = await snapshot(c);
  const changed = diff(before, after);
  check('0103 changes ONLY the two function definitions', JSON.stringify(changed) === JSON.stringify([
    'fn:begin_postonce_tiktok_send(uuid,uuid,uuid)',
    'fn:grant_postonce_tiktok_send_authorization(uuid,uuid,bigint,text,text,timestamp with time zone,text)']), changed.join(', '));
  check('0103 bodies equal the builder (md5(prosrc))', (await fnHash()) === expect(HASHES.hash0103));
  const keepMeta = (s) => [...s].filter(([key]) => key.startsWith('fn:') && /send_authorization\(|begin_postonce_tiktok_send\(/.test(key)).map(([, v]) => v.split('|').slice(1).join('|'));
  check('0103 keeps ACL (service_role only), SECURITY DEFINER, search_path and owner', JSON.stringify(keepMeta(before)) === JSON.stringify(keepMeta(after)), keepMeta(after).join(' ; '));
  check('0101 businesses privileges unchanged by 0103', (await bizAcl()) === biz0101);
  check('0102 objects unchanged by 0103 (instagram columns/constraints/functions)', changed.every((key) => !/instagram/.test(key)));

  // ---------------------------------------------------------------- 3 behaviour
  for (const [label, over] of [
    ['PUBLIC_TO_EVERYONE, all interactions on', { privacyLevel: 'PUBLIC_TO_EVERYONE', disableComment: false, disableDuet: false, disableStitch: false }],
    ['FOLLOWER_OF_CREATOR, your brand, AI label', { privacyLevel: 'FOLLOWER_OF_CREATOR', brandOrganicToggle: true, isAigc: true }],
    ['MUTUAL_FOLLOW_FRIENDS, branded content', { privacyLevel: 'MUTUAL_FOLLOW_FRIENDS', brandContentToggle: true }],
    ['SELF_ONLY, your brand', { brandOrganicToggle: true }],
  ]) check(`AFTER 0103: grantable — ${label}`, (await tryGrant(await queued(O, over))) === 'ok');
  check('AFTER 0103: the original private row is still grantable', (await tryGrant(priv)) === 'ok');
  for (const set of ['privacy_level = null', "privacy_level = 'PUBLIC'", 'disable_comment = null', 'disable_duet = null', 'disable_stitch = null',
    'brand_content_toggle = null', 'brand_organic_toggle = null', 'is_aigc = null', 'brand_content_toggle = true']) {
    const q = await queued(O);
    const w = await codeOf(forced(`update postonce_tiktok_publish_queue set ${set} where id=$1`, [q.row.id]));
    if (w !== 'ok') { check(`AFTER 0103: ${set} cannot even be stored (table check constraint)`, /violates check constraint/.test(w), w); continue; }
    const r = await tryGrant(q);
    check(`AFTER 0103: grant REFUSED — ${set}${set === 'brand_content_toggle = true' ? ' on SELF_ONLY' : ''}`, /queue_mismatch|violates/.test(r), r);
  }
  {
    // The send gate re-checks: settings that go missing after the grant are refused at begin.
    const q = await queued(O, { privacyLevel: 'FOLLOWER_OF_CREATOR' });
    const id = (await c.query(GRANT, grantArgs(q))).rows[0].id;
    await stop(false);
    const claimed = (await c.query("select * from claim_authorized_postonce_tiktok_send($1, $2::timestamptz, 5, '15 minutes')", [id, '2099-01-01T12:01:00Z'])).rows[0];
    const token = claimed?.claim_token;
    const exp = Date.now() + 72 * H;
    await c.query('select * from bind_postonce_tiktok_media($1,$2,$3,$4,$5,$6,$7::timestamptz)',
      [q.row.id, O.id, token, q.path, 100, fakeSignedUrl(q.path, exp), new Date(exp).toISOString()]);
    // Control: with the setting intact the same gate passes (in a transaction that is then rolled back).
    await c.query('begin');
    const control = await codeOf(c.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [q.row.id, O.id, token]));
    await c.query('rollback');
    check('AFTER 0103: control — the bound, granted public row passes the send gate', control === 'ok', control);
    await forced('update postonce_tiktok_publish_queue set disable_comment = null where id=$1', [q.row.id]);
    const r = await codeOf(c.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [q.row.id, O.id, token]));
    check('AFTER 0103: begin_postonce_tiktok_send REFUSES a granted, claimed row whose setting went missing', !!token && /not_authorized/.test(r), `claimed=${!!token} ${r}`);
    await stop(true);
    await forced("update postonce_tiktok_publish_queue set status='cancelled', claim_token=null, claimed_at=null, disable_comment=true where id=$1", [q.row.id]);
    await c.query("select revoke_postonce_tiktok_send_authorization($1,'test_reset')", [id]);
  }

  // ---------------------------------------------------------------- 4 rollback guards
  const live = (await c.query(GRANT, grantArgs(pub))).rows[0].id;
  check('ROLLBACK REFUSED under a live authorization', /postonce_0103_rollback_live_authorization/.test(await codeOf(c.query(ROLLBACK_0103))));
  await c.query('rollback');
  await c.query("select revoke_postonce_tiktok_send_authorization($1,'test_done')", [live]);
  await stop(false);
  check('ROLLBACK REFUSED with the emergency stop released', /postonce_0103_rollback_requires_engaged_stop/.test(await codeOf(c.query(ROLLBACK_0103))));
  await c.query('rollback');
  await stop(true);
  await c.query('begin'); await c.query(drifted.replace('begin_postonce_tiktok_send(', 'begin_postonce_tiktok_send(').replace('perform 1;', 'perform 2;'));
  const rbDrift = await codeOf(c.query(ROLLBACK_0103.replace(/^begin;$/m, '').replace(/^commit;$/m, '')));
  await c.query('rollback');
  check('ROLLBACK REFUSED on drift', /postonce_0103_rollback_drift/.test(rbDrift), rbDrift);
  check('refused rollbacks changed nothing', diff(after, await snapshot(c)).length === 0);

  // ---------------------------------------------------------------- 5 rollback
  const uncertain = await queued(O, { privacyLevel: 'PUBLIC_TO_EVERYONE' });
  await forced("update postonce_tiktok_publish_queue set status='send_uncertain', first_sent_at=now() - interval '2 hours', send_count=1 where id=$1", [uncertain.row.id]);
  const untouched = (await c.query('select to_jsonb(q)::text j from postonce_tiktok_publish_queue q where id=$1', [priv.row.id])).rows[0].j;
  await c.query(ROLLBACK_0103);
  const rolled = await snapshot(c);
  check('ROLLBACK restores the exact pre-0103 schema (functions, ACLs, tables, constraints, policies, triggers, indexes)',
    diff(before, rolled).length === 0, diff(before, rolled).join(', '));
  check('ROLLBACK bodies equal 0098', (await fnHash()) === expect(HASHES.hash0098));
  const u = (await c.query('select status, failure_code from postonce_tiktok_publish_queue where id=$1', [uncertain.row.id])).rows[0];
  check("ROLLBACK parks a possibly-delivered public row as 'unresolved' (never retried, never assumed failed)",
    u.status === 'unresolved' && u.failure_code === 'rollback_retry_disabled', JSON.stringify(u));
  check('ROLLBACK leaves an unsent private row untouched',
    (await c.query('select to_jsonb(q)::text j from postonce_tiktok_publish_queue q where id=$1', [priv.row.id])).rows[0].j === untouched);
  check('AFTER ROLLBACK: public grant refused again, private still grantable',
    /queue_mismatch/.test(await tryGrant(await queued(O, { privacyLevel: 'PUBLIC_TO_EVERYONE' }))) && (await tryGrant(priv)) === 'ok');
  check('AFTER ROLLBACK: 0101 businesses privileges unchanged', (await bizAcl()) === biz0101);
  check('AFTER ROLLBACK: emergency stop still ENGAGED', (await c.query('select engaged from postonce_tiktok_emergency_stop')).rows[0].engaged === true);

  await c.query(`begin; ${migSql(M0103)} commit;`);
  check('RE-APPLY after rollback reproduces the exact post-0103 schema', diff(after, await snapshot(c)).length === 0);
  await c.end();
} catch (error) {
  console.error('SETUP ERROR', error);
  exitCode = 2;
} finally {
  await pg.stop().catch(() => {});
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(exitCode || (failed.length ? 1 : 0));
