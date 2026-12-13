// Production QA 2026-12-13 fixes (F1–F6): wording, dialog accessibility,
// greeting name, channel count, YouTube notice and billing/Instagram copy.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { importApp, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const { createElement: h } = react;
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

async function renderInShell(node) {
  const { Providers } = await importApp('app/app/Providers.tsx');
  const { businessRecord } = await importApp('tests/helpers/shell-surface.tsx');
  return renderToStaticMarkup(h(Providers, { initialDisplayName: 'Priya', initialEmail: 'priya@example.com', initialBusiness: businessRecord() }, node));
}

// ── F1 · MARA attention summary ─────────────────────────────────────────────
async function renderMara(overrides = {}) {
  const { MaraOverview } = await importApp('components/voom/mara/MaraOverview.tsx');
  const days = Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${String(13 + i).padStart(2, '0')}`, gap: i === 0, items: [] }));
  return renderInShell(h(MaraOverview, {
    mode: 'manual', planId: 'free', timeZone: 'Asia/Dubai', modeConfirmed: true, modeStatus: 'Manual', effectiveMode: 'manual',
    pending: [], mediaActiveCount: 0, credits: { remaining: 0, total: 0 }, gapDates: ['2026-12-13', '2026-12-15', '2026-12-18'],
    disconnected: [], insights: [], days, knows: [], allowAutomaticPaidMedia: false, monthlyMediaBudgetUsd: 0, activity: [], ...overrides,
  }));
}

test('F1: the decision summary says "to review", never "waiting", and Waiting on you stays approvals-only', async () => {
  const html = await renderMara();
  assert.match(html, />1 to review</);
  assert.doesNotMatch(html, /\d+ waiting</);
  assert.match(html, />0<\/[^>]+>[\s\S]{0,400}Waiting on you/, 'the stat card still counts approvals only');
  const withApproval = await renderMara({ pending: [{ id: 'a1', summary: 'Approve the Monday post', reason: null }] });
  assert.match(withApproval, />2 to review</, 'one approval plus the open-dates card');
  const empty = await renderMara({ gapDates: [] });
  assert.match(empty, />0 to review</);
  assert.match(empty, /Nothing needs you right now/);
});

// ── F3 · Saved-name greeting and phone wrapping ─────────────────────────────
test('F3: Home greets with the saved name, else a clean email prefix, else "there"', async () => {
  const { greetingName } = await import('../lib/voom/greeting-name.ts');
  assert.equal(greetingName('Tester', 'alexmorgan+qa@example.com'), 'Tester');
  assert.equal(greetingName('  Priya Shah  ', 'x@y.com'), 'Priya', 'first word of the saved name');
  assert.equal(greetingName('', 'alexmorgan+qa@example.com'), 'Alexmorgan', 'the +alias never reaches the greeting');
  assert.equal(greetingName(null, 'jane.doe@example.com'), 'Jane');
  assert.equal(greetingName(null, '_x@example.com'), 'X', 'leading separators are skipped');
  assert.equal(greetingName('   ', null), 'there');
  assert.equal(greetingName(null, null), 'there');
  const page = source('app/app/(shell)/today/page.tsx');
  assert.match(page, /greetingName\(profile\?\.display_name, data\.user\.email\)/);
  assert.match(page, /getProfileRecord\(\)\.catch\(\(\) => null\)/, 'a profile read failure never breaks Home');
  assert.doesNotMatch(page, /readDisplayName/);
});

test('F3: the greeting heading wraps long names on phones', () => {
  const dashboard = source('components/voom/today/TodayDashboard.tsx');
  assert.match(dashboard, /<h1 className="break-words [^"]*\[overflow-wrap:anywhere\]">\s*\{greeting\}, \{firstName\}/);
});

// ── F4 · Connected-channel count matches the Channels screen ───────────────
test('F4: the sidebar counts the same four channels as the Channels screen', async () => {
  const sidebar = source('components/voom/shell/Sidebar.tsx');
  const routes = [...sidebar.matchAll(/readStatus\("\/api\/integrations\/([a-z]+)\/status"/g)].map((m) => m[1]);
  const readiness = source('lib/social/readiness.ts');
  const order = JSON.parse(readiness.match(/SOCIAL_CHANNEL_READINESS_ORDER[^=]*=\s*(\[[^\]]+\])/)[1].replace(/'/g, '"'));
  assert.deepEqual(routes, order, 'one status read per Channels-screen channel, in the same order');
  assert.match(sidebar, /total: results\.length/);
  assert.match(sidebar, /readStatus\("\/api\/integrations\/tiktok\/status", "video\.publish"\)/, 'TikTok publish-scope rule unchanged');
  assert.match(sidebar, /readStatus\("\/api\/integrations\/youtube\/status", "https:\/\/www\.googleapis\.com\/auth\/youtube\.upload"\)/, 'YouTube upload-scope rule unchanged');
  assert.doesNotMatch(sidebar, /from "@\/lib\/social\/readiness"/, 'the client sidebar never imports the server readiness module');
  const linkedin = source('app/api/integrations/linkedin/status/route.ts');
  assert.match(linkedin, /json\(\{connection:await getLinkedInConnection\(/, 'LinkedIn status returns { connection }');
  assert.match(source('lib/linkedin/data.ts'), /connected: data\.status === "connected" && valid && data\.scopes\.includes\("w_member_social"\)/);
});

// ── F6 · Billing date format and Instagram wording ──────────────────────────
test('F6: the billing period uses the app-wide day-first format on UTC month boundaries', () => {
  const settings = source('app/app/(shell)/settings/page.tsx');
  assert.doesNotMatch(settings, /toLocaleDateString\(\)/, 'no server-locale dates');
  assert.doesNotMatch(settings, /toLocaleDateString\("en-US"/);
  const fmt = (iso, opts) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
  assert.equal(fmt('2026-12-01T00:00:00.000Z', { day: 'numeric', month: 'short', year: 'numeric' }), '1 Dec 2026');
  assert.equal(fmt('2027-01-01T00:00:00.000Z', { day: 'numeric', month: 'long' }), '1 January');
  assert.match(settings, /period from \{new Date\(creditSummary\.periodStart\)\.toLocaleDateString\("en-GB", \{ timeZone: "UTC", day: "numeric", month: "short", year: "numeric" \}\)\}/);
});

test('F6: Instagram page wording only — the connect flow is untouched', () => {
  const page = source('app/app/(shell)/instagram/page.tsx');
  assert.doesNotMatch(page, /What she never does|future publishing/);
  assert.match(page, />What MARA never does</);
  assert.match(page, /to publish posts, Reels and Stories and read their insights\./);
});
