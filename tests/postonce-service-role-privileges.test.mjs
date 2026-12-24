// Regression guard for the Production privilege gap fixed by 0099 and the
// inherited destructive privileges removed by 0100.
//
// Production's default privileges give service_role only TRUNCATE,
// REFERENCES, TRIGGER and MAINTAIN on new public tables and give no role but
// postgres EXECUTE on new functions. Staging grants everything, and the other
// PGlite suites run as the superuser, so neither could see that 0095–0098
// granted no table SELECT to service_role. These tests apply the PostOnce
// migrations under PRODUCTION's default privileges and run the real app
// modules as service_role, so the gap cannot silently return.
//
// The full-fidelity check (non-superuser migration owner, real PostgreSQL 17)
// is scripts/postonce/real-postgres-privileges.mjs.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID, createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';

const { getPostOnceConnectionStatus, readPostOnceTikTokConnectionForNotice } = await import('../lib/postonce/connect.ts');
const { postOnceTikTokDraftLocks, postOnceTikTokQueuedDraftIds, countPostOnceMediaHolds } = await import('../lib/postonce/in-flight.ts');
const { loadPostOnceTikTokCreator } = await import('../lib/postonce/post-sheet.ts');
const { tiktokDraftProviderHolder, cancelPostOnceTikTokForDraft } = await import('../lib/postonce/tiktok-routing.ts');
const { reconcilePostOnceTikTokPosts } = await import('../lib/postonce/tiktok-reconcile.ts');
const { runPostOnceTikTokPublishWorker } = await import('../lib/postonce/tiktok-publish-worker.ts');
const { handlePostOnceWebhook } = await import('../lib/postonce/webhook.ts');

const ROOT = new URL('../', import.meta.url);
const MIGRATIONS_DIR = new URL('supabase/migrations/', ROOT);
/** First migration written after Production stopped granting service_role table access by default. */
const FIRST_EXPLICIT_GRANT_MIGRATION = '0095';
/** Production `public` default ACLs for objects owned by postgres (read-only evidence, 2026-12-12). */
const PRODUCTION_PUBLIC_DEFAULT_ACLS = {
  S: '{postgres=rwU/postgres}',
  f: '{postgres=X/postgres}',
  r: '{postgres=arwdDxtm/postgres,anon=Dxtm/postgres,authenticated=Dxtm/postgres,service_role=Dxtm/postgres}',
};
const SET_PRODUCTION_DEFAULTS = `
  alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
  alter default privileges in schema public grant truncate, references, trigger, maintain on tables to anon, authenticated, service_role;
  alter default privileges in schema public revoke all on sequences from anon, authenticated, service_role;
  alter default privileges in schema public revoke all on functions from public, anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to postgres;
  alter default privileges in schema public grant all on sequences to postgres;
  alter default privileges in schema public grant execute on functions to postgres;`;

/** Tables the server may add to but must never read, change or empty: proven under Production's defaults below. */
const WRITE_ONLY = new Set(['admin_audit_events']);

