/**
 * Operator changes: plan, bonus credits and closing a stuck paid job.
 *
 * Runs the REAL migrations and the REAL database functions (0093, 0114, 0122)
 * on PGlite as `service_role`, so what is proven here is what Production's
 * database would do: who may act, that nothing applies twice, that a refusal
 * changes nothing, and that every attempt is recorded without private details.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { A, B, HOUR, MIN, NOW, at, createSeededPlatform, uuid } from "./helpers/admin-fixtures.mjs";

const NEXT_ENTRIES = { "next/navigation": "navigation.js", "next/headers": "headers.js", "next/cache": "cache.js" };
registerHooks({ resolve(specifier, context, next) {
  if (specifier in NEXT_ENTRIES) return { url: new URL(`../node_modules/next/${NEXT_ENTRIES[specifier]}`, import.meta.url).href, shortCircuit: true };
  return next(specifier, context);
} });

const { changeBilling, recoverJob, MAX_CREDITS_PER_REQUEST } = await import("../lib/admin/operations.ts");
const { createReportSource, maskEmail } = await import("../lib/admin/data/source.ts");
const { getAccountReport, recoveryActions } = await import("../lib/admin/data/account.ts");
const { evaluateAdminAccess } = await import("../lib/admin/authorization.ts");

const platform = await createSeededPlatform();
const { db } = platform;
const OPERATOR = "dddddddd-0000-4000-8000-000000000009", ADA = uuid(1), BISTRO = uuid(2);
await db.query("insert into auth.users(id,email,created_at) values($1,'operator@example.com',now())", [OPERATOR]);

for (const [id, owner] of [[uuid(699), A], [uuid(698), B]]) await db.query("insert into mara_conversations(id,owner_user_id) values($1,$2)", [id, owner]);

const session = (over = {}) => ({ userId: OPERATOR, role: "operator", aal: "aal2", sessionId: "s", mfaVerifiedAt: new Date(NOW), requestId: "req-1", ...over });
async function asService(sql, params) {
  // Each call is its own request: a refusal undoes only itself.
  await db.exec("savepoint request; set role service_role");
  try { const { rows } = await db.query(sql, params); await db.exec("reset role; release savepoint request"); return rows; }
  catch (error) { await db.exec("rollback to savepoint request; release savepoint request"); throw error; }
}
const functions = {
  creditBalance: async (owner) => (await asService("select public.media_credit_balance($1) b", [owner]))[0].b,
  workerHistory: async () => ({ data: [], error: null }),
};
const directory = { ...platform.createAuthDirectory(db), maskedEmail: async (id) => maskEmail((await db.query("select email from auth.users where id=$1", [id])).rows[0]?.email) };
const source = createReportSource(platform.createReportDb(db), directory, functions);

function deps(over = {}) {
  const calls = [];
  const base = {
    source, now: () => NOW,
    email: async (id) => (await db.query("select email from auth.users where id=$1", [id])).rows[0]?.email ?? null,
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === "consume_rate_limit") return { data: true, error: null };
      const keys = Object.keys(args), sql = `${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(",")})`;
      try {
        const rows = await asService(name === "admin_change_user_billing" ? `select * from public.${sql}` : `select public.${sql} answer`, Object.values(args));
        return { data: name === "admin_change_user_billing" ? rows[0] : rows[0].answer, error: null };
      } catch (error) { return { data: null, error: { message: error.message } }; }
    },
    auditWriter: { from: () => ({ insert: async (row) => {
      const keys = Object.keys(row);
      await asService(`insert into public.admin_audit_events(${keys.join(",")}) values(${keys.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row).map((v) => (v && typeof v === "object" ? JSON.stringify(v) : v)));
      return { error: null };
    } }) },
  };
  return { calls, deps: { ...base, ...over } };
}
const changed = (calls) => calls.filter(([name]) => name !== "consume_rate_limit");
const ask = (over = {}) => ({ businessId: ADA, requestKey: randomUUID(), newPlan: "pro", expectedPlan: "pro", credits: 0, reason: "Courtesy for the outage", confirmation: "Ada Analytics", ...over });
const plan = async (id = ADA) => (await db.query("select plan from businesses where id=$1", [id])).rows[0].plan;
const gifts = async (owner = A) => (await db.query("select coalesce(sum(credits),0)::int n from voom_credit_ledger where owner_user_id=$1 and generation_id like 'admin_bonus:%'", [owner])).rows[0].n;
const audits = async () => (await db.query("select * from admin_audit_events order by id")).rows;

test.beforeEach(() => db.exec("begin"));
test.afterEach(() => db.exec("rollback"));

/* ── Who may act ── */

