/**
 * Admin Phase 1 — Step 2: the admin console interface.
 *
 * WHAT THIS FILE PINS
 *   - the REAL shell, navigation, section views and MFA panel render the six
 *     Phase 1 sections with accessible structure (skip link, landmarks, one
 *     h1 per page, labelled navigation, labelled code input);
 *   - every metric slot is an honest "Not connected" state: no counts, rates,
 *     revenue, MARA statistics or publishing metrics are rendered;
 *   - the console offers no mutation controls (no forms, buttons, exports,
 *     retries, impersonation) — only the MFA step has inputs;
 *   - the stylesheet is scoped to `.voom-admin`, light-first and honours
 *     reduced motion;
 *   - measured in a REAL headless Chromium with the REAL compiled app CSS:
 *     no horizontal overflow from 320px to 1440px, a narrow vertical sidebar
 *     on desktop, a top bar on mobile, and a light canvas even when the
 *     customer workspace theme is dark.
 *
 * When no Chromium can be obtained the rendered tests skip with the reason.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { NOW, SENSITIVE, createSeededPlatform } from "./helpers/admin-fixtures.mjs";
import {
  RenderedSurfaceUnavailable,
  documentFrom,
  importApp,
  measureRenderedPages,
  react,
  renderToStaticMarkup,
} from "./helpers/rendered-surface.mjs";

const { createElement: h } = react;
const { AdminShell } = await importApp("components/admin/AdminShell.tsx");
const views = await importApp("components/admin/views.tsx");
const { ADMIN_SECTIONS } = await importApp("components/admin/sections.ts");
const { AdminFrame } = await importApp("components/admin/AdminFrame.tsx");
const { MfaPanel } = await importApp("components/admin/MfaPanel.tsx");
const { ADMIN_CSS } = await importApp("components/admin/admin-styles.ts");
const { createReportSource } = await importApp("lib/admin/data/source.ts");
const { reportWindow } = await importApp("lib/admin/data/common.ts");
const { getOverviewReport } = await importApp("lib/admin/data/overview.ts");
const { getMaraReport } = await importApp("lib/admin/data/mara.ts");
const { getPublishingReport } = await importApp("lib/admin/data/publishing.ts");
const { getPlansReport } = await importApp("lib/admin/data/plans.ts");
const { getHealthReport } = await importApp("lib/admin/data/health.ts");
const { getBusinessDirectory } = await importApp("lib/admin/data/directory.ts");

const VIEWER = { role: "viewer", mfaVerifiedAt: "2026-10-10T11:55:00.000Z" };
const WINDOW = reportWindow("7d", NOW);

async function reportsFrom(source) {
  const [overview, mara, publishing, plans, health, directory] = await Promise.all([
    getOverviewReport(source, WINDOW, NOW),
    getMaraReport(source, WINDOW, NOW),
    getPublishingReport(source, WINDOW, NOW),
    getPlansReport(source, WINDOW, NOW),
    getHealthReport(source, WINDOW, NOW),
    getBusinessDirectory(source, { page: 1, search: null, nowMs: NOW }),
  ]);
  return { overview, mara, publishing, plans, health, directory };
}

const platform = await createSeededPlatform();
const REAL = await reportsFrom(createReportSource(platform.createReportDb(platform.db), platform.createAuthDirectory(platform.db)));
// Every table fails and Auth is down: the console must render honest states, not numbers.
const failEverything = new Proxy({}, { get: () => ({ code: "57014", message: "timeout" }) });
const DOWN = await reportsFrom(createReportSource(platform.createReportDb(platform.db, { failTables: failEverything }), platform.createAuthDirectory(platform.db, { fail: true })));

const viewFor = (key, reports) =>
  ({
    overview: () => h(views.OverviewView, { viewer: VIEWER, report: reports.overview, nowMs: NOW }),
    users: () => h(views.UsersView, { directory: reports.directory }),
    mara: () => h(views.MaraView, { report: reports.mara, nowMs: NOW }),
    publishing: () => h(views.PublishingView, { report: reports.publishing, nowMs: NOW }),
    plans: () => h(views.PlansView, { report: reports.plans }),
    health: () => h(views.HealthView, { report: reports.health, nowMs: NOW }),
  })[key]();

const renderSection = (key, reports = REAL) => renderToStaticMarkup(h(AdminShell, { viewer: VIEWER }, viewFor(key, reports)));
const renderView = (key, reports = REAL) => renderToStaticMarkup(viewFor(key, reports));
const text = (html) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

/* ──────────────────────────────────────────────────────────────
   Structure & accessibility
   ────────────────────────────────────────────────────────────── */

