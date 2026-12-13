#!/usr/bin/env node
/**
 * Builds the transaction-aware execution procedures for migration 0102.
 *
 *   node supabase/ops/build-0102-instagram-procedures.mjs          # (re)write both procedures
 *   node supabase/ops/build-0102-instagram-procedures.mjs --check  # fail if they are stale
 *
 * Each procedure is ONE SQL request that runs in ONE transaction:
 *   preflight (refuses on any drift) -> the reviewed script, verbatim -> exact ledger
 *   receipt (apply) or removal of that exact receipt (rollback) -> post-verification ->
 *   NOTIFY pgrst 'reload schema' (PostgreSQL delivers it only if the transaction commits).
 * Any failure aborts everything: no schema change, no ledger change, no reload.
 *
 * The forward/rollback scripts are embedded byte-for-byte and pinned by SHA-256 here, so a
 * reviewed checksum cannot silently change. Nothing here connects to any database.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(root + path, "utf8");
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

export const VERSION = "0102";
export const NAME = "instagram_granted_scopes";
export const FORWARD_PATH = "supabase/migrations/0102_instagram_granted_scopes.sql";
export const ROLLBACK_PATH = "supabase/rollbacks/0102_instagram_granted_scopes.sql";
export const APPLY_PATH = "supabase/ops/0102_instagram_granted_scopes.apply.sql";
export const UNDO_PATH = "supabase/ops/0102_instagram_granted_scopes.rollback.sql";
/** Production ledger head when this procedure was prepared (read-only check, 2026-12-13). */
export const EXPECTED_LEDGER_HEAD = "0101";
/** sha256 of Production's pg_get_functiondef(save_instagram_connection 12-arg), captured read-only 2026-12-13. */
export const PRODUCTION_FUNCTION_SHA256 = "58db06ef5aebd2ae28898d82850326020087b0ee515aeb11111a403e80ee15e8";
const OLD_SIGNATURE = "public.save_instagram_connection(uuid,text,text,text,text,text,text[],timestamptz,text,text,text,smallint)";
const NEW_SIGNATURE = "public.save_instagram_connection(uuid,text,text,text,text,text,text[],timestamptz,text,text,text,smallint,text[])";
const RECEIPT_TAG = "$voom_0102_receipt$";
/** Production owner of instagram_connections and of every public function (read-only check, 2026-12-13). */
export const EXPECTED_OWNER = "postgres";
/** Production ACLs (read-only, 2026-12-13), as sorted aclitem text. */
export const EXPECTED_TABLE_ACL = ["authenticated=r/postgres", "postgres=arwdDxtm/postgres", "service_role=rDxtm/postgres"];
export const EXPECTED_SAVE_FUNCTION_ACL = ["postgres=X/postgres", "service_role=X/postgres"];
export const EXPECTED_TRIGGER_FUNCTION_ACL = ["postgres=X/postgres"];
/** sha256 of pg_get_constraintdef(instagram_connections_scope_evidence_check) on PostgreSQL 17.6. */
export const EXPECTED_CONSTRAINT_SHA256 = "019231b3afaf6cbdac9ac0ee189d0853624e3d87623d569a2bdbfa7a8ac04a7c";
const TRIGGER_FUNCTION = "public.instagram_connections_clear_stale_grant()";
const sha = (expr) => `encode(sha256(convert_to(coalesce((${expr}), ''), 'UTF8')), 'hex')`;
/**
 * Exact fingerprints of the approved INSTALLED 0102 state (each is sha256 of the SQL text below).
 * A missing object hashes the empty string and therefore never matches.
 */
