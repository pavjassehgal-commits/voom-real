/**
 * 0102 on NATIVE PostgreSQL 17 (Production runs 17.6), through the generated execution
 * procedures, executed as a NON-superuser `postgres` owner with Supabase's default privileges.
 *
 * Opt-in: VOOM_PG17_PREFIX=<dir with node_modules/@embedded-postgres/<platform>/native/bin and node_modules/pg>.
 * Skips otherwise. Starts a throwaway cluster on a Unix socket only (no TCP), deletes it after.
 * No hosted database, network or real data is involved. PostgREST itself is NOT exercised here.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SCAFFOLD, migrationSql } from "./helpers/pglite-supabase.mjs";

const PREFIX = process.env.VOOM_PG17_PREFIX;
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const ALL = ["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_insights"];
const PROD_TABLE_ACL = "{postgres=arwdDxtm/postgres,service_role=rDxtm/postgres,authenticated=r/postgres}";
const PROD_FUNCTION_ACL = "{postgres=X/postgres,service_role=X/postgres}";
const PROD_FUNCTION_SHA256 = "58db06ef5aebd2ae28898d82850326020087b0ee515aeb11111a403e80ee15e8";
const acl = (text) => (text ?? "").replace(/^\{|\}$/g, "").split(",").filter(Boolean).sort().join(",");
const SIG12 = "public.save_instagram_connection(uuid,text,text,text,text,text,text[],timestamptz,text,text,text,smallint)";

const skip = !PREFIX && "set VOOM_PG17_PREFIX to run native PostgreSQL 17 validation";
let bin, dir, admin, owner, listener, notes = [], owners;

async function connect(Client, user) {
  const client = new Client({ host: dir, port: 54329, user, database: "postgres" });
  await client.connect();
  return client;
}
const rows = async (client, sql, args) => (await client.query(sql, args)).rows;
const one = async (client, sql, args) => (await rows(client, sql, args))[0];
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));
async function notifiedBy(fn) {
  notes = [];
  let error = null;
  try { await fn(); } catch (caught) { error = caught; }
  await settle();
  return { error, notes: [...notes] };
}
const save = (client, who, ig, grants) => one(client, `select public.save_instagram_connection(p_owner_user_id => $1, p_instagram_user_id => $2,
  p_username => 'fictional_shop', p_display_name => null, p_account_type => 'BUSINESS', p_profile_picture_url => null,
  p_scopes => $3::text[], p_token_expires_at => now() + interval '50 days', p_encrypted_access_token => 'cipher',
  p_token_iv => 'iv', p_token_auth_tag => 'tag', p_key_version => 2::smallint${grants ? ", p_granted_scopes => $4::text[]" : ""}) as id`,
  grants ? [who, ig, ALL, grants] : [who, ig, ALL]);
/** PostgREST runs each RPC as: begin; set local role <jwt role>; set_config(claims); select fn(named args); commit. */
async function asPostgrest(role, fn) {
  await owner.query("begin");
  try {
    await owner.query(`set local role ${role}`);
    return await fn();
  } finally { await owner.query("rollback"); }
}
const state = async () => one(admin, `select
  to_regprocedure('${SIG12}') is not null as old_fn,
  (select count(*)::int from pg_proc where proname = 'save_instagram_connection') as fns,
  (select count(*)::int from information_schema.columns where table_name = 'instagram_connections' and column_name = 'scope_evidence') as evidence_col,
  (select count(*)::int from supabase_migrations.schema_migrations where version = '0102') as receipt,
  (select max(version) from supabase_migrations.schema_migrations) as head`);
const APPLY = read("supabase/ops/0102_instagram_granted_scopes.apply.sql");
const UNDO = read("supabase/ops/0102_instagram_granted_scopes.rollback.sql");
const FORWARD = read("supabase/migrations/0102_instagram_granted_scopes.sql");