test("the shell has a skip link, labelled navigation to all six sections and a main landmark", () => {
  const html = renderSection("overview");
  assert.match(html, /<a class="adm-skip" href="#adm-main">Skip to content<\/a>/);
  assert.match(html, /<main class="adm-main" id="adm-main" tabindex="-1">/);
  assert.match(html, /<nav class="adm-nav" aria-label="Admin sections">/);
  const links = [...html.matchAll(/<li><a href="([^"]+)"[^>]*>.*?<span>([^<]+)<\/span><\/a><\/li>/g)].map((m) => [m[1], m[2].replace(/&amp;/g, "&")]);
  assert.deepEqual(links, [
    ["/admin", "Overview"],
    ["/admin/users", "Users & Businesses"],
    ["/admin/mara", "MARA Monitor"],
    ["/admin/publishing", "Publishing Monitor"],
    ["/admin/plans", "Plans & Credits"],
    ["/admin/health", "System Health"],
  ]);
  assert.deepEqual(ADMIN_SECTIONS.map((section) => section.action), [
    "admin.overview.view",
    "admin.users.view",
    "admin.mara.view",
    "admin.publishing.view",
    "admin.plans.view",
    "admin.health.view",
  ]);
  assert.match(text(html), /Viewer · read-only/);
  assert.match(text(html), /MFA verified 10 Oct, 11:55 UTC/);
  assert.match(html, /href="\/app"/, "a way back to the customer workspace");
});

