// Track A8b — one Library (blueprint: "Library holds Calendar and Content"):
// view routing, the shared business-timezone label, shell navigation, draft
// visibility and tenant isolation on the real schema, the rendered switch and
// the phone layout. The Calendar view reuses the existing Calendar unchanged.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { RenderedSurfaceUnavailable, documentFrom, importApp, measureRenderedPages, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const view = await import('../lib/voom/library-view.ts');
const nav = await import('../components/voom/shell/nav.ts');
const { filterContent } = await import('../lib/voom/content-library-core.ts');
const { loadContentLibrary, loadLibraryTimeZone } = await import('../lib/voom/content-library.ts');
const { createPostDraft } = await import('../lib/post/server-data.ts');
const { createElement: h } = react;
const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

// ── Views and links ────────────────────────────────────────────────────────
test('the Library opens the content list unless the URL explicitly asks for the Calendar', () => {
  assert.equal(view.libraryView('calendar'), 'calendar');
  assert.equal(view.libraryView(['calendar', 'content']), 'calendar');
  for (const value of [undefined, null, '', 'content', 'CALENDAR', 'month', ['month'], 42, {}]) assert.equal(view.libraryView(value), 'content');
  assert.equal(view.libraryHref('content'), '/app/library');
  assert.equal(view.libraryHref('calendar'), '/app/library?view=calendar');
  assert.deepEqual(view.LIBRARY_VIEWS.map((entry) => [entry.id, entry.label]), [['content', 'Content'], ['calendar', 'Calendar']]);
});

// ── Date and time: one timezone for both views ─────────────────────────────
test('list times use the business timezone, the same one the Calendar shows', () => {
  const at = '2026-12-20T06:00:00Z';
  const now = new Date('2026-12-09T08:00:00Z');
  assert.equal(view.libraryWhenLabel(at, false, 'Asia/Dubai', now), 'Sun 20 Dec · 10:00 AM');
  assert.equal(view.libraryWhenLabel(at, false, 'America/Los_Angeles', now), 'Sat 19 Dec · 10:00 PM', 'the local date follows the zone, not UTC');
  assert.equal(view.libraryWhenLabel(at, false, 'UTC', now), 'Sun 20 Dec · 6:00 AM');
  // "Today" is decided in the business zone: 23:30 UTC is already tomorrow in Dubai.
  assert.equal(view.libraryWhenLabel('2026-12-09T23:30:00Z', false, 'Asia/Dubai', new Date('2026-12-09T12:00:00Z')), 'Thu 10 Dec · 3:30 AM');
  assert.equal(view.libraryWhenLabel('2026-12-09T23:30:00Z', false, 'Asia/Dubai', new Date('2026-12-10T01:00:00Z')), 'Today · Thu 10 Dec · 3:30 AM');
  // Daylight saving resolves per instant.
  assert.equal(view.libraryWhenLabel('2026-07-01T16:00:00Z', false, 'Europe/London', now), 'Wed 1 Jul · 5:00 PM');
  assert.equal(view.libraryWhenLabel(null, true, 'Asia/Dubai', now), 'No time set');
  assert.equal(view.libraryWhenLabel(null, false, 'Asia/Dubai', now), '—');
  assert.equal(view.libraryWhenLabel('not a date', false, 'Asia/Dubai', now), '—');
  assert.equal(view.timeZoneLabel('America/Los_Angeles'), 'America/Los Angeles');
});

