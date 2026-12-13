/**
 * Track A integration on the F1–F6 Production baseline (2026-12-13).
 *
 *   1. Existing users keep what they use: Campaigns for owners with campaign
 *      records; Contacts for owners with contacts, audiences or campaigns.
 *      Never-used features stay hidden. Usage reads are owner-scoped, select
 *      only `id`, stop at one row, return booleans, and keep features visible
 *      on a failed read (discovery only, never authorization).
 *   2. F4 stays fixed: the sidebar's channel total follows the Channels
 *      screen's YouTube rule, so both always agree.
 *   3. F5's YouTube notice and the single One-off Plan section are preserved.
 *   4. Brand chips wrap inside the page on phones; the shared Badge keeps its
 *      one-line behaviour everywhere else.
 */
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { importApp, react, renderToStaticMarkup, documentFrom, measureRenderedPages } from './helpers/rendered-surface.mjs';

const { createElement: h } = react;
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/voom/server-data') return { url: 'data:text/javascript,' + encodeURIComponent('export async function getCurrentUser(){return globalThis.__TA_USER__ ?? null}'), shortCircuit: true };
    if (specifier === '@/utils/supabase/server') return { url: 'data:text/javascript,' + encodeURIComponent('export async function createClient(){return globalThis.__TA_DB__}'), shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const visibility = await importApp('lib/voom/feature-visibility.ts');
const { readDiscoveryUsage } = await importApp('lib/voom/discovery-usage.ts');
const { navFor, NAV } = await importApp('components/voom/shell/nav.ts');
const { sidebarChannelCount } = await importApp('components/voom/shell/channel-count.ts');
const sections = await importApp('lib/brand/sections.ts');
const { BrandHub } = await importApp('components/voom/brand/BrandHub.tsx');
const { Badge } = await importApp('components/voom/redesign/ui.tsx');

const OWNER = 'aaaaaaaa-0000-4000-8000-0000000000aa';

/** A fake RLS client: rows per table, optional failing tables, and a record of every read. */
function usageDb(rows, failing = []) {
  const calls = [];
  return {
    calls,
    from(table) {
      const call = { table, cols: null, filters: [], limit: null };
      calls.push(call);
      const q = {
        select(cols) { call.cols = cols; return q; },
        eq(k, v) { call.filters.push([k, v]); return q; },
        limit(n) { call.limit = n; return q; },
        then(resolve, reject) {
          if (failing.includes(table)) return Promise.resolve({ data: null, error: { message: 'boom' } }).then(resolve, reject);
          return Promise.resolve({ data: (rows[table] ?? 0) ? [{ id: 'x' }] : [], error: null }).then(resolve, reject);
        },
      };
      return q;
    },
  };
}

/* ── 1. Campaigns / Contacts for existing users ──────────────────────────── */

test('usage reads are owner-scoped, id-only, one row each, and return booleans only', async () => {
  const db = usageDb({ voom_campaigns: 1 });
  const usage = await readDiscoveryUsage(db, OWNER);
  assert.deepEqual(usage, { campaigns: true, contacts: true }, 'campaign history keeps Contacts too');
  assert.deepEqual(db.calls.map((c) => c.table).sort(), ['audiences', 'contacts', 'voom_campaigns']);
  for (const call of db.calls) {
    assert.equal(call.cols, 'id');
    assert.equal(call.limit, 1);
    assert.deepEqual(call.filters, [[call.table === 'voom_campaigns' ? 'owner_user_id' : 'owner_id', OWNER]]);
  }
});

test('Campaigns appear only with campaign records; Contacts with contacts, audiences or campaigns', async () => {
  const cases = [
    [{}, { campaigns: false, contacts: false }],
    [{ contacts: 1 }, { campaigns: false, contacts: true }],
    [{ audiences: 1 }, { campaigns: false, contacts: true }],
    [{ voom_campaigns: 1 }, { campaigns: true, contacts: true }],
  ];
  for (const [rows, expected] of cases) {
    const usage = await readDiscoveryUsage(usageDb(rows), OWNER);
    assert.deepEqual(usage, expected, JSON.stringify(rows));
    const ids = navFor(usage, false)[0].items.map((item) => item.id);
    assert.equal(ids.includes('campaigns'), expected.campaigns);
    assert.equal(ids.includes('contacts'), expected.contacts);
  }
  assert.deepEqual(NAV[0].items.map((i) => i.id), ['home', 'plan', 'studio', 'library', 'results', 'brand'], 'never-used: hidden');
  assert.deepEqual(navFor(visibility.NO_DISCOVERY_USAGE, true)[0].items.slice(-2).map((i) => i.id), ['campaigns', 'contacts'], 'build switch shows all');
});

test('a failed usage read keeps the feature visible (an existing user never loses the way to their data)', async () => {
  assert.deepEqual(await readDiscoveryUsage(usageDb({}, ['voom_campaigns']), OWNER), { campaigns: true, contacts: true });
  assert.deepEqual(await readDiscoveryUsage(usageDb({}, ['contacts']), OWNER), { campaigns: false, contacts: true });
  const throwing = { from() { throw new Error('offline'); } };
  assert.deepEqual(await readDiscoveryUsage(throwing, OWNER), { campaigns: true, contacts: true });
});

test('Email and YouTube stay visible for businesses that selected or use them', () => {
  for (const enabled of [false, true]) {
    assert.equal(visibility.featureVisible('email', true, enabled), true);
    assert.equal(visibility.featureVisible('youtube', true, enabled), true);
    assert.deepEqual(visibility.discoverableChannels(['Instagram', 'YouTube', 'Email'], ['Email', 'YouTube'], enabled), ['Instagram', 'YouTube', 'Email']);
    assert.deepEqual(visibility.discoverableChannels(['Instagram', 'YouTube', 'Email'], [], enabled, true), enabled ? ['Instagram', 'YouTube', 'Email'] : ['Instagram', 'YouTube']);
  }
});

test('the shell, Topbar, search and Plan all use the same per-owner usage', () => {
  assert.match(read('app/app/(shell)/layout.tsx'), /getDiscoveryUsage\(\)[\s\S]*<AppShell discovery=\{discovery\}>/);
  const shell = read('components/voom/shell/AppShell.tsx');
  assert.match(shell, /<Sidebar discovery=\{discovery\} \/>/);
  assert.match(shell, /<Topbar discovery=\{discovery\} \/>/);
  assert.match(read('components/voom/shell/Sidebar.tsx'), /const nav = navFor\(discovery\)/);
  assert.match(read('app/api/search/route.ts'), /readDiscoveryUsage\(db, user\.id\)/);
  assert.match(read('app/app/(shell)/plan/page.tsx'), /campaignsInUse=\{discovery\.campaigns\}/);
  assert.match(read('lib/voom/discovery-usage.ts'), /^import "server-only";/);
});

/* ── 2. F4: sidebar total == Channels total ─────────────────────────────── */

/** The Channels screen's own rule (app/app/(shell)/connections/page.tsx): total = 4 − (YouTube hidden ? 1 : 0). */
function channelsScreenTotal({ selectedYouTube, youTubeConnection, enabled }) {
  const showYouTube = visibility.featureVisible('youtube', selectedYouTube || visibility.hasOwnedYouTubeHistory(youTubeConnection), enabled);
  return 4 - (showYouTube ? 0 : 1);
}

test('F4: the sidebar counts exactly the channels the Channels screen counts', () => {
  const none = { instagram: false, tiktok: false, youtube: false, linkedin: false };
  const cases = [
    { name: 'new owner, YouTube hidden', selectedYouTube: false, youTubeConnection: { status: 'not_connected' }, enabled: false },
    { name: 'YouTube selected', selectedYouTube: true, youTubeConnection: { status: 'not_connected' }, enabled: false },
    { name: 'disconnected YouTube history', selectedYouTube: false, youTubeConnection: { status: 'disconnected' }, enabled: false },
    { name: 'status read failed', selectedYouTube: false, youTubeConnection: null, enabled: false },
    { name: 'build switch on', selectedYouTube: false, youTubeConnection: null, enabled: true },
  ];
  for (const c of cases) {
    const count = sidebarChannelCount({ ...none, instagram: true, youtube: true, youTubeConnection: c.youTubeConnection }, c.selectedYouTube, c.enabled);
    assert.equal(count.total, channelsScreenTotal(c), c.name);
    assert.ok(count.connected <= count.total, c.name);
  }
  // A hidden YouTube is never counted as connected either.
  assert.deepEqual(sidebarChannelCount({ ...none, youtube: true, youTubeConnection: { status: 'not_connected' } }, false, false), { connected: 0, total: 3 });
  const sidebar = read('components/voom/shell/Sidebar.tsx');
  assert.match(sidebar, /sidebarChannelCount\(statuses, youTubeSelected\)/);
  assert.match(sidebar, /brand\.channels/);
});

/* ── 3. F5 notice and the single One-off section ─────────────────────────── */

test('F5 YouTube notice and the one One-off Plan section are preserved', () => {
  assert.match(read('components/voom/create/MakeOnePost.tsx'), /Connect YouTube/);
  const plan = read('components/voom/operating/PlanWorkspace.tsx');
  assert.equal((plan.match(/<OneOffPlanPosts\b/g) ?? []).length, 1, 'exactly one One-off section');
  assert.match(plan, /key=\{`one-off:\$\{ownerId\}`\}/, 'QA-PLAN-001 sibling key fix kept');
});

/* ── 4. Brand chips on phones ────────────────────────────────────────────── */

const LONG = 'Seasonal single-origin espresso flights with house-made pistachio cardamom cream, oat-milk cortados and weekend family brunch boxes for six delivered across the marina district';

function brandHtml() {
  const values = sections.brandHubValues(
    { brand_name: 'Terrace Fictional Café', brand_description: 'A fictional café.', industry: 'Restaurant / Café', target_customer: ['Local residents nearby'], main_goal: 'More walk-in customers', brand_personality: ['Friendly'], preferred_channels: ['Instagram'], content_frequency: '2–3 times a week', automation_level: 'assisted' },
    { version: 1, brief: 'Fictional.', answers: { name: 'Terrace Fictional Café', offerings: [LONG, 'Espresso'], audience: ['Families with children'], avoid: { rules: [LONG], words: [] } } },
  );
  return renderToStaticMarkup(h('div', { className: 'mx-auto w-full max-w-[1280px] px-4 sm:px-6' }, h(BrandHub, { mode: 'hub', initialValues: values, history: [], plan: 'free', automation: 'assisted' })));
}

test('the shared Badge is unchanged: one line and non-shrinking by default', () => {
  const html = renderToStaticMarkup(h(Badge, { tone: 't-green' }, 'In use'));
  assert.match(html, /shrink-0/);
  assert.match(html, /whitespace-nowrap/);
  assert.doesNotMatch(html, /overflow-wrap/);
});

test('Brand page has no sideways scroll at 360, 390 and 768 px with a long product (real Chrome)', async (t) => {
  const html = brandHtml();
  assert.match(html, /\[overflow-wrap:anywhere\]/, 'Brand chips opt in to wrapping');
  // Control: the same long text in a default Badge row still overflows, proving the measurement can fail.
  const control = renderToStaticMarkup(h('div', { className: 'px-4' }, h('div', { className: 'flex flex-wrap gap-1.5' }, h(Badge, { tone: 't-brand' }, LONG))));
  let results;
  try {
    const brandDocument = await documentFrom(html);
    const controlDocument = await documentFrom(control);
    results = await measureRenderedPages([
      ...[360, 390, 768].map((width) => ({ name: `brand-${width}`, width, html: brandDocument })),
      { name: 'control-360', width: 360, html: controlDocument },
    ]);
  } catch (error) {
    if (error?.name === 'RenderedSurfaceUnavailable') return t.skip(error.message);
    throw error;
  }
  for (const r of results.filter((x) => x.name.startsWith('brand-'))) {
    assert.ok(r.documentScrollWidth <= r.innerWidth, `${r.name}: page ${r.documentScrollWidth}px wide in a ${r.innerWidth}px viewport (${JSON.stringify(r.overflowing?.slice?.(0, 3))})`);
  }
  const ctrl = results.find((x) => x.name === 'control-360');
  assert.ok(ctrl.documentScrollWidth > ctrl.innerWidth, 'control should overflow with the unwrapped default Badge');
});