test("each section renders exactly one h1 matching its navigation label", () => {
  for (const section of ADMIN_SECTIONS) {
    const html = renderView(section.key);
    const headings = [...html.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    assert.deepEqual(headings, [section.label], section.key);
    assert.match(html, /Read-only/);
  }
});

test("data tables have captions and column headers", () => {
  for (const key of ["users", "mara", "publishing", "plans", "health"]) {
    const html = renderView(key);
    assert.match(html, /<table class="adm-table adm-table--data"><caption class="adm-sr-only">[^<]+<\/caption>/, key);
    assert.match(html, /<th scope="col">/, key);
  }
});

/* ──────────────────────────────────────────────────────────────
   Truthfulness: real figures, or honest states — never invented
   ────────────────────────────────────────────────────────────── */

const metricValue = (html, label) => html.match(new RegExp(`aria-label="${label}"><div class="adm-metric-label">${label}</div><div class="adm-metric-value adm-metric-value--live">([^<]*)<`))?.[1];

test("overview renders the real figures its report contains", () => {
  const html = renderView("overview");
  assert.equal(metricValue(html, "Registered users"), "3");
  assert.equal(metricValue(html, "Businesses"), "3");
  assert.equal(metricValue(html, "Pro plan"), "1");
  assert.equal(metricValue(html, "Completed"), "1");
  assert.match(text(html), /Instagram unrecognized_code/, "a raw provider message is shown only as unrecognized_code");
  assert.match(text(html), /Accepted and processing items are not counted as confirmed/);
});

test("when every source is down, no section renders a single figure", () => {
  for (const section of ADMIN_SECTIONS) {
    const html = renderView(section.key, DOWN);
    assert.doesNotMatch(html, /adm-metric-value--live/, `${section.key}: no live metric values`);
    assert.doesNotMatch(html, /<td class="adm-num">[^<]*\d/, `${section.key}: no numeric table cells`);
    assert.match(text(html), /unavailable/i, `${section.key} says the data is unavailable`);
  }
});

test("no rendered page leaks customer content, contact details, handles, tokens or keys", () => {
  for (const section of ADMIN_SECTIONS) {
    const html = renderSection(section.key);
    for (const needle of SENSITIVE) assert.ok(!html.includes(needle), `${section.key} leaked ${needle}`);
  }
});

test("each section states its data-truth rules in words", () => {
  assert.match(text(renderView("users")), /no email addresses or customer content/);
  assert.match(text(renderView("users")), /does not label anyone an “active user”/);
  assert.match(text(renderView("users")), /Search terms are not stored/);
  assert.match(text(renderView("mara")), /Prompts, media and provider job ids are excluded/);
  assert.match(text(renderView("publishing")), /it is not proof of delivery/);
  assert.match(text(renderView("publishing")), /TikTok processing \(not yet published\)/);
  assert.match(text(renderView("plans")), /no revenue, MRR or payment status is reported/);
  assert.match(text(renderView("health")), /no worker is reported as healthy/);
  assert.doesNotMatch(text(renderView("health")), /\bHealthy\b/);
});

test("the only form is the GET business search; nothing can mutate state", () => {
  for (const section of ADMIN_SECTIONS) {
    const html = renderSection(section.key);
    const forms = html.match(/<form\b[^>]*>/g) ?? [];
    if (section.key === "users") {
      assert.equal(forms.length, 1);
      assert.match(forms[0], /method="get"/);
      assert.match(forms[0], /action="\/admin\/users"/);
      assert.equal((html.match(/<input\b/g) ?? []).length, 1);
      const input = html.match(/<input\b[^>]*>/)[0];
      for (const attribute of ['id="adm-business-search"', 'name="q"', 'type="search"', 'maxLength="64"']) assert.ok(input.includes(attribute), attribute);
      assert.equal((html.match(/<button\b/g) ?? []).length, 1);
    } else {
      assert.deepEqual(forms, [], `${section.key} has no forms`);
      assert.doesNotMatch(html, /<(button|input|select|textarea)\b/, `${section.key} has no controls`);
    }
    assert.doesNotMatch(html, /method="post"/i);
    assert.doesNotMatch(text(html), /\b(Export|Retry|Impersonate|Delete|Disconnect|Refund now|Grant credits|Change plan|Edit)\b/, section.key);
  }
});

test("the directory paginates with plain links and keeps the search term", () => {
  const html = renderToStaticMarkup(
    h(views.UsersView, { directory: { ...REAL.directory, search: "cafe", page: 2, pageCount: 3, total: { state: "ok", value: 60 } } }),
  );
  assert.match(html, /href="\/admin\/users\?q=cafe"[^>]*>Previous/);
  assert.match(html, /href="\/admin\/users\?q=cafe&amp;page=3"[^>]*>Next/);
  assert.match(text(html), /Page 2 of 3 · 60 businesses/);
});

/* ──────────────────────────────────────────────────────────────
   MFA panel
   ────────────────────────────────────────────────────────────── */

const noop = async () => ({ ok: false, error: "unavailable" });
const panel = (status, factorId = "33333333-3333-4333-8333-333333333333") =>
  renderToStaticMarkup(h(AdminFrame, null, h(MfaPanel, { status, factorId, startEnrollment: noop, verifyCode: noop })));

test("MFA panel: enrollment starts with one clear action and no premature code field", () => {
  const html = panel("enroll", null);
  assert.match(html, /<h1>Protect admin access<\/h1>/);
  assert.match(html, /<button class="adm-button" type="button">Set up authenticator app<\/button>/);
  assert.doesNotMatch(html, /<input/);
});

test("MFA panel: an invitation code is required before any authenticator can be set up", () => {
  const html = panel("invite_required", null);
  assert.match(html, /<h1>Enter your invitation<\/h1>/);
  const id = html.match(/<label for="([^"]+)">Invitation code<\/label>/)?.[1];
  assert.ok(id, "the invitation input has a label");
  const input = html.match(/<input\b[^>]*>/)[0];
  for (const attribute of [`id="${id}"`, 'autoComplete="off"', 'spellCheck="false"']) assert.ok(input.includes(attribute), attribute);
  assert.doesNotMatch(html, /Set up authenticator app|one-time-code/, "no enrollment before the invitation is claimed");
});

