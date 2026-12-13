import "./helpers/server-only-shim.mjs";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

const { saveInstagramConnection } = await import("../lib/instagram/data.ts");

// Synthetic data only. No provider, hosted database or real key is used.
globalThis.fetch = async () => { throw new Error("No external requests in 0102 tests"); };

const ALL = ["instagram_business_basic", "instagram_business_content_publish", "instagram_business_manage_insights"];
const KEY = Buffer.alloc(32, 7).toString("base64");
const ROLLBACK = readFileSync(new URL("../supabase/rollbacks/0102_instagram_granted_scopes.sql", import.meta.url), "utf8");
const MIGRATION = readFileSync(new URL("../supabase/migrations/0102_instagram_granted_scopes.sql", import.meta.url), "utf8");
const SIG12 = "uuid, text, text, text, text, text, text[], timestamptz, text, text, text, smallint";

// Production state captured read-only on 2026-12-13 (pg_class.relacl / pg_proc.proacl).
const PROD_TABLE_ACL = "{postgres=arwdDxtm/postgres,service_role=rDxtm/postgres,authenticated=r/postgres}";
const PROD_FUNCTION_ACL = "{postgres=X/postgres,service_role=X/postgres}";

let db, owners;
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await q(sql, args))[0];

async function asRole(role, sub, fn) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    if (sub) await q("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
    return await fn();
  } finally { await db.exec("rollback"); }
}
async function denied(role, sub, sql, pattern = /permission denied|violates row-level security/) {
  await asRole(role, sub, () => assert.rejects(db.exec(sql), pattern, `${role}: ${sql}`));
}
async function legacySave(owner, igId, extra = "") {
  return (await one(`select public.save_instagram_connection(
    p_owner_user_id => $1, p_instagram_user_id => $2, p_username => 'fictional_shop', p_display_name => null,
    p_account_type => 'BUSINESS', p_profile_picture_url => null, p_scopes => $3::text[],
    p_token_expires_at => now() + interval '50 days', p_encrypted_access_token => 'cipher', p_token_iv => 'iv',
    p_token_auth_tag => 'tag', p_key_version => 2::smallint${extra}) as id`, [owner, igId, ALL])).id;
}
const row = (owner) => one("select * from public.instagram_connections where owner_user_id = $1", [owner]);
const ADDED_OR_TOUCHED = new Set(["granted_scopes", "scopes_verified_at", "scope_evidence", "updated_at"]);
const original = (r) => Object.fromEntries(Object.entries(r).filter(([key]) => !ADDED_OR_TOUCHED.has(key)));
/** Insert then reconnect with different values; returns what the function wrote, minus per-row noise. */
async function writesOf(owner, extra = "") {
  const out = [];
  for (const [ig, user, cipher, key] of [["ig-diff-1", "first_name", "cipher-1", 2], ["ig-diff-2", "second_name", "cipher-2", 3]]) {
    await one(`select public.save_instagram_connection(p_owner_user_id => $1, p_instagram_user_id => $2, p_username => $3,
      p_display_name => 'Shop', p_account_type => 'CREATOR', p_profile_picture_url => 'https://example.invalid/p.jpg',
      p_scopes => $4::text[], p_token_expires_at => '2027-03-01T00:00:00Z', p_encrypted_access_token => $5, p_token_iv => 'iv-${key}',
      p_token_auth_tag => 'tag', p_key_version => $6::smallint${extra}) as id`, [owner, ig, user, ALL, cipher, key]);
    const c = await one(`select instagram_user_id, username, display_name, account_type, profile_picture_url, scopes, status,
      token_expires_at, disconnected_at, (last_synced_at is not null) as synced, (connected_at is not null) as connected
      from public.instagram_connections where owner_user_id = $1`, [owner]);
    const s = await one(`select encrypted_access_token, token_iv, token_auth_tag, key_version, (connection_id = (select id from
      public.instagram_connections where owner_user_id = $1)) as linked from public.instagram_connection_secrets where owner_user_id = $1`, [owner]);
    out.push({ c, s, rows: (await one("select count(*)::int as n from public.instagram_connections where owner_user_id = $1", [owner])).n });
  }
  return out;
}
const normalize = (sql) => sql.replace(/\s+/g, " ").trim().toLowerCase();
/** ACLs compared exactly, ignoring only entry order (PGlite is PostgreSQL 18; Production is 17.6). */
const acl = (text) => (text ?? "").replace(/^\{|\}$/g, "").split(",").filter(Boolean).sort().join(",");

