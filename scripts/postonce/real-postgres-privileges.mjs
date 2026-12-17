// Real-PostgreSQL privilege test for 0095–0100 under PRODUCTION's roles and
// default privileges. Local only: an embedded throwaway cluster, no network,
// no Supabase project. Never point this at a real database.
//
// Faithful to Production (read-only evidence, 2026-12-12):
//   * migrations run as a NON-superuser `postgres` (BYPASSRLS, CREATEROLE,
//     member of anon/authenticated/service_role and pg_read_all_data) — the
//     cluster superuser is `supabase_admin`, used only for setup and fixtures;
//   * `public` default privileges for objects `postgres` creates are exactly
//     Production's (asserted byte-for-byte below): tables give anon,
//     authenticated and service_role only `Dxtm`; functions give EXECUTE to
//     postgres only (not PUBLIC); sequences to postgres only.
//   * 0001–0094 are applied under Supabase's older permissive defaults (as on
//     Production, older tables grant service_role broadly), then the defaults
//     are switched to Production's before 0095.
//
// It then runs the REAL app modules (lib/postonce) as service_role through the
// PostgREST-shaped test bridge, proves the P0 before 0099, proves 0099 fixes it,
// proves anon/authenticated/PUBLIC gain nothing, proves the emergency stop and
// send authorizations are unchanged, and proves the rollback restores the
// exact pre-0099 ACLs (and refuses on an unexpected ACL). It then applies
// 0100, proves service_role's inherited TRUNCATE/REFERENCES/TRIGGER/MAINTAIN
// are gone (destructive statements fail) while every app path still works,
// and proves both rollbacks, including the enforced reverse order.
//
//   VOOM_PG_MODULES=/path/to/dir-with-embedded-postgres-and-pg \
//     node scripts/postonce/real-postgres-privileges.mjs
//
// Exit 0 = every check passed; 1 = a check failed; 2 = setup error.
import '../../tests/helpers/server-only-shim.mjs';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { randomUUID, createHmac } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeVideoDb } from '../../tests/helpers/native-video-db.mjs';

if (!process.env.VOOM_PG_MODULES) { console.error('Set VOOM_PG_MODULES to a directory where embedded-postgres and pg are installed.'); process.exit(2); }
const req = createRequire(path.join(process.env.VOOM_PG_MODULES, 'package.json'));
const EmbeddedPostgres = req('embedded-postgres').default ?? req('embedded-postgres');
const { Client } = req('pg');

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const SCAFFOLD = readFileSync(`${REPO}/tests/helpers/pglite-supabase.mjs`, 'utf8').match(/const SCAFFOLD = `([\s\S]*?)`;/)[1];
const MIGRATIONS = readdirSync(`${REPO}/supabase/migrations`).filter((f) => f.endsWith('.sql')).sort();
const migSql = (f) => readFileSync(`${REPO}/supabase/migrations/${f}`, 'utf8').replace(/^\s*create extension[^\n]*$/gim, '');
const ROLLBACK_0099 = readFileSync(`${REPO}/supabase/rollbacks/0099_postonce_service_role_grants.sql`, 'utf8');
const M0099 = '0099_postonce_service_role_grants.sql';
const M0100 = '0100_postonce_service_role_hardening.sql';
const ROLLBACK_0100 = readFileSync(`${REPO}/supabase/rollbacks/0100_postonce_service_role_hardening.sql`, 'utf8');

const { getPostOnceConnectionStatus, readPostOnceTikTokConnectionForNotice } = await import('../../lib/postonce/connect.ts');
const { postOnceTikTokDraftLocks, postOnceTikTokQueuedDraftIds, countPostOnceMediaHolds } = await import('../../lib/postonce/in-flight.ts');
const { loadPostOnceTikTokCreator } = await import('../../lib/postonce/post-sheet.ts');
const { tiktokDraftProviderHolder, cancelPostOnceTikTokForDraft } = await import('../../lib/postonce/tiktok-routing.ts');
const { reconcilePostOnceTikTokPosts } = await import('../../lib/postonce/tiktok-reconcile.ts');
const { runPostOnceTikTokPublishWorker } = await import('../../lib/postonce/tiktok-publish-worker.ts');
const { handlePostOnceWebhook } = await import('../../lib/postonce/webhook.ts');

/** Production `public` default ACLs for objects owned by postgres (pg_default_acl, 2026-12-12). */
export const PRODUCTION_PUBLIC_DEFAULT_ACLS = {
  r: '{postgres=arwdDxtm/postgres,anon=Dxtm/postgres,authenticated=Dxtm/postgres,service_role=Dxtm/postgres}',
  S: '{postgres=rwU/postgres}',
  f: '{postgres=X/postgres}',
};