test("only an operator with a second factor from the last hour may change an account", async () => {
  const run = (role, minutesAgo, operator = true) => {
    const rows = [];
    return evaluateAdminAccess({ action: "admin.account.billing", operator, targetType: "business", targetId: ADA }, {
      getClaims: async () => ({ sub: OPERATOR, role: "authenticated", aal: "aal2", amr: [{ method: "totp", timestamp: NOW / 1000 - minutesAgo * 60 }], exp: NOW / 1000 + 3600, session_id: "s" }),
      getUser: async () => ({ id: OPERATOR, factors: [{ id: uuid(77), factor_type: "totp", status: "verified", created_at: at(-9 * 24 * HOUR) }] }),
      findActiveMemberships: async () => ({ rows: [{ user_id: OPERATOR, role, active: true, revoked_at: null, granted_at: at(-10 * 24 * HOUR), mfa_factor_id: uuid(77) }] }),
      findPendingInvitations: async () => ({ rows: [] }), auditWriter: () => ({ from: () => ({ insert: async (row) => { rows.push(row); return { error: null }; } }) }),
      recordDenial: async (row) => { rows.push(row); }, now: () => NOW, requestId: () => "r",
    }).then((decision) => ({ ok: decision.ok, reason: decision.reason, audited: rows.length }));
  };
  assert.deepEqual(await run("operator", 5), { ok: true, reason: undefined, audited: 1 });
  assert.deepEqual(await run("viewer", 5), { ok: false, reason: "operator_required", audited: 1 });
  assert.deepEqual(await run("operator", 61), { ok: false, reason: "operator_mfa_stale", audited: 1 });
  assert.equal((await run("viewer", 61, false)).ok, true, "looking still needs only the ordinary session");
  assert.equal((await run("superuser", 5)).reason, "not_admin", "an unknown role is no role");
  const { calls, deps: d } = deps();
  assert.deepEqual(await changeBilling(session({ role: "viewer" }), ask({ credits: 5 }), d), { ok: false, error: "not_allowed" });
  assert.deepEqual(await recoverJob(session({ role: "viewer" }), {}, d), { ok: false, error: "not_allowed" });
  assert.deepEqual(calls, []);
});

/* ── Plan and credits ── */

test("a plan change and credits apply once, however often the same request is sent", async () => {
  const { deps: d } = deps(), request = ask({ newPlan: "max", credits: 150 });
  const first = await changeBilling(session(), request, d), again = await changeBilling(session(), request, d);
  assert.deepEqual(first, { ok: true, before: "pro", after: "max", credits: 150 }); assert.deepEqual(again, first);
  assert.equal(await plan(), "max"); assert.equal(await gifts(), 150); assert.equal(await gifts(B), 0); assert.equal(await plan(BISTRO), "max");
  const [receipt] = (await db.query("select * from voom_admin_billing_changes")).rows;
  assert.equal(receipt.operator_label, `admin:${OPERATOR}`); assert.equal(receipt.reason, "Courtesy for the outage");
  const events = await audits(); assert.equal(events.length, 2);
  assert.deepEqual([events[0].action, events[0].result, events[0].target_id, events[0].metadata], ["admin.account.billing", "granted", ADA, { stage: "outcome", plan_before: "pro", plan_after: "max", credits: 150 }]);
  assert.doesNotMatch(JSON.stringify([first, events]), /example\.com|Ada Analytics|Courtesy/, "no email, name or free text in the answer or the log");
});

