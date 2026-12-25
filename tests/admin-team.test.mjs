/**
 * Admin Team page (migration 0123) and honest AI costs.
 *
 * Runs the REAL migrations on PGlite as `service_role`, and renders the REAL
 * page views. Pins: operators only, checked by the app and again by the
 * database; nothing secret or fully identifying ever leaves; the page has no
 * control that could change anything; the audit log stays unreadable and
 * append-only to the app; and an unknown cost is never shown as zero.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { A, B, C, DAY, HOUR, NOW, at, createSeededPlatform, uuid } from "./helpers/admin-fixtures.mjs";
import { RenderedSurfaceUnavailable, documentFrom, importApp, measureRenderedPages, react, renderToStaticMarkup } from "./helpers/rendered-surface.mjs";

const { createElement: h } = react;
const { getTeamReport, parseBefore, parseShow, AUDIT_PAGE_SIZE } = await importApp("lib/admin/team.ts");
const { evaluateAdminAccess } = await importApp("lib/admin/authorization.ts");
const { getCostReport } = await importApp("lib/admin/data/costs.ts");
const { getPlansReport } = await importApp("lib/admin/data/plans.ts");
const { reportWindow } = await importApp("lib/admin/data/common.ts");
const { createReportSource } = await importApp("lib/admin/data/source.ts");
const { TeamView } = await importApp("components/admin/TeamView.tsx");
const { AdminShell } = await importApp("components/admin/AdminShell.tsx");
const views = await importApp("components/admin/views.tsx");

const platform = await createSeededPlatform();
const { db } = platform;
await db.exec(`create table if not exists auth.mfa_factors (id uuid primary key, user_id uuid, factor_type text, status text, created_at timestamptz default now(), secret text)`);

const OWNER = "dddddddd-0000-4000-8000-000000000001", VIEWER = "dddddddd-0000-4000-8000-000000000002", WAITING = "dddddddd-0000-4000-8000-000000000003", GONE = "dddddddd-0000-4000-8000-000000000004";
const FACTOR = (n) => `eeeeeeee-0000-4000-8000-00000000000${n}`;
for (const [id, email] of [[OWNER, "olivia.owner@voomteam.com"], [VIEWER, "victor@voomteam.com"], [WAITING, "wendy@voomteam.com"], [GONE, "gary@voomteam.com"]]) await db.query("insert into auth.users(id,email) values($1,$2)", [id, email]);
const grant = async (id, role) => (await db.query("insert into admin_memberships(user_id,role,granted_by,grant_reason) values($1,$2,'FREETEXT-granter','FREETEXT-reason') returning id", [id, role])).rows[0].id;
const invite = async (id) => (await db.query("select invitation_code from admin_issue_invitation($1,'FREETEXT-issuer','FREETEXT-why',24)", [id])).rows[0].invitation_code;
const codes = [];
/** The real path: issue, claim in a session, bind the authenticator. */
async function setUp(id, role, n) {
  await grant(id, role); const code = await invite(id); codes.push(code);
  await db.query("insert into auth.mfa_factors(id,user_id,factor_type,status,secret) values($1,$2,'totp','verified','TOTPSECRET')", [FACTOR(n), id]);
  const hash = (await db.query("select encode(sha256(convert_to($1,'UTF8')),'hex') h", [code])).rows[0].h;
  assert.equal((await db.query("select admin_claim_invitation($1,$2,$3) r", [id, hash, `SESSION-${n}`])).rows[0].r, "claimed");
  assert.equal((await db.query("select admin_bind_invitation($1,$2,$3) r", [id, `SESSION-${n}`, FACTOR(n)])).rows[0].r, "bound");
}
await setUp(OWNER, "operator", 1); await setUp(VIEWER, "viewer", 2); await setUp(GONE, "operator", 4);
await db.query("select admin_revoke_membership($1,'FREETEXT-revoker','FREETEXT-left')", [GONE]);
await grant(WAITING, "viewer"); codes.push(await invite(WAITING));
const audit = (actor, action, result = "granted", more = {}) => db.query("insert into admin_audit_events(actor_user_id,action,result,reason,target_type,target_id,request_id,metadata) values($1,$2,$3,$4,$5,$6,'REQUESTID',$7)",
  [actor, action, result, more.reason ?? null, more.type ?? null, more.target ?? null, JSON.stringify(more.metadata ?? {})]);
