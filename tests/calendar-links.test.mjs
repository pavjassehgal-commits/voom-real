// Track A cleanup — ordinary in-app links go straight to the Library's Calendar
// view (`/app/library?view=calendar`); the legacy `/app/calendar` route keeps
// working for old bookmarks and external links.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { importApp, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const { LIBRARY_CALENDAR_HREF, LIBRARY_PATH, contentDetailHref, libraryHref, libraryView } = await import('../lib/voom/library-view.ts');
const { buildTodayView } = await import('../lib/voom/today-view.ts');
const { buildTodayMetrics } = await import('../lib/voom/today-metrics.ts');
const nav = await import('../components/voom/shell/nav.ts');
const { createElement: h } = react;
const ROOT = new URL('../', import.meta.url).pathname;
const source = (file) => readFileSync(join(ROOT, file), 'utf8');
const LEGACY_PAGE = 'app/app/(shell)/calendar/page.tsx';

function files(dir) {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    if (statSync(join(ROOT, rel)).isDirectory()) return files(rel);
    return /\.(ts|tsx)$/.test(name) ? [rel] : [];
  });
}

test('the canonical Calendar link is the Library Calendar view', () => {
  assert.equal(LIBRARY_CALENDAR_HREF, '/app/library?view=calendar');
  assert.equal(libraryHref('calendar'), LIBRARY_CALENDAR_HREF);
  assert.equal(libraryHref('content'), LIBRARY_PATH);
  const url = new URL(LIBRARY_CALENDAR_HREF, 'https://voom.today');
  assert.equal(url.pathname, LIBRARY_PATH);
  assert.equal(libraryView(url.searchParams.get('view')), 'calendar');
  assert.equal(nav.primaryNavId(url.pathname), 'library');
});