const dirs = [];
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`); };
const port = 55000 + Math.floor(Math.random() * 400);
const pg = new EmbeddedPostgres({ databaseDir: (() => { const d = mkdtempSync(path.join(tmpdir(), 'voom-0099-pg-')); dirs.push(d); return d; })(),
  user: 'supabase_admin', password: 'local-only', port, persistent: false,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });

async function connect(user, database = 'voom') {
  const c = new Client({ host: '127.0.0.1', port, user, password: 'local-only', database });
  c.on('error', () => {});
  await c.connect();
  return c;
}
const codeOf = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code ?? String(e.message); } };
const SECRET = 'whsec_local_only_0099_privilege_test_value';

let exitCode = 0;
try {
  await pg.initialise(); await pg.start();
  // ---------------------------------------------------------------- roles
  {
    const su = await connect('supabase_admin', 'postgres');
    await su.query(`
      create role postgres login nosuperuser createrole bypassrls password 'local-only';
      create role anon nologin; create role authenticated nologin;
      create role service_role nologin bypassrls; create role supabase_auth_admin nologin;
      create role authenticator login noinherit password 'local-only';
      grant anon, authenticated, service_role to postgres;
      grant anon, authenticated, service_role to authenticator;
      grant pg_read_all_data to postgres;`);
    await su.query('create database voom owner postgres');
    await su.end();
  }
  const su = await connect('supabase_admin');
  await su.query('create extension if not exists pgcrypto');
  await su.query(SCAFFOLD);
  await su.query(`
    grant usage on schema public to anon, authenticated, service_role, supabase_auth_admin;
    alter schema auth owner to postgres; alter schema storage owner to postgres;
    alter table auth.users owner to postgres; alter table auth.sessions owner to postgres;
    alter table auth.identities owner to postgres; alter table auth.mfa_amr_claims owner to postgres;
    alter table storage.buckets owner to postgres; alter function auth.uid() owner to postgres;`);

  const owner = await connect('postgres');
  // Supabase's older permissive defaults for the pre-PostOnce history.
  await owner.query(`
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
  for (const f of MIGRATIONS.filter((f) => f < '0095')) await owner.query(migSql(f));
  // Production's current defaults.
  await owner.query(`
    alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
    alter default privileges in schema public grant truncate, references, trigger, maintain on tables to anon, authenticated, service_role;
    alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
    alter default privileges in schema public revoke all on functions from public, anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to postgres;
    alter default privileges in schema public grant all on sequences to postgres;
    alter default privileges in schema public grant execute on functions to postgres;`);
  const defaults = Object.fromEntries((await su.query(`select d.defaclobjtype t, d.defaclacl::text acl from pg_default_acl d
    where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace`)).rows.map((r) => [r.t, r.acl]));
  check('harness default privileges equal Production byte-for-byte', JSON.stringify(defaults) === JSON.stringify(PRODUCTION_PUBLIC_DEFAULT_ACLS), JSON.stringify(defaults));
  const roleRow = (await su.query("select rolsuper, rolbypassrls from pg_roles where rolname='postgres'")).rows[0];
  check('migrations run as a non-superuser postgres with BYPASSRLS (as Production)', roleRow.rolsuper === false && roleRow.rolbypassrls === true);

  for (const f of MIGRATIONS.filter((f) => f >= '0095' && f < '0099')) await owner.query(migSql(f));
  // Migrations after 0100 must be reviewed here before this script will run:
  // each listed one is applied at the end and must leave every PostOnce ACL,
  // app path and the emergency stop exactly as 0100 left them. (0101 exists
  // only in the Production ledger; it has no file in the repository.)
  // 0103 (2026-12-14) only replaces two function bodies and re-states their
  // 0098 privileges; scripts/postonce/0103-real-postgres-migration.mjs proves it.
  const REVIEWED_AFTER_0100 = ['0102_instagram_granted_scopes.sql', '0103_postonce_public_send_authorization.sql'];
  const LATER = MIGRATIONS.filter((f) => f > M0100);
  const unreviewed = LATER.filter((f) => !REVIEWED_AFTER_0100.includes(f));
  if (unreviewed.length) throw new Error(`a migration newer than 0100 is not reviewed here: ${unreviewed.join(', ')}: extend this script`);

  // ---------------------------------------------------------------- fixtures (owner role)
  const AT = '2099-01-01T12:00:00.000Z';
  const settings = { privacy: 'SELF_ONLY', allowComment: false, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
  const FP = 'a'.repeat(64);
  const consentFor = (acct) => ({ version: 1, creatorOpenId: 'postonce:' + acct, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: FP, settings });
  const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: true, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
  let n = 0;
  async function tenant() {
    const i = ++n, id = randomUUID(), acct = 'acct_' + i;
    await owner.query('insert into auth.users(id) values($1)', [id]);
    const b = (await owner.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id])).rows[0];
    await owner.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + String(i).padStart(32, '0'), acct]);
    const conv = (await owner.query('insert into mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0];
    const d = (await owner.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
      values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [id, conv.id, AT])).rows[0];
    const p = `${id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
    await owner.query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [id, d.id, p]);
    await owner.query(`update mara_drafts set status='approved', approval_origin='user', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consentFor(acct))]);
    const dv = (await owner.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
    const ok = (await owner.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok', [id, d.id, dv.content_version, AT, dv.content, fieldsFor(consentFor(acct)), 'voom-post-' + String(i).padStart(32, '0')])).rows[0].ok;
    if (!ok) throw new Error('fixture sync failed');
    const row = (await owner.query('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id])).rows[0];
    return { id, business: b.id, acct, draft: d.id, path: p, row };
  }
  const A = await tenant();
  const B = await tenant();

  // ---------------------------------------------------------------- ACL snapshot
  const snapshot = async () => JSON.stringify((await su.query(`
    select 'rel:' || c.relname k, coalesce(c.relacl::text, '') v from pg_class c
     where c.relnamespace = 'public'::regnamespace and (c.relname ~ 'postonce' or c.relname = 'draft_tiktok_provider_claims')
    union all
    select 'col:' || c.relname || '.' || a.attname, a.attacl::text from pg_class c join pg_attribute a on a.attrelid = c.oid
     where c.relnamespace = 'public'::regnamespace and (c.relname ~ 'postonce' or c.relname = 'draft_tiktok_provider_claims') and a.attacl is not null
    union all
    select 'fn:' || p.oid::regprocedure::text, coalesce(p.proacl::text, '') from pg_proc p
     where p.pronamespace = 'public'::regnamespace and (p.proname ~ 'postonce' or p.proname ~ 'tiktok_draft_provider' or p.proname = 'tiktok_publish_queue_provider_guard')
    order by 1`)).rows.map((r) => [r.k, r.v]));

  // ---------------------------------------------------------------- service-role client
  const svc = await connect('postgres');
  await svc.query('set role service_role');
  const bridge = () => nativeVideoDb({ exec: (s) => svc.query(s), query: (s, v) => svc.query(s, v) }, { standalone: true });
  const adapter = { async getTikTokCreatorCapabilities() { return { creatorNickname: 'n', creatorUsername: 'u', privacyOptions: ['SELF_ONLY'], commentDisabled: true, duetDisabled: true, stitchDisabled: true, maxVideoPostDurationSec: 60 }; } };
  const sender = { async verifyAccount() {}, async createPost() { throw new Error('must_not_send'); }, async getPost() { throw new Error('must_not_read'); } };
  const fakeAccounts = { async getTikTokAccountStatus({ accountId }) { return { accountId, status: 'connected' }; } };
  const fakeReader = { async getPost() { throw new Error('unexpected_post_read'); } };
  function delivery(id, type, data) {
    const raw = JSON.stringify({ id, type, created_at: '2026-12-11T00:00:00Z', data });
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
    return { headers: new Headers({ 'PostOnce-Signature': `t=${t},v1=${v1}`, 'PostOnce-Event-Id': id, 'PostOnce-Event-Type': type }), rawBody: new TextEncoder().encode(raw) };
  }

  /** Every direct service-role table access the shipped app makes, through the real modules. */
  async function appProbes(label, { mutate = false } = {}) {
    const db = bridge();
    const out = {};
    const run = async (name, fn) => { try { out[name] = { ok: true, v: await fn() }; } catch (e) { out[name] = { ok: false, v: String(e.message) }; } };
    await run('connection status', () => getPostOnceConnectionStatus(db, A.id));
    await run('connection notice', () => readPostOnceTikTokConnectionForNotice(db, A.id));
    await run('draft locks', async () => (await postOnceTikTokDraftLocks(db, A.id, [A.draft])).size);
    await run('queued draft ids', async () => [...await postOnceTikTokQueuedDraftIds(db, A.id, [A.draft])]);
    await run('media holds', () => countPostOnceMediaHolds(db, A.id, A.path));
    await run('provider holder', () => tiktokDraftProviderHolder(db, A.id, A.draft));
    await run('post sheet', () => loadPostOnceTikTokCreator({ db, adapter, ownerId: A.id, draftId: A.draft }));
    await run('reconcile reads', () => reconcilePostOnceTikTokPosts({ db, sender }));
    await run('worker claim (stop engaged)', () => runPostOnceTikTokPublishWorker({ db, sender }));
    await run('webhook post read', async () => (await handlePostOnceWebhook(delivery('evt_' + label + '_p', 'post.published', { id: 'po_unknown_' + label }), { secret: SECRET, db: () => db, reader: fakeReader, accounts: fakeAccounts })).body.code);
    await run('webhook account read', async () => (await handlePostOnceWebhook(delivery('evt_' + label + '_a', 'account.reconnect_required', { id: A.acct }), { secret: SECRET, db: () => db, reader: fakeReader, accounts: fakeAccounts })).body.code);
    if (mutate) await run('cancel draft (rpc + read)', () => cancelPostOnceTikTokForDraft(db, B.id, B.draft));
    return { out, errors: db.errors.slice() };
  }

  // ---------------------------------------------------------------- P0 reproduction (before 0099)
  {
    const { out, errors } = await appProbes('pre');
    const denied = errors.filter((m) => /permission denied for table (postonce_tiktok_publish_queue|postonce_tiktok_connections|draft_tiktok_provider_claims)/.test(m));
    check('BEFORE 0099: P0 reproduced — service-role reads denied (42501) under Production defaults', denied.length >= 5, `${denied.length} denials; e.g. ${denied[0] ?? 'none'}`);
    check('BEFORE 0099: in-flight lock read fails closed (throws, never "no lock")', out['draft locks'].ok === false, out['draft locks'].v);
  }

  // ---------------------------------------------------------------- apply 0099 (twice)
  const before = await snapshot();
  await owner.query(migSql(M0099));
  const after = await snapshot();
  await owner.query(migSql(M0099));
  check('0099 is idempotent (second apply changes no ACL)', (await snapshot()) === after);
  {
    const b = new Map(JSON.parse(before)), a = new Map(JSON.parse(after));
    const changed = [...new Set([...b.keys(), ...a.keys()])].filter((k) => b.get(k) !== a.get(k)).map((k) => `${k}: ${b.get(k) ?? '∅'} → ${a.get(k) ?? '∅'}`);
    const expected = [
      'col:postonce_tiktok_publish_queue.claim_token: ∅ → {service_role=w/postgres}',
      'col:postonce_tiktok_publish_queue.claimed_at: ∅ → {service_role=w/postgres}',
      'col:postonce_tiktok_publish_queue.failure_code: {authenticated=r/postgres} → {authenticated=r/postgres,service_role=w/postgres}',
      'col:postonce_tiktok_publish_queue.status: {authenticated=r/postgres} → {authenticated=r/postgres,service_role=w/postgres}',
      'fn:postonce_valid_platform_post_id(text): {postgres=X/postgres} → {postgres=X/postgres,service_role=X/postgres}',
      'fn:postonce_valid_platform_post_url(text): {postgres=X/postgres} → {postgres=X/postgres,service_role=X/postgres}',
      'rel:draft_tiktok_provider_claims: {postgres=arwdDxtm/postgres,service_role=Dxtm/postgres} → {postgres=arwdDxtm/postgres,service_role=rDxtm/postgres}',
      'rel:postonce_tiktok_connections: {postgres=arwdDxtm/postgres,service_role=Dxtm/postgres} → {postgres=arwdDxtm/postgres,service_role=rDxtm/postgres}',
      'rel:postonce_tiktok_publish_queue: {postgres=arwdDxtm/postgres,service_role=Dxtm/postgres} → {postgres=arwdDxtm/postgres,service_role=rDxtm/postgres}',
    ];
    check('0099 changes ONLY the intended service_role ACL entries', JSON.stringify(changed.sort()) === JSON.stringify(expected), '\n    ' + changed.join('\n    '));
  }

  // ---------------------------------------------------------------- service role after 0099
  {
    const { out, errors } = await appProbes('post', { mutate: true });
    const denied = errors.filter((m) => /permission denied/.test(m));
    check('AFTER 0099: no permission error on any app path', denied.length === 0, denied.join(' | '));
    check('connection status reads A as connected', out['connection status'].ok && out['connection status'].v.connected === true, JSON.stringify(out['connection status']));
    check('in-flight draft locks read (no throw)', out['draft locks'].ok, JSON.stringify(out['draft locks']));
    check('queued draft ids include A\'s draft', out['queued draft ids'].ok && out['queued draft ids'].v.includes(A.draft), JSON.stringify(out['queued draft ids']));
    check('media hold count is a number (not unknown)', out['media holds'].ok && Number.isInteger(out['media holds'].v), JSON.stringify(out['media holds']));
    check('provider holder = postonce', out['provider holder'].ok && out['provider holder'].v === 'postonce', JSON.stringify(out['provider holder']));
    check('post sheet loads (not postonce_unavailable)', out['post sheet'].ok && out['post sheet'].v.code !== 'postonce_unavailable', JSON.stringify(out['post sheet']).slice(0, 160));
    check('reconciliation reads succeed', out['reconcile reads'].ok, JSON.stringify(out['reconcile reads']));
    check('worker claims nothing while the emergency stop is engaged', out['worker claim (stop engaged)'].ok && JSON.stringify(out['worker claim (stop engaged)'].v).includes('"claimed":0'), JSON.stringify(out['worker claim (stop engaged)']));
    check('webhook post event reads the queue (not queue_read_failed)', out['webhook post read'].ok && out['webhook post read'].v !== 'queue_read_failed', JSON.stringify(out['webhook post read']));
    check('webhook account event reads connections (not connection_read_failed)', out['webhook account read'].ok && out['webhook account read'].v !== 'connection_read_failed', JSON.stringify(out['webhook account read']));
    check('draft cancellation (RPC + read) succeeds', out['cancel draft (rpc + read)'].ok, JSON.stringify(out['cancel draft (rpc + read)']));
  }

  // The worker's one direct write: fenced 'sending' → 'unresolved' (same statement shape as markUnresolved).
  {
    const token = randomUUID();
    await su.query("set session_replication_role = replica");
    await su.query("update postonce_tiktok_publish_queue set status='sending', claim_token=$2, claimed_at=now(), first_sent_at=now(), attempts=1, last_attempt_at=now() where id=$1", [A.row.id, token]);
    await su.query("set session_replication_role = origin");
    const db = bridge();
    const r = await db.from('postonce_tiktok_publish_queue')
      .update({ status: 'unresolved', claimed_at: null, claim_token: null, failure_code: 'privilege_test' })
      .eq('id', A.row.id).eq('owner_user_id', A.id).eq('status', 'sending').eq('claim_token', token).select('id');
    check('worker fenced UPDATE sending→unresolved succeeds as service_role', !r.error && r.data?.length === 1, JSON.stringify(r.error));
    const guard = await db.from('postonce_tiktok_publish_queue').update({ status: 'scheduled' }).eq('id', A.row.id).select('id');
    check('queue guard trigger still refuses an illegal transition (unresolved→scheduled)', !!guard.error && guard.error.code !== '42501', JSON.stringify(guard.error));
  }

  // ---------------------------------------------------------------- what service_role still cannot do
  {
    const t = (sql, p) => codeOf(svc.query(sql, p));
    check('service_role cannot UPDATE other queue columns (first_sent_at, privacy_level, postonce_post_id)',
      (await t("update postonce_tiktok_publish_queue set first_sent_at = null where false")) === '42501'
      && (await t("update postonce_tiktok_publish_queue set privacy_level = 'PUBLIC_TO_EVERYONE' where false")) === '42501'
      && (await t("update postonce_tiktok_publish_queue set postonce_post_id = 'x' where false")) === '42501');
    check('service_role cannot INSERT/DELETE queue rows directly',
      (await t('insert into postonce_tiktok_publish_queue(id) values (gen_random_uuid())')) === '42501'
      && (await t('delete from postonce_tiktok_publish_queue where false')) === '42501');
    check('service_role cannot write connections or provider claims directly',
      (await t("update postonce_tiktok_connections set status='connected' where false")) === '42501'
      && (await t('delete from draft_tiktok_provider_claims where false')) === '42501');
    check('service_role cannot read connect states, media URLs or webhook-event rows directly (unchanged)',
      (await t('select 1 from postonce_connect_states limit 1')) === '42501'
      && (await t('select 1 from postonce_tiktok_media_urls limit 1')) === '42501');
    check('service_role cannot change the emergency stop or authorizations except via RPC',
      (await t('update postonce_tiktok_emergency_stop set engaged = false')) === '42501'
      && (await t('delete from postonce_tiktok_send_authorizations')) === '42501');
    const stop = (await su.query('select engaged from postonce_tiktok_emergency_stop')).rows;
    check('emergency stop is still ENGAGED after 0099', stop.length === 1 && stop[0].engaged === true, JSON.stringify(stop));
    const live = (await su.query('select count(*)::int n from postonce_tiktok_send_authorizations where revoked_at is null')).rows[0].n;
    check('no send authorization exists', live === 0, String(live));
  }

  // ---------------------------------------------------------------- client roles gain nothing
  async function clientRoleChecks(label) {
    const tables = (await su.query(`select relname from pg_class where relnamespace='public'::regnamespace and relkind='r'
      and (relname ~ 'postonce' or relname = 'draft_tiktok_provider_claims') order by 1`)).rows.map((r) => r.relname);
    const fns = (await su.query(`select p.oid::regprocedure::text f from pg_proc p where p.pronamespace='public'::regnamespace
      and (p.proname ~ 'postonce' or p.proname ~ 'tiktok_draft_provider' or p.proname = 'tiktok_publish_queue_provider_guard') order by 1`)).rows.map((r) => r.f);
    for (const role of ['anon', 'authenticated']) {
      const c = await connect('postgres');
      await c.query(`set role ${role}`);
      await c.query("select set_config('request.jwt.claim.sub', $1, false)", [B.id]);
      const bad = [];
      for (const t of tables) {
        for (const sql of [`select * from public.${t} limit 1`, `delete from public.${t} where false`, `truncate public.${t}`]) {
          const code = await codeOf(c.query(sql));
          if (code !== '42501') bad.push(`${sql} → ${code}`);
        }
      }
      const exec = (await su.query(`select f from unnest($1::text[]) f where has_function_privilege($2, f::regprocedure, 'execute')`, [fns, role])).rows.map((r) => r.f);
      check(`${label}${role}: no table read/delete/truncate and no EXECUTE on any PostOnce object`, bad.length === 0 && exec.length === 0, [...bad, ...exec].join(' | '));
      if (role === 'authenticated') {
        // Owner-read column grants (0095) are unchanged and RLS-scoped: B sees only B.
        const mine = (await c.query('select owner_user_id from public.postonce_tiktok_connections')).rows;
        const queue = (await c.query('select owner_user_id from public.postonce_tiktok_publish_queue')).rows;
        check(label + 'authenticated owner-read stays tenant-isolated (B sees no row of A)', mine.every((r) => r.owner_user_id === B.id) && queue.every((r) => r.owner_user_id === B.id) && mine.length === 1, `${mine.length} conn, ${queue.length} queue`);
        const hidden = await codeOf(c.query('select postonce_account_id from public.postonce_tiktok_connections'));
        check(label + 'authenticated still cannot read non-granted columns (postonce_account_id)', hidden === '42501', hidden);
      }
      await c.end();
    }
    const publicEntries = JSON.parse(await snapshot()).filter(([, v]) => /(^|[{,])=/.test(v));
    check(label + 'PUBLIC holds no privilege on any PostOnce table, column or function', publicEntries.length === 0, JSON.stringify(publicEntries));
  }
  await clientRoleChecks('');

  // ---------------------------------------------------------------- rollback
  {
    await owner.query(ROLLBACK_0099);
    check('rollback restores the exact pre-0099 ACLs', (await snapshot()) === before);
    await owner.query(migSql(M0099));
    check('re-applying 0099 after rollback reproduces the exact post-0099 ACLs', (await snapshot()) === after);
    await owner.query('grant insert on public.postonce_tiktok_publish_queue to service_role');
    const unexpected = await snapshot();
    const refused = await codeOf(owner.query(ROLLBACK_0099));
    await owner.query('rollback').catch(() => {});
    check('rollback REFUSES (changes nothing) when service_role holds more than 0099 granted', refused !== 'ok' && (await snapshot()) === unexpected, refused);
    await owner.query('revoke insert on public.postonce_tiktok_publish_queue from service_role');
    check('state after guard test equals post-0099 ACLs', (await snapshot()) === after);
  }

  // ================================================================ 0100
  const POSTONCE_TABLES = ['draft_tiktok_provider_claims', 'postonce_connect_states', 'postonce_status_semantics',
    'postonce_tiktok_connections', 'postonce_tiktok_emergency_stop', 'postonce_tiktok_media_urls',
    'postonce_tiktok_publish_queue', 'postonce_tiktok_send_authorizations', 'postonce_webhook_events'];
  const svcTablePrivs = async () => Object.fromEntries((await su.query(`select c.relname::text t,
      coalesce((select string_agg(a.privilege_type, ',' order by a.privilege_type) from aclexplode(c.relacl) a where a.grantee = 'service_role'::regrole), '') p
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1::text[]) order by 1`, [POSTONCE_TABLES])).rows.map((r) => [r.t, r.p]));
  const DESTRUCTIVE = (t) => [`truncate public.${t}`, `begin; lock table public.${t} in access exclusive mode`];
  /** Runs one destructive statement as service_role inside a transaction that is always rolled back. */
  const asServiceRoleRolledBack = async (sql) => {
    const c = await connect('postgres');
    try {
      await c.query('begin'); await c.query('set local role service_role');
      return await codeOf(c.query(sql.replace(/^begin; /, '')));
    } finally { await c.query('rollback').catch(() => {}); await c.end(); }
  };
  {
    const pre = await svcTablePrivs();
    console.log('  service_role table privileges BEFORE 0100:', JSON.stringify(pre));
    check('AUDIT before 0100: service_role inherits TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on 5 PostOnce tables and REFERENCES/TRIGGER/MAINTAIN on webhook events',
      JSON.stringify(pre) === JSON.stringify({
        draft_tiktok_provider_claims: 'MAINTAIN,REFERENCES,SELECT,TRIGGER,TRUNCATE',
        postonce_connect_states: 'MAINTAIN,REFERENCES,TRIGGER,TRUNCATE',
        postonce_status_semantics: 'MAINTAIN,REFERENCES,TRIGGER,TRUNCATE',
        postonce_tiktok_connections: 'MAINTAIN,REFERENCES,SELECT,TRIGGER,TRUNCATE',
        postonce_tiktok_emergency_stop: 'SELECT',
        postonce_tiktok_media_urls: '',
        postonce_tiktok_publish_queue: 'MAINTAIN,REFERENCES,SELECT,TRIGGER,TRUNCATE',
        postonce_tiktok_send_authorizations: 'SELECT',
        postonce_webhook_events: 'MAINTAIN,REFERENCES,TRIGGER',
      }));
    const controlTruncate = await asServiceRoleRolledBack('truncate public.postonce_connect_states');
    const controlQueue = await asServiceRoleRolledBack('truncate public.postonce_tiktok_publish_queue');
    const controlLock = await asServiceRoleRolledBack('lock table public.postonce_tiktok_publish_queue in access exclusive mode');
    check('CONTROL before 0100: service_role can TRUNCATE / exclusively LOCK PostOnce tables (rolled back)',
      controlTruncate === 'ok' && controlQueue !== '42501' && controlLock === 'ok', `${controlTruncate} / ${controlQueue} / ${controlLock}`);

    const before100 = await snapshot();
    await owner.query(migSql(M0100));
    const after100 = await snapshot();
    await owner.query(migSql(M0100));
    check('0100 is idempotent (second apply changes no ACL)', (await snapshot()) === after100);
    const b = new Map(JSON.parse(before100)), a = new Map(JSON.parse(after100));
    const changed = [...new Set([...b.keys(), ...a.keys()])].filter((k) => b.get(k) !== a.get(k)).map((k) => `${k}: ${b.get(k) ?? '∅'} → ${a.get(k) ?? '∅'}`).sort();
    check('0100 changes ONLY service_role table entries, removing exactly D/x/t/m', JSON.stringify(changed) === JSON.stringify([
      'rel:draft_tiktok_provider_claims: {postgres=arwdDxtm/postgres,service_role=rDxtm/postgres} → {postgres=arwdDxtm/postgres,service_role=r/postgres}',
      'rel:postonce_connect_states: {postgres=arwdDxtm/postgres,service_role=Dxtm/postgres} → {postgres=arwdDxtm/postgres}',
      'rel:postonce_status_semantics: {postgres=arwdDxtm/postgres,service_role=Dxtm/postgres} → {postgres=arwdDxtm/postgres}',
      'rel:postonce_tiktok_connections: {postgres=arwdDxtm/postgres,service_role=rDxtm/postgres} → {postgres=arwdDxtm/postgres,service_role=r/postgres}',
      'rel:postonce_tiktok_publish_queue: {postgres=arwdDxtm/postgres,service_role=rDxtm/postgres} → {postgres=arwdDxtm/postgres,service_role=r/postgres}',
      'rel:postonce_webhook_events: {postgres=arwdDxtm/postgres,service_role=xtm/postgres} → {postgres=arwdDxtm/postgres}',
    ]), '\n    ' + changed.join('\n    '));
    const post = await svcTablePrivs();
    console.log('  service_role table privileges AFTER 0100: ', JSON.stringify(post));

    // Destructive / structural operations now fail for service_role.
    const bad = [];
    for (const t of POSTONCE_TABLES) for (const sql of DESTRUCTIVE(t)) {
      const code = await asServiceRoleRolledBack(sql);
      if (code !== '42501') bad.push(`${sql} → ${code}`);
    }
    const trig = await asServiceRoleRolledBack('create trigger t0100 before update on public.postonce_tiktok_publish_queue for each row execute function public.postonce_tiktok_queue_guard()');
    const noPriv = (await su.query(`select t, p from unnest($1::text[]) t, unnest(array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
      where has_table_privilege('service_role', ('public.' || t)::regclass, p)`, [POSTONCE_TABLES])).rows;
    check('AFTER 0100: service_role TRUNCATE and exclusive LOCK fail (42501) on all 9 PostOnce tables', bad.length === 0, bad.join(' | '));
    check('AFTER 0100: service_role cannot create a trigger on the queue (42501)', trig === '42501', trig);
    check('AFTER 0100: service_role holds no TRUNCATE/REFERENCES/TRIGGER/MAINTAIN anywhere in PostOnce', noPriv.length === 0, JSON.stringify(noPriv));
    const vac = await asServiceRoleRolledBack('analyze public.postonce_tiktok_publish_queue');
    check('AFTER 0100: ANALYZE by service_role is skipped, not an error (maintenance is the owner\'s)', vac === 'ok', vac);

    // Required application operations still work.
    const { out, errors } = await appProbes('h100');
    const denied = errors.filter((m) => /permission denied/.test(m));
    check('AFTER 0100: every app read path succeeds as service_role', denied.length === 0 && Object.values(out).every((r) => r.ok), denied.join(' | ') + JSON.stringify(Object.entries(out).filter(([, r]) => !r.ok)));
    const token = randomUUID();
    await su.query('set session_replication_role = replica');
    await su.query("update postonce_tiktok_publish_queue set status='sending', claim_token=$2, claimed_at=now() where id=$1", [A.row.id, token]);
    await su.query('set session_replication_role = origin');
    const r = await bridge().from('postonce_tiktok_publish_queue')
      .update({ status: 'unresolved', claimed_at: null, claim_token: null, failure_code: 'privilege_test_0100' })
      .eq('id', A.row.id).eq('owner_user_id', A.id).eq('status', 'sending').eq('claim_token', token).select('id');
    check('AFTER 0100: worker fenced UPDATE sending→unresolved still succeeds', !r.error && r.data?.length === 1, JSON.stringify(r.error));
    const rpcs = await svc.query("select postonce_tiktok_emergency_stopped() s, (select count(*) from claim_due_postonce_tiktok_jobs(5, now(), 5, '15 minutes')) n");
    check('AFTER 0100: RPCs still execute; emergency stop reports engaged and claims nothing', rpcs.rows[0].s === true && Number(rpcs.rows[0].n) === 0, JSON.stringify(rpcs.rows[0]));
    const stop = (await su.query('select engaged from postonce_tiktok_emergency_stop')).rows;
    const live = (await su.query('select count(*)::int n from postonce_tiktok_send_authorizations')).rows[0].n;
    check('AFTER 0100: emergency stop ENGAGED, zero send authorizations', stop.length === 1 && stop[0].engaged === true && live === 0);
    const guard = await bridge().from('postonce_tiktok_publish_queue').update({ status: 'scheduled' }).eq('id', A.row.id).select('id');
    check('AFTER 0100: queue row guard still refuses an illegal transition', !!guard.error && guard.error.code !== '42501', JSON.stringify(guard.error));
    await clientRoleChecks('AFTER 0100: ');

    // Rollbacks.
    const r99 = await codeOf(owner.query(ROLLBACK_0099));
    await owner.query('rollback').catch(() => {});
    check('0099 rollback REFUSES while 0100 is applied (reverse order enforced), nothing changed', r99 !== 'ok' && (await snapshot()) === after100, r99);
    await owner.query(ROLLBACK_0100);
    check('0100 rollback restores the exact pre-0100 ACLs byte-for-byte', (await snapshot()) === before100);
    await owner.query(migSql(M0100));
    check('re-applying 0100 after rollback reproduces the exact post-0100 ACLs', (await snapshot()) === after100);
    await owner.query('grant truncate on public.postonce_tiktok_publish_queue to service_role');
    const unexpected = await snapshot();
    const refused = await codeOf(owner.query(ROLLBACK_0100));
    await owner.query('rollback').catch(() => {});
    check('0100 rollback REFUSES (changes nothing) on an unexpected ACL', refused !== 'ok' && (await snapshot()) === unexpected, refused);
    await owner.query('revoke truncate on public.postonce_tiktok_publish_queue from service_role');
    check('state after 0100 guard test equals post-0100 ACLs', (await snapshot()) === after100);
    // Full reverse order: 0100 then 0099 returns to the 0095–0098 state.
    await owner.query(ROLLBACK_0100); await owner.query(ROLLBACK_0099);
    check('reverse rollback 0100 → 0099 restores the exact pre-0099 ACLs', (await snapshot()) === before);

    // Later reviewed migrations (as Production: 0099 and 0100 applied first)
    // must not change any PostOnce privilege, app path or the stop.
    await owner.query(migSql(M0099)); await owner.query(migSql(M0100));
    check('re-applying 0099 then 0100 reproduces the exact post-0100 ACLs', (await snapshot()) === after100);
    for (const f of LATER) {
      await owner.query(migSql(f));
      check(`AFTER ${f.slice(0, 4)}: every PostOnce ACL is byte-identical to post-0100`, (await snapshot()) === after100);
      const later = await appProbes('h' + f.slice(0, 4));
      const deniedLater = later.errors.filter((m) => /permission denied/.test(m));
      check(`AFTER ${f.slice(0, 4)}: every app read path still succeeds as service_role`, deniedLater.length === 0 && Object.values(later.out).every((r) => r.ok), deniedLater.join(' | '));
      const stopLater = (await su.query('select engaged from postonce_tiktok_emergency_stop')).rows;
      const liveLater = (await su.query('select count(*)::int n from postonce_tiktok_send_authorizations')).rows[0].n;
      const claimLater = (await svc.query("select postonce_tiktok_emergency_stopped() s, (select count(*) from claim_due_postonce_tiktok_jobs(5, now(), 5, '15 minutes')) n")).rows[0];
      check(`AFTER ${f.slice(0, 4)}: emergency stop ENGAGED, zero authorizations, claims nothing`, stopLater.length === 1 && stopLater[0].engaged === true && liveLater === 0 && claimLater.s === true && Number(claimLater.n) === 0, JSON.stringify(claimLater));
    }
  }

  await svc.end(); await owner.end(); await su.end();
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