await audit(OWNER, "admin.console.view");
await audit(A, "admin.console.view", "denied", { reason: "not_admin" });
await audit(OWNER, "admin.account.billing", "granted", { type: "business", target: uuid(1) });
await audit(OWNER, "admin.account.billing", "granted", { type: "business", target: uuid(1), metadata: { stage: "outcome", plan_before: "free", plan_after: "pro", credits: 50, secret_note: "FREETEXT-meta" } });

const rpc = async (name, args) => {
  const keys = Object.keys(args);
  await db.exec("set role service_role");
  try {
    const { rows } = await db.query(`select ${name === "admin_team_report" ? "" : "* from "}public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(",")})${name === "admin_team_report" ? " r" : ""}`, Object.values(args));
    const plain = JSON.parse(JSON.stringify(rows));
    return { data: name === "admin_team_report" ? plain[0].r : plain, error: null };
  } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; } finally { await db.exec("reset role"); }
};
const read = (options = {}, actor = OWNER) => getTeamReport(rpc, actor, { show: "all", before: null, ...options });
const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const page = async (report) => renderToStaticMarkup(h(AdminShell, { viewer: { role: "operator", mfaVerifiedAt: at(0) } }, h(TeamView, { report: report ?? await read(), nowMs: Date.now() })));

/* ── Who may read it ── */

test("the page guard admits an operator and refuses a viewer, with no hour limit on reading", async () => {
  const run = (role, minutesAgo) => {
    const denied = [];
    return evaluateAdminAccess({ action: "admin.team.view", operatorOnly: true }, {
      getClaims: async () => ({ sub: OWNER, role: "authenticated", aal: "aal2", amr: [{ method: "totp", timestamp: NOW / 1000 - minutesAgo * 60 }], exp: NOW / 1000 + 3600, session_id: "s" }),
      getUser: async () => ({ id: OWNER, factors: [{ id: FACTOR(1), factor_type: "totp", status: "verified", created_at: at(-9 * DAY) }] }),
      findActiveMemberships: async () => ({ rows: [{ user_id: OWNER, role, active: true, revoked_at: null, granted_at: at(-10 * DAY), mfa_factor_id: FACTOR(1) }] }),
      findPendingInvitations: async () => ({ rows: [] }), auditWriter: () => ({ from: () => ({ insert: async () => ({ error: null }) }) }),
      recordDenial: async (row) => { denied.push(row); }, now: () => NOW, requestId: () => "r",
    }).then((decision) => ({ decision, denied }));
  };
  assert.equal((await run("operator", 5)).decision.ok, true);
  assert.equal((await run("operator", 180)).decision.ok, true, "reading uses the ordinary 12-hour window");
  assert.equal((await run("operator", 13 * 60)).decision.reason, "mfa_stale");
  const viewer = await run("viewer", 5);
  assert.equal(viewer.decision.reason, "operator_required");
  assert.equal(viewer.denied.length, 1, "the refusal is recorded");
});

test("the page authorizes before it reads, and only operators see the link", () => {
  const src = readFileSync(new URL("../app/admin/(console)/team/page.tsx", import.meta.url), "utf8");
  assert.ok(src.indexOf("await requireAdminConsole({ action: ADMIN_TEAM_SECTION.action, operatorOnly: true })") > 0);
  assert.ok(src.indexOf("await requireAdminConsole(") < src.indexOf("await getTeamReport("));
  const nav = (role) => renderToStaticMarkup(h(AdminShell, { viewer: { role, mfaVerifiedAt: at(0) } }, "x"));
  assert.match(nav("operator"), /href="\/admin\/team"/);
  assert.doesNotMatch(nav("viewer"), /admin\/team/);
});

