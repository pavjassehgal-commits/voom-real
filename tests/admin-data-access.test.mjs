/**
 * Admin Phase 1 — Step 3: real operational data, read safely.
 *
 * WHAT THIS FILE PINS
 *   - the REAL report modules (lib/admin/data/*) run against the REAL
 *     migrations in PGlite, as `service_role`, and return exact figures for a
 *     realistic seeded platform;
 *   - only allowlisted tables and columns are ever selected: provider secret
 *     and OAuth-state tables are never touched, and captions, titles,
 *     prompts, raw provider messages, emails, handles and tokens never appear
 *     in any report;
 *   - provider truth is preserved: in-flight, processing and accepted states
 *     are never counted as published or delivered; SMS never counts as email;
 *   - every read is bounded (row caps flag truncation), windows are fixed,
 *     failures and undeployed tables become honest `unavailable` states;
 *   - the directory paginates, searches literally (LIKE metacharacters are
 *     escaped) and shows connection METADATA only;
 *   - system health never claims a worker is healthy.
 */

import "./helpers/server-only-shim.mjs";

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { createAuthDirectory, createReportDb } from "./helpers/admin-report-db.mjs";

const { createReportSource, ADMIN_REPORT_COLUMNS, AdminReportPolicyError } = await import("../lib/admin/data/source.ts");
const { reportWindow, parseWindow, safeCode, rowsWithin } = await import("../lib/admin/data/common.ts");
const { getOverviewReport } = await import("../lib/admin/data/overview.ts");
const { getPublishingReport, queueWindowCounts, PUBLISHING_QUEUES } = await import("../lib/admin/data/publishing.ts");
const { getMaraReport } = await import("../lib/admin/data/mara.ts");
const { getPlansReport } = await import("../lib/admin/data/plans.ts");
const { getHealthReport, indicatorFor } = await import("../lib/admin/data/health.ts");
const { getBusinessDirectory, parsePage, parseSearch, likePattern } = await import("../lib/admin/data/directory.ts");

const ROOT = fileURLToPath(new URL("../", import.meta.url));
import { A, DAY, HOUR, NOW, SENSITIVE, at, seed } from "./helpers/admin-fixtures.mjs";

let fixture;
async function setup() {
  if (fixture) return fixture;
  const { db } = await createSupabaseLite();
  await seed(db);
  const log = [];
  const source = createReportSource(createReportDb(db, { log }), createAuthDirectory(db));
  fixture = { db, log, source };
  return fixture;
}

const WINDOW = reportWindow("7d", NOW);

function assertNoSensitive(value, label) {
  const json = JSON.stringify(value);
  for (const needle of SENSITIVE) assert.ok(!json.includes(needle), `${label} leaked "${needle}"`);
}

const statusMap = (avail) => Object.fromEntries(avail.value.map((entry) => [entry.status, entry.count]));

/* ──────────────────────────────────────────────────────────────
   Allowlist
   ────────────────────────────────────────────────────────────── */

test("the report source refuses non-allowlisted tables and columns", () => {
  const source = createReportSource({ from: () => ({ select: () => ({}) }) }, createAuthDirectory(null, { fail: true }));
  for (const table of ["instagram_connection_secrets", "tiktok_connection_secrets", "youtube_connection_secrets", "instagram_oauth_states", "youtube_oauth_states", "tiktok_oauth_states", "admin_audit_events", "admin_memberships", "contacts", "mara_messages", "profiles"]) {
    assert.throws(() => source.select(table, ["id"]), AdminReportPolicyError, table);
  }
  for (const [table, column] of [
    ["instagram_publish_queue", "caption"],
    ["instagram_publish_queue", "failure_message"],
    ["tiktok_publish_queue", "title"],
    ["tiktok_publish_queue", "upload_url"],
    ["youtube_publish_queue", "description"],
    ["youtube_publish_queue", "upload_session_url"],
    ["mara_media_generations", "prompt"],
    ["mara_media_generations", "storage_path"],
    ["mara_media_generations", "provider_polling_url"],
    ["mara_media_generations", "provider_diagnostic"],
    ["mara_tool_runs", "sanitized_arguments"],
    ["mara_tool_runs", "error_summary"],
    ["voom_coordinator_runs", "actions_taken"],
    ["voom_email_flow_step_runs", "content_snapshot"],
    ["voom_email_flow_step_runs", "last_error_message"],
    ["campaign_sends", "provider_message_id"],
    ["businesses", "brand_description"],
    ["instagram_connections", "username"],
    ["instagram_connections", "scopes"],
    ["businesses", "*"],
  ]) {
    assert.throws(() => source.select(table, [column]), AdminReportPolicyError, `${table}.${column}`);
  }
  assert.throws(() => source.select("businesses", []), AdminReportPolicyError);
});

