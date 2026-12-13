import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { importApp, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const { createElement: h } = react;
const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const nav = await importApp('components/voom/shell/nav.ts');
const { navPath } = await importApp('lib/voom/store.tsx');
const { Providers } = await importApp('app/app/Providers.tsx');
const { Sidebar } = await importApp('components/voom/shell/Sidebar.tsx');
const { BottomBar } = await importApp('components/voom/shell/BottomBar.tsx');
const { ContextNavigation } = await importApp('components/voom/shell/ContextNavigation.tsx');
const render = component => renderToStaticMarkup(h(Providers, {
  initialDisplayName: 'Ada', initialEmail: 'ada@example.com', initialBusiness: null,
}, h(component)));

test('exact blueprint hierarchy: six primary destinations and two footer utilities', () => {
  assert.deepEqual(nav.PRIMARY_NAV.map(item => [item.n, navPath(item.id)]), [
    ['Home', '/app/home'], ['Plan', '/app/plan'], ['Create', '/app/studio'],
    ['Library', '/app/library'], ['Results', '/app/results'], ['Brand', '/app/brand'],
  ]);
  assert.deepEqual(nav.NAV.flatMap(group => group.items), nav.PRIMARY_NAV);
  assert.ok(nav.NAV.every(group => !group.g), 'no invented group headings');
  assert.deepEqual(nav.UTILITY_NAV.map(item => [item.n, navPath(item.id)]), [
    ['Channels', '/app/connections'], ['Settings', '/app/settings'],
  ]);
  assert.deepEqual(nav.MOBILE_NAV.map(item => item.n), ['Home', 'Plan', 'Create', 'Library', 'Results']);
});

const deepLinks = [
  ['/app', 'home'], ['/app/', 'home'], ['/app/home', 'home'], ['/app/today', 'home'],
  ['/app/brand', 'brand'], ['/app/studio', 'studio'], ['/app/studio/id/schedule', 'studio'],
  ['/app/create', 'studio'], ['/app/reels', 'studio'], ['/app/plan', 'plan'],
  ['/app/approvals', 'plan'], ['/app/mara', 'plan'], ['/app/automations', 'plan'],
  ['/app/library', 'library'], ['/app/content', 'library'], ['/app/content/id', 'library'],
  ['/app/calendar', 'library'], ['/app/performance', 'results'], ['/app/results', 'results'],
  ['/app/connections', 'connections'], ['/app/instagram', 'connections'], ['/app/tiktok', 'connections'],
  ['/app/youtube', 'connections'], ['/app/linkedin', 'connections'],
  ['/app/settings', 'settings'], ['/app/pricing', 'settings'],
];
for (const [path, parent] of deepLinks) test(`active destination for ${path} is ${parent}`, () => {
  assert.equal(nav.primaryNavId(path), parent);
  assert.equal([...nav.PRIMARY_NAV, ...nav.UTILITY_NAV].filter(item => item.id === parent).length, 1);
});

test('Plan tools are reachable from Plan and every existing approval/automation deep link', () => {
  const expected = ['/app/plan', '/app/approvals', '/app/mara', '/app/automations'];
  for (const path of expected) {
    const items = nav.contextualNav(path);
    assert.deepEqual(items.map(item => navPath(item.id)), expected);
    assert.equal(items.filter(item => item.id === nav.contextualNavId(path)).length, 1);
  }
});

test('Library retains the content list and Calendar, including nested content links', () => {
  // Track A8b: /app/library renders its own Content/Calendar switch; legacy routes link into it.
  assert.deepEqual(nav.contextualNav('/app/library'), []);
  for (const path of ['/app/content', '/app/content/id', '/app/calendar']) {
    const items = nav.contextualNav(path);
    assert.deepEqual(items.map(item => item.href ?? navPath(item.id)), ['/app/library', '/app/library?view=calendar']);
    assert.equal(items.filter(item => item.id === nav.contextualNavId(path)).length, 1);
  }
  assert.deepEqual(nav.contextualNav('/app/settings'), []);
});

test('new pages reuse existing loaders under the same protected shell; legacy pages survive', async () => {
  for (const [newPage, existing] of [['home', 'today'], ['results', 'performance']]) {
    const source = await read(`app/app/(shell)/${newPage}/page.tsx`);
    assert.ok(source.includes(`export { default } from "../${existing}/page"`));
    assert.match(source, /export const dynamic = "force-dynamic"/);
  }
  // Track A8b: Library composes the existing content page and Calendar (no new loaders).
  const library = await read('app/app/(shell)/library/page.tsx');
  assert.ok(library.includes('import ContentPage from "../content/page"'));
  assert.ok(library.includes('import CalendarPage from "../calendar/page"'));
  assert.match(library, /export const dynamic = "force-dynamic"/);
  for (const id of ['today', 'brand', 'studio', 'calendar', 'content', 'performance', 'mara', 'plan', 'approvals', 'automations', 'connections', 'campaigns', 'contacts', 'settings', 'pricing', 'instagram', 'tiktok', 'youtube', 'linkedin']) {
    assert.ok((await read(`app/app/(shell)/${id}/page.tsx`)).length > 0, `${id} page survives`);
    // Track A cleanup: the calendar id now opens the Library Calendar view; the legacy page above still survives.
    assert.equal(navPath(id), id === 'calendar' ? '/app/library?view=calendar' : `/app/${id}`);
  }
  assert.match(await read('app/app/(shell)/layout.tsx'), /onboarding|onboarding_completed/);
  assert.match(await read('app/app/(shell)/page.tsx'), /redirect\("\/app\/home"\)/);
});

test('rendered sidebar exposes six main links, workspace context, footer utilities and billing', () => {
  const markup = render(Sidebar);
  const main = markup.match(/<nav[^>]*aria-label="Main"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.equal((main.match(/<a /g) ?? []).length, 6);
  for (const item of nav.PRIMARY_NAV) assert.ok(main.includes(`href="${navPath(item.id)}"`));
  assert.match(main, /href="\/app\/home"[^>]*aria-current="page"/);
  const footer = markup.match(/<nav[^>]*aria-label="Workspace settings"[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.ok(footer.includes('/app/connections') && footer.includes('/app/settings'));
  assert.ok(markup.indexOf('Ada’s workspace') < markup.indexOf('aria-label="Workspace settings"'));
  assert.match(markup, /Plans &amp; billing/);
  assert.doesNotMatch(main, /Campaigns|Contacts|Marketing Plan|Performance|Calendar|Approvals/);
});

test('rendered phone tabs follow blueprint and preserve accessible selection', () => {
  const markup = render(BottomBar);
  assert.equal((markup.match(/<a /g) ?? []).length, 5);
  assert.match(markup, /href="\/app\/home"[^>]*aria-current="page"/);
  for (const item of nav.MOBILE_NAV) assert.ok(markup.includes(`href="${navPath(item.id)}"`));
  assert.match(markup, /md:hidden/);
  assert.doesNotMatch(render(ContextNavigation), /<nav/, 'Home has no irrelevant tools strip');
});

test('drawer closes after navigation and Plan badge reuses owner-scoped shared attention', async () => {
  const sidebar = await read('components/voom/shell/Sidebar.tsx');
  assert.match(sidebar, /href=\{navPath\(item.id\)\}\s+onClick=\{\(\) => toggleSidebar\(false\)\}/);
  assert.match(sidebar, /item.id === "plan" && attention > 0/);
  assert.match(sidebar, /const \{ attention \} = useWorkflowCounts\(\)/);
  assert.match(await read('components/voom/shell/AppShell.tsx'), /<ContextNavigation \/>/);
  assert.match(await read('components/voom/content/ContentLibrary.tsx'), /const path = window.location.pathname/);
});