test("MFA panel: verification uses a labelled one-time-code input", () => {
  for (const status of ["verify", "reverify"]) {
    const html = panel(status);
    const id = html.match(/<label for="([^"]+)">6-digit code<\/label>/)?.[1];
    assert.ok(id, `${status}: the code input has a label`);
    assert.match(html, new RegExp(`<input id="${id}"[^>]*inputMode="numeric"[^>]*autoComplete="one-time-code"`));
    assert.match(html, /<button class="adm-button" type="submit">Verify<\/button>/);
  }
  assert.match(text(panel("reverify")), /fresh code every 12 hours/);
});

test("MFA panel: blocked states explain the owner action and offer no form", () => {
  for (const [status, phrase] of [
    ["unverifiable", /custom access-token hook/],
    ["unsupported", /re-grant admin access/],
    ["window_closed", /within 72 hours/],
    ["untrusted", /not the one linked to your admin access/],
    ["invite_missing", /Ask the project owner to issue a new one/],
    ["invite_locked", /locked after too many wrong codes/],
    ["recovery_required", /revoke and re-grant your access/],
  ]) {
    const html = panel(status);
    assert.match(text(html), phrase, status);
    assert.match(html, /class="adm-alert adm-alert--note"/);
    assert.doesNotMatch(html, /<(form|input|button)\b/, `${status} offers no action`);
  }
});

/* ──────────────────────────────────────────────────────────────
   Stylesheet
   ────────────────────────────────────────────────────────────── */

test("the admin stylesheet is scoped, light-first and honours reduced motion", () => {
  const rules = ADMIN_CSS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]+\{/g, "").split("}").map((rule) => rule.split("{")[0].trim()).filter(Boolean);
  for (const selector of rules.flatMap((rule) => rule.split(",")).map((s) => s.trim()).filter(Boolean)) {
    assert.match(selector, /^\.voom-admin\b/, `unscoped selector: ${selector}`);
  }
  assert.match(ADMIN_CSS, /color-scheme: light;/);
  assert.match(ADMIN_CSS, /@media \(prefers-reduced-motion: reduce\)[\s\S]*transition: none !important/);
});

/* ──────────────────────────────────────────────────────────────
   Rendered layout (real Chromium, real compiled CSS)
   ────────────────────────────────────────────────────────────── */

const measured = async (scenarios) => {
  try {
    return await measureRenderedPages(scenarios);
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return null;
    throw error;
  }
};

const LAYOUT_PROBE = `(() => {
  const root = document.querySelector(".voom-admin");
  const sidebar = document.querySelector(".adm-sidebar").getBoundingClientRect();
  const items = [...document.querySelectorAll(".adm-nav li")].map((li) => li.getBoundingClientRect());
  return {
    adminBackground: getComputedStyle(root).backgroundColor,
    adminColor: getComputedStyle(root).color,
    sidebarWidth: Math.round(sidebar.width),
    viewportWidth: document.documentElement.clientWidth,
    navVertical: items.every((rect, i) => i === 0 || rect.top > items[i - 1].top),
    navHorizontal: items.every((rect) => Math.abs(rect.top - items[0].top) < 2),
    h1: document.querySelector("h1")?.textContent ?? null,
    // Anything past the right edge that is NOT inside an intentionally
    // scrollable container (the mobile nav row, a table wrapper).
    pageOverflow: [...document.querySelectorAll("body *")]
      .filter((el) => !el.closest(".adm-nav ul, .adm-table-wrap") || el.matches(".adm-nav ul, .adm-table-wrap"))
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 1; })
      .map((el) => el.tagName.toLowerCase() + "." + (el.getAttribute("class") || "") + " " + Math.round(el.getBoundingClientRect().right)),
  };
})()`;

