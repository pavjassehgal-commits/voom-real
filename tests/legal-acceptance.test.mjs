import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const { LEGAL_LAST_UPDATED, PRIVACY_VERSION, TERMS_VERSION } = await import("../lib/legal/contact.ts");

test("the stored versions are the dates printed on the pages", async () => {
  assert.equal(TERMS_VERSION, LEGAL_LAST_UPDATED);
  assert.doesNotMatch(await read("app/terms/page.tsx"), /lastUpdated=/, "Terms uses the shared date");
  assert.match(await read("app/privacy/page.tsx"), new RegExp(`lastUpdated="${PRIVACY_VERSION}"`));
});

test("0126 records a new account once and nobody else, for the server only", async () => {
  const lite = await createSupabaseLite();
  const db = lite.db ?? lite;
  const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
  const user = async (id, age) => db.query("insert into auth.users (id, email, created_at) values ($1, $2, now() - $3::interval)", [id, `${id}@example.invalid`, age]);
  const rec = async (id, method = "email_signup") => (await one("select public.record_legal_acceptance($1,$2,$3,$4) r", [id, TERMS_VERSION, PRIVACY_VERSION, method])).r;
  const [fresh, old, google, unknown] = ["1", "2", "3", "4"].map((n) => `${n.repeat(8)}-0000-4000-8000-000000000000`);
  await user(fresh, "1 minute"); await user(google, "1 minute"); await user(old, "3 days");

  assert.equal(await rec(fresh), true);
  assert.equal(await rec(fresh), false, "a repeat adds nothing");
  assert.equal(await rec(google, "google_signup"), true);
  assert.equal(await rec(old, "google_signup"), false, "an existing customer signing in is never recorded");
  assert.equal(await rec(unknown), false, "a made-up id is never recorded");
  await user("55555555-0000-4000-8000-000000000000", "1 minute");
  await assert.rejects(rec("55555555-0000-4000-8000-000000000000", "guess"), /legal_acceptances_method_check/);
  assert.equal((await one("select count(*)::int n from public.legal_acceptances")).n, 2);

  for (const role of ["anon", "authenticated"]) {
    const p = await one(`select has_table_privilege('${role}','public.legal_acceptances','select') s, has_table_privilege('${role}','public.legal_acceptances','insert') i,
      has_function_privilege('${role}','public.record_legal_acceptance(uuid,text,text,text)','execute') f`);
    assert.deepEqual(p, { s: false, i: false, f: false }, role);
  }
  const server = await one("select has_function_privilege('service_role','public.record_legal_acceptance(uuid,text,text,text)','execute') f, has_table_privilege('service_role','public.legal_acceptances','update') u, has_table_privilege('service_role','public.legal_acceptances','delete') d");
  assert.deepEqual(server, { f: true, u: false, d: false }, "the server can add a record, never edit one");
  assert.equal((await one("select relrowsecurity r from pg_class where oid='public.legal_acceptances'::regclass")).r, true);

  await db.query("delete from auth.users where id=$1", [fresh]);
  assert.equal((await one("select count(*)::int n from public.legal_acceptances where owner_user_id=$1", [fresh])).n, 0);

  await db.exec(await read("supabase/rollbacks/0126_legal_acceptances.sql"));
  assert.equal((await one("select to_regclass('public.legal_acceptances') t")).t, null);
});

test("both ways of creating an account show the terms and record them, and neither waits on the record", async () => {
  const [button, form, signup, callback, accept] = await Promise.all(["app/components/GoogleButton.tsx", "app/signup/SignupForm.tsx", "app/signup/actions.ts", "app/auth/callback/route.ts", "lib/legal/acceptance.ts"].map(read));
  for (const page of [button, form]) { assert.match(page, /href="\/terms"/); assert.match(page, /href="\/privacy"/); }
  assert.match(signup, /recordLegalAcceptance\(data\.user\.id, "email_signup"\)/);
  assert.match(callback, /provider === "google"\) await recordLegalAcceptance\(data\.user\.id, "google_signup"\)/);
  assert.match(accept, /catch \{\s+console\.error\("\[legal\] acceptance_not_recorded"\);/);
});