test("the database refuses everyone but an active operator with a linked authenticator", async () => {
  await db.exec("begin");
  try {
    for (const id of [VIEWER, WAITING, GONE, A, uuid(999), null]) {
      for (const [name, args] of [["admin_team_report", {}], ["admin_audit_history", { p_show: "all", p_before_id: null, p_limit: 5 }]]) {
        await db.exec("savepoint s"); const { data, error } = await (async () => { try { await db.query(`select * from public.${name}(${name === "admin_team_report" ? "$1" : "$1,'all',null,5"})`, [id]); return { data: 1 }; } catch (e) { return { error: e }; } })(); await db.exec("rollback to savepoint s");
        assert.equal(data, undefined, `${name} ${id} ${JSON.stringify(args)}`); assert.equal(error.code, "42501");
      }
    }
  } finally { await db.exec("rollback"); }
  const refused = await read({}, VIEWER);
  assert.deepEqual([refused.members, refused.history], [{ state: "unavailable", reason: "error" }, { state: "unavailable", reason: "error" }]);
});

test("customers cannot call the functions, and the app still cannot read or edit the log itself", async () => {
  for (const role of ["anon", "authenticated"]) for (const call of ["admin_team_report($1)", "admin_audit_history($1)"]) {
    await db.exec("begin"); await db.exec(`set local role ${role}`);
    await assert.rejects(db.query(`select * from public.${call}`, [OWNER]), /permission denied/); await db.exec("rollback");
  }
  for (const sql of ["select * from public.admin_audit_events", "update public.admin_audit_events set action='x'", "delete from public.admin_audit_events", "select code_hash from public.admin_invitations", "update public.admin_memberships set active=false", "insert into public.admin_memberships(user_id,role,granted_by) values(gen_random_uuid(),'operator','x')"]) {
    await db.exec("begin"); await db.exec("set local role service_role"); await assert.rejects(db.query(sql), /permission denied/, sql); await db.exec("rollback");
  }
  const { rows } = await db.query("select proname, provolatile from pg_proc where proname in ('admin_team_report','admin_audit_history') order by 1");
  assert.deepEqual(rows.map((r) => r.provolatile), ["s", "s"], "declared read only, so Postgres itself refuses a write inside them");
});

/* ── What it says ── */

test("members, authenticators and invitations are reported exactly", async () => {
  const { members, invitations } = await read();
  const by = Object.fromEntries(members.value.map((m) => [m.email, m]));
  assert.deepEqual(members.value.map((m) => [m.email, m.role, m.active, m.mfa, m.you]).sort(), [
    ["g•••@v•••.com", "operator", false, "closed", false], ["o•••@v•••.com", "operator", true, "ready", true],
    ["v•••@v•••.com", "viewer", true, "ready", false], ["w•••@v•••.com", "viewer", true, "not_set_up", false],
  ]);
  assert.ok(by["o•••@v•••.com"].lastOpenedAt); assert.equal(by["v•••@v•••.com"].lastOpenedAt, null); assert.ok(by["g•••@v•••.com"].revokedAt);
  assert.deepEqual(invitations.value.map((i) => [i.email, i.role, i.state, i.wrongCodes]), [["w•••@v•••.com", "viewer", "waiting", 0]], "used and cancelled invitations are not pending");
  assert.ok(Date.parse(invitations.value[0].expiresAt) - Date.parse(invitations.value[0].createdAt) <= 24 * HOUR);
});

test("every authenticator and invitation problem has its own state", async () => {
  await db.exec("begin");
  try {
    const state = async (id) => (await read()).members.value.find((m) => m.ref === id.slice(0, 8) && m.email?.startsWith({ [VIEWER]: "v", [WAITING]: "w" }[id])).mfa;
    const pending = async () => (await read()).invitations.value[0]?.state;
    await db.query("insert into auth.mfa_factors(id,user_id,factor_type,status) values($1,$2,'totp','verified')", [FACTOR(7), VIEWER]); assert.equal(await state(VIEWER), "extra_authenticator");
    await db.query("delete from auth.mfa_factors where user_id=$1", [VIEWER]); assert.equal(await state(VIEWER), "authenticator_missing");
    await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [VIEWER]); assert.equal(await state(VIEWER), "suspended");
    await db.exec("set session_replication_role = replica");
    await db.query("update admin_invitations set failed_attempts=5 where user_id=$1", [WAITING]); assert.equal(await pending(), "locked");
    await db.query("update admin_invitations set failed_attempts=0, claimed_at=now(), claimed_session_id='SESSION-9' where user_id=$1", [WAITING]); assert.equal(await pending(), "in_progress");
    await db.query("update admin_invitations set claimed_at=null, claimed_session_id=null, created_at=now()-interval '3 hours', expires_at=now()-interval '1 hour' where user_id=$1", [WAITING]); assert.equal(await pending(), "expired");
    await db.query("update admin_memberships set granted_at=now()-interval '80 hours' where user_id=$1", [WAITING]); assert.equal(await state(WAITING), "window_closed");
  } finally { await db.exec("rollback"); }
});