test("a lost answer can be sent again safely", async () => {
  const real = deps().deps; let lose = true;
  const { deps: d } = deps({ rpc: async (name, args) => { const answer = await real.rpc(name, args); if (name === "admin_change_user_billing" && lose) { lose = false; throw new TypeError("network"); } return answer; } });
  const request = ask({ credits: 60 });
  assert.deepEqual(await changeBilling(session(), request, d), { ok: false, error: "uncertain" });
  assert.equal(await gifts(), 60, "it had in fact been applied");
  assert.equal((await changeBilling(session(), request, d)).ok, true); assert.equal(await gifts(), 60);
  assert.equal((await audits())[0].result, "error", "recorded as unknown, not as refused");
});

test("the same request key can't be reused for a different change", async () => {
  const { deps: d } = deps(), request = ask({ credits: 10 });
  assert.equal((await changeBilling(session(), request, d)).ok, true);
  await db.exec("savepoint s");
  assert.deepEqual(await changeBilling(session(), { ...request, credits: 500 }, d), { ok: false, error: "already_used" });
  await db.exec("rollback to s"); assert.equal(await gifts(), 10);
});

test("a plan that changed since the page was opened is never overwritten", async () => {
  await db.query("update businesses set plan='free' where id=$1", [ADA]); await db.exec("savepoint s");
  assert.deepEqual(await changeBilling(session(), ask({ newPlan: "max", expectedPlan: "pro", credits: 5 }), deps().deps), { ok: false, error: "changed" });
  await db.exec("rollback to s"); assert.equal(await plan(), "free"); assert.equal(await gifts(), 0, "and the credits asked for alongside were not given");
});

test("every refusal happens before the billing function is called", async () => {
  const cases = {
    invalid: [{ businessId: "x" }, { requestKey: "again" }, { newPlan: "enterprise" }, { expectedPlan: null }, { credits: -5 }, { credits: 1.5 }, { credits: "50" }, { credits: MAX_CREDITS_PER_REQUEST + 1 }, { credits: NaN }, { reason: "short" }, { reason: "x".repeat(301) }, { businessId: uuid(999), credits: 5 }],
    nothing_to_change: [{}, { newPlan: null }], confirmation: [{ credits: 5, confirmation: "ada analytics" }, { credits: 5, confirmation: "Bistro 100% Natural_" }, { credits: 5, confirmation: undefined }],
  };
  for (const [error, list] of Object.entries(cases)) for (const over of list) {
    const { calls, deps: d } = deps(); assert.deepEqual(await changeBilling(session(), ask(over), d), { ok: false, error }, JSON.stringify(over)); assert.deepEqual(changed(calls), []);
  }
  const own = deps(); assert.deepEqual(await changeBilling(session({ userId: A }), ask({ credits: 5 }), own.deps), { ok: false, error: "own_account" }); assert.deepEqual(changed(own.calls), []);
  for (const answer of [{ data: false, error: null }, { data: null, error: { message: "down" } }]) {
    let called = 0; const d = deps({ rpc: async (name) => { if (name !== "consume_rate_limit") called += 1; return answer; } }).deps;
    assert.deepEqual(await changeBilling(session(), ask({ credits: 5 }), d), { ok: false, error: "rate_limited" }); assert.equal(called, 0, "a limiter that can't answer stops the change");
  }
  const noEmail = deps({ email: async () => null }); assert.deepEqual(await changeBilling(session(), ask({ credits: 5 }), noEmail.deps), { ok: false, error: "unavailable" }); assert.deepEqual(changed(noEmail.calls), []);
  assert.equal(await gifts(), 0);
});

test("a receipt for a different account is never reported as success", async () => {
  const { deps: d } = deps({ rpc: async (name) => name === "consume_rate_limit" ? { data: true, error: null } : { data: { target_user_id: B, plan_before: "pro", plan_after: "pro", bonus_credits: 5 }, error: null } });
  assert.deepEqual(await changeBilling(session(), ask({ credits: 5 }), d), { ok: false, error: "uncertain" });
});

