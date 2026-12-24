/** 0118: the data API refuses an ended session. Runs the guard as PostgREST does: role and claims set, then the pre-request function. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

let db;
before(async () => { db = (await createSupabaseLite()).db; });
after(() => db.close());
const q = async (sql, args) => (await db.query(sql, args)).rows;
const setting = async () => (await q("select c from pg_db_role_setting s,unnest(s.setconfig) c where setrole='authenticator'::regrole and c like 'pgrst.db_pre_request=%'")).map((r) => r.c);
/** One API request: claims, role, guard, then the statement, all in one transaction. */
async function api(role, claims, sql = "select brand_name from public.businesses") {
  await db.exec("begin");
  try {
    await q("select set_config('request.jwt.claims',$1,true),set_config('request.jwt.claim.sub',$2,true)", [claims ? JSON.stringify({ role, ...claims }) : "", claims?.sub ?? ""]);
    await db.exec(`set local role ${role}`); await db.exec("select api_guard.require_live_session()");
    return await q(sql);
  } finally { await db.exec("rollback"); }
}
async function account() {
  const a = { sub: randomUUID(), session_id: randomUUID() };
  await q("insert into auth.users(id) values($1)", [a.sub]); await q("insert into public.businesses(owner_user_id,brand_name) values($1,'Mine')", [a.sub]);
  await q("insert into auth.sessions(id,user_id) values($1,$2)", [a.session_id, a.sub]); return a;
}
const ended = (error) => error.code === "PT401" && error.message === "session_ended";

test("a live session reads its own rows; the same token is refused the moment its session ends", async () => {
  const phone = await account(), laptop = { sub: phone.sub, session_id: randomUUID() };
  await q("insert into auth.sessions(id,user_id) values($1,$2)", [laptop.session_id, laptop.sub]);
  assert.deepEqual(await api("authenticated", phone), [{ brand_name: "Mine" }]);
  await q("delete from auth.sessions where id=$1", [phone.session_id]);
  await assert.rejects(api("authenticated", phone), ended);
  await assert.rejects(api("authenticated", phone, "update public.businesses set brand_name='Changed' returning 1"), ended);
  assert.deepEqual(await api("authenticated", laptop), [{ brand_name: "Mine" }], "the other device is unaffected");
});

test("deleted accounts, expired sessions, another customer's session and tokens without one are refused", async () => {
  const gone = await account(); await q("delete from auth.sessions where user_id=$1", [gone.sub]); await q("delete from auth.users where id=$1", [gone.sub]);
  const old = await account(); await q("update auth.sessions set not_after=now()-interval '1 second' where id=$1", [old.session_id]);
  const mine = await account(), other = await account();
  for (const claims of [gone, old, { sub: mine.sub, session_id: other.session_id }, { sub: mine.sub }, { session_id: mine.session_id }]) await assert.rejects(api("authenticated", claims), ended);
  await assert.rejects(api("authenticated", { sub: mine.sub, session_id: "not-a-session" }));
});

test("the server and signed-out visitors are never held up", async () => {
  for (const [role, claims] of [["service_role", {}], ["anon", {}], ["anon", null], ["service_role", null]]) assert.deepEqual(await api(role, claims, "select 1 as ok"), [{ ok: 1 }]);
});

test("it is configured once, refuses to replace somebody else's setting, and rolls back without stopping requests", async () => {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), apply = read("supabase/migrations/0118_live_session_required.sql");
  const ours = "pgrst.db_pre_request=api_guard.require_live_session";
  assert.deepEqual(await setting(), [ours]); await db.exec(apply); assert.deepEqual(await setting(), [ours], "repeatable");
  await db.exec(read("supabase/rollbacks/0118_live_session_required.sql")); assert.deepEqual(await setting(), []);
  assert.equal((await q("select to_regprocedure('api_guard.require_live_session()') is not null ok"))[0].ok, true, "a server that has not reloaded yet still finds it");
  await db.exec("alter role authenticator set pgrst.db_pre_request='public.someone_elses'");
  await assert.rejects(db.exec(apply), /another pre-request function/); await db.exec("rollback");
  assert.deepEqual(await setting(), ["pgrst.db_pre_request=public.someone_elses"]);
});