/** A client that answers db.rpc() the way PostgREST does: named arguments only. */
const rpcClient = {
  async rpc(name, args) {
    try {
      const keys = Object.keys(args);
      const sql = `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as id`;
      return { data: (await one(sql, keys.map((k) => args[k]))).id, error: null };
    } catch (error) { return { data: null, error }; }
  },
};

test.before(async () => {
  const h = await createSupabaseLite({ stopBefore: "0102" });
  db = h.db;
  // Closest Production emulation for the objects 0102 creates: Supabase grants new public
  // functions and tables to anon/authenticated/service_role by default, and Production's
  // instagram_connections ACL is narrower than the repo's 0004/0005 grants leave in PGlite.
  await db.exec(`
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    revoke all on public.instagram_connections from anon, authenticated, service_role;
    grant select on public.instagram_connections to authenticated;
    grant select, references, trigger, truncate, maintain on public.instagram_connections to service_role;`);
  assert.equal(acl((await one("select relacl::text as acl from pg_class where oid = \'public.instagram_connections\'::regclass")).acl), acl(PROD_TABLE_ACL));

  owners = { a: randomUUID(), b: randomUUID(), c: randomUUID(), erased: randomUUID(), pre: randomUUID(), post: randomUUID(), tx: randomUUID() };
  for (const id of Object.values(owners)) await q("insert into auth.users (id, email) values ($1, $2)", [id, `${id}@example.invalid`]);
  // Pre-0102 rows written by the real pre-0102 function, then aged as Production rows are.
  await legacySave(owners.a, "ig-shared");
  await legacySave(owners.b, "ig-shared"); // the same Instagram account in a second workspace
  await legacySave(owners.c, "ig-c");
  await q("update public.instagram_connections set status = 'expired', token_expires_at = now() - interval '40 days' where owner_user_id = $1", [owners.c]);

  // Reference behaviour of the ORIGINAL function: insert path, then update (reconnect) path.
  globalThis.__originalWrites = await writesOf(owners.pre);
  globalThis.__before0102 = {
    rows: await q("select to_jsonb(c) as r from public.instagram_connections c order by owner_user_id"),
    secrets: await q("select to_jsonb(s) as r from public.instagram_connection_secrets s order by owner_user_id"),
    fn: (await one(`select pg_get_functiondef('public.save_instagram_connection(${SIG12})'::regprocedure) as d`)).d,
    fnAcl: (await one(`select proacl::text as acl from pg_proc where oid = 'public.save_instagram_connection(${SIG12})'::regprocedure`)).acl,
  };
  await h.applyPending();
});

test("existing connections become unverified and are otherwise untouched (rows and secrets)", async () => {
  const after = await q("select to_jsonb(c) as r from public.instagram_connections c order by owner_user_id");
  assert.equal(after.length, globalThis.__before0102.rows.length);
  after.forEach(({ r }, i) => {
    assert.deepEqual(original(r), original(globalThis.__before0102.rows[i].r));
    assert.equal(r.updated_at, globalThis.__before0102.rows[i].r.updated_at, "no row was rewritten");
    assert.deepEqual([r.scope_evidence, r.granted_scopes, r.scopes_verified_at], ["unverified", null, null]);
  });
  assert.deepEqual(await q("select to_jsonb(s) as r from public.instagram_connection_secrets s order by owner_user_id"), globalThis.__before0102.secrets);
  assert.equal((await row(owners.c)).status, "expired", "an expired connection stays expired");
});

test("exactly one save function exists, with Production's privileges and a safe definition", async () => {
  const fns = await q("select oid::regprocedure::text as sig, proacl::text as acl, prosecdef, proconfig from pg_proc where proname = 'save_instagram_connection'");
  assert.equal(fns.length, 1, "no ambiguous overload");
  assert.match(fns[0].sig, /smallint,text\[\]\)$/);
  assert.equal(acl(fns[0].acl), acl(PROD_FUNCTION_ACL), "service_role only, exactly like the function it replaces");
  assert.equal(fns[0].prosecdef, true);
  assert.deepEqual(fns[0].proconfig, ["search_path=\"\""]);
  const trigger = await one("select proacl::text as acl, prosecdef from pg_proc where proname = 'instagram_connections_clear_stale_grant'");
  assert.equal(trigger.prosecdef, false);
  assert.equal(acl(trigger.acl), "postgres=X/postgres", "nobody but the owner holds EXECUTE on the trigger function");
  assert.equal(acl((await one("select relacl::text as acl from pg_class where oid = \'public.instagram_connections\'::regclass")).acl), acl(PROD_TABLE_ACL), "no table grant changed");
  const grants = MIGRATION.replace(/--[^\n]*/g, "").match(/^\s*grant\s[^;]*;/gim) ?? [];
  assert.equal(grants.length, 1, "the migration contains exactly one GRANT statement");
  assert.match(grants[0], /^\s*grant execute on function public\.save_instagram_connection\([^)]*\)\s+to service_role;$/i);
});

