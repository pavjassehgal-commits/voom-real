/**
 * Server and database rules that must hold whatever the browser sends:
 * tenant isolation for every table, no self-service plan or credit changes,
 * and customer text that is unusual, oversized or the wrong type.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { app, startStressApp } from "./helpers/customer-stress-app.mjs";
import { businessInputError } from "../lib/voom/business-input.ts";
import { checkSchedule } from "../lib/voom/schedule-guard.ts";
import { localToUtcIso, formatLocalTimeInput, isoToLocalDate } from "../lib/voom/timezone.ts";

const mutations = await import("../lib/voom/mutations.ts");
const actions = await import("../lib/voom/workflow/actions-server.ts");
const weekly = await import("../app/api/plan/weekly/route.ts");
const words = await import("../app/api/plan/items/[id]/words/route.ts");
const s = await startStressApp();

/** Runs SQL exactly as a signed-in browser (or signed-out visitor) would. */
async function as(userId, sql, args = []) {
  await s.db.exec("begin");
  try {
    await s.q("select set_config('request.jwt.claim.sub',$1,true)", [userId ?? ""]);
    // PostgREST sends the verified token with every browser request.
    await s.q("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: userId, role: userId ? "authenticated" : "anon" })]);
    await s.db.exec(`set local role ${userId ? "authenticated" : "anon"}`);
    return { rows: (await s.db.query(sql, args)).rows };
  } catch (error) { return { error: error.message }; } finally { await s.db.exec("rollback"); }
}

test("every table has row security, and every browser policy is bound to the signed-in account", async () => {
  assert.deepEqual(await s.q("select relname from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p') and not relrowsecurity"), []);
  const policies = await s.q(`select tablename,policyname,coalesce(qual,'')||' '||coalesce(with_check,'') rule from pg_policies
    where schemaname='public' and roles && array['authenticated','anon','public']::name[]`);
  assert.ok(policies.length > 30);
  assert.deepEqual(policies.filter((p) => !/auth\.uid\(\)/.test(p.rule)), []);
});

test("a signed-out visitor can read no table and run no privileged function", async () => {
  assert.deepEqual(await s.q(`select relname from pg_class where relnamespace='public'::regnamespace and relkind in ('r','p','v','m')
    and (has_table_privilege('anon',oid,'select') or has_any_column_privilege('anon',oid,'select'))`), []);
  assert.deepEqual(await s.q(`select oid::regprocedure::text f from pg_proc where pronamespace='public'::regnamespace and prosecdef
    and prorettype<>'trigger'::regtype and has_function_privilege('anon',oid,'execute')`), []);
});

test("no privileged credit, plan or publishing function is callable from a browser", async () => {
  const open = await s.q(`select proname from pg_proc where pronamespace='public'::regnamespace and prosecdef
    and prorettype<>'trigger'::regtype and has_function_privilege('authenticated',oid,'execute') order by 1`);
  // Owner-scoped by design: it edits only the caller's own pending approval.
  assert.deepEqual(open.map((f) => f.proname), ["edit_mara_calendar_approval"]);
});

test("one customer sees none of another's rows in any readable table", async () => {
  const a = await s.customer(); const b = await s.customer();
  app.user = { id: a.id };
  const id = await s.post(a);
  assert.equal((await actions.approvePlanItem(id, Number((await s.draft(id)).content_version))).ok, true);
  const owned = await s.q(`select c.table_name t, min(c.column_name) col from information_schema.columns c join pg_class k on k.relname=c.table_name and k.relnamespace='public'::regnamespace
    where c.table_schema='public' and c.column_name in ('owner_user_id','owner_id','user_id') and k.relkind='r' and has_column_privilege('authenticated',k.oid,c.column_name,'select') group by 1`);
  assert.ok(owned.length > 25);
  let seen = 0;
  for (const { t, col } of owned) {
    const mine = await as(a.id, `select ${col} o from ${t}`), theirs = await as(b.id, `select ${col} o from ${t}`);
    assert.ok(!mine.error && !theirs.error, `${t}: ${mine.error ?? theirs.error}`);
    assert.ok(mine.rows.every((r) => r.o === a.id) && theirs.rows.every((r) => r.o === b.id), t);
    seen += mine.rows.length;
  }
  assert.ok(seen >= 5, "the account really had rows to leak");
});

test("a customer cannot give themselves a plan, credits, an approval or someone else's business", async () => {
  const a = await s.customer({ plan: "free" }); const b = await s.customer({ plan: "max" });
  const id = await s.post(a);
  for (const [sql, args] of [
    ["update businesses set plan='max' where owner_user_id=$1 returning plan", [a.id]],
    ["update businesses set automation_level='autopilot' where owner_user_id=$1 returning automation_level", [a.id]],
    ["update businesses set owner_user_id=$2 where owner_user_id=$1 returning 1", [a.id, "cccccccc-0000-4000-8000-000000000001"]],
    ["insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,'x','image',-500,'user_request','granted') returning 1", [a.id]],
    ["update voom_credit_ledger set credits=0 where owner_user_id=$1 returning 1", [a.id]],
    ["update mara_drafts set status='approved' where id=$1 returning 1", [id]],
    ["update instagram_publish_queue set status='published' where owner_user_id=$1 returning 1", [a.id]],
    ["select refund_media_credits($1,'x')", [a.id]],
    ["select reserve_media_credits($1,'x','image',5,'user_request')", [b.id]],
  ]) {
    const result = await as(a.id, sql, args);
    assert.ok(result.error, `${sql} -> ${JSON.stringify(result.rows)}`);
  }
  const foreign = await as(a.id, "update businesses set brand_name='Taken' where owner_user_id=$1 returning 1", [b.id]);
  assert.deepEqual(foreign.rows ?? [], []);
});

const details = (over = {}) => ({ displayName: "Zoë", brandName: "Café “Ünïcode” 🍰 مقهى", brandDescription: "We bake bread every single morning.", industry: "Food",
  targetCustomer: ["Locals"], mainGoal: "Grow", brandPersonality: ["Warm"], preferredChannels: ["Instagram"], monthlyAdBudget: "", contentFrequency: "", automationLevel: "", publishingPermission: "", ...over });

test("unusual business text is accepted; oversized or malformed input is refused in plain words", () => {
  assert.equal(businessInputError(details()), null);
  assert.equal(businessInputError(details({ brandName: "'; drop table businesses; --" })), null, "punctuation is just text");
  assert.equal(businessInputError(details({ brandDescription: "x".repeat(8000) })), null);
  assert.match(businessInputError(details({ brandName: "x".repeat(201) })), /Shorten the business name/);
  assert.match(businessInputError(details({ brandDescription: "x".repeat(8001) })), /Shorten the business description/);
  for (const bad of [null, "text", [], {}, details({ brandName: 7 }), details({ brandName: "a\u0000b" }), details({ targetCustomer: "all" }), details({ preferredChannels: [{}] })]) {
    assert.match(businessInputError(bad), /not valid/);
  }
  assert.match(businessInputError(details({ brandPersonality: Array(51).fill("x") })), /fewer or shorter/);
});

test("both save actions apply those limits before writing anything", async () => {
  const owner = await s.customer(); app.user = { id: owner.id };
  for (const save of [mutations.saveOnboarding, mutations.saveBrandSettings]) {
    for (const input of [undefined, details({ brandName: 7 }), details({ brandName: "x".repeat(5000) })]) {
      const result = await save(input);
      assert.equal(result.ok, false); assert.doesNotMatch(result.error, /undefined|TypeError/);
    }
    app.user = null;
    assert.match((await save(details())).error, /session has expired/);
    app.user = { id: owner.id };
  }
  assert.equal((await s.q("select brand_name from businesses where owner_user_id=$1", [owner.id]))[0].brand_name, "Synthetic Cafe");
});

test("broken requests to the weekly and words screens get a plain answer, never internal text", async () => {
  const owner = await s.customer(); app.user = { id: owner.id };
  const request = (body) => new Request("https://voom.invalid", { method: "POST", headers: { "X-VOOM-Owner": owner.id }, body });
  assert.equal((await weekly.POST(request("{not json"))).status, 400);
  const id = "11111111-1111-4111-8111-111111111111";
  assert.equal((await words.POST(request("{not json"), { params: Promise.resolve({ id }) })).status, 400);
  const real = app.admin;
  app.admin = { ...real, from() { throw new Error("relation secret_table does not exist"); } };
  try {
    const response = await weekly.GET(new Request("https://voom.invalid", { headers: { "X-VOOM-Owner": owner.id } }));
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /secret_table|relation/);
  } finally { app.admin = real; }
});