test("every section fits the viewport from 320px to 1440px with no horizontal page scroll", async (t) => {
  const widths = [320, 375, 768, 1024, 1440];
  const scenarios = [];
  for (const section of ADMIN_SECTIONS) {
    const html = await documentFrom(renderSection(section.key));
    for (const width of widths) scenarios.push({ name: `${section.key}@${width}`, html, width, height: 900, evaluate: LAYOUT_PROBE });
  }
  const results = await measured(scenarios);
  if (!results) return t.skip("no Chromium available for a rendered layout measurement");

  for (const result of results) {
    assert.equal(result.evaluateError, null, `${result.name}: ${result.evaluateError}`);
    assert.ok(result.bodyScrollWidth <= result.innerWidth, `${result.name}: body ${result.bodyScrollWidth} > ${result.innerWidth}`);
    assert.ok(result.documentScrollWidth <= result.innerWidth, `${result.name}: document scrolls horizontally`);
    assert.deepEqual(result.evaluate.pageOverflow, [], `${result.name}: elements render past the viewport`);
  }
});

test("desktop shows a narrow vertical sidebar; mobile collapses it to a top bar", async (t) => {
  const html = await documentFrom(renderSection("overview"));
  const results = await measured([
    { name: "desktop", html, width: 1440, height: 900, evaluate: LAYOUT_PROBE },
    { name: "mobile", html, width: 375, height: 812, evaluate: LAYOUT_PROBE },
  ]);
  if (!results) return t.skip("no Chromium available for a rendered layout measurement");
  const [desktop, mobile] = results;
  assert.equal(desktop.evaluate.sidebarWidth, 232, "narrow sidebar on desktop");
  assert.equal(desktop.evaluate.navVertical, true);
  assert.equal(mobile.evaluate.sidebarWidth, mobile.evaluate.viewportWidth, "full-width top bar on mobile");
  assert.equal(mobile.evaluate.navHorizontal, true, "mobile nav is a single scrollable row");
  assert.equal(desktop.evaluate.h1, "Overview");
});

test("the console stays light even when the customer workspace theme is dark", async (t) => {
  const html = (await documentFrom(renderSection("plans"))).replace('<html lang="en">', '<html lang="en" data-theme="dark">');
  const results = await measured([{ name: "dark workspace theme", html, width: 1280, height: 900, evaluate: LAYOUT_PROBE }]);
  if (!results) return t.skip("no Chromium available for a rendered layout measurement");
  const [result] = results;
  assert.equal(result.themeAttribute, "dark", "the customer theme really was dark");
  assert.notEqual(result.background, "rgb(248, 247, 250)", "the customer body background is the dark theme's");
  assert.equal(result.evaluate.adminBackground, "rgb(248, 247, 250)");
  assert.equal(result.evaluate.adminColor, "rgb(23, 21, 28)");
});

test("the MFA step fits a 320px phone", async (t) => {
  const pageHtml = renderToStaticMarkup(
    h(AdminFrame, null, h("main", { className: "adm-auth" }, h("div", { className: "adm-auth-card" }, h("div", { className: "adm-card" }, h(MfaPanel, { status: "verify", factorId: "33333333-3333-4333-8333-333333333333", startEnrollment: noop, verifyCode: noop }))))),
  );
  const results = await measured([{ name: "mfa@320", html: await documentFrom(pageHtml), width: 320, height: 700 }]);
  if (!results) return t.skip("no Chromium available for a rendered layout measurement");
  const [result] = results;
  assert.ok(result.bodyScrollWidth <= result.innerWidth, `body ${result.bodyScrollWidth} > ${result.innerWidth}`);
  assert.equal(result.overflowingCount, 0, JSON.stringify(result.overflowing));
});