test("the deployed 12-argument named call still resolves and saves as unverified", async () => {
  await legacySave(owners.a, "ig-shared");
  const r = await row(owners.a);
  assert.deepEqual([r.scope_evidence, r.granted_scopes, r.scopes_verified_at, r.status], ["unverified", null, null, "connected"]);
  assert.deepEqual(r.scopes, ALL);
});

test("Meta-confirmed grants are stored with the connection in one call; requested scopes are unchanged", async () => {
  const id = await legacySave(owners.a, "ig-shared", ", p_granted_scopes => array['instagram_business_content_publish','instagram_business_basic','instagram_business_basic']::text[]");
  const r = await row(owners.a);
  assert.equal(r.id, id);
  assert.deepEqual(r.granted_scopes, ["instagram_business_basic", "instagram_business_content_publish"], "sorted and de-duplicated");
  assert.equal(r.scope_evidence, "meta_confirmed");
  assert.ok(r.scopes_verified_at instanceof Date);
  assert.deepEqual(r.scopes, ALL, "requested scopes (readiness input) are not replaced by grants");
  const secret = await one("select key_version from public.instagram_connection_secrets where owner_user_id = $1", [owners.a]);
  assert.equal(secret.key_version, 2, "secret written in the same call");

  await legacySave(owners.a, "ig-shared");
  assert.equal((await row(owners.a)).scope_evidence, "unverified", "a reconnect without Meta confirmation never inherits an old grant");
});

test("invalid grants are refused and nothing is written", async () => {
  const before = await row(owners.a);
  for (const bad of ["array[]::text[]", "array[null]::text[]", "array['instagram_business_manage_messages']::text[]", "array['instagram_business_basic','user_profile']::text[]"]) {
    await db.exec("begin");
    try { await assert.rejects(legacySave(owners.a, "ig-other", `, p_granted_scopes => ${bad}`), /instagram_granted_scopes_invalid/, bad); }
    finally { await db.exec("rollback"); }
  }
  assert.deepEqual(await row(owners.a), before);
});

test("the CHECK constraint makes forged or inconsistent evidence unrepresentable, even for the owner role", async () => {
  for (const set of [
    "scope_evidence = 'meta_confirmed'",
    "scope_evidence = 'meta_confirmed', granted_scopes = array['instagram_business_basic'], scopes_verified_at = null",
    "scope_evidence = 'meta_confirmed', granted_scopes = array['made_up_scope'], scopes_verified_at = now()",
    "scope_evidence = 'meta_confirmed', granted_scopes = '{}', scopes_verified_at = now()",
    "scope_evidence = 'unverified', granted_scopes = array['instagram_business_basic']",
    "scope_evidence = 'verified_by_user'",
  ]) {
    await db.exec("begin");
    try { await assert.rejects(db.exec(`update public.instagram_connections set ${set} where owner_user_id = '${owners.b}'`), /instagram_connections_scope_evidence_check/, set); }
    finally { await db.exec("rollback"); }
  }
});