test("the allowlist contains no content, secret, token or free-text message columns", () => {
  const forbidden = /secret|token(?!_expires)|caption|title|description|prompt|content|message|summary|arguments|url|path|username|handle|email|display_name|scopes|idempotency|needs|actions_taken|diagnostic|snapshot|reason|note/;
  for (const [table, columns] of Object.entries(ADMIN_REPORT_COLUMNS)) {
    assert.doesNotMatch(table, /secret|oauth/, table);
    for (const column of columns) {
      // The one free-text exception: an operator's own note on a billing change, never written by a customer.
      if (table === "voom_admin_billing_changes" && column === "reason") continue;
      assert.doesNotMatch(column, forbidden, `${table}.${column}`);
    }
  }
});

test("the data layer is read-only and server-only", () => {
  const dir = path.join(ROOT, "lib/admin/data");
  for (const name of readdirSync(dir)) {
    const src = readFileSync(path.join(dir, name), "utf8");
    assert.match(src, /^import "server-only";/, name);
    assert.doesNotMatch(src, /\.(insert|update|upsert|delete)\(/, `${name} must not write`);
    // Exactly two database functions may be called from the data layer, and both only read.
    const called = [...src.matchAll(/\.rpc\(\s*([^,)]*)/g)].map((match) => match[1]).sort();
    assert.deepEqual(called, name === "source.ts" ? ['"admin_worker_history"', '"media_credit_balance"'] : [], `${name}: database functions`);
    assert.doesNotMatch(src, /utils\/supabase\/server|NEXT_PUBLIC_|SUPABASE_SECRET_KEY/, name);
    assert.doesNotMatch(src, /_secrets|oauth_states/, name);
  }
});

/* ──────────────────────────────────────────────────────────────
   Overview
   ────────────────────────────────────────────────────────────── */

test("overview: exact platform figures from the real schema", async () => {
  const { source, log } = await setup();
  log.length = 0;
  const report = await getOverviewReport(source, WINDOW, NOW);
  assert.deepEqual(report.users, { state: "ok", value: 3 });
  assert.deepEqual(report.plans.value, { total: 3, free: 1, pro: 1, max: 1 });
  assert.deepEqual(
    report.connections.map((c) => [c.key, c.connected.value]),
    [
      ["instagram", 1],
      ["tiktok", 1],
      ["youtube", 0],
      ["tiktok_postonce", 0],
      ["linkedin", 0],
    ],
  );
  assert.deepEqual(report.media.value.totals, { pending: 2, completed: 1, failed: 1, cancelled: 0 });

  const ig = report.queues.find((q) => q.key === "instagram");
  assert.deepEqual(statusMap(ig.window), { scheduled: 1, waiting_for_media: 0, permission_required: 0, publishing: 1, published: 1, failed: 2, cancelled: 0 });
  assert.deepEqual(ig.backlog.value, { active: 2, overdue: 1, stuck: 1, oldestOverdueAt: at(-1 * HOUR) });

  assert.deepEqual(
    report.failures.value.map((f) => [f.source, f.code]),
    [
      ["Instagram", "unrecognized_code"],
      ["Instagram", "token_expired"],
      ["Email automation steps", "resend_429"],
      ["MARA media", "provider_timeout"],
    ],
    "newest first, codes only, raw provider text replaced",
  );
  assertNoSensitive(report, "overview");
  assert.ok(log.length > 0 && log.every((entry) => entry.table in ADMIN_REPORT_COLUMNS), "only allowlisted tables were queried");
});

test("overview: a deployment without the TikTok/YouTube migrations reports them as not deployed", async () => {
  const { db } = await createSupabaseLite({ stopBefore: "0047_youtube_provider.sql" });
  await db.query("insert into auth.users (id) values ($1)", [A]);
  const source = createReportSource(createReportDb(db), createAuthDirectory(db));
  const report = await getOverviewReport(source, WINDOW, NOW);
  const byKey = Object.fromEntries(report.connections.map((c) => [c.key, c.connected]));
  assert.deepEqual(byKey.instagram, { state: "ok", value: 0 });
  assert.deepEqual(byKey.tiktok, { state: "unavailable", reason: "not_deployed" });
  assert.deepEqual(byKey.youtube, { state: "unavailable", reason: "not_deployed" });
  assert.equal(report.queues.find((q) => q.key === "tiktok").backlog.reason, "not_deployed");
  assert.equal(report.failures.state, "ok");
  assert.equal(report.failures.partial, true, "missing sources are flagged, not hidden");
  await db.close();
});

test("an Auth or database error is unavailable, never zero", async () => {
  const { db } = await setup();
  const failing = createReportSource(createReportDb(db, { failTables: { businesses: { code: "57014", message: "statement timeout" } } }), createAuthDirectory(db, { fail: true }));
  const report = await getOverviewReport(failing, WINDOW, NOW);
  assert.deepEqual(report.users, { state: "unavailable", reason: "error" });
  assert.deepEqual(report.plans, { state: "unavailable", reason: "error" });
});

/* ──────────────────────────────────────────────────────────────
   Publishing
   ────────────────────────────────────────────────────────────── */

test("publishing: provider truth is preserved per provider", async () => {
  const { source } = await setup();
  const report = await getPublishingReport(source, WINDOW, NOW);
  const tiktok = report.social.find((q) => q.key === "tiktok");
  const counts = statusMap(tiktok.window);
  assert.equal(counts.published, 1, "only PUBLISH_COMPLETE rows count as published");
  assert.equal(counts.provider_processing, 1);
  assert.equal(counts.posting, 1);
  const processing = tiktok.window.value.find((entry) => entry.status === "provider_processing");
  assert.equal(processing.group, "in_flight");
  assert.match(processing.label, /not yet published/);
  assert.deepEqual(tiktok.backlog.value, { active: 2, overdue: 0, stuck: 1, oldestOverdueAt: null });
  assert.equal(tiktok.recent.value.find((row) => row.status === "provider_processing").providerStatus, "PROCESSING_UPLOAD");

  const flows = report.email.find((q) => q.key === "email_flows");
  const flowCounts = statusMap(flows.window);
  assert.equal(flowCounts.accepted, 1);
  assert.equal(flowCounts.delivered, 1);
  assert.equal(flows.window.value.find((entry) => entry.status === "accepted").group, "accepted", "accepted is not delivered");
  assert.deepEqual(flows.backlog.value, { active: 1, overdue: 0, stuck: 0, oldestOverdueAt: null });

  const campaigns = report.email.find((q) => q.key === "email_campaigns");
  assert.deepEqual(statusMap(campaigns.window), { queued: 0, sending: 0, accepted: 1, delivered: 0, failed: 0, skipped: 0 }, "the delivered SMS is not email");
  assert.equal(campaigns.backlog.value.overdue, null, "campaign sends have no schedule, so overdue is not claimed");

  assert.deepEqual(statusMap(report.emailFlows), { draft: 0, active: 1, paused: 0, archived: 0 });
  const youtube = report.social.find((q) => q.key === "youtube");
  assert.deepEqual(youtube.backlog.value, { active: 0, overdue: 0, stuck: 0, oldestOverdueAt: null });
  assertNoSensitive(report, "publishing");
});

test("publishing: windows exclude older activity and caps are reported, not hidden", async () => {
  const { source } = await setup();
  const ig = PUBLISHING_QUEUES.find((q) => q.key === "instagram");
  const month = await queueWindowCounts(source, ig, reportWindow("30d", NOW));
  assert.equal(statusMap(month).published, 2, "30 days includes the 20-day-old publish");
  const week = await queueWindowCounts(source, ig, WINDOW);
  assert.equal(statusMap(week).published, 1);
  const capped = await queueWindowCounts(source, ig, WINDOW, 2);
  assert.equal(capped.capped, true, "a truncated read is flagged as a lower bound");
  const bounded = await rowsWithin(source, "instagram_publish_queue", ["status"], (q) => q, 3);
  assert.equal(bounded.value.length, 3);
  assert.equal(bounded.capped, true);
});

/* ──────────────────────────────────────────────────────────────
   MARA
   ────────────────────────────────────────────────────────────── */

test("MARA: lifecycle metadata, stuck jobs, durations and credits — no content", async () => {
  const { source } = await setup();
  const report = await getMaraReport(source, WINDOW, NOW);
  assert.deepEqual(report.generations.value.totals, { pending: 2, completed: 1, failed: 1, cancelled: 0 });
  assert.deepEqual(report.generations.value.errorCodes, [{ key: "provider_timeout", count: 1 }]);
  assert.deepEqual(report.generations.value.byProvider, [
    { key: "openrouter", count: 3 },
    { key: "seedance", count: 1 },
  ]);
  assert.deepEqual(report.stale.value, { active: 2, stuck: 1 });
  const completed = report.recent.value.find((row) => row.status === "completed");
  assert.equal(completed.durationSeconds, 30);
  assert.equal(report.recent.value[0].status, "queued", "newest first");
  assert.deepEqual(statusMap({ value: report.toolRuns.value.statuses }), { started: 0, pending_confirmation: 0, succeeded: 2, failed: 1, rejected: 0 });
  assert.deepEqual(report.coordinator.value.byTrigger, [
    { key: "scheduled", count: 2 },
    { key: "manual", count: 1 },
  ]);
  assert.equal(report.coordinatorRecent.value.length, 3);
  assert.equal(report.credits.value.consumed, 45);
  assertNoSensitive(report, "mara");
});

/* ──────────────────────────────────────────────────────────────
   Plans & credits
   ────────────────────────────────────────────────────────────── */

test("plans & credits: entitlement counts and ledger totals per fixed period", async () => {
  const { source } = await setup();
  const report = await getPlansReport(source, WINDOW, NOW);
  assert.deepEqual(report.plans.value, { total: 3, free: 1, pro: 1, max: 1 });
  const [thisMonth, lastMonth, window] = report.periods;
  assert.equal(thisMonth.since, "2026-10-01T00:00:00.000Z");
  assert.deepEqual(
    { ...thisMonth.totals.value, bySource: undefined, byMediaType: undefined },
    { entries: 4, reservedOpen: 5, settled: 40, refunded: 5, granted: 100, consumed: 45, bySource: undefined, byMediaType: undefined },
  );
  assert.deepEqual(thisMonth.totals.value.byMediaType, [
    { key: "video", credits: 40 },
    { key: "image", credits: 5 },
  ]);
  assert.equal(lastMonth.until, thisMonth.since, "periods do not overlap");
  assert.equal(lastMonth.totals.value.consumed, 5);
  assert.equal(window.totals.value.entries, 4);
  assertNoSensitive(report, "plans");
});

/* ──────────────────────────────────────────────────────────────
   System health
   ────────────────────────────────────────────────────────────── */

test("system health: evidence and stale signals, never a health claim", async () => {
  const { source } = await setup();
  const report = await getHealthReport(source, WINDOW, NOW);
  const indicator = Object.fromEntries(report.workers.map((worker) => [worker.key, worker.indicator]));
  assert.equal(indicator.instagram_publisher, "stale", "overdue + stuck work");
  assert.equal(indicator.tiktok_publisher, "stale", "stuck posting");
  assert.equal(indicator.youtube_publisher, "no_due_work");
  assert.equal(indicator.email_flows, "activity_observed");
  assert.equal(indicator.coordinator, "activity_observed");
  assert.equal(indicator.media_jobs, "stale");
  for (const worker of report.workers) assert.notEqual(worker.indicator, "healthy");
  assert.equal(report.workers.find((w) => w.key === "coordinator").lastActivityAt.value, at(-1 * HOUR));

  const conn = Object.fromEntries(report.connections.map((c) => [c.key, c.summary.value]));
  assert.equal(conn.instagram.byStatus.connected, 1);
  assert.equal(conn.instagram.byStatus.expired, 1);
  assert.equal(conn.instagram.expiringSoon, 1);
  assert.equal(conn.tiktok.syncStale, 1, "never synced counts as stale");
  assert.equal(conn.youtube.byStatus.revoked, 1);
  assert.equal(report.connections.find((c) => c.key === "youtube").hasExpirySignal, false);
  assert.equal(report.failures.value.length, 4);
  assertNoSensitive(report, "health");
});

test("health indicator: missing or failed evidence is unknown", () => {
  const backlog = (active, overdue, stuck) => ({ state: "ok", value: { active, overdue, stuck, oldestOverdueAt: null } });
  assert.equal(indicatorFor({ state: "unavailable", reason: "error" }, backlog(0, 0, 0), NOW), "unknown");
  assert.equal(indicatorFor({ state: "ok", value: null }, { state: "unavailable", reason: "not_deployed" }, NOW), "unknown");
  assert.equal(indicatorFor({ state: "ok", value: null }, backlog(3, 0, 0), NOW), "unknown", "work waiting, no activity seen: unknown, not healthy");
  assert.equal(indicatorFor({ state: "ok", value: at(-2 * DAY) }, null, NOW), "unknown");
  assert.equal(indicatorFor({ state: "ok", value: at(-1 * HOUR) }, backlog(1, 1, 0), NOW), "stale");
});

/* ──────────────────────────────────────────────────────────────
   Business directory
   ────────────────────────────────────────────────────────────── */

test("directory: paginated, newest first, operational fields and connection metadata only", async () => {
  const { source } = await setup();
  const first = await getBusinessDirectory(source, { page: 1, search: null, nowMs: NOW, pageSize: 2 });
  assert.deepEqual(first.total, { state: "ok", value: 3 });
  assert.equal(first.pageCount, 2);
  assert.deepEqual(first.rows.value.map((row) => row.name), ["Corner Cafe", "Bistro 100% Natural_"]);
  const second = await getBusinessDirectory(source, { page: 2, search: null, nowMs: NOW, pageSize: 2 });
  assert.deepEqual(second.rows.value.map((row) => row.name), ["Ada Analytics"]);
  const ada = second.rows.value[0];
  assert.deepEqual(
    { plan: ada.plan, onboarding: ada.onboardingCompleted, level: ada.automationLevel, account: ada.accountCreatedAt, business: ada.businessCreatedAt },
    { plan: "pro", onboarding: true, level: "manual", account: "2026-01-05T09:00:00.000Z", business: "2026-01-06T00:00:00.000Z" },
  );
  assert.deepEqual(ada.connections, {
    instagram: { state: "connected", expiringSoon: true },
    tiktok: { state: "none", expiringSoon: false },
    youtube: { state: "revoked", expiringSoon: false },
  });
  const beyond = await getBusinessDirectory(source, { page: 99, search: null, nowMs: NOW, pageSize: 2 });
  assert.equal(beyond.page, 2, "page is clamped to the last page");
  assertNoSensitive([first, second], "directory");
  assert.deepEqual(Object.keys(ada).sort(), ["accountCreatedAt", "automationLevel", "businessCreatedAt", "businessId", "connections", "name", "onboardingCompleted", "plan"]);
});

test("directory search is case-insensitive and treats LIKE metacharacters literally", async () => {
  const { source } = await setup();
  const names = async (search) => (await getBusinessDirectory(source, { page: 1, search, nowMs: NOW })).rows.value.map((row) => row.name);
  assert.deepEqual(await names("corner"), ["Corner Cafe"]);
  assert.deepEqual(await names("%"), ["Bistro 100% Natural_"], "% is literal, not match-all");
  assert.deepEqual(await names("_"), ["Bistro 100% Natural_"], "_ is literal, not any-character");
  assert.deepEqual(await names("nothing-like-this"), []);
  assert.equal(likePattern("a\\b%c_d*e"), "%a\\\\b\\%c\\_d e%");
  assert.equal(parseSearch("  \u0000 Ada \n "), "Ada");
  assert.equal(parseSearch("x".repeat(200)).length, 64);
  assert.equal(parseSearch(["array"]), null);
  assert.equal(parsePage("3"), 3);
  for (const bad of ["0", "-1", "abc", "1e3", undefined, ["2"]]) assert.equal(parsePage(bad), 1);
  assert.equal(parsePage("9999999"), 1);
});

/* ──────────────────────────────────────────────────────────────
   Inputs & sanitizers
   ────────────────────────────────────────────────────────────── */

test("only fixed reporting windows are accepted and codes are sanitized", () => {
  assert.equal(parseWindow("24h"), "24h");
  assert.equal(parseWindow("30d"), "30d");
  for (const bad of ["365d", "1h", "", undefined, ["7d"], "7d; drop table"]) assert.equal(parseWindow(bad), "7d");
  assert.equal(safeCode("token_expired"), "token_expired");
  assert.equal(safeCode("PROCESSING_UPLOAD"), "PROCESSING_UPLOAD");
  assert.equal(safeCode("Invalid OAuth access token - Cannot parse access token"), "unrecognized_code");
  assert.equal(safeCode("<script>"), "unrecognized_code");
  assert.equal(safeCode(null), null);
});