test('no ordinary internal link points at the legacy /app/calendar route', () => {
  const offenders = [];
  for (const file of ['app', 'components', 'lib'].flatMap(files)) {
    if (file === LEGACY_PAGE) continue;
    source(file).split('\n').forEach((line, index) => {
      if (!/["'`]\/app\/calendar(?:[?#"'`/])/.test(line)) return;
      // Comments that name the legacy route are documentation, not links.
      if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
      // Cache revalidation for the still-working legacy page is not a link.
      if (/revalidatePath\("\/app\/calendar"\)/.test(line)) return;
      offenders.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('each audited surface links through the shared constant', () => {
  const surfaces = [
    'components/voom/today/TodayDashboard.tsx', 'components/voom/operating/PlanWorkspace.tsx', 'components/voom/operating/PlanItemCard.tsx',
    'components/voom/operating/ApprovalsBoard.tsx', 'components/voom/create/CreateSchedule.tsx', 'components/voom/performance/PerformanceView.tsx',
    'lib/voom/attention.ts', 'lib/voom/today-view.ts', 'app/api/search/route.ts', 'lib/voom/store.tsx',
  ];
  for (const file of surfaces) {
    const text = source(file);
    assert.match(text, /import \{ [^}]*\bLIBRARY_CALENDAR_HREF\b[^}]* \} from "(@\/lib\/voom|\.)\/library-view(\.ts)?";/, file);
    assert.match(text, /LIBRARY_CALENDAR_HREF[,)} ]/, file);
  }
  // goTo("calendar") / navPath("calendar") (command menu, aliases) land on the Library Calendar view.
  assert.match(source('lib/voom/store.tsx'), /calendar: LIBRARY_CALENDAR_HREF,/);
  // Search results keep their item list; only the destination changed.
  const search = source('app/api/search/route.ts');
  assert.match(search, /label: "Calendar", href: LIBRARY_CALENDAR_HREF, items: calendarItems/);
});

test('Home attention for missed and stopped items opens the Library Calendar', () => {
  const base = { needsApproval: [], waitingForMedia: [], failed: [], missed: [], next: null, needsPreparation: [] };
  const snapshot = { today: '2035-03-10', planValidUntil: '2035-03-16', items: [] };
  assert.equal(buildTodayView(snapshot, { ...base, missed: [{ draftId: 'a' }] }, { gaps: [], needs: [] }).attention.href, LIBRARY_CALENDAR_HREF);
  assert.equal(buildTodayView(snapshot, { ...base, problemCount: 2 }, { gaps: [], needs: [] }).attention.href, LIBRARY_CALENDAR_HREF);
  assert.equal(buildTodayView(snapshot, { ...base, mediaWaitCount: 1 }, { gaps: [], needs: [] }).attention.href, LIBRARY_CALENDAR_HREF);
});

test('rendered Home links to the Library Calendar view, never the legacy route', async () => {
  const component = await importApp('components/voom/today/TodayDashboard.tsx');
  const { Providers } = await importApp('app/app/Providers.tsx');
  const { businessRecord } = await importApp('tests/helpers/shell-surface.tsx');
  const summary = { needsApproval: [], waitingForMedia: [], failed: [], missed: [], next: null, needsPreparation: [] };
  const props = {
    firstName: 'Priya', greeting: 'Good morning', dateLabel: 'Saturday, 10 Mar 2035', weekNumber: 10,
    view: buildTodayView({ today: '2035-03-10', planValidUntil: '2035-03-16', items: [] }, summary, { gaps: [], needs: [] }),
    performance: { headline: null, measuredItems: 0, trend: null }, metrics: buildTodayMetrics([], new Date('2035-03-10T08:00:00.000Z'), 'UTC'),
    ideas: [], ideaCount: 0, channels: [], automationMode: 'assisted', teachMara: null,
    recent: ['draft-a', 'draft b/2'].map((draftId, i) => ({ draftId, concept: `Recent post ${i + 1}`, channel: 'instagram', channelLabel: 'Instagram', contentTypeLabel: 'Post', when: 'Today, 6:30 PM', status: 'published', statusLabel: 'Published', mediaPreviewUrl: null, stats: null })),
  };
  const html = renderToStaticMarkup(h(Providers, { initialDisplayName: 'Priya', initialEmail: 'priya@example.com', initialBusiness: businessRecord() },
    h(component.TodayDashboard, props)));
  assert.doesNotMatch(html, /href="\/app\/calendar"/);
  const links = html.match(/href="\/app\/library\?view=calendar"/g) ?? [];
  assert.ok(links.length >= 3, `expected the date chip, Next up and This week links, got ${links.length}`);
  // "View all content" opens the Library Content view (owner decision), not the Calendar.
  assert.match(html, /href="\/app\/library"[^>]*>(?:(?!<\/a>).)*View all content/);
  assert.doesNotMatch(html, /href="\/app\/library\?view=calendar"[^>]*>(?:(?!<\/a>).)*View all content/);
  // Each Recent content tile opens its own post (owner-scoped detail page), never the Calendar.
  const recent = html.slice(html.indexOf('aria-labelledby="today-recent"'));
  const tiles = [...recent.matchAll(/<li[^>]*><a href="([^"]+)"[^>]*>(?:(?!<\/a>).)*?Recent post (\d)/g)].map((m) => [m[2], m[1]]);
  assert.deepEqual(tiles, [['1', '/app/content/draft-a'], ['2', '/app/content/draft%20b%2F2']]);
});

test('the legacy /app/calendar route and the Library view switch keep working', () => {
  assert.ok(existsSync(join(ROOT, LEGACY_PAGE)), 'legacy Calendar page still exists');
  assert.match(source(LEGACY_PAGE), /export default function/);
  assert.equal(nav.primaryNavId('/app/calendar'), 'library');
  assert.deepEqual(nav.contextualNav('/app/calendar').map((item) => item.href), ['/app/library', LIBRARY_CALENDAR_HREF]);
  assert.deepEqual(nav.contextualNav('/app/library'), [], 'the Library renders its own view switch');
  const library = source('app/app/(shell)/library/page.tsx');
  assert.match(library, /view === "calendar" \? <CalendarPage \/> : <ContentPage/);
  // The proxy must not redirect or rewrite the legacy route.
  for (const file of ['proxy.ts', 'middleware.ts']) if (existsSync(join(ROOT, file))) assert.doesNotMatch(source(file), /\/app\/calendar/);
});

test('post detail breadcrumbs return to the unified Library, keeping the bucket filter', () => {
  assert.equal(contentDetailHref('abc'), '/app/content/abc');
  assert.equal(contentDetailHref('a/b c'), '/app/content/a%2Fb%20c');
  const detail = source('app/app/(shell)/content/[id]/page.tsx');
  assert.doesNotMatch(detail, /href=["{`]*\/app\/content["?`]/, 'no breadcrumb points at the legacy content list');
  assert.equal(detail.match(/<Link href=\{LIBRARY_PATH\} className="hover:text-text">Content<\/Link>/g)?.length, 2);
  assert.equal(detail.match(/item\.bucket === "rejected" \? LIBRARY_PATH : `\$\{LIBRARY_PATH\}\?tab=\$\{item\.bucket\}`/g)?.length, 2);
  // The Library hands ?tab= to the content list, so a bucket crumb opens that filter.
  assert.match(source('app/app/(shell)/library/page.tsx'), /<ContentPage searchParams=\{Promise\.resolve\(\{ tab: params\.tab \}\)\} \/>/);
  // Owner access is unchanged: every detail read is scoped to the signed-in user and unknown ids 404.
  assert.match(detail, /readDraftKind\(admin, user\.id, id\)/);
  assert.match(detail, /getSocialDraft\(admin, user\.id, draftId\)/);
  assert.match(detail, /getPostDraft\(admin, user\.id, draftId\)/);
  assert.match(detail, /if \(!kind\) notFound\(\);/);
  // Legacy list route still exists for bookmarks.
  assert.ok(existsSync(join(ROOT, 'app/app/(shell)/content/page.tsx')));
});