test("browsers cannot write, forge or call anything; owners read only their own evidence", async () => {
  for (const role of ["anon", "authenticated"]) {
    await denied(role, owners.a, `update public.instagram_connections set scope_evidence = 'unverified' where owner_user_id = '${owners.a}'`);
    await denied(role, owners.a, `insert into public.instagram_connections (owner_user_id, instagram_user_id, username) values ('${owners.a}', 'x', 'x')`);
    await denied(role, owners.a, `delete from public.instagram_connections where owner_user_id = '${owners.a}'`);
    await denied(role, owners.a, `select public.save_instagram_connection('${owners.a}', 'x', 'x', null, null, null, '{}', null, 'c', 'i', 't', 1::smallint, array['instagram_business_basic'])`);
    await denied(role, owners.a, `update public.instagram_connections set username = username`);
  }
  await denied("anon", null, "select scope_evidence from public.instagram_connections");
  const seen = await asRole("authenticated", owners.a, () => q("select owner_user_id, scope_evidence, granted_scopes, scopes_verified_at from public.instagram_connections"));
  assert.deepEqual(seen.map((r) => r.owner_user_id), [owners.a], "RLS: only the caller's row, even though another workspace shares the Instagram account");
  await denied("authenticated", owners.a, "select * from public.instagram_connection_secrets");
  // service_role has no direct DML in Production either: evidence is writable only through the function.
  await denied("service_role", null, `update public.instagram_connections set scope_evidence = 'unverified' where owner_user_id = '${owners.a}'`);
  const viaService = await asRole("service_role", null, () => legacySave(owners.a, "ig-shared", ", p_granted_scopes => array['instagram_business_basic']::text[]"));
  assert.ok(viaService);
});

test("owner isolation: saving evidence for one workspace never touches another with the same Instagram account", async () => {
  const before = await row(owners.b);
  await legacySave(owners.a, "ig-shared", ", p_granted_scopes => array['instagram_business_basic','instagram_business_content_publish','instagram_business_manage_insights']::text[]");
  assert.equal((await row(owners.a)).scope_evidence, "meta_confirmed");
  assert.deepEqual(await row(owners.b), before);
});

test("the trigger clears evidence on disconnect, revocation, identity change and erasure, and keeps it through renewal and expiry", async () => {
  const confirm = () => legacySave(owners.a, "ig-shared", ", p_granted_scopes => array['instagram_business_basic','instagram_business_content_publish']::text[]");
  const evidence = async () => (await row(owners.a)).scope_evidence;

  await confirm();
  await q("update public.instagram_connections set token_expires_at = now() + interval '60 days' where owner_user_id = $1", [owners.a]);
  assert.equal(await evidence(), "meta_confirmed", "renewal keeps evidence");
  await q("update public.instagram_connections set token_expires_at = now() - interval '1 minute' where owner_user_id = $1", [owners.a]);
  await q("select public.expire_lapsed_instagram_tokens()");
  assert.equal((await row(owners.a)).status, "expired");
  assert.equal(await evidence(), "meta_confirmed", "expiry keeps evidence (it is still what Meta granted)");

  await confirm();
  await q("select public.disconnect_instagram_connection($1)", [owners.a]);
  assert.equal(await evidence(), "unverified", "the real disconnect function clears it");

  await confirm();
  await q("update public.instagram_connections set status = 'revoked' where owner_user_id = $1", [owners.a]);
  assert.equal(await evidence(), "unverified", "revoked access clears it");

  await confirm();
  await q("update public.instagram_connections set instagram_user_id = 'ig-different' where owner_user_id = $1", [owners.a]);
  assert.equal(await evidence(), "unverified", "a different Instagram identity clears it");

  await confirm();
  // The exact update erase_instagram_deletion_data (0078) performs.
  await q(`update public.instagram_connections set instagram_user_id = 'erased', username = 'erased', display_name = null, account_type = null,
    profile_picture_url = null, scopes = '{}', status = 'disconnected', disconnected_at = coalesce(disconnected_at, now()),
    token_expires_at = null, last_synced_at = null where owner_user_id = $1`, [owners.a]);
  const erased = await row(owners.a);
  assert.deepEqual([erased.scope_evidence, erased.granted_scopes, erased.scopes_verified_at], ["unverified", null, null]);
});

test("the app's save sends the exact pre-0102 arguments when unverified and stores grants atomically when confirmed", async () => {
  const calls = [];
  const spy = { rpc: (name, args) => { calls.push(Object.keys(args)); return rpcClient.rpc(name, args); } };
  const base = { ownerId: owners.c, instagramUserId: "ig-c", username: "fictional_shop", name: null, accountType: "BUSINESS", profilePictureUrl: null, accessToken: "synthetic-token", expiresIn: 5_184_000, encryptionKey: KEY };

  await saveInstagramConnection(spy, base);
  assert.equal(calls[0].length, 12);
  assert.ok(!calls[0].includes("p_granted_scopes"));
  assert.equal((await row(owners.c)).scope_evidence, "unverified");

  await saveInstagramConnection(spy, { ...base, grantedScopes: null });
  await saveInstagramConnection(spy, { ...base, grantedScopes: [] });
  assert.ok(calls.slice(1).every((keys) => keys.length === 12), "null or empty grants never claim confirmation");

  await saveInstagramConnection(spy, { ...base, grantedScopes: ["instagram_business_basic"] });
  assert.ok(calls[3].includes("p_granted_scopes"));
  const r = await row(owners.c);
  assert.deepEqual([r.status, r.scope_evidence, r.granted_scopes, r.scopes], ["connected", "meta_confirmed", ["instagram_business_basic"], ALL]);
  const stored = await one("select encrypted_access_token from public.instagram_connection_secrets where owner_user_id = $1", [owners.c]);
  assert.doesNotMatch(stored.encrypted_access_token, /synthetic-token/, "token stays encrypted");
});