test("a failed outcome record doesn't hide a change that was applied", async () => {
  const { deps: d } = deps({ auditWriter: { from: () => ({ insert: async () => ({ error: { message: "down" } }) }) } });
  assert.equal((await changeBilling(session(), ask({ credits: 5 }), d)).ok, true);
  assert.equal((await db.query("select count(*)::int n from voom_admin_billing_changes")).rows[0].n, 1, "the permanent receipt exists either way");
});

/* ── Stuck paid jobs ── */

async function job({ id = randomUUID(), owner = A, media = "video", status = "queued", provider = "preparing", atomic = false, updated = at(-2 * HOUR), row = true, held = true } = {}) {
  await db.exec("set session_replication_role = replica");
  if (row) await db.query(`insert into mara_media_generations(id,owner_user_id,conversation_id,media_type,prompt,aspect_ratio,duration_seconds,idempotency_key,status,provider_status,workflow_atomic_attachment,created_at,updated_at)
    values($1,$2,$3,$4,'SECRET','9:16',$5,$6,$7,$8,$9,$10,$10)`, [id, owner, owner === A ? uuid(699) : uuid(698), media, media === "video" ? 5 : null, `k-${id}`, status, provider, atomic, updated]);
  if (held) await db.query("insert into voom_credit_ledger(owner_user_id,generation_id,credits,source,status,media_type,created_at) values($1,$2,40,'user_request','reserved',$3,$4)", [owner, id, media, updated]);
  await db.exec("set session_replication_role = origin");
  return id;
}
const heldJob = async (id) => (await getAccountReport(source, ADA, NOW)).held.value.find((entry) => entry.generationId === id);
const close = (id, action, version, over = {}) => ({ businessId: ADA, generationId: id, action, expectedUpdatedAt: version, evidence: "Checked the provider dashboard", confirmation: "Ada Analytics", ...over });
const ledger = async (id) => (await db.query("select status from voom_credit_ledger where generation_id=$1", [id])).rows.map((row) => row.status);

test("each stuck job offers only its own safe action, and closing it returns the credits once", async () => {
  for (const [action, options] of Object.entries({
    cancel_video_preparation: {}, confirmed_video_rejected: { provider: "submission_uncertain" },
    refund_undelivered_image: { media: "image", status: "processing", provider: "submitting", atomic: true }, refund_orphan_reservation: { row: false },
  })) {
    const id = await job(options), entry = await heldJob(id);
    assert.deepEqual(entry.actions, [action]); assert.equal(entry.credits, 40);
    const { deps: d } = deps(), request = close(id, action, entry.updatedAt);
    assert.deepEqual(await recoverJob(session(), request, d), { ok: true }, action); assert.deepEqual(await ledger(id), ["refunded"]);
    assert.deepEqual(await recoverJob(session(), request, d), { ok: false, error: "changed" }, "a second click finds nothing to do"); assert.deepEqual(await ledger(id), ["refunded"]);
    const [record] = (await db.query("select * from media_reconciliation_audit where generation_id=$1", [id])).rows;
    assert.equal(record.operator_ref, `admin:${OPERATOR}`); assert.equal(record.action, action);
  }
  const events = await audits(); assert.equal(events.filter((event) => event.result === "granted").length, 4); assert.doesNotMatch(JSON.stringify(events), /SECRET|Checked|Ada/);
});

test("work that may still be running, or may have been delivered, is never offered and is refused if asked for", async () => {
  const cases = [
    [{ updated: at(-10 * MIN) }, "cancel_video_preparation"], [{ status: "generating", provider: "pending" }, "confirmed_video_rejected"],
    [{ media: "image", status: "processing", provider: "submitting" }, "refund_undelivered_image"], [{ media: "image", row: false }, "refund_orphan_reservation"],
    [{ provider: "submitting" }, "cancel_video_preparation"], [{ held: false }, "cancel_video_preparation"],
  ];
  for (const [options, action] of cases) {
    const id = await job(options), entry = await heldJob(id); assert.ok(!entry?.actions.includes(action), JSON.stringify(options));
    const { calls, deps: d } = deps(); assert.deepEqual(await recoverJob(session(), close(id, action, entry?.updatedAt ?? null), d), { ok: false, error: "changed" });
    assert.deepEqual(changed(calls), [], "refused before the database function"); assert.deepEqual(await ledger(id), options.held === false ? [] : ["reserved"]);
  }
  assert.deepEqual(recoveryActions({ status: "queued", provider_status: "preparing", updated_at: "not a date" }, "video", null, NOW), [], "an unreadable time offers nothing");
});