test('the list and the Calendar resolve the timezone from the same source', () => {
  const library = source('lib/voom/content-library.ts');
  assert.match(library, /from\("businesses"\)\.select\("timezone"\)\.eq\("owner_user_id", ownerId\)\.maybeSingle\(\)/);
  assert.match(library, /return accountTimezone\(error \? null : /);
  assert.match(source('lib/voom/workflow/read.ts'), /accountTimezone\(/, 'the Calendar uses the same resolver');
  const page = source('app/app/(shell)/content/page.tsx');
  assert.match(page, /loadLibraryTimeZone\(admin, user\.id\)\.catch\(\(\) => DEFAULT_TIMEZONE\)/);
  assert.match(page, /timeZone=\{timeZone\}/);
  const list = source('components/voom/content/ContentLibrary.tsx');
  assert.match(list, /libraryWhenLabel\(item\.scheduledAt, item\.bucket === "drafts", timeZone\)/);
  assert.match(list, /times in \$\{timeZoneLabel\(timeZone\)\}/);
  assert.doesNotMatch(list, /new Date\(at\)|toDateString\(\)/, 'no browser-timezone formatting is left in the list');
});

// ── Shell navigation ───────────────────────────────────────────────────────
test('Library is one destination; legacy Content and Calendar routes link into its two views', () => {
  assert.deepEqual(nav.contextualNav('/app/library'), [], 'the Library page renders its own view switch');
  for (const path of ['/app/content', '/app/content/id', '/app/calendar']) {
    const items = nav.contextualNav(path);
    assert.deepEqual(items.map((item) => item.href), ['/app/library', '/app/library?view=calendar']);
    assert.equal(items.filter((item) => item.id === nav.contextualNavId(path)).length, 1, path);
  }
  for (const path of ['/app/library', '/app/content', '/app/calendar']) assert.equal(nav.primaryNavId(path), 'library');
  assert.match(source('components/voom/shell/ContextNavigation.tsx'), /href=\{item\.href \?\? navPath\(item\.id\)\}/);
});

test('the Library page composes the existing list and Calendar; nothing is removed', () => {
  const page = source('app/app/(shell)/library/page.tsx');
  assert.match(page, /import CalendarPage from "\.\.\/calendar\/page";/);
  assert.match(page, /import ContentPage from "\.\.\/content\/page";/);
  assert.match(page, /const view = libraryView\(params\.view\);/);
  assert.match(page, /<LibraryViewSwitch view=\{view\} \/>/);
  assert.match(page, /view === "calendar" \? <CalendarPage \/> : <ContentPage searchParams=\{Promise\.resolve\(\{ tab: params\.tab \}\)\} \/>/);
  assert.match(page, /export const dynamic = "force-dynamic";/);
  // The legacy routes and the Calendar's own owner-scoped read and editor stay as they were.
  assert.ok(existsSync(new URL('../app/app/(shell)/calendar/page.tsx', import.meta.url)));
  assert.ok(existsSync(new URL('../app/app/(shell)/content/page.tsx', import.meta.url)));
  const calendar = source('app/app/(shell)/calendar/page.tsx');
  assert.match(calendar, /export default function CalendarPage\(\)/);
  assert.match(calendar, /fetch\("\/api\/voom\/workflow\?view=calendar" \+ query, \{ cache: "no-store" \}\)/);
  assert.match(calendar, /<UnifiedEditor/);
  assert.match(calendar, /const FILTERS = \["All", "Instagram Post", "Reel", "Instagram Story", "TikTok Video", "YouTube Short", "YouTube Video", "LinkedIn Text Post"\]/);
  // The page adds no write path of its own.
  assert.doesNotMatch(page, /fetch\(|\.insert\(|\.update\(|\.rpc\(|createAdminClient/);
});

// ── Filtering (the list keeps every existing filter) ───────────────────────
const item = (over) => ({ id: 'x', kind: 'instagram_post', channel: 'instagram', typeLabel: 'Post', title: 'T', excerpt: '', hashtags: [], scheduledAt: null,
  createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', sortAt: '2026-12-01T00:00:00Z', state: 'draft', stateLabel: 'Draft', bucket: 'drafts',
  origin: null, previewUrl: null, mediaName: null, mediaReady: false, failureMessage: null, metrics: null, editor: 'post', ...over });

test('status tabs, channel, search and sort all still filter the one list', () => {
  const items = [
    item({ id: 'ig', title: 'Terrace opening', sortAt: '2026-12-20T06:00:00Z', scheduledAt: '2026-12-20T06:00:00Z', state: 'scheduled', bucket: 'scheduled' }),
    item({ id: 'li', channel: 'linkedin', kind: 'linkedin_text', editor: 'linkedin', title: 'Hiring a barista' }),
    item({ id: 'tt', channel: 'tiktok', kind: 'tiktok_video', editor: 'social', title: 'Latte art', sortAt: '2026-12-05T00:00:00Z' }),
    item({ id: 'pub', title: 'Old news', state: 'published', bucket: 'published', sortAt: '2026-11-01T00:00:00Z' }),
  ];
  const now = new Date('2026-12-09T00:00:00Z');
  const run = (over) => filterContent(items, { tab: 'all', channel: 'all', period: 'all', query: '', sort: 'newest', now, ...over }).map((i) => i.id);
  assert.deepEqual(run({}), ['ig', 'tt', 'li', 'pub']);
  assert.deepEqual(run({ tab: 'drafts' }), ['tt', 'li']);
  assert.deepEqual(run({ tab: 'scheduled' }), ['ig']);
  assert.deepEqual(run({ channel: 'linkedin' }), ['li']);
  assert.deepEqual(run({ query: 'barista' }), ['li']);
  assert.deepEqual(run({ sort: 'oldest' }), ['pub', 'li', 'tt', 'ig']);
});

// ── Real schema: draft visibility and tenant isolation ─────────────────────
let db, admin;
const A = 'aaaaaaaa-0000-4000-8000-0000000008b1', B = 'bbbbbbbb-0000-4000-8000-0000000008b2', C = 'cccccccc-0000-4000-8000-0000000008b3';
test.before(async () => {
  // 0091+ need Supabase's auth role, which this harness lacks (known baseline); A8b touches none of them.
  ({ db } = await createSupabaseLite({ stopBefore: '0091' }));
  for (const [owner, zone] of [[A, 'America/Los_Angeles'], [B, 'Asia/Dubai'], [C, 'Not/AZone']]) {
    await db.query('insert into auth.users(id) values($1)', [owner]);
    await db.query('insert into public.businesses(owner_user_id,timezone) values($1,$2)', [owner, zone]);
  }
  admin = nativeVideoDb(db, { standalone: true });
});
test.after(async () => { await db?.close(); });

test("each owner's Library shows their own drafts, including hand-made and LinkedIn ones, and never another owner's", async () => {
  const mine = await createPostDraft(admin, A, { id: '44444444-4444-4444-8444-444444444401', kind: 'instagram_post', origin: 'own_asset', concept: 'A hand-made post' });
  const conv = (await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id', [A])).rows[0].id;
  await db.query("insert into public.mara_drafts(id,owner_user_id,conversation_id,kind,channel,title,content,social_channel,social_format,status,approval_origin) values('44444444-4444-4444-8444-444444444402',$1,$2,'linkedin_text','LinkedIn','LinkedIn text post','A owner LinkedIn words','linkedin','text','draft','user')", [A, conv]);
  await createPostDraft(admin, B, { id: '44444444-4444-4444-8444-444444444403', kind: 'reel', origin: 'own_asset', concept: 'B reel' });
  const a = await loadContentLibrary(admin, A, null);
  const b = await loadContentLibrary(admin, B, null);
  assert.deepEqual(a.items.map((i) => [i.id, i.bucket]).sort(), [[mine, 'drafts'], ['44444444-4444-4444-8444-444444444402', 'drafts']].sort());
  assert.deepEqual(b.items.map((i) => i.id), ['44444444-4444-4444-8444-444444444403']);
  assert.equal(b.items.some((i) => /^A /.test(i.title) || i.excerpt.startsWith('A owner')), false);
});

test("the list's timezone is read only from the owner's own business, with a safe fallback", async () => {
  assert.equal(await loadLibraryTimeZone(admin, A), 'America/Los_Angeles');
  assert.equal(await loadLibraryTimeZone(admin, B), 'Asia/Dubai');
  assert.equal(await loadLibraryTimeZone(admin, C), 'Asia/Dubai', 'an invalid stored zone falls back to the documented default');
  assert.equal(await loadLibraryTimeZone(admin, 'dddddddd-0000-4000-8000-0000000008b4'), 'Asia/Dubai', 'no business: default, never another owner');
});

// ── Rendered switch and phone layout ───────────────────────────────────────
async function renderLibrary(active, items = []) {
  const { LibraryViewSwitch } = await importApp('components/voom/content/LibraryViewSwitch.tsx');
  const { ContentLibrary } = await importApp('components/voom/content/ContentLibrary.tsx');
  const { Providers } = await importApp('app/app/Providers.tsx');
  const { businessRecord } = await importApp('tests/helpers/shell-surface.tsx');
  return renderToStaticMarkup(h(Providers, { initialDisplayName: 'Priya', initialEmail: 'priya@example.com', initialBusiness: businessRecord() },
    h('div', { className: 'voom-shell min-h-screen bg-bg p-3 text-text' },
      h(LibraryViewSwitch, { view: active }),
      active === 'content' ? h(ContentLibrary, { items, limited: false, unavailable: false, performance: null, timeZone: 'Asia/Dubai' }) : null)));
}

const sample = [
  item({ id: 's1', title: 'Terrace opening', scheduledAt: '2026-12-20T06:00:00Z', sortAt: '2026-12-20T06:00:00Z', state: 'scheduled', stateLabel: 'Scheduled', bucket: 'scheduled' }),
  item({ id: 's2', channel: 'linkedin', kind: 'linkedin_text', editor: 'linkedin', title: 'Hiring a barista with a rather long title that must not overflow' }),
];

test('the view switch marks exactly the view on screen and links to both views', async () => {
  for (const active of ['content', 'calendar']) {
    const html = await renderLibrary(active);
    const navHtml = html.match(/<nav aria-label="Library views"[\s\S]*?<\/nav>/)[0];
    const links = [...navHtml.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[1].replace(/&amp;/g, '&'), m[2], /aria-current="page"/.test(m[0])]);
    assert.deepEqual(links, [['/app/library', 'Content', active === 'content'], ['/app/library?view=calendar', 'Calendar', active === 'calendar']]);
  }
  const html = await renderLibrary('content', sample);
  assert.match(html, /Sun 20 Dec · 10:00 AM/, 'the scheduled time is shown in the business zone');
  assert.match(html, /No time set/);
  assert.match(html, /times in Asia\/Dubai/);
  assert.match(html, /href="\/app\/content\/s2"/, 'LinkedIn drafts open their own detail page');
});

test('the Library switch and list fit phones with 44px targets', async (t) => {
  const html = await documentFrom(await renderLibrary('content', sample));
  let results;
  try {
    results = await measureRenderedPages([320, 375, 430].map((width) => ({ name: `${width}px`, width, height: 900, html,
      evaluate: `(() => [...document.querySelectorAll('nav[aria-label="Library views"] a')].map((a) => Math.round(a.getBoundingClientRect().height)))()` })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return t.skip('no Chromium available for rendered layout measurement');
    throw error;
  }
  for (const result of results) {
    assert.equal(result.evaluateError ?? null, null);
    assert.ok(result.documentScrollWidth <= result.innerWidth, `${result.name} document overflowed`);
    assert.deepEqual(result.overflowing, [], `${result.name}: ${JSON.stringify(result.overflowing)}`);
    assert.deepEqual(result.evaluate.length, 2);
    assert.ok(result.evaluate.every((height) => height >= 44), `${result.name}: ${result.evaluate}`);
  }
});