export const INSTALLED_FINGERPRINT_SQL = {
  save_function: sha(`select pg_get_functiondef(to_regprocedure('public.save_instagram_connection(uuid,text,text,text,text,text,text[],timestamptz,text,text,text,smallint,text[])'))`),
  trigger_function: sha(`select pg_get_functiondef(to_regprocedure('${"public.instagram_connections_clear_stale_grant()"}')) || '|owner=' || pg_get_userbyid(proowner) from pg_proc where oid = to_regprocedure('${"public.instagram_connections_clear_stale_grant()"}')`),
  trigger: sha(`select string_agg(pg_get_triggerdef(t.oid, false) || '|enabled=' || t.tgenabled::text, ';' order by t.tgname) from pg_trigger t
      where not t.tgisinternal and (t.tgfoid = to_regprocedure('public.instagram_connections_clear_stale_grant()') or (t.tgrelid = 'public.instagram_connections'::regclass and t.tgname = '${"instagram_connections_clear_stale_grant"}'))`),
  evidence_columns: sha(`select string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':notnull=' || a.attnotnull::text || ':default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-')
      || ':collation=' || a.attcollation::regcollation::text || ':identity=' || a.attidentity::text || ':generated=' || a.attgenerated::text, ';' order by a.attname)
      from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'public.instagram_connections'::regclass and not a.attisdropped and a.attname in ('granted_scopes', 'scopes_verified_at', 'scope_evidence')`),
  constraint: sha(`select pg_get_constraintdef(oid) || '|validated=' || convalidated::text from pg_constraint
      where conname = 'instagram_connections_scope_evidence_check' and conrelid = 'public.instagram_connections'::regclass and contype = 'c'`),
};
/** Captured on PostgreSQL 17.6 from the state the forward migration installs (run as postgres). */
export const EXPECTED_INSTALLED = {
  save_function: "517e9f44f0340d79ef2b54404020b6451bb7b6ad501ca142714e6812458df2ba",
  trigger_function: "206a5da7294ebb0d0f3d558662d3e63f3c745bc15f4c77225f3bea0ac0af9f8c",
  trigger: "a943b61f03fce59944b4fe227aecddd9707d91de9773845db085af3a9d1d40f2",
  evidence_columns: "ea81ec4c64fa6266d8fe09c6a9354392fa241c6b28fee54295ecaca67d1855ba",
  constraint: "541f72835e959fbe9b63c328259e4ae071e67e93cd93225dbd9a500d0ba13fe1",
};
/** SQL that raises voom_0102_installed_<name>_drifted unless every fingerprint matches exactly. */
const installedStateChecks = () => Object.keys(INSTALLED_FINGERPRINT_SQL).map((name) =>
  `  if ${INSTALLED_FINGERPRINT_SQL[name]} <> '${EXPECTED_INSTALLED[name]}' then raise exception 'voom_0102_installed_${name}_drifted'; end if;`).join("\n");
/** Read-only query returning every fingerprint. Run it with `set local search_path = ''`, as the procedures do. */
export const installedFingerprintQuery = () =>
  `select json_build_object(${Object.keys(INSTALLED_FINGERPRINT_SQL).map((name) => `'${name}', ${INSTALLED_FINGERPRINT_SQL[name]}`).join(", ")}) as fp`;
const sqlArray = (items) => `array[${items.map((item) => `'${item}'`).join(", ")}]::text[]`;
const aclOf = (expr) => `(select coalesce(array_agg(a::text order by a::text), array[]::text[]) from unnest(${expr}) a)`;

function guard(script, label) {
  if (script.includes(RECEIPT_TAG)) throw new Error(`${label} contains the receipt quote tag`);
  if (/^\s*(begin|commit|rollback)\s*;/im.test(script.replace(/\$\$[\s\S]*?\$\$/g, ""))) {
    throw new Error(`${label} must not contain its own transaction boundaries`);
  }
}