test("a job that moved on, belongs to someone else, or isn't confirmed is left alone", async () => {
  const id = await job(), version = (await heldJob(id)).updatedAt;
  assert.deepEqual(await recoverJob(session(), close(id, "cancel_video_preparation", at(-3 * HOUR)), deps().deps), { ok: false, error: "changed" }, "an older version");
  const other = await job({ owner: B });
  assert.deepEqual(await recoverJob(session(), close(other, "cancel_video_preparation", at(-2 * HOUR)), deps().deps), { ok: false, error: "changed" }, "another customer's job");
  for (const [over, error] of [[{ confirmation: "Ada" }, "confirmation"], [{ evidence: "ok" }, "invalid"], [{ action: "recover_video_handle" }, "invalid"], [{ expectedUpdatedAt: undefined }, "invalid"], [{ generationId: "1" }, "invalid"]]) {
    const { calls, deps: d } = deps(); assert.deepEqual(await recoverJob(session(), close(id, "cancel_video_preparation", version, over), d), { ok: false, error }); assert.deepEqual(changed(calls), []);
  }
  assert.deepEqual(await recoverJob(session({ userId: A }), close(id, "cancel_video_preparation", version), deps().deps), { ok: false, error: "own_account" });
  assert.deepEqual([await ledger(id), await ledger(other)], [["reserved"], ["reserved"]]);
});

test("the version check keeps the database's full precision", async () => {
  const id = await job(); await db.exec("set session_replication_role = replica");
  await db.query("update mara_media_generations set updated_at='2026-10-10T09:00:00.123456Z' where id=$1", [id]); await db.exec("set session_replication_role = origin");
  assert.deepEqual(await recoverJob(session(), close(id, "cancel_video_preparation", "2026-10-10T09:00:00.123+00:00"), deps().deps), { ok: false, error: "changed" });
  assert.deepEqual(await recoverJob(session(), close(id, "cancel_video_preparation", "2026-10-10T09:00:00.123456+00:00"), deps().deps), { ok: true });
});

/* ── The account page's facts ── */

test("the account report shows operational facts and no customer content", async () => {
  await job({ provider: "submission_uncertain" }); await changeBilling(session(), ask({ credits: 25 }), deps().deps);
  const report = await getAccountReport(source, ADA, NOW);
  assert.equal(report.name, "Ada Analytics"); assert.equal(report.plan, "pro"); assert.equal(report.maskedEmail, "a•••@e•••.com");
  assert.equal(report.credits.state, "ok"); assert.equal(report.credits.value.bonusRemaining, 25);
  assert.deepEqual(report.changes.value.map(({ before, after, credits, reason }) => [before, after, credits, reason]), [["pro", "pro", 25, "Courtesy for the outage"]]);
  assert.equal(report.queues.find((queue) => queue.key === "tiktok").rows.value.length, 0, "Bistro's posts are not shown on Ada's page");
  assert.ok(report.queues.find((queue) => queue.key === "instagram").rows.value.length > 0);
  assert.doesNotMatch(JSON.stringify(report), /SECRET|ada@|ada_secret|EAAB|idem-|storage\/|https:/);
  assert.equal(await getAccountReport(source, uuid(999), NOW), "missing"); assert.equal(await getAccountReport(source, "x' or 1=1", NOW), "missing");
  const down = createReportSource(platform.createReportDb(db, { failTables: { businesses: { code: "57014" } } }), directory, functions);
  assert.equal(await getAccountReport(down, ADA, NOW), "unavailable", "unreadable is not the same as missing");
  const noJobs = createReportSource(platform.createReportDb(db, { failTables: { mara_media_generations: { code: "57014" } } }), directory, functions);
  assert.equal((await getAccountReport(noJobs, ADA, NOW)).held.state, "unavailable", "without the jobs, every hold would look abandoned");
});