test("schedules survive clock changes, distant timezones and past times", () => {
  const now = new Date("2027-03-01T00:00:00Z");
  // Clocks go back: 01:30 happens twice; it must resolve to one of the two, on the right day.
  const twice = checkSchedule({ date: "2027-10-31", time: "01:30", timeZone: "Europe/London", now });
  if (twice.ok) { assert.equal(formatLocalTimeInput(twice.publishAt, "Europe/London"), "01:30"); assert.equal(isoToLocalDate(twice.publishAt, "Europe/London"), "2027-10-31"); }
  // Clocks go forward: 01:30 does not exist and must never be silently moved.
  const missing = checkSchedule({ date: "2027-03-28", time: "01:30", timeZone: "Europe/London", now });
  if (missing.ok) assert.equal(formatLocalTimeInput(missing.publishAt, "Europe/London"), "01:30", "a time that does not exist was silently moved");
  else assert.equal(typeof missing.error, "string");
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kathmandu", "America/St_Johns", "Asia/Dubai"]) {
    const iso = localToUtcIso("2027-06-15", 9 * 60, zone);
    assert.equal(formatLocalTimeInput(iso, zone), "09:00"); assert.equal(isoToLocalDate(iso, zone), "2027-06-15");
  }
  for (const [date, time] of [["2027-02-28", "09:00"], ["2027-02-30", "09:00"], ["2027-04-01", "24:00"], ["", ""], ["2027-13-01", "09:00"]]) {
    assert.equal(checkSchedule({ date, time, timeZone: "UTC", now }).ok, false, `${date} ${time}`);
  }
});