test("audit history: newest first, filtered, paged without gaps, and customers are not identified", async () => {
  const all = (await read()).history.value.entries;
  assert.deepEqual(all.map((e) => e.id), [...all.map((e) => e.id)].sort((x, y) => y - x));
  assert.deepEqual([all[0].details, all[0].request, all[1].request], [["plan free to pro", "50 bonus credits"], false, true]);
  assert.equal(all[0].target, `business ${uuid(1).slice(0, 8)}`);
  assert.equal(all.find((e) => e.result === "denied").who, "Someone without admin access");
  assert.equal(all.find((e) => e.action === "admin.invitation.issue").who, "Owner, in the database");
  assert.deepEqual((await read({ show: "refused" })).history.value.entries.map((e) => e.reason), ["not_admin"]);
  const changes = (await read({ show: "changes" })).history.value.entries.map((e) => e.action);
  assert.ok(changes.includes("admin.membership.revoke") && changes.includes("admin.account.billing") && !changes.some((a) => a.endsWith(".view")));
  await db.exec("begin");
  try {
    for (let i = 0; i < 60; i++) await audit(OWNER, "admin.overview.view");
    const seen = []; let before = null, pages = 0;
    do { const { value } = (await read({ before })).history; assert.ok(value.entries.length <= AUDIT_PAGE_SIZE); seen.push(...value.entries.map((e) => e.id)); before = value.olderThan; pages += 1; } while (before);
    const { rows } = await db.query("select id::int from admin_audit_events order by id desc");
    assert.deepEqual(seen, rows.map((r) => r.id), "every entry once"); assert.ok(pages >= 3);
  } finally { await db.exec("rollback"); }
});

test("only known filters and plain cursors are accepted", () => {
  assert.deepEqual(["changes", "refused", "all", "x", ["all"], undefined].map(parseShow), ["changes", "refused", "all", "all", "all", "all"]);
  assert.deepEqual(["12", "0", "-1", "1e3", "1 or 1=1", ["2"], undefined].map(parseBefore), [12, null, null, null, null, null, null]);
});

test("no code, secret, session, authenticator id, full email or owner's note reaches the report or the page", async () => {
  const { rows: hashes } = await db.query("select code_hash from admin_invitations");
  const raw = JSON.stringify([await rpc("admin_team_report", { p_actor_user_id: OWNER }), await rpc("admin_audit_history", { p_actor_user_id: OWNER, p_show: "all", p_before_id: null, p_limit: 51 })]);
  for (const [name, out] of [["database", raw], ["report", JSON.stringify(await read())], ["page", await page()]]) {
    for (const needle of [...codes, ...hashes.map((r) => r.code_hash), "SESSION-", "REQUESTID", "TOTPSECRET", "eeeeeeee-0000", "FREETEXT", "@voomteam", "ada@", "voomteam.com"]) assert.ok(!out.includes(needle), `${name} contains ${needle.slice(0, 12)}`);
  }
});

test("the page has one heading, captions, and nothing that can change anything", async () => {
  const html = await page();
  assert.equal([...html.matchAll(/<h1/g)].length, 1);
  for (const caption of ["Administrators", "Pending invitations", "Audit history"]) assert.ok(html.includes(`<caption class="adm-sr-only">${caption}</caption>`));
  assert.doesNotMatch(html, /<(form|input|button|select|textarea)\b/);
  assert.match(text(html), /Everything Changes Refused/);
  for (const file of ["../lib/admin/team.ts", "../components/admin/TeamView.tsx", "../app/admin/(console)/team/page.tsx"]) assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /"use (server|client)"|\.(insert|update|upsert|delete)\(/);
});

test("without the migration the page says so instead of showing an empty team", async () => {
  const report = await getTeamReport(async () => ({ data: null, error: { code: "PGRST202" } }), OWNER, { show: "all", before: null });
  assert.equal(report.members.reason, "not_deployed");
  assert.match(text(await page(report)), /Administrators: not deployed in this environment/);
  const broken = await getTeamReport(async () => { throw new Error("offline"); }, OWNER, { show: "all", before: null });
  assert.equal(broken.history.reason, "error");
});

