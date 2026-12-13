// Track A3 — Teach MARA more: Home's checklist of the Brand questions setup
// no longer asks, derived from the owner's newest Brand Kit (read-only).
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { RenderedSurfaceUnavailable, documentFrom, importApp, measureRenderedPages, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const { teachMaraChecklist, TEACH_MARA_PRODUCT_PHOTOS } = await import('../lib/voom/teach-mara.ts');
const { brandHubValues, BRAND_SECTIONS } = await import('../lib/brand/sections.ts');
const { buildTodayView } = await import('../lib/voom/today-view.ts');
const { loadBrandKitHistory } = await import('../lib/brand/read.ts');
const { createSupabaseLite } = await import('./helpers/pglite-supabase.mjs');
const { nativeVideoDb } = await import('./helpers/native-video-db.mjs');
const { buildTodayMetrics } = await import('../lib/voom/today-metrics.ts');
const { createElement: h } = react;
const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

const empty = { voice: { liked: [], disliked: [] }, avoid: { rules: [], words: [] }, facts: { facts: [] }, assets: { assets: [] } };
const asset = (kind) => ({ kind });

test('a new kit shows all six items open, each linking to the Brand section that saves it', () => {
  const list = teachMaraChecklist(empty);
  assert.equal(list.total, 6);
  assert.equal(list.doneCount, 0);
  assert.deepEqual(list.items.map((i) => [i.id, i.href]), [
    ['samples', '/app/brand#brand-voice'], ['avoid', '/app/brand#brand-avoid'], ['banned', '/app/brand#brand-avoid'],
    ['facts', '/app/brand#brand-facts'], ['products', '/app/brand#brand-assets'], ['past_posts', '/app/brand#brand-assets'],
  ]);
  const ids = BRAND_SECTIONS.map((s) => s.id);
  for (const section of ['voice', 'avoid', 'facts', 'assets']) assert.ok(ids.includes(section));
  assert.match(source('components/voom/brand/BrandHub.tsx'), /id=\{`brand-\$\{section\.id\}`\}/);
});

test('five items come from the blueprint; the unnamed sixth is the owner-approved item', () => {
  const list = teachMaraChecklist(empty);
  assert.deepEqual(list.items.filter((i) => i.basis === 'blueprint').map((i) => i.id), ['samples', 'avoid', 'banned', 'facts', 'products']);
  assert.deepEqual(list.items.filter((i) => i.basis === 'owner-approved').map((i) => i.id), ['past_posts']);
  assert.match(source('lib/voom/teach-mara.ts'), /owner approved `past_posts`/);
  assert.doesNotMatch(source('lib/voom/teach-mara.ts'), /proposal/i);
});

test('owner isolation: each owner\'s checklist comes only from their own newest Brand Kit (RLS + owner filter)', async () => {
  const { db } = await createSupabaseLite();
  const A = '00000000-0000-4000-8000-0000000000a3', B = '00000000-0000-4000-8000-0000000000b3', C = '00000000-0000-4000-8000-0000000000c3';
  await db.exec(`insert into auth.users (id, email) values ('${A}', 'a@example.test'), ('${B}', 'b@example.test'), ('${C}', 'c@example.test');`);
  const kit = (answers) => JSON.stringify(answers).replace(/'/g, "''");
  await db.exec(`insert into public.brand_kits (owner_user_id, version, answers, source) values
    ('${A}', 1, '${kit({})}', 'onboarding'),
    ('${A}', 2, '${kit({ avoid: { rules: ['No hype'], words: ['cheap'] }, facts_confirmed: ['Since 2014'] })}', 'brand_hub'),
    ('${B}', 1, '${kit({ voice_samples: { liked: ['x', 'y', 'z'], disliked: [] }, avoid: { rules: ['B rule'], words: ['B word'] }, facts_confirmed: ['B fact'] })}', 'brand_hub');`);
  const client = nativeVideoDb(db, { standalone: true });
  const asUser = (uid) => db.exec(`set request.jwt.claim.sub = '${uid}'; set role authenticated;`);
  const checklistFor = async (uid) => { const [newest] = await loadBrandKitHistory(client, uid, 1); return { newest, list: teachMaraChecklist(brandHubValues(null, newest ?? null)) }; };
  try {
    await asUser(A);
    const a = await checklistFor(A);
    assert.equal(a.newest.version, 2, 'newest version only');
    assert.equal(a.list.doneCount, 3);
    assert.deepEqual(a.list.items.filter((i) => i.done).map((i) => i.id), ['avoid', 'banned', 'facts']);
    // A asking for B's kit gets nothing: RLS hides it even if code passed the wrong id.
    assert.deepEqual(await loadBrandKitHistory(client, B, 1), []);

    await asUser(B);
    const b = await checklistFor(B);
    assert.equal(b.list.doneCount, 4, 'B sees its own sorted samples + rules + words + facts');
    assert.deepEqual(await loadBrandKitHistory(client, A, 1), []);

    await asUser(C);
    const c = await checklistFor(C);
    assert.equal(c.newest, undefined);
    assert.equal(c.list.doneCount, 0, 'an account with no kit starts at 0 of 6, never another owner\'s progress');
  } finally {
    await db.exec('reset role;');
  }
  // Reads only: no Brand Kit rows were added or changed.
  const rows = await db.query('select owner_user_id, version from public.brand_kits order by owner_user_id, version');
  assert.equal(rows.rows.length, 3);
});

test('thresholds: three sorted samples, real text only, enough product photos', () => {
  const two = teachMaraChecklist({ ...empty, voice: { liked: ['a'], disliked: ['b', '  '] } });
  assert.equal(two.items.find((i) => i.id === 'samples').done, false);
  const three = teachMaraChecklist({ ...empty, voice: { liked: ['a', 'b'], disliked: ['c'] } });
  assert.equal(three.items.find((i) => i.id === 'samples').done, true);
  const blank = teachMaraChecklist({ ...empty, avoid: { rules: [' '], words: [''] }, facts: { facts: ['  '] } });
  assert.equal(blank.doneCount, 0);
  const few = Array.from({ length: TEACH_MARA_PRODUCT_PHOTOS - 1 }, () => asset('product'));
  assert.equal(teachMaraChecklist({ ...empty, assets: { assets: few } }).items.find((i) => i.id === 'products').done, false);
  const enough = teachMaraChecklist({ ...empty, assets: { assets: [...few, asset('product'), asset('logo'), asset('past_post')] } });
  assert.equal(enough.items.find((i) => i.id === 'products').done, true);
  assert.equal(enough.items.find((i) => i.id === 'past_posts').done, true);
  assert.equal(enough.doneCount, 2);
});

test('a complete kit hides the card; partial progress is counted from real Brand values', () => {
  const kit = { brief: '', answers: { voice_samples: { liked: ['Warm hello'], disliked: ['BUY NOW', 'Hype'] }, avoid: { rules: ['No discounts talk'], words: ['cheap'] }, facts_confirmed: ['Roasting since 2014'] }, assets: [] };
  const partial = teachMaraChecklist(brandHubValues(null, kit));
  assert.equal(partial.doneCount, 4);
  assert.deepEqual(partial.items.filter((i) => !i.done).map((i) => i.id), ['products', 'past_posts']);
  assert.equal(teachMaraChecklist(brandHubValues(null, null)).doneCount, 0);
  const full = { voice: { liked: ['a', 'b', 'c'], disliked: [] }, avoid: { rules: ['r'], words: ['w'] }, facts: { facts: ['f'] },
    assets: { assets: [asset('product'), asset('product'), asset('product'), asset('past_post')] } };
  assert.equal(teachMaraChecklist(full), null);
});

test('Home reads the kit owner-scoped and read-only, and fails closed', () => {
  const page = source('app/app/(shell)/today/page.tsx');
  assert.match(page, /loadBrandKitHistory\(await createClient\(\), userId, 1\)/);
  assert.match(page, /catch \{\s*return null;/);
  assert.match(page, /teachMara=\{teachMara\}/);
  const lib = source('lib/voom/teach-mara.ts');
  assert.doesNotMatch(lib, /fetch\(|\.insert\(|\.update\(|\.upsert\(|from "\.\.\/ai|lib\/ai/);
  const dash = source('components/voom/today/TodayDashboard.tsx');
  const card = dash.slice(dash.indexOf('function TeachMaraCard'), dash.indexOf('function NeedsYouList'));
  assert.doesNotMatch(card, /fetch\(|method:|onClick/);
});

async function renderHome(teachMara) {
  const component = await importApp('components/voom/today/TodayDashboard.tsx');
  const { Providers } = await importApp('app/app/Providers.tsx');
  const { businessRecord } = await importApp('tests/helpers/shell-surface.tsx');
  const NOW = new Date('2035-03-10T08:00:00.000Z');
  const summary = { needsApproval: [], waitingForMedia: [], failed: [], missed: [], next: null, needsPreparation: [] };
  const props = {
    firstName: 'Priya', greeting: 'Good morning', dateLabel: 'Saturday, 10 Mar 2035', weekNumber: 10,
    view: buildTodayView({ today: '2035-03-10', planValidUntil: '2035-03-16', items: [] }, summary, { gaps: [], needs: [] }),
    performance: { headline: null, measuredItems: 0, trend: null }, metrics: buildTodayMetrics([], NOW, 'UTC'),
    ideas: [], ideaCount: 0, channels: [], automationMode: 'assisted', recent: [], teachMara,
  };
  return renderToStaticMarkup(h(Providers, { initialDisplayName: 'Priya', initialEmail: 'priya@example.com', initialBusiness: businessRecord() },
    h('div', { className: 'voom-shell min-h-screen bg-bg p-3 text-text' }, h(component.TodayDashboard, props))));
}

test('Home renders "Teach MARA more · N of 6" with links only for open items', async () => {
  const list = teachMaraChecklist({ ...empty, avoid: { rules: ['r'], words: ['w'] } });
  const html = await renderHome(list);
  assert.match(html, /aria-labelledby="home-teach-mara"/);
  assert.match(html, />2 of 6</);
  assert.match(html, /role="progressbar"[^>]*aria-valuenow="2"/);
  assert.match(html, /href="\/app\/brand#brand-voice"[^>]*>Add<span class="sr-only">: Sort three sample captions/);
  assert.doesNotMatch(html, /href="\/app\/brand#brand-avoid"/, 'done items have no Add link');
  assert.doesNotMatch(await renderHome(null), /home-teach-mara/);
});

test('the Teach MARA card has no horizontal overflow and 44px links on phones', async (t) => {
  const html = await documentFrom(await renderHome(teachMaraChecklist(empty)));
  let results;
  try {
    results = await measureRenderedPages([320, 375, 430].map((width) => ({ name: `${width}px`, width, height: 1400, html,
      evaluate: () => [...document.querySelectorAll('section[aria-labelledby="home-teach-mara"] a')].map((a) => Math.round(a.getBoundingClientRect().height)) })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return t.skip('no Chromium available for rendered layout measurement');
    throw error;
  }
  for (const result of results) {
    assert.ok(result.documentScrollWidth <= result.innerWidth, `${result.name} document overflowed`);
    const overflow = result.overflowing.filter((entry) => !/today-(spectrum|aurora|insight-glow)/.test(entry.className));
    assert.deepEqual(overflow, [], `${result.name}: ${JSON.stringify(overflow)}`);
    if (Array.isArray(result.evaluated)) for (const height of result.evaluated) assert.ok(height >= 44, `${result.name} link ${height}px`);
  }
});