test("emails are masked whatever they look like", () => {
  assert.equal(maskEmail("ada.lovelace@mail.example.co"), "a•••@m•••.co");
  for (const odd of [null, "", "no-at", "a@b", "a@b.c", "two@at@x.com", 7]) assert.equal(maskEmail(odd), null);
});

/* ── Migration 0122 ── */

const MIGRATION = readFileSync(new URL("../supabase/migrations/0122_admin_operator_and_worker_history.sql", import.meta.url), "utf8").replace(/^(begin|commit);$/gm, "");
const ROLLBACK = readFileSync(new URL("../supabase/rollbacks/0122_admin_operator_and_worker_history.sql", import.meta.url), "utf8").replace(/^(begin|commit);$/gm, "");
const refused = async (run, pattern) => { await db.exec("savepoint r"); await assert.rejects(run, pattern); await db.exec("rollback to r"); await db.exec("reset role"); };

test("0122: scheduler history is service-only, fixed-shape and never shows a command", async () => {
  await refused(() => asService("select * from public.admin_worker_history(24)"), /worker_history_not_available/);
  await db.exec(`create schema cron; create table cron.job(jobid bigint,jobname text,schedule text,command text,active boolean);
    create table cron.job_run_details(jobid bigint,status text,return_message text,start_time timestamptz);
    insert into cron.job values(1,'media','*/2 * * * *','select SECRET-TOKEN',true),(2,'weekly','0 3 * * *','SECRET',false);
    insert into cron.job_run_details values(1,'succeeded','SECRET',now()-interval '1 hour'),(1,'failed','SECRET',now()-interval '1 minute'),(1,'failed','SECRET',now()-interval '3 days')`);
  const rows = await asService("select * from public.admin_worker_history(24)");
  assert.deepEqual(rows.map(({ job: name, active, runs, failures, last_status }) => [name, active, Number(runs), Number(failures), last_status]), [["media", true, 2, 1, "failed"], ["weekly", false, 0, 0, null]]);
  assert.deepEqual(Object.keys(rows[0]), ["job", "schedule", "active", "runs", "failures", "last_started_at", "last_status"]); assert.doesNotMatch(JSON.stringify(rows), /SECRET/);
  for (const hours of [0, 169, null]) await refused(() => asService("select * from public.admin_worker_history($1)", [hours]), /invalid_worker_history_window/);
  for (const role of ["anon", "authenticated"]) await refused(async () => { await db.exec(`set role ${role}`); await db.query("select * from public.admin_worker_history(24)"); }, /permission denied/);
  await refused(() => asService("select * from cron.job"), /permission denied/);
});

test("0122: operator is a real role, can't be self-granted or upgraded to, and rolls back only when unused", async () => {
  const add = (user, role) => db.query("insert into admin_memberships(user_id,role,granted_by,grant_reason) values($1,$2,'owner','test grant')", [user, role]);
  const columns = (await db.query("select column_name from information_schema.columns where table_name='admin_memberships'")).rows.map((row) => row.column_name);
  assert.ok(columns.includes("granted_by"), columns.join());
  await refused(() => add(OPERATOR, "owner"), /role_check/);
  await db.exec("savepoint before"); await add(A, "viewer");
  await refused(() => db.query("update admin_memberships set role='operator' where user_id=$1", [A]), /admin_membership/);
  await refused(() => asService("insert into public.admin_memberships(user_id,role) values($1,'operator')", [B]), /permission denied/);
  await add(OPERATOR, "operator"); await refused(() => db.exec(ROLLBACK), /operator_memberships_exist/);
  await db.exec("rollback to before"); await db.exec(ROLLBACK);
  await refused(() => add(OPERATOR, "operator"), /role_check/);
  await db.exec(MIGRATION); await add(OPERATOR, "operator");
});

test("a successful change never looks like an error", () => {
  const css = readFileSync(new URL("../components/admin/admin-styles.ts", import.meta.url), "utf8");
  assert.ok(css.indexOf(".adm-alert--ok {") > css.indexOf(".adm-alert {"), "the later rule wins");
});