test("the replacement writes connections and tokens exactly as the original did (insert and reconnect paths)", async () => {
  assert.deepEqual(await writesOf(owners.post), globalThis.__originalWrites, "unverified save: identical to the original function");
  assert.deepEqual(await writesOf(owners.post, ", p_granted_scopes => array['instagram_business_basic']::text[]"), globalThis.__originalWrites, "confirmed save: identical connection and token writes");
});

test("two confirmed identity-changing saves in ONE transaction keep the fresh evidence (now() does not change)", async () => {
  const save = (ig, grants) => legacySave(owners.tx, ig, `, p_granted_scopes => array[${grants.map((g) => `'${g}'`).join(",")}]::text[]`);
  await db.exec("begin");
  try {
    await save("ig-tx-1", ALL);
    const first = await row(owners.tx);
    await save("ig-tx-2", ["instagram_business_basic"]); // different identity, same transaction timestamp
    const second = await row(owners.tx);
    assert.equal(second.scopes_verified_at.getTime(), first.scopes_verified_at.getTime(), "the precondition holds: identical now()");
    assert.deepEqual([second.instagram_user_id, second.scope_evidence, second.granted_scopes], ["ig-tx-2", "meta_confirmed", ["instagram_business_basic"]]);
    await save("ig-tx-1", ALL); // and back again
    assert.deepEqual([(await row(owners.tx)).scope_evidence, (await row(owners.tx)).granted_scopes], ["meta_confirmed", ALL]);

    // Inside the same transaction, the marker is gone after each save: foreign writers still clear evidence.
    await q("update public.instagram_connections set instagram_user_id = 'ig-tx-foreign' where owner_user_id = $1", [owners.tx]);
    assert.equal((await row(owners.tx)).scope_evidence, "unverified", "foreign identity change after a save, same transaction");
    await save("ig-tx-1", ALL);
    await q("select public.disconnect_instagram_connection($1)", [owners.tx]);
    assert.equal((await row(owners.tx)).scope_evidence, "unverified", "disconnect after a save, same transaction");
    await save("ig-tx-1", ALL);
    await q("update public.instagram_connections set status = 'revoked' where owner_user_id = $1", [owners.tx]);
    assert.equal((await row(owners.tx)).scope_evidence, "unverified", "revocation after a save, same transaction");
    await save("ig-tx-1", ALL);
    await q("update public.instagram_connections set token_expires_at = now() - interval '1 second' where owner_user_id = $1", [owners.tx]);
    await q("select public.expire_lapsed_instagram_tokens()");
    assert.deepEqual([(await row(owners.tx)).status, (await row(owners.tx)).scope_evidence], ["expired", "meta_confirmed"], "expiry keeps evidence, same transaction");
    await legacySave(owners.tx, "ig-tx-1");
    assert.equal((await row(owners.tx)).scope_evidence, "unverified", "unverified reconnect replaces evidence, same transaction");
    assert.equal((await one("select coalesce(current_setting('voom.instagram_scope_evidence_writer', true), '') as v")).v, "", "marker never leaks out of the function");
  } finally { await db.exec("rollback"); }
});

test("a failed save inside a caller's savepoint leaves no writer marker behind", async () => {
  await db.exec("begin");
  try {
    await db.exec("savepoint s");
    await assert.rejects(legacySave(owners.tx, "ig-x", ", p_granted_scopes => array['bogus']::text[]"), /instagram_granted_scopes_invalid/);
    await db.exec("rollback to savepoint s");
    await legacySave(owners.tx, "ig-x", ", p_granted_scopes => array['instagram_business_basic']::text[]");
    await q("update public.instagram_connections set status = 'disconnected' where owner_user_id = $1", [owners.tx]);
    assert.equal((await row(owners.tx)).scope_evidence, "unverified");
  } finally { await db.exec("rollback"); }
});