export function buildProcedures() {
  const forward = read(FORWARD_PATH);
  const rollback = read(ROLLBACK_PATH);
  guard(forward, FORWARD_PATH);
  guard(rollback, ROLLBACK_PATH);
  const forwardSha = sha256(forward);
  const rollbackSha = sha256(rollback);
  const header = (purpose, script, sha) => `-- GENERATED by supabase/ops/build-0102-instagram-procedures.mjs. Do not edit; regenerate.
-- ${purpose}
-- Embeds ${script} verbatim (sha256 ${sha}).
-- Run as ONE request against the intended database only, after separate authorization.
-- Every check below aborts the whole transaction: no schema change, no ledger change, no reload.
`;

  const apply = `${header(`Apply migration ${VERSION} (${NAME}) atomically with its exact ledger receipt.`, FORWARD_PATH, forwardSha)}
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
-- Deterministic catalog text (fingerprints, regclass/regprocedure) regardless of the session's search_path.
set local search_path = '';

do $voom_0102_preflight$
declare v_fn regprocedure := to_regprocedure('${OLD_SIGNATURE}');
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then raise exception 'voom_0102_ledger_missing'; end if;
  if exists (select 1 from supabase_migrations.schema_migrations where version = '${VERSION}') then raise exception 'voom_0102_already_recorded'; end if;
  if (select max(version) from supabase_migrations.schema_migrations) is distinct from '${EXPECTED_LEDGER_HEAD}' then raise exception 'voom_0102_ledger_head_moved'; end if;
  if v_fn is null then raise exception 'voom_0102_function_missing'; end if;
  if current_user <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_executor_not_owner'; end if;
  if (select pg_get_userbyid(proowner) from pg_proc where oid = v_fn) <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_function_owner'; end if;
  if (select pg_get_userbyid(relowner) from pg_class where oid = 'public.instagram_connections'::regclass) <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_table_owner'; end if;
  if ${aclOf("(select proacl from pg_proc where oid = v_fn)")} <> ${sqlArray(EXPECTED_SAVE_FUNCTION_ACL)} then raise exception 'voom_0102_function_acl_drifted'; end if;
  if ${aclOf("(select relacl from pg_class where oid = 'public.instagram_connections'::regclass)")} <> ${sqlArray(EXPECTED_TABLE_ACL)} then raise exception 'voom_0102_table_acl_drifted'; end if;
  if to_regprocedure('${TRIGGER_FUNCTION}') is not null
     or exists (select 1 from pg_constraint where conname = 'instagram_connections_scope_evidence_check') then raise exception 'voom_0102_objects_exist'; end if;
  if (select count(*) from pg_proc where proname = 'save_instagram_connection' and pronamespace = 'public'::regnamespace) <> 1 then raise exception 'voom_0102_unexpected_overload'; end if;
  if encode(sha256(convert_to(pg_get_functiondef(v_fn), 'UTF8')), 'hex') <> '${PRODUCTION_FUNCTION_SHA256}' then raise exception 'voom_0102_function_drifted'; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'instagram_connections'
             and column_name in ('granted_scopes', 'scopes_verified_at', 'scope_evidence')) then raise exception 'voom_0102_columns_exist'; end if;
end
$voom_0102_preflight$;

-- ===== ${FORWARD_PATH} (verbatim) =====
${forward}
-- ===== end ${FORWARD_PATH} =====

insert into supabase_migrations.schema_migrations (version, name, statements)
values ('${VERSION}', '${NAME}', array[${RECEIPT_TAG}${forward}${RECEIPT_TAG}]);

do $voom_0102_verify$
declare v_fn regprocedure := to_regprocedure('${NEW_SIGNATURE}');
begin
  if (select encode(sha256(convert_to(statements[1], 'UTF8')), 'hex') from supabase_migrations.schema_migrations
      where version = '${VERSION}' and name = '${NAME}' and cardinality(statements) = 1) is distinct from '${forwardSha}' then
    raise exception 'voom_0102_receipt_mismatch';
  end if;
  if v_fn is null or to_regprocedure('${OLD_SIGNATURE}') is not null then raise exception 'voom_0102_function_not_replaced'; end if;
  if (select count(*) from pg_proc where proname = 'save_instagram_connection' and pronamespace = 'public'::regnamespace) <> 1 then raise exception 'voom_0102_unexpected_overload'; end if;
  if not has_function_privilege('service_role', v_fn, 'execute')
     or has_function_privilege('anon', v_fn, 'execute')
     or has_function_privilege('authenticated', v_fn, 'execute') then raise exception 'voom_0102_function_privileges'; end if;
  if not exists (select 1 from pg_proc where oid = v_fn and prosecdef and proconfig = array['search_path=""']) then raise exception 'voom_0102_function_definer'; end if;
  -- Ownership of every function this procedure (re)creates.
  if (select pg_get_userbyid(proowner) from pg_proc where oid = v_fn) <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_function_owner'; end if;
  if (select pg_get_userbyid(proowner) from pg_proc where oid = to_regprocedure('${TRIGGER_FUNCTION}')) is distinct from '${EXPECTED_OWNER}' then raise exception 'voom_0102_trigger_function_owner'; end if;
  if exists (select 1 from pg_proc where oid = to_regprocedure('${TRIGGER_FUNCTION}') and (prosecdef or proconfig is distinct from array['search_path=""'])) then raise exception 'voom_0102_trigger_function_shape'; end if;
  -- Exact privileges: both functions, the table, and no column-level grants on the new columns.
  if ${aclOf("(select proacl from pg_proc where oid = v_fn)")} <> ${sqlArray(EXPECTED_SAVE_FUNCTION_ACL)} then raise exception 'voom_0102_function_acl'; end if;
  if ${aclOf(`(select proacl from pg_proc where oid = to_regprocedure('${TRIGGER_FUNCTION}'))`)} <> ${sqlArray(EXPECTED_TRIGGER_FUNCTION_ACL)} then raise exception 'voom_0102_trigger_function_acl'; end if;
  if ${aclOf("(select relacl from pg_class where oid = 'public.instagram_connections'::regclass)")} <> ${sqlArray(EXPECTED_TABLE_ACL)} then raise exception 'voom_0102_table_acl'; end if;
  if exists (select 1 from pg_attribute where attrelid = 'public.instagram_connections'::regclass
             and attname in ('granted_scopes', 'scopes_verified_at', 'scope_evidence') and attacl is not null) then raise exception 'voom_0102_column_grants'; end if;
  -- Columns: type, nullability, default.
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'instagram_connections' and (
        (column_name = 'granted_scopes' and udt_name = '_text' and is_nullable = 'YES' and column_default is null)
     or (column_name = 'scopes_verified_at' and data_type = 'timestamp with time zone' and is_nullable = 'YES' and column_default is null)
     or (column_name = 'scope_evidence' and data_type = 'text' and is_nullable = 'NO' and column_default = $q$'unverified'::text$q$))) <> 3 then
    raise exception 'voom_0102_column_shape';
  end if;
  -- Constraint: present, validated, CHECK, exact definition.
  if (select encode(sha256(convert_to(pg_get_constraintdef(oid), 'UTF8')), 'hex') from pg_constraint
      where conname = 'instagram_connections_scope_evidence_check' and conrelid = 'public.instagram_connections'::regclass
        and contype = 'c' and convalidated) is distinct from '${EXPECTED_CONSTRAINT_SHA256}' then
    raise exception 'voom_0102_constraint';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'instagram_connections_clear_stale_grant'
                 and tgrelid = 'public.instagram_connections'::regclass and not tgisinternal) then raise exception 'voom_0102_trigger_missing'; end if;
  -- The installed state is exactly the approved one (the rollback procedure re-checks these before dropping anything).
${installedStateChecks()}
  if exists (select 1 from public.instagram_connections where scope_evidence <> 'unverified'
             or granted_scopes is not null or scopes_verified_at is not null) then raise exception 'voom_0102_rows_not_unverified'; end if;
  if has_table_privilege('authenticated', 'public.instagram_connections', 'insert, update, delete')
     or has_table_privilege('anon', 'public.instagram_connections', 'select, insert, update, delete') then raise exception 'voom_0102_table_privileges'; end if;
end
$voom_0102_verify$;

notify pgrst, 'reload schema';
commit;
`;

  const undo = `${header(`Roll back migration ${VERSION} (${NAME}) atomically and remove its exact ledger receipt. Revert the app first.`, ROLLBACK_PATH, rollbackSha)}
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
-- Deterministic catalog text (fingerprints, regclass/regprocedure) regardless of the session's search_path.
set local search_path = '';
-- Hold the table lock across the drift checks AND the destructive statements (no check-then-change gap).
lock table public.instagram_connections in access exclusive mode;

do $voom_0102_preflight$
begin
  if (select encode(sha256(convert_to(statements[1], 'UTF8')), 'hex') from supabase_migrations.schema_migrations
      where version = '${VERSION}' and name = '${NAME}' and cardinality(statements) = 1) is distinct from '${forwardSha}' then
    raise exception 'voom_0102_receipt_not_found';
  end if;
  if (select max(version) from supabase_migrations.schema_migrations) is distinct from '${VERSION}' then raise exception 'voom_0102_not_ledger_head'; end if;
  if to_regprocedure('${NEW_SIGNATURE}') is null then raise exception 'voom_0102_function_missing'; end if;
  if current_user <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_executor_not_owner'; end if;
  if (select pg_get_userbyid(proowner) from pg_proc where oid = to_regprocedure('${NEW_SIGNATURE}')) <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_function_owner'; end if;
  if (select pg_get_userbyid(relowner) from pg_class where oid = 'public.instagram_connections'::regclass) <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_table_owner'; end if;
  if ${aclOf(`(select proacl from pg_proc where oid = to_regprocedure('${NEW_SIGNATURE}'))`)} <> ${sqlArray(EXPECTED_SAVE_FUNCTION_ACL)} then raise exception 'voom_0102_function_acl_drifted'; end if;
  if ${aclOf(`(select proacl from pg_proc where oid = to_regprocedure('${TRIGGER_FUNCTION}'))`)} <> ${sqlArray(EXPECTED_TRIGGER_FUNCTION_ACL)} then raise exception 'voom_0102_trigger_function_acl_drifted'; end if;
  if ${aclOf("(select relacl from pg_class where oid = 'public.instagram_connections'::regclass)")} <> ${sqlArray(EXPECTED_TABLE_ACL)} then raise exception 'voom_0102_table_acl_drifted'; end if;
  -- Exact approved installed state, checked BEFORE any destructive statement: refuse on any drift.
${installedStateChecks()}
end
$voom_0102_preflight$;

-- ===== ${ROLLBACK_PATH} (verbatim) =====
${rollback}
-- ===== end ${ROLLBACK_PATH} =====

do $voom_0102_unrecord$
declare v_deleted integer;
begin
  delete from supabase_migrations.schema_migrations where version = '${VERSION}' and name = '${NAME}'
    and encode(sha256(convert_to(statements[1], 'UTF8')), 'hex') = '${forwardSha}';
  get diagnostics v_deleted = row_count;
  if v_deleted <> 1 then raise exception 'voom_0102_receipt_delete_count'; end if;
end
$voom_0102_unrecord$;

do $voom_0102_verify$
declare v_fn regprocedure := to_regprocedure('${OLD_SIGNATURE}');
begin
  if v_fn is null or to_regprocedure('${NEW_SIGNATURE}') is not null then raise exception 'voom_0102_function_not_restored'; end if;
  if encode(sha256(convert_to(pg_get_functiondef(v_fn), 'UTF8')), 'hex') <> '${PRODUCTION_FUNCTION_SHA256}' then raise exception 'voom_0102_restored_function_differs'; end if;
  if (select pg_get_userbyid(proowner) from pg_proc where oid = v_fn) <> '${EXPECTED_OWNER}' then raise exception 'voom_0102_restored_function_owner'; end if;
  if ${aclOf("(select proacl from pg_proc where oid = v_fn)")} <> ${sqlArray(EXPECTED_SAVE_FUNCTION_ACL)} then raise exception 'voom_0102_restored_function_acl'; end if;
  if ${aclOf("(select relacl from pg_class where oid = 'public.instagram_connections'::regclass)")} <> ${sqlArray(EXPECTED_TABLE_ACL)} then raise exception 'voom_0102_table_acl'; end if;
  if exists (select 1 from pg_constraint where conname = 'instagram_connections_scope_evidence_check') then raise exception 'voom_0102_constraint_remains'; end if;
  if not has_function_privilege('service_role', v_fn, 'execute')
     or has_function_privilege('anon', v_fn, 'execute')
     or has_function_privilege('authenticated', v_fn, 'execute') then raise exception 'voom_0102_function_privileges'; end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'instagram_connections'
             and column_name in ('granted_scopes', 'scopes_verified_at', 'scope_evidence')) then raise exception 'voom_0102_columns_remain'; end if;
  if exists (select 1 from pg_proc where proname = 'instagram_connections_clear_stale_grant') then raise exception 'voom_0102_trigger_function_remains'; end if;
end
$voom_0102_verify$;

notify pgrst, 'reload schema';
commit;
`;
  return { apply, undo, forwardSha, rollbackSha };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { apply, undo, forwardSha, rollbackSha } = buildProcedures();
  if (process.argv.includes("--check")) {
    const stale = [[APPLY_PATH, apply], [UNDO_PATH, undo]].filter(([path, text]) => read(path) !== text).map(([path]) => path);
    if (stale.length) { console.error(`stale: ${stale.join(", ")}`); process.exit(1); }
  } else {
    writeFileSync(root + APPLY_PATH, apply);
    writeFileSync(root + UNDO_PATH, undo);
  }
  console.log(`forward ${forwardSha}\nrollback ${rollbackSha}\napply ${sha256(apply)}\nundo ${sha256(undo)}`);
}