test("the undo script removes exactly the two functions", async () => {
  const sql = readFileSync(new URL("../supabase/proposed/0123_admin_team_read.rollback.sql", import.meta.url), "utf8").replace(/^(begin|commit);$/gm, "");
  await db.exec("begin");
  try { await db.exec(sql); assert.equal((await db.query("select 1 from pg_proc where proname in ('admin_team_report','admin_audit_history')")).rows.length, 0); } finally { await db.exec("rollback"); }
});

/* ── Costs ── */

const source = createReportSource(platform.createReportDb(db), platform.createAuthDirectory(db));
const op = (n, provider, model, cost = {}, status = "succeeded") => db.query("insert into ai_usage_operations(owner_user_id,operation_key,operation_type,category,provider,model,status,input_tokens,output_tokens,estimated_cost_usd,observed_cost_usd,confirmed_provider_charge_usd,created_at) values($1,$2,'t',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
  [[A, B, C][n % 3], `op-${n}`, provider === "groq" ? "text" : "image", provider, model, status, cost.in ?? null, cost.out ?? null, cost.est ?? null, cost.obs ?? null, cost.conf ?? null, at(-1 * HOUR)]);

test("each operation is actual, estimated or unavailable, and a missing price is never zero", async () => {
  await db.exec("begin");
  try {
    await op(1, "groq", "openai/gpt-oss-120b", { in: 100, out: 40 }); await op(2, "groq", "openai/gpt-oss-120b", {}, "failed");
    let report = await getCostReport(source, reportWindow("7d", NOW));
    assert.deepEqual([report.total.value.actual, report.total.value.estimated, report.total.value.unavailable], [null, null, 2]);
    assert.deepEqual(report.unpriced.value, [{ provider: "groq", model: "openai/gpt-oss-120b", operations: 2, withTokens: 1, inputTokens: 100, outputTokens: 40 }]);
    const plans = await getPlansReport(source, reportWindow("7d", NOW), NOW), html = renderToStaticMarkup(h(views.PlansView, { report: plans }));
    const costs = text(html.slice(html.indexOf("What AI work costs Voom"), html.indexOf("Past work is never priced")));
    assert.doesNotMatch(costs, /\$0/, "no invented zero"); assert.match(costs, /No provider charge has been recorded/); assert.match(costs, /Unknown, not free/);

    await op(3, "openrouter", "m/estimated", { est: 0.05 }); await op(4, "openrouter", "m/both", { est: 0.05, obs: 0.04 }); await op(5, "openrouter", "m/billed", { est: 0.05, obs: 0.04, conf: 0.03 }); await op(6, "openrouter", "m/free", { obs: 0 });
    report = await getCostReport(source, reportWindow("7d", NOW)); const t = report.total.value;
    assert.deepEqual([t.operations, t.actualOperations, t.estimatedOperations, t.unavailable], [6, 3, 1, 2]);
    assert.equal(t.actualOperations + t.estimatedOperations + t.unavailable, t.operations, "each counted once");
    assert.ok(Math.abs(t.actual - 0.07) < 1e-9, "a checked bill outranks a stated amount, and the estimate is set aside"); assert.ok(Math.abs(t.estimated - 0.05) < 1e-9);
    assert.equal(report.byProvider.value.find((p) => p.key === "groq").estimated, null);
  } finally { await db.exec("rollback"); }
});

/* ── Layout ── */

test("the page fits from 320px to 1440px without sideways scrolling", async (t) => {
  const html = await documentFrom(await page());
  let results;
  try { results = await measureRenderedPages([320, 375, 768, 1024, 1440].map((width) => ({ name: `team@${width}`, html, width, height: 900 }))); } catch (error) { if (error instanceof RenderedSurfaceUnavailable) return t.skip("no Chromium available"); throw error; }
  for (const r of results) assert.ok(r.bodyScrollWidth <= r.innerWidth && r.documentScrollWidth <= r.innerWidth, `${r.name}: ${r.bodyScrollWidth} > ${r.innerWidth}`);
});