test("the forward and rollback scripts carry no transaction boundaries; generated procedures are current", async () => {
  const { buildProcedures, APPLY_PATH, UNDO_PATH } = await import("../supabase/ops/build-0102-instagram-procedures.mjs");
  const strip = (sql) => sql.replace(/--[^\n]*/g, "").replace(/\$\$[\s\S]*?\$\$/g, "");
  for (const sql of [MIGRATION, ROLLBACK]) assert.doesNotMatch(strip(sql), /\b(begin|commit|rollback)\s*;|set local/i);
  const built = buildProcedures();
  assert.equal(readFileSync(new URL(`../${APPLY_PATH}`, import.meta.url), "utf8"), built.apply);
  assert.equal(readFileSync(new URL(`../${UNDO_PATH}`, import.meta.url), "utf8"), built.undo);
  assert.ok(built.apply.includes(MIGRATION) && built.undo.includes(ROLLBACK), "scripts embedded verbatim");
  for (const sql of [built.apply, built.undo]) {
    assert.equal((strip(sql).match(/^begin;$/gm) ?? []).length, 1);
    assert.match(sql, /notify pgrst, 'reload schema';\ncommit;\n$/, "the reload is the last statement before COMMIT");
  }
});

test("the rollback script restores Production's exact function, privileges and schema, keeping every connection", async () => {
  await legacySave(owners.b, "ig-shared", ", p_granted_scopes => array['instagram_business_basic']::text[]");
  const keep = await q("select owner_user_id, instagram_user_id, status, scopes, token_expires_at from public.instagram_connections order by owner_user_id");
  const secrets = await q("select to_jsonb(s) as r from public.instagram_connection_secrets s order by owner_user_id");
  await db.exec(ROLLBACK);

  const fn = await one(`select pg_get_functiondef('public.save_instagram_connection(${SIG12})'::regprocedure) as d, proacl::text as acl from pg_proc where oid = 'public.save_instagram_connection(${SIG12})'::regprocedure`);
  assert.equal(normalize(fn.d), normalize(globalThis.__before0102.fn), "byte-equivalent to the pre-0102 definition");
  assert.equal(acl(fn.acl), acl(PROD_FUNCTION_ACL));
  assert.equal(acl(globalThis.__before0102.fnAcl), acl(PROD_FUNCTION_ACL), "the emulated pre-0102 ACL matched Production too");
  assert.equal((await one("select count(*)::int as n from pg_proc where proname in ('save_instagram_connection', 'instagram_connections_clear_stale_grant')")).n, 1);
  assert.equal((await one("select count(*)::int as n from pg_trigger where tgname = 'instagram_connections_clear_stale_grant'")).n, 0);
  assert.equal((await one("select count(*)::int as n from information_schema.columns where table_name = 'instagram_connections' and column_name in ('granted_scopes', 'scopes_verified_at', 'scope_evidence')")).n, 0);
  assert.equal((await one("select count(*)::int as n from pg_constraint where conname = 'instagram_connections_scope_evidence_check'")).n, 0);
  assert.equal(acl((await one("select relacl::text as acl from pg_class where oid = \'public.instagram_connections\'::regclass")).acl), acl(PROD_TABLE_ACL));
  assert.deepEqual(await q("select owner_user_id, instagram_user_id, status, scopes, token_expires_at from public.instagram_connections order by owner_user_id"), keep);
  assert.deepEqual(await q("select to_jsonb(s) as r from public.instagram_connection_secrets s order by owner_user_id"), secrets);

  // The pre-0102 app call works again after rollback, and the migration can be re-applied.
  await legacySave(owners.a, "ig-shared");
  await db.exec(MIGRATION);
  assert.equal((await row(owners.a)).scope_evidence, "unverified");
});

test("the rollback script embeds the captured Production body verbatim", () => {
  const prodBody = readFileSync(new URL("../supabase/migrations/0023_instagram_token_key_rotation.sql", import.meta.url), "utf8");
  const body = (sql) => normalize(sql.match(/as \$(?:function)?\$([\s\S]*?)\$(?:function)?\$/i)[1]);
  const fn0023 = prodBody.match(/create or replace function public\.save_instagram_connection[\s\S]*?\$\$;/i)[0];
  assert.equal(body(ROLLBACK.slice(ROLLBACK.indexOf("create function public.save_instagram_connection"))), body(fn0023));
});