test.before(async () => {
  if (skip) return;
  const require = createRequire(join(PREFIX, "package.json"));
  const { Client } = require("pg");
  const platform = readdirSync(join(PREFIX, "node_modules/@embedded-postgres"))[0];
  bin = join(PREFIX, "node_modules/@embedded-postgres", platform, "native/bin");
  dir = mkdtempSync(join(tmpdir(), "pg17-"));
  execFileSync(join(bin, "initdb"), ["-D", join(dir, "data"), "-U", "supabase_admin", "--auth=trust", "-E", "UTF8", "--locale=C"], { stdio: "ignore" });
  execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-o", `-p 54329 -k ${dir} -c listen_addresses=''`, "-l", join(dir, "log"), "-w", "start"], { stdio: "ignore" });
  admin = await connect(Client, "supabase_admin");
  assert.match((await one(admin, "select version() as v")).v, /^PostgreSQL 17\./);

  // Supabase-shaped roles: `postgres` is NOT a superuser; it owns public objects and has BYPASSRLS.
  await admin.query(SCAFFOLD);
  await admin.query(`create role postgres login nosuperuser createrole bypassrls;
    grant anon, authenticated, service_role to postgres;
    grant usage, create on schema public to postgres;
    grant usage on schema public to anon, authenticated, service_role;
    grant usage on schema auth to postgres; grant references, select on auth.users to postgres;
    create schema supabase_migrations authorization postgres;`);
  for (const file of readdirSync(new URL("../supabase/migrations/", import.meta.url)).sort()) {
    if (file.endsWith(".sql") && file < "0102") await admin.query(migrationSql(file));
  }
  // Production ownership and ACLs for everything 0102 touches.
  await admin.query(`
    do $$ declare r record; begin
      for r in select c.oid::regclass as t from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v','S') loop
        execute format('alter table %s owner to postgres', r.t); end loop;
      for r in select p.oid::regprocedure as f from pg_proc p where p.pronamespace = 'public'::regnamespace loop
        execute format('alter function %s owner to postgres', r.f); end loop;
    end $$;
    alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
    revoke all on public.instagram_connections from anon, authenticated, service_role;
    grant select on public.instagram_connections to authenticated;
    grant select, references, trigger, truncate, maintain on public.instagram_connections to service_role;`);
  assert.equal(acl((await one(admin, "select relacl::text as a from pg_class where oid = 'public.instagram_connections'::regclass")).a), acl(PROD_TABLE_ACL));
  assert.equal(acl((await one(admin, `select proacl::text as a from pg_proc where oid = '${SIG12}'::regprocedure`)).a), acl(PROD_FUNCTION_ACL));

  owner = await connect(Client, "postgres");
  await owner.query(`create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
    insert into supabase_migrations.schema_migrations (version, name, statements)
    select lpad(n::text, 4, '0'), 'synthetic_' || n, array['-- synthetic']::text[] from generate_series(1, 101) n;`);
  listener = await connect(Client, "postgres");
  listener.on("notification", (msg) => notes.push(`${msg.channel}:${msg.payload}`));
  await listener.query("listen pgrst");

  owners = { a: randomUUID(), b: randomUUID(), tx: randomUUID() };
  for (const id of Object.values(owners)) await admin.query("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.invalid`]);
  await asPostgrestCommit(async () => { await save(owner, owners.a, "ig-shared"); await save(owner, owners.b, "ig-shared"); });
});
async function asPostgrestCommit(fn) {
  await owner.query("begin"); await owner.query("set local role service_role");
  try { await fn(); await owner.query("commit"); } catch (error) { await owner.query("rollback"); throw error; }
}

test.after(async () => {
  if (skip) return;
  for (const client of [listener, owner, admin]) await client?.end().catch(() => {});
  try { execFileSync(join(bin, "pg_ctl"), ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"], { stdio: "ignore" }); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("PG17 reproduces Production's pre-0102 function byte-for-byte (preflight hash)", { skip }, async () => {
  assert.equal(sha256((await one(admin, `select pg_get_functiondef('${SIG12}'::regprocedure) as d`)).d), PROD_FUNCTION_SHA256);
});

test("preflight refusals and an injected late failure change nothing and send no reload", { skip }, async () => {
  const before = await state();
  // Ledger head moved.
  await owner.query("insert into supabase_migrations.schema_migrations (version, name) values ('0103', 'other')");
  let r = await notifiedBy(() => owner.query(APPLY));
  assert.match(r.error?.message ?? "", /voom_0102_ledger_head_moved/); assert.deepEqual(r.notes, []);
  await owner.query("rollback").catch(() => {});
  await owner.query("delete from supabase_migrations.schema_migrations where version = '0103'");
  // Function drifted.
  await admin.query(`alter function ${SIG12} set work_mem = '4MB'`);
  r = await notifiedBy(() => owner.query(APPLY));
  assert.match(r.error?.message ?? "", /voom_0102_function_drifted/); assert.deepEqual(r.notes, []);
  await owner.query("rollback").catch(() => {});
  await admin.query(`alter function ${SIG12} reset work_mem`);
  // Rollback before apply.
  r = await notifiedBy(() => owner.query(UNDO));
  assert.match(r.error?.message ?? "", /voom_0102_receipt_not_found/); assert.deepEqual(r.notes, []);
  await owner.query("rollback").catch(() => {});
  // A failure AFTER the DDL and the ledger insert, right before NOTIFY/COMMIT.
  const injected = APPLY.replace("notify pgrst, 'reload schema';\ncommit;", () => "do $$ begin raise exception 'injected_late_failure'; end $$;\nnotify pgrst, 'reload schema';\ncommit;");
  assert.notEqual(injected, APPLY);
  r = await notifiedBy(() => owner.query(injected));
  assert.match(r.error?.message ?? "", /injected_late_failure/); assert.deepEqual(r.notes, [], "NOTIFY is never delivered for an aborted transaction");
  await owner.query("rollback").catch(() => {});
  assert.deepEqual(await state(), before, "no schema change and no ledger receipt survived");
  assert.deepEqual(before, { old_fn: true, fns: 1, evidence_col: 0, receipt: 0, head: "0101" });
});

async function refuses(client, sql, pattern) {
  const r = await notifiedBy(() => client.query(sql));
  assert.match(r.error?.message ?? "", pattern);
  assert.deepEqual(r.notes, [], "no reload for a refused procedure");
  await client.query("rollback").catch(() => {});
}
const beforeVerify = (sql, tamper) => sql.replace("do $voom_0102_verify$", () => `${tamper}\ndo $voom_0102_verify$`);

test("ownership and privilege preflight: wrong executor, wrong function owner and drifted ACLs are refused", { skip }, async () => {
  const before = await state();
  await refuses(admin, APPLY, /voom_0102_executor_not_owner/); // run as a superuser instead of postgres
  await admin.query("create role other_owner nologin");
  await admin.query(`alter function ${SIG12} owner to other_owner`);
  await refuses(owner, APPLY, /voom_0102_function_owner/);
  await admin.query(`alter function ${SIG12} owner to postgres`);
  await admin.query(`grant execute on function ${SIG12} to authenticated`);
  await refuses(owner, APPLY, /voom_0102_function_acl_drifted/);
  await admin.query(`revoke execute on function ${SIG12} from authenticated`);
  await admin.query("grant update on public.instagram_connections to service_role");
  await refuses(owner, APPLY, /voom_0102_table_acl_drifted/);
  await admin.query("revoke update on public.instagram_connections from service_role");
  await admin.query("drop role other_owner");
  assert.deepEqual(await state(), before);
});

test("post-verification catches tampering inside the transaction and nothing commits", { skip }, async () => {
  const before = await state();
  const fn13 = "public.save_instagram_connection(uuid,text,text,text,text,text,text[],timestamptz,text,text,text,smallint,text[])";
  for (const [tamper, pattern] of [
    [`grant execute on function ${fn13} to authenticated;`, /voom_0102_function_(privileges|acl)/],
    ["grant execute on function public.instagram_connections_clear_stale_grant() to service_role;", /voom_0102_trigger_function_acl/],
    ["grant update (scope_evidence) on public.instagram_connections to service_role;", /voom_0102_column_grants/],
    ["alter table public.instagram_connections alter column scope_evidence set default 'meta_confirmed';", /voom_0102_column_shape/],
    ["alter table public.instagram_connections drop constraint instagram_connections_scope_evidence_check;", /voom_0102_constraint/],
    [`alter function ${fn13} security invoker;`, /voom_0102_function_definer/],
  ]) {
    const tampered = beforeVerify(APPLY, tamper);
    assert.notEqual(tampered, APPLY);
    await refuses(owner, tampered, pattern);
    assert.deepEqual(await state(), before, tamper);
  }
});

test("the apply procedure, run as non-superuser postgres in one request, migrates, records the exact receipt and reloads once", { skip }, async () => {
  const keep = await rows(admin, "select owner_user_id, instagram_user_id, status, scopes, token_expires_at, updated_at from public.instagram_connections order by 1");
  const secrets = await rows(admin, "select to_jsonb(s) r from public.instagram_connection_secrets s order by owner_user_id");
  let r = await notifiedBy(() => owner.query(APPLY));
  assert.equal(r.error, null, r.error?.message);
  assert.deepEqual(r.notes, ["pgrst:reload schema"], "exactly one reload, after commit");
  assert.deepEqual(await state(), { old_fn: false, fns: 1, evidence_col: 1, receipt: 1, head: "0102" });
  assert.equal(sha256((await one(admin, "select statements[1] s from supabase_migrations.schema_migrations where version = '0102'")).s), sha256(FORWARD));
  assert.deepEqual(await rows(admin, "select owner_user_id, instagram_user_id, status, scopes, token_expires_at, updated_at from public.instagram_connections order by 1"), keep);
  assert.deepEqual(await rows(admin, "select to_jsonb(s) r from public.instagram_connection_secrets s order by owner_user_id"), secrets);
  const fn = await one(admin, "select proacl::text a, pg_get_userbyid(proowner) o from pg_proc where proname = 'save_instagram_connection'");
  assert.equal(acl(fn.a), acl(PROD_FUNCTION_ACL)); assert.equal(fn.o, "postgres");
  assert.equal(acl((await one(admin, "select proacl::text a from pg_proc where proname = 'instagram_connections_clear_stale_grant'")).a), "postgres=X/postgres");
  assert.equal(acl((await one(admin, "select relacl::text a from pg_class where oid = 'public.instagram_connections'::regclass")).a), acl(PROD_TABLE_ACL));
  r = await notifiedBy(() => owner.query(APPLY));
  assert.match(r.error?.message ?? "", /voom_0102_already_recorded/); assert.deepEqual(r.notes, []);
  await owner.query("rollback").catch(() => {});
});

test("PostgREST-shaped RPCs: legacy 12-argument and confirmed calls work for service_role only; definer is non-superuser", { skip }, async () => {
  await asPostgrest("service_role", async () => {
    await save(owner, owners.a, "ig-shared");
    assert.equal((await one(owner, "select scope_evidence e from public.instagram_connections where owner_user_id = $1", [owners.a])).e, "unverified");
    await save(owner, owners.a, "ig-shared", ["instagram_business_basic"]);
    assert.equal((await one(owner, "select scope_evidence e from public.instagram_connections where owner_user_id = $1", [owners.a])).e, "meta_confirmed");
    await assert.rejects(owner.query(`update public.instagram_connections set scope_evidence = 'unverified'`), /permission denied/);
  });
  for (const role of ["anon", "authenticated"]) {
    await asPostgrest(role, () => assert.rejects(save(owner, owners.a, "ig-shared", ["instagram_business_basic"]), /permission denied/));
  }
  assert.equal((await one(admin, "select rolsuper s from pg_roles where rolname = 'postgres'")).s, false);
});

test("two confirmed identity-changing saves in one PG17 transaction keep fresh evidence; foreign writers still clear it", { skip }, async () => {
  await asPostgrest("service_role", async () => {
    await save(owner, owners.tx, "ig-1", ALL);
    const first = await one(owner, "select scopes_verified_at v from public.instagram_connections where owner_user_id = $1", [owners.tx]);
    await save(owner, owners.tx, "ig-2", ["instagram_business_basic"]);
    const second = await one(owner, "select instagram_user_id i, scope_evidence e, granted_scopes g, scopes_verified_at v from public.instagram_connections where owner_user_id = $1", [owners.tx]);
    assert.equal(second.v.getTime(), first.v.getTime());
    assert.deepEqual([second.i, second.e, second.g], ["ig-2", "meta_confirmed", ["instagram_business_basic"]]);
    await owner.query("select public.disconnect_instagram_connection($1)", [owners.tx]);
    assert.equal((await one(owner, "select scope_evidence e from public.instagram_connections where owner_user_id = $1", [owners.tx])).e, "unverified");
  });
});

test("the rollback procedure restores Production's exact function, removes only its receipt, reloads once, and can be re-applied", { skip }, async () => {
  await asPostgrestCommit(() => save(owner, owners.b, "ig-shared", ALL));
  const keep = await rows(admin, "select owner_user_id, instagram_user_id, status, scopes, token_expires_at from public.instagram_connections order by 1");
  let r = await notifiedBy(() => owner.query(UNDO));
  assert.equal(r.error, null, r.error?.message);
  assert.deepEqual(r.notes, ["pgrst:reload schema"]);
  assert.deepEqual(await state(), { old_fn: true, fns: 1, evidence_col: 0, receipt: 0, head: "0101" });
  assert.equal(sha256((await one(admin, `select pg_get_functiondef('${SIG12}'::regprocedure) as d`)).d), PROD_FUNCTION_SHA256);
  assert.equal(acl((await one(admin, `select proacl::text a from pg_proc where oid = '${SIG12}'::regprocedure`)).a), acl(PROD_FUNCTION_ACL));
  assert.deepEqual(await rows(admin, "select owner_user_id, instagram_user_id, status, scopes, token_expires_at from public.instagram_connections order by 1"), keep);
  await asPostgrest("service_role", () => save(owner, owners.a, "ig-shared"));
  r = await notifiedBy(() => owner.query(APPLY));
  assert.equal(r.error, null, r.error?.message);
  assert.deepEqual(r.notes, ["pgrst:reload schema"]);
  r = await notifiedBy(() => owner.query(UNDO));
  assert.equal(r.error, null, r.error?.message);
});

test("rollback procedure is atomic under an injected late failure and refuses when 0102 is not the ledger head", { skip }, async () => {
  let r = await notifiedBy(() => owner.query(APPLY)); assert.equal(r.error, null, r.error?.message);
  const applied = await state();
  const injected = UNDO.replace("notify pgrst, 'reload schema';\ncommit;", () => "do $$ begin raise exception 'injected_undo_failure'; end $$;\nnotify pgrst, 'reload schema';\ncommit;");
  assert.notEqual(injected, UNDO);
  await refuses(owner, injected, /injected_undo_failure/);
  assert.deepEqual(await state(), applied, "a failed rollback leaves 0102 fully applied with its receipt");
  await refuses(admin, UNDO, /voom_0102_executor_not_owner/);
  await owner.query("insert into supabase_migrations.schema_migrations (version, name) values ('0103', 'later')");
  await refuses(owner, UNDO, /voom_0102_not_ledger_head/);
  await owner.query("delete from supabase_migrations.schema_migrations where version = '0103'");
  assert.deepEqual(await state(), applied);
  r = await notifiedBy(() => owner.query(UNDO)); assert.equal(r.error, null, r.error?.message);
  assert.deepEqual(r.notes, ["pgrst:reload schema"]);
  assert.deepEqual(await state(), { old_fn: true, fns: 1, evidence_col: 0, receipt: 0, head: "0101" });
  assert.equal((await one(admin, `select pg_get_userbyid(proowner) o from pg_proc where oid = '${SIG12}'::regprocedure`)).o, "postgres");
});

/** Fingerprints exactly as the procedures compute them (search_path ''). */
async function installedFingerprints() {
  const { installedFingerprintQuery } = await import("../supabase/ops/build-0102-instagram-procedures.mjs");
  await owner.query("begin");
  try { await owner.query("set local search_path = ''"); return (await owner.query(installedFingerprintQuery())).rows[0].fp; }
  finally { await owner.query("rollback"); }
}
const block = (start, end = "$$;") => { const i = FORWARD.indexOf(start); assert.ok(i >= 0, start); return FORWARD.slice(i, FORWARD.indexOf(end, i) + end.length); };
const SAVE_FN = block("create function public.save_instagram_connection(");
const TRIGGER_FN = block("create function public.instagram_connections_clear_stale_grant()");
const TRIGGER = block("create trigger instagram_connections_clear_stale_grant", ";");
const CONSTRAINT = block("alter table public.instagram_connections\n  add constraint instagram_connections_scope_evidence_check", ";");
const orReplace = (sql) => sql.replace("create function", "create or replace function");
const withComment = (sql) => orReplace(sql).replace("\nbegin\n", "\nbegin\n  -- unapproved drift\n");
const FN13 = "public.save_instagram_connection(uuid,text,text,text,text,text,text[],timestamptz,text,text,text,smallint,text[])";

test("rollback refuses ANY drift from the approved installed state before touching anything (no partial rollback)", { skip }, async () => {
  const { EXPECTED_INSTALLED } = await import("../supabase/ops/build-0102-instagram-procedures.mjs");
  let r = await notifiedBy(() => owner.query(APPLY)); assert.equal(r.error, null, r.error?.message);
  assert.deepEqual(await installedFingerprints(), EXPECTED_INSTALLED, "the installed state is exactly the approved, pinned one");
  const applied = await state();
  const objects = async () => one(admin, `select
    to_regprocedure('${FN13}') is not null as fn13,
    to_regprocedure('public.instagram_connections_clear_stale_grant()') is not null as trigger_fn,
    (select count(*)::int from pg_trigger where tgname = 'instagram_connections_clear_stale_grant') as triggers,
    (select count(*)::int from information_schema.columns where table_name = 'instagram_connections' and column_name in ('granted_scopes','scopes_verified_at','scope_evidence')) as columns,
    (select count(*)::int from pg_constraint where conname = 'instagram_connections_scope_evidence_check') as constraints,
    (select count(*)::int from supabase_migrations.schema_migrations where version = '0102') as receipt`);
  const intact = await objects();
  assert.deepEqual(intact, { fn13: true, trigger_fn: true, triggers: 1, columns: 3, constraints: 1, receipt: 1 });

  const cases = [
    ["save function body changed", withComment(SAVE_FN), orReplace(SAVE_FN), /voom_0102_installed_save_function_drifted/],
    ["save function SET clause added", `alter function ${FN13} set work_mem = '4MB'`, `alter function ${FN13} reset work_mem`, /voom_0102_installed_save_function_drifted/],
    ["trigger function body changed", withComment(TRIGGER_FN), orReplace(TRIGGER_FN), /voom_0102_installed_trigger_function_drifted/],
    ["trigger disabled", "alter table public.instagram_connections disable trigger instagram_connections_clear_stale_grant",
      "alter table public.instagram_connections enable trigger instagram_connections_clear_stale_grant", /voom_0102_installed_trigger_drifted/],
    ["trigger redefined (narrower event)", "drop trigger instagram_connections_clear_stale_grant on public.instagram_connections; " + TRIGGER.replace("before update on", "before update of status on"),
      "drop trigger instagram_connections_clear_stale_grant on public.instagram_connections; " + TRIGGER, /voom_0102_installed_trigger_drifted/],
    ["extra trigger using the evidence function", "create trigger zz_extra before update on public.instagram_connections for each row execute function public.instagram_connections_clear_stale_grant()",
      "drop trigger zz_extra on public.instagram_connections", /voom_0102_installed_trigger_drifted/],
    ["evidence column default added", "alter table public.instagram_connections alter column scopes_verified_at set default now()",
      "alter table public.instagram_connections alter column scopes_verified_at drop default", /voom_0102_installed_evidence_columns_drifted/],
    ["evidence column default changed", "alter table public.instagram_connections alter column scope_evidence set default 'unverified '",
      "alter table public.instagram_connections alter column scope_evidence set default 'unverified'", /voom_0102_installed_evidence_columns_drifted/],
    ["constraint re-added NOT VALID", "alter table public.instagram_connections drop constraint instagram_connections_scope_evidence_check; " + CONSTRAINT.replace(/;$/, " not valid;"),
      "alter table public.instagram_connections drop constraint instagram_connections_scope_evidence_check; " + CONSTRAINT, /voom_0102_installed_constraint_drifted/],
  ];
  for (const [label, drift, restore, pattern] of cases) {
    await owner.query(drift);
    assert.notDeepEqual(await installedFingerprints(), EXPECTED_INSTALLED, `${label}: drift is visible`);
    r = await notifiedBy(() => owner.query(UNDO));
    assert.match(r.error?.message ?? "", pattern, label);
    assert.deepEqual(r.notes, [], `${label}: no reload`);
    await owner.query("rollback").catch(() => {});
    assert.deepEqual(await objects(), intact, `${label}: nothing was dropped (no partial rollback)`);
    assert.deepEqual(await state(), applied, `${label}: receipt and ledger untouched`);
    await owner.query(restore);
    assert.deepEqual(await installedFingerprints(), EXPECTED_INSTALLED, `${label}: restored to the approved state`);
  }
  r = await notifiedBy(() => owner.query(UNDO)); assert.equal(r.error, null, r.error?.message);
  assert.deepEqual(r.notes, ["pgrst:reload schema"]);
  assert.deepEqual(await state(), { old_fn: true, fns: 1, evidence_col: 0, receipt: 0, head: "0101" });
});
