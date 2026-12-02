import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:net';
import { documentFrom, measureRenderedPages, withClientBundle } from './helpers/rendered-surface.mjs';
import { buildClientBundle } from './helpers/client-bundle.mjs';

const bundle = buildClientBundle(`
  import { createRoot } from 'react-dom/client';
  import { createElement as h, useEffect } from 'react';
  import { Providers } from './app/app/Providers.tsx';
  import { OnboardingWizard } from './components/voom/onboarding/OnboardingWizard.tsx';
  import { useVoomActions, useVoomState } from './lib/voom/store.tsx';
  window.__requests = [];
  window.fetch = async (url) => {
    window.__requests.push(String(url));
    if (String(url).includes('/linkedin/status')) {
      if (window.__status === 'failed') return new Response('{}', {status: 503});
      return new Response(JSON.stringify({connection: {configured: window.__status !== 'unconfigured', connected: window.__status === 'connected'}}));
    }
    return new Response(JSON.stringify({connection: {configured: true, connected: false}}));
  };
  function Expose() {
    const actions = useVoomActions();
    const state = useVoomState();
    useEffect(() => { actions.setOnboardStep(10); }, [actions.setOnboardStep]);
    window.__selected = state.onboard.channels;
    return null;
  }
  createRoot(document.getElementById('root')).render(h(Providers,
    {initialDisplayName: 'Sam', initialEmail: 'sam@example.com', initialBusiness: null},
    h(Expose), h(OnboardingWizard, {completedOnServer: false})));
`);
const html = withClientBundle(await documentFrom('<div id="root"></div>'), bundle);

test('LinkedIn setup selection and real status states work on desktop and phone without publishing', async (t) => {
  const listenerError = await new Promise(resolve => {
    const server = createServer();
    server.once('error', resolve);
    server.listen(0, '127.0.0.1', () => server.close(() => resolve(null)));
  });
  if (listenerError?.code === 'EPERM') return t.skip('Local browser harness blocked: loopback listener denied (EPERM)');
  if (listenerError) throw listenerError;
  const scenarios = ['disconnected', 'connected', 'unconfigured', 'failed'].map((status, i) => ({
    name: status, width: i % 2 ? 390 : 1280, height: 900, html,
    onDocumentStart: `window.__status = ${JSON.stringify(status)}`,
    evaluate: `(async () => {
      for (let n=0; n<100 && !document.body.innerText.includes('Which channels should MARA plan for?'); n++) await new Promise(r=>setTimeout(r,20));
      await new Promise(r=>setTimeout(r,200));
      const option = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === 'LinkedIn');
      if (!option) throw new Error('LinkedIn option missing');
      const enabled = !option.disabled;
      option.click(); await new Promise(r=>setTimeout(r,30));
      const selected = [...window.__selected];
      option.click(); await new Promise(r=>setTimeout(r,30));
      return {enabled, selected, deselected: [...window.__selected], text: document.body.innerText, requests: window.__requests};
    })()`
  }));
  let results;
  try { results = await measureRenderedPages(scenarios); }
  catch (error) {
    if (error.code === "EPERM" && error.syscall === "listen") return t.skip("Local browser harness blocked: loopback listener denied (EPERM)");
    throw error;
  }
  for (const result of results) {
    assert.equal(result.evaluateError, null);
    const view = result.evaluate;
    assert.equal(view.enabled, true);
    assert.ok(view.selected.includes('LinkedIn'));
    assert.ok(!view.deselected.includes('LinkedIn'));
    assert.match(view.text, /Text posts to your personal LinkedIn profile/);
    assert.doesNotMatch(view.text, /Coming soon/);
    assert.ok(view.requests.includes('/api/integrations/linkedin/status'));
    assert.ok(view.requests.every(url => url.endsWith('/status')), 'no writes or authorization requests');
    if (result.name === 'connected') assert.match(view.text, /\nConnected\n/);
    else assert.doesNotMatch(view.text, /\nConnected\n/);
    if (result.name === 'unconfigured') assert.match(view.text, /Not configured on this server yet/);
    if (['disconnected', 'failed'].includes(result.name)) assert.match(view.text, /Connect after setup from the LinkedIn page/);
  }
});