const strip = (sql) => sql.replace(/--[^\n]*/g, '');
const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
const read = (f) => strip(readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8')).toLowerCase().replace(/\s+/g, ' ');

/** Tables created by migrations that run under Production's restrictive defaults. */
function restrictedEraTables() {
  const tables = new Map();
  for (const f of migrationFiles().filter((f) => f >= FIRST_EXPLICIT_GRANT_MIGRATION)) {
    for (const m of read(f).matchAll(/create table if not exists public\.([a-z_0-9]+)|create table public\.([a-z_0-9]+)/g)) tables.set(m[1] ?? m[2], f);
  }
  return tables;
}

/** Every `.from("<table>")` chain in shipped server code, with the operations it performs. */
function appTableAccess(tables) {
  const files = execFileSync('git', ['ls-files', 'app', 'lib', 'components'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter((f) => /\.(ts|tsx)$/.test(f));
  const uses = [];
  for (const file of files) {
    const src = readFileSync(new URL(file, ROOT), 'utf8');
    for (const m of src.matchAll(/\.from\(\s*["'`]([a-z_0-9]+)["'`]\s*\)((?:\s*\.[a-zA-Z]+\((?:[^()]|\([^()]*\))*\))*)/g)) {
      if (!tables.has(m[1])) continue;
      const ops = new Set([...m[2].matchAll(/\.(select|insert|update|upsert|delete)\(/g)].map((x) => x[1]));
      const line = src.slice(0, m.index).split('\n').length;
      uses.push({ where: `${file}:${line}`, table: m[1], ops: [...ops] });
    }
  }
  return uses;
}

test('every restricted-era PostOnce table revokes client roles and is read by the server only through explicit service_role grants', () => {
  const tables = restrictedEraTables();
  assert.ok(tables.has('postonce_tiktok_publish_queue') && tables.has('postonce_tiktok_connections') && tables.has('draft_tiktok_provider_claims'));
  const all = migrationFiles().filter((f) => f >= FIRST_EXPLICIT_GRANT_MIGRATION).map(read).join('\n');
  for (const [table, file] of tables) {
    assert.match(all, new RegExp(`revoke all on (table )?public\\.${table} from public, ?anon, ?authenticated\\b`), `${file}: ${table} must revoke PUBLIC, anon and authenticated`);
  }
  const uses = appTableAccess(tables);
  assert.ok(uses.length >= 10, `expected the known PostOnce reads, found ${uses.length}`);
  const missing = [];
  for (const use of uses) {
    for (const op of use.ops.length ? use.ops : ['select']) {
      const priv = op === 'upsert' ? 'insert' : op;
      const granted = new RegExp(`grant ${priv}(\\s*\\([^)]*\\))? on (table )?public\\.${use.table} to service_role`).test(all)
        || new RegExp(`grant all on (table )?public\\.${use.table} to service_role`).test(all)
        || new RegExp(`grant [a-z, ]*\\b${priv}\\b[a-z, ]* on (table )?public\\.${use.table} to service_role`).test(all);
      if (WRITE_ONLY.has(use.table)) {
        assert.deepEqual(use.ops, ['insert'], `${use.where} may only add to ${use.table}, without reading it back`);
        assert.doesNotMatch(all, new RegExp(`grant (?!insert on )[a-z, ()_]* on (table )?public\\.${use.table} to`), `${use.table} stays write-only`);
        if (!granted) missing.push(`${use.where} ${op} ${use.table}`);
        continue;
      }
      // Every direct write must also read back (RETURNING / filters) under SELECT.
      const readable = priv === 'select' || new RegExp(`grant all on (table )?public\\.${use.table} to service_role`).test(all) || new RegExp(`grant select on (table )?public\\.${use.table} to service_role`).test(all);
      if (!granted || !readable) missing.push(`${use.where} ${op} ${use.table}`);
    }
  }
  assert.deepEqual(missing, [], 'a server-side direct table access has no explicit service_role grant: Production would deny it (42501)');
});

test('0099 grants only to service_role and only what the app uses', () => {
  const sql = read('0099_postonce_service_role_grants.sql');
  const grants = sql.split(';').map((x) => x.trim()).filter((x) => x.startsWith('grant ')).map((x) => x + ';');
  assert.deepEqual(grants, [
    'grant select on table public.postonce_tiktok_publish_queue to service_role;',
    'grant select on table public.postonce_tiktok_connections to service_role;',
    'grant select on table public.draft_tiktok_provider_claims to service_role;',
    'grant update (status, claimed_at, claim_token, failure_code) on table public.postonce_tiktok_publish_queue to service_role;',
    'grant execute on function public.postonce_valid_platform_post_id(text) to service_role;',
    'grant execute on function public.postonce_valid_platform_post_url(text) to service_role;',
  ]);
  assert.doesNotMatch(sql, /\b(revoke|drop|alter|create|insert|update public|delete|truncate public)\b/, '0099 changes nothing but grants');
  assert.doesNotMatch(sql, /to (public|anon|authenticated)\b/);
  assert.doesNotMatch(sql, /security definer|policy|emergency_stop\s+set|send_authorizations\s+set/);
});

test('0100 only revokes TRUNCATE, REFERENCES, TRIGGER and MAINTAIN from service_role', () => {
  const sql = read('0100_postonce_service_role_hardening.sql');
  const statements = sql.split(';').map((x) => x.trim()).filter((x) => /^(grant|revoke) /.test(x));
  assert.equal(statements.length, 1);
  assert.match(statements[0], /^revoke truncate, references, trigger, maintain on table [a-z_., ]+ from service_role$/);
  const tables = [...statements[0].matchAll(/public\.([a-z_]+)/g)].map((m) => m[1]).sort();
  // Tables created after 0100 (0105 onward) revoke service_role's defaults in their own migration (asserted there).
  const created = [...restrictedEraTables()].filter(([t, f]) => /postonce|draft_tiktok_provider_claims/.test(t) && f <= '0100').map(([t]) => t).sort();
  assert.deepEqual(tables, created, '0100 covers every PostOnce table created from 0095 on');
  assert.doesNotMatch(sql, /\bgrant\b|\bdrop\b|\balter\b|\bcreate\b|\bupdate public|\bdelete from|\binsert into/);
  assert.doesNotMatch(sql, /from (public|anon|authenticated)\b/);
});

// ---------------------------------------------------------------------------
// Production default privileges, real app modules, service_role.
let h;
const AT = '2099-01-01T12:00:00.000Z';
const FP = 'a'.repeat(64);
const settings = { privacy: 'SELF_ONLY', allowComment: false, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (acct) => ({ version: 1, creatorOpenId: 'postonce:' + acct, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: FP, settings });
const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: true, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
let n = 0;
async function tenant(db) {
  const i = ++n, id = randomUUID(), acct = 'acct_' + i;
  await db.query('insert into auth.users(id) values($1)', [id]);
  const b = (await db.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [id])).rows[0];
  await db.query('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, 'voom-b-' + String(i).padStart(32, '0'), acct]);
  const conv = (await db.query('insert into mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0];
  const d = (await db.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [id, conv.id, AT])).rows[0];
  const p = `${id}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
  await db.query(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status) values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [id, d.id, p]);
  await db.query(`update mara_drafts set status='approved', approval_origin='user', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consentFor(acct))]);
  const dv = (await db.query('select * from mara_drafts where id=$1', [d.id])).rows[0];
  const ok = (await db.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok', [id, d.id, dv.content_version, AT, dv.content, fieldsFor(consentFor(acct)), 'voom-post-' + String(i).padStart(32, '0')])).rows[0].ok;
  assert.equal(ok, true);
  const row = (await db.query('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id])).rows[0];
  return { id, acct, draft: d.id, path: p, row };
}
const codeOf = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code ?? String(e.message); } };
const asRole = async (role, fn) => { await h.db.exec(`set role ${role}`); try { return await fn(); } finally { await h.db.exec('reset role'); } };
const SECRET = 'whsec_local_only_privilege_regression_value';
function delivery(id, type, data) {
  const raw = JSON.stringify({ id, type, created_at: '2026-12-11T00:00:00Z', data });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  return { headers: new Headers({ 'PostOnce-Signature': `t=${t},v1=${v1}`, 'PostOnce-Event-Id': id, 'PostOnce-Event-Type': type }), rawBody: new TextEncoder().encode(raw) };
}
const adapter = { async getTikTokCreatorCapabilities() { return { creatorNickname: 'n', creatorUsername: 'u', privacyOptions: ['SELF_ONLY'], commentDisabled: true, duetDisabled: true, stitchDisabled: true, maxVideoPostDurationSec: 60 }; } };
const sender = { async verifyAccount() {}, async createPost() { throw new Error('must_not_send'); }, async getPost() { throw new Error('must_not_read'); } };
const accounts = { async getTikTokAccountStatus({ accountId }) { return { accountId, status: 'connected' }; } };
const reader = { async getPost() { throw new Error('unexpected_post_read'); } };
let A, B;

test.before(async () => {
  h = await createSupabaseLite({ stopBefore: FIRST_EXPLICIT_GRANT_MIGRATION });
  await h.db.exec(SET_PRODUCTION_DEFAULTS);
  await h.applyPending('0099');
  A = await tenant(h.db);
  B = await tenant(h.db);
});
test.after(async () => { await h?.db.close(); });

test('harness default privileges equal Production byte-for-byte', async () => {
  const rows = (await h.db.query(`select d.defaclobjtype::text t, d.defaclacl::text acl from pg_default_acl d
    where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace order by 1`)).rows;
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.t, r.acl])), PRODUCTION_PUBLIC_DEFAULT_ACLS);
});

test('WITHOUT 0099 (0095–0098 as written) the always-on reads fail closed under Production defaults — the P0', async () => {
  const db = nativeVideoDb(h.db, { standalone: true });
  await asRole('service_role', async () => {
    await assert.rejects(postOnceTikTokDraftLocks(db, A.id, [A.draft]), /postonce_tiktok_queue_read_failed/);
    await assert.rejects(getPostOnceConnectionStatus(db, A.id), /postonce_connection_read_failed/);
    await assert.rejects(tiktokDraftProviderHolder(db, A.id, A.draft), /tiktok_provider_claim_read_failed/);
    assert.equal(await countPostOnceMediaHolds(db, A.id, A.path), null, 'unknown, so the object is kept');
  });
  assert.ok(db.errors.every((m) => /permission denied/.test(m)) && db.errors.length >= 3, db.errors.join(' | '));
  await h.applyPending();
});

test('WITH 0099 every server-side PostOnce read and the worker write succeed as service_role', async () => {
  const db = nativeVideoDb(h.db, { standalone: true });
  await asRole('service_role', async () => {
    assert.equal((await getPostOnceConnectionStatus(db, A.id)).connected, true);
    assert.equal((await readPostOnceTikTokConnectionForNotice(db, A.id)) != null, true);
    assert.ok((await postOnceTikTokDraftLocks(db, A.id, [A.draft])) instanceof Map);
    assert.deepEqual([...await postOnceTikTokQueuedDraftIds(db, A.id, [A.draft])], [A.draft]);
    assert.equal(await countPostOnceMediaHolds(db, A.id, A.path), 0);
    assert.equal(await tiktokDraftProviderHolder(db, A.id, A.draft), 'postonce');
    assert.equal((await loadPostOnceTikTokCreator({ db, adapter, ownerId: A.id, draftId: A.draft })).ok, true);
    assert.equal((await reconcilePostOnceTikTokPosts({ db, sender })).ran, true);
    assert.equal((await runPostOnceTikTokPublishWorker({ db, sender })).claimed, 0, 'the engaged emergency stop still claims nothing');
    assert.equal((await handlePostOnceWebhook(delivery('evt_p', 'post.published', { id: 'po_unknown' }), { secret: SECRET, db: () => db, reader, accounts })).body.code, 'post_not_recorded_yet');
    assert.notEqual((await handlePostOnceWebhook(delivery('evt_a', 'account.reconnect_required', { id: A.acct }), { secret: SECRET, db: () => db, reader, accounts })).body.code, 'connection_read_failed');
    await cancelPostOnceTikTokForDraft(db, B.id, B.draft);
  });
  assert.deepEqual(db.errors.filter((m) => /permission denied/.test(m)), []);

  // The worker's one direct write (markUnresolved): its CHECK constraints call
  // validators, so it also needs EXECUTE on them under Production defaults.
  const token = randomUUID();
  await h.db.exec("set session_replication_role = replica");
  await h.db.query("update postonce_tiktok_publish_queue set status='sending', claim_token=$2, claimed_at=now(), first_sent_at=now(), attempts=1, last_attempt_at=now() where id=$1", [A.row.id, token]);
  await h.db.exec("set session_replication_role = origin");
  await asRole('service_role', async () => {
    const r = await db.from('postonce_tiktok_publish_queue')
      .update({ status: 'unresolved', claimed_at: null, claim_token: null, failure_code: 'privilege_test' })
      .eq('id', A.row.id).eq('owner_user_id', A.id).eq('status', 'sending').eq('claim_token', token).select('id');
    assert.equal(r.error, null);
    assert.equal(r.data.length, 1);
    const illegal = await db.from('postonce_tiktok_publish_queue').update({ status: 'scheduled' }).eq('id', A.row.id).select('id');
    assert.ok(illegal.error && illegal.error.code !== '42501', 'the queue guard (not a privilege error) refuses an illegal transition');
  });
});

test('after 0100 service_role holds no TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on any PostOnce table, and cannot truncate or lock one', async () => {
  const tables = [...restrictedEraTables().keys()].filter((t) => /postonce|draft_tiktok_provider_claims/.test(t));
  assert.ok(tables.length >= 9);
  const held = (await h.db.query(`select t, p from unnest($1::text[]) t, unnest(array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
    where has_table_privilege('service_role', ('public.' || t)::regclass, p)`, [tables])).rows;
  assert.deepEqual(held, [], 'a PostOnce table lets service_role bypass the row guards (TRUNCATE) or alter it: revoke Dxtm as 0100 does');
  for (const t of tables) {
    await h.db.exec('begin');
    try {
      await h.db.exec('set local role service_role');
      assert.equal(await codeOf(h.db.query(`truncate public.${t}`)), '42501', `truncate ${t}`);
    } finally { await h.db.exec('rollback'); }
    await h.db.exec('begin');
    try {
      await h.db.exec('set local role service_role');
      assert.equal(await codeOf(h.db.query(`lock table public.${t} in access exclusive mode`)), '42501', `lock ${t}`);
    } finally { await h.db.exec('rollback'); }
  }
});

test('service_role gains nothing beyond 0099: no other writes, no new reads, stop still engaged', async () => {
  await asRole('service_role', async () => {
    for (const sql of [
      'update postonce_tiktok_publish_queue set first_sent_at = null where false',
      "update postonce_tiktok_publish_queue set privacy_level = 'PUBLIC_TO_EVERYONE' where false",
      'insert into postonce_tiktok_publish_queue(id) values (gen_random_uuid())',
      'delete from postonce_tiktok_publish_queue where false',
      "update postonce_tiktok_connections set status = 'connected' where false",
      'delete from draft_tiktok_provider_claims where false',
      'select 1 from postonce_connect_states',
      'select 1 from postonce_tiktok_media_urls',
      'update postonce_tiktok_emergency_stop set engaged = false',
      'delete from postonce_tiktok_send_authorizations',
    ]) assert.equal(await codeOf(h.db.query(sql)), '42501', sql);
  });
  assert.deepEqual((await h.db.query('select engaged from postonce_tiktok_emergency_stop')).rows, [{ engaged: true }]);
  assert.equal((await h.db.query('select count(*)::int n from postonce_tiktok_send_authorizations')).rows[0].n, 0);
});

test('anon, authenticated and PUBLIC gain nothing; owner reads stay tenant-isolated', async () => {
  const tables = (await h.db.query(`select relname from pg_class where relnamespace='public'::regnamespace and relkind='r'
    and (relname ~ 'postonce' or relname = 'draft_tiktok_provider_claims') order by 1`)).rows.map((r) => r.relname);
  const fns = (await h.db.query(`select p.oid::regprocedure::text f from pg_proc p where p.pronamespace='public'::regnamespace
    and (p.proname ~ 'postonce' or p.proname ~ 'tiktok_draft_provider' or p.proname = 'tiktok_publish_queue_provider_guard')`)).rows.map((r) => r.f);
  assert.ok(tables.length >= 9 && fns.length >= 40);
  for (const role of ['anon', 'authenticated']) {
    const exec = (await h.db.query(`select f from unnest($1::text[]) f where has_function_privilege($2, f::regprocedure, 'execute')`, [fns, role])).rows;
    assert.deepEqual(exec, [], `${role} executes no PostOnce function`);
    await h.db.query("select set_config('request.jwt.claim.sub', $1, false)", [B.id]);
    await asRole(role, async () => {
      for (const t of tables) for (const sql of [`select * from public.${t} limit 1`, `delete from public.${t} where false`, `truncate public.${t}`]) {
        assert.equal(await codeOf(h.db.query(sql)), '42501', `${role}: ${sql}`);
      }
      if (role === 'authenticated') {
        const conns = (await h.db.query('select owner_user_id from public.postonce_tiktok_connections')).rows;
        const queue = (await h.db.query('select owner_user_id from public.postonce_tiktok_publish_queue')).rows;
        assert.deepEqual(conns, [{ owner_user_id: B.id }]);
        assert.ok(queue.every((r) => r.owner_user_id === B.id));
      }
    });
  }
  const publicEntries = (await h.db.query(`
    select c.relname::text k, c.relacl::text v from pg_class c where c.relnamespace='public'::regnamespace and (c.relname ~ 'postonce' or c.relname='draft_tiktok_provider_claims')
    union all select p.proname::text, p.proacl::text from pg_proc p where p.pronamespace='public'::regnamespace and p.proname ~ 'postonce'`)).rows
    .filter((r) => /(^|[{,])=/.test(r.v ?? ''));
  assert.deepEqual(publicEntries, [], 'PUBLIC holds nothing');
});

test('the admin audit log can be added to but not read, changed or emptied by the server, under Production defaults', async () => {
  const { recordAdminAuditEvent } = await import('../lib/admin/audit.ts');
  const count = async () => (await h.db.query('select count(*)::int n from public.admin_audit_events')).rows[0].n;
  const before = await count();
  await asRole('service_role', async () => {
    await recordAdminAuditEvent({ from: (table) => ({ insert: async (row) => {
      const keys = Object.keys(row), values = keys.map((k) => (row[k] && typeof row[k] === 'object' ? JSON.stringify(row[k]) : row[k]));
      try { await h.db.query(`insert into public.${table}(${keys.join(',')}) values(${keys.map((_, i) => '$' + (i + 1)).join(',')})`, values); return { error: null }; } catch (error) { return { error }; }
    } }) }, { actorUserId: A.id, action: 'admin.section.view', result: 'granted', requestId: randomUUID() });
    for (const sql of ['select * from public.admin_audit_events', "update public.admin_audit_events set reason = 'x'", 'delete from public.admin_audit_events', 'truncate public.admin_audit_events']) {
      assert.equal(await codeOf(h.db.query(sql)), '42501', sql);
    }
  });
  assert.equal(await count(), before + 1);
});
