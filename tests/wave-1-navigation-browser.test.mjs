import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { documentFrom, measureRenderedPages, withClientBundle } from './helpers/rendered-surface.mjs';
import { buildClientBundle } from './helpers/client-bundle.mjs';

test('six-entry shell works on desktop and phone, including tools, badges and drawer dismissal', async t => {
  const error = await new Promise(resolve => {
    const server = createServer();
    server.once('error', resolve);
    server.listen(0, '127.0.0.1', () => server.close(() => resolve(null)));
  });
  if (error?.code === 'EPERM') return t.skip('Loopback listener denied: run node --test tests/wave-1-navigation-browser.test.mjs in a local Mac terminal');
  if (error) throw error;
  const bundle = buildClientBundle(`
    import { createRoot } from 'react-dom/client';
    import { createElement as h } from 'react';
    import { Providers } from './app/app/Providers.tsx';
    import { AppShell } from './components/voom/shell/AppShell.tsx';
    window.fetch = async (url) => new Response(JSON.stringify(String(url).includes('view=badges')
      ? {ownerId: 'navigation-test-owner', attention: {counts: {needsYou: 3, approvals: 1}}}
      : {connection: {connected: false, configured: false}}));
    document.addEventListener('click', event => { if (event.target.closest('a')) event.preventDefault(); });
    const root = createRoot(document.getElementById('root'));
    window.__render = path => {
      history.replaceState(null, '', path);
      root.render(h(Providers, {key: path, initialOwnerId: 'navigation-test-owner', initialDisplayName: 'Ada', initialEmail: 'ada@example.com', initialBusiness: {owner_user_id: 'navigation-test-owner'}},
        h(AppShell, null, h('p', null, 'Existing page'))));
    };
    window.__render('/app/home');
  `);
  const html = withClientBundle(await documentFrom('<div id="root"></div>'), bundle);
  const results = await measureRenderedPages([390, 1280].map(width => ({
    name: String(width), width, height: 900, html,
    evaluate: `(async () => {
      const wait = () => new Promise(r => setTimeout(r,150));
      const paths = ['/app/home', '/app/approvals', '/app/calendar', '/app/content/id', '/app/brand', '/app/settings', '/app/pricing', '/app/linkedin'];
      const rows = [];
      for (const path of paths) {
        window.__render(path); await wait();
        const primary = [...document.querySelectorAll('aside nav[aria-label="Main"] a')];
        const utilities = [...document.querySelectorAll('aside nav[aria-label="Workspace settings"] a')];
        const tabs = [...document.querySelectorAll('nav[aria-label="Mobile primary navigation"] a')];
        const tools = document.querySelector('nav[aria-label="Plan tools"], nav[aria-label="Library views"]');
        rows.push({path, labels: primary.map(el=>el.textContent.trim().replace(/3$/, '').trim()),
          active: [...primary,...utilities].filter(el=>el.getAttribute('aria-current')==='page').map(el=>el.getAttribute('href')),
          tabs: tabs.map(el=>el.textContent.trim()), tools: tools ? [...tools.querySelectorAll('a')].map(el=>el.getAttribute('href')) : [],
          planBadge: primary.find(el=>el.getAttribute('href')==='/app/plan')?.querySelector('[aria-label="3 need you"]')?.textContent,
          overflow: document.documentElement.scrollWidth > innerWidth});
      }
      document.querySelector('button[aria-label="Open navigation"]').click(); await wait();
      const open = document.querySelector('aside').classList.contains('translate-x-0');
      document.querySelector('aside nav[aria-label="Main"] a').click(); await wait();
      return {rows, open, closed: !document.querySelector('aside').classList.contains('translate-x-0')};
    })()`
  })));
  for (const result of results) {
    assert.equal(result.evaluateError, null);
    for (const row of result.evaluate.rows) {
      assert.deepEqual(row.labels, ['Home', 'Plan', 'Create', 'Library', 'Results', 'Brand']);
      assert.deepEqual(row.tabs, ['Home', 'Plan', 'Create', 'Library', 'Results']);
      const expected = {'/app/home':'/app/home', '/app/approvals':'/app/plan', '/app/calendar':'/app/library', '/app/content/id':'/app/library', '/app/brand':'/app/brand', '/app/settings':'/app/settings', '/app/pricing':'/app/settings', '/app/linkedin':'/app/connections'};
      assert.deepEqual(row.active, [expected[row.path]]);
      assert.equal(row.planBadge, '3');
      assert.equal(row.overflow, false);
      if (row.path === '/app/approvals') assert.deepEqual(row.tools, ['/app/plan', '/app/approvals', '/app/mara', '/app/automations']);
      if (row.path === '/app/calendar' || row.path === '/app/content/id') assert.deepEqual(row.tools, ['/app/library', '/app/library?view=calendar']);
    }
    assert.equal(result.evaluate.open, true);
    assert.equal(result.evaluate.closed, true);
  }
});