test("a late or repeated first setup cannot create a second business", async () => {
  const id = "bbbbbbbb-0000-4000-8000-0000000009ff";
  await s.q("insert into auth.users(id) values($1)", [id]);
  const make = () => s.q("insert into businesses(owner_user_id,brand_name) values($1,'Twice') returning id", [id]).then(() => "created", (e) => e.code ?? "refused");
  const results = await Promise.all([make(), make(), make()]);
  assert.equal(results.filter((r) => r === "created").length, 1);
});

test("deleting an account removes its private rows, and signing up again starts clean", async () => {
  const owner = await s.customer(); app.user = { id: owner.id };
  await s.post(owner);
  const outcome = await s.q("delete from auth.users where id=$1", [owner.id]).then(() => "deleted", (e) => e.message);
  assert.equal(outcome, "deleted");
  for (const table of ["businesses", "mara_drafts", "post_draft_assets", "instagram_connections"]) {
    assert.equal((await s.q(`select count(*)::int n from ${table} where owner_user_id=$1`, [owner.id]))[0].n, 0, table);
  }
  await s.q("insert into auth.users(id) values($1)", [owner.id]);
  assert.equal((await s.q("select count(*)::int n from mara_drafts where owner_user_id=$1", [owner.id]))[0].n, 0);
});

test("no secret-bearing module can reach the browser bundle", () => {
  for (const file of ["lib/post/instagram-lock.ts", "lib/post/server-data.ts", "lib/instagram/publish-worker.ts"]) {
    assert.match(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), /^import "server-only";/m, file);
  }
});
