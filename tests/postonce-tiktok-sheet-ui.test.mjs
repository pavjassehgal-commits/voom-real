/**
 * TikTok post sheet — the REAL component under the editor harness (controlled
 * hooks, fake network). Proves the single customer flow (Phase 4B / B4):
 * there is no provider picker, the connected account that will receive the
 * post is always shown, the direct account wins whenever it is connected, a
 * connected alternative is only ever an explicit customer action, no privacy
 * or interaction setting is pre-selected, and the provider field still rides
 * along on the request so operators keep their routing truth.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { editor } from './helpers/editor-harness.mjs';

const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const data = (nickname, provider, interactionsAvailable = false) => ({
  ...(provider ? { provider } : {}),
  creator: { nickname, username: 'synthetic_creator', avatarUrl: null, privacyOptions: ['FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
    commentDisabled: false, duetDisabled: !interactionsAvailable, stitchDisabled: !interactionsAvailable, maxVideoPostDurationSec: 60 },
  appAudited: false, caption: 'Reviewed caption', scheduledAt: null, settings: null, contentVersion: 7,
  video: { previewUrl: 'https://example.invalid/private.mp4', mimeType: 'video/mp4', displayName: 'Private clip', publishable: true },
});

async function sheet(status, interactionsAvailable = false, { directConnected = true, directError = null } = {}) {
  const calls = [];
  const ui = editor('components/voom/modals/TikTokPostSheet.tsx', { draftId: 'video-1', onCancel() {}, onPosted() {} }, async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url === '/api/integrations/tiktok/status') return response({ connection: { connected: directConnected, configured: true } });
    if (url === '/api/integrations/postonce/status') return response(status);
    if (init.body) return response({ message: 'Confirmed' });
    if (url.endsWith('?provider=postonce')) return response(data('Connected alt account', 'postonce', interactionsAvailable));
    if (directError) return response({ error: directError.message }, directError.status);
    return response(data('Direct account'));
  });
  await ui.settle(); await ui.settle();
  const radios = () => { ui.render(); return ui.all().filter((n) => n.type === 'input' && n.props.name === 'tiktok-provider'); };
  const ready = () => { ui.render(); ui.all().find((n) => n.props.onCanPlay).props.onCanPlay({ currentTarget: { duration: 6 } }); ui.render(); };
  const setPrivacy = (value) => { ui.render(); ui.all().find((n) => n.type === 'select').props.onChange({ target: { value } }); ui.render(); };
  const confirm = () => { ui.render(); ui.all().find((n) => String(n.props.label).startsWith("I've reviewed this video")).props.onChange(true); ui.render(); };
  const sheetGets = () => calls.filter((c) => c.url.startsWith('/api/social-drafts/') && c.method === 'GET').map((c) => c.url);
  return { ui, calls, radios, ready, setPrivacy, confirm, sheetGets };
}

test('PostOnce unavailable: the direct sheet is unchanged (no switch, no provider field)', async () => {
  const s = await sheet({ available: false, connected: false, status: null, username: null });
  assert.equal(s.radios().length, 0);
  assert.deepEqual(s.sheetGets(), ['/api/social-drafts/video-1/tiktok-post']);
  assert.match(s.ui.text(), /Direct account/);
  assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, true, 'nothing pre-selected');
  s.ready(); s.setPrivacy('SELF_ONLY'); s.confirm();
  await s.ui.click('Slide to post to TikTok');
  const [post] = s.calls.filter((c) => c.method === 'POST');
  assert.equal(post.url, '/api/social-drafts/video-1/tiktok-post');
  assert.equal('provider' in post.body, false, 'the direct request body is unchanged');
  s.ui.unmount();
});

test('Pilot guard: offered Duet and Stitch ON choices block confirmation until the owner turns both OFF', async () => {
  // Direct TikTok is not connected, so the connected alternative serves the
  // sheet automatically — still with no picker and no pre-selected choices.
  const s = await sheet({ available: true, connected: true, status: 'connected', username: 'synthetic_creator' }, true, { directConnected: false });
  assert.equal(s.radios().length, 0, 'no provider picker exists');
  s.ready(); s.setPrivacy('SELF_ONLY'); s.confirm();
  const interaction = (label) => { s.ui.render(); return s.ui.all().find((n) => n.type?.name === 'Check' && n.props.label === label); };
  assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, false);
  for (const label of ['Duet', 'Stitch']) {
    interaction(label).props.onChange(true);
    s.confirm();
    assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, true);
    interaction(label).props.onChange(false);
    s.confirm();
    assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, false);
  }
  assert.equal(s.calls.filter((c) => c.method === 'POST').length, 0);
  await s.ui.click('Slide to post to TikTok');
  const [post] = s.calls.filter((c) => c.method === 'POST');
  assert.deepEqual([post.body.allowDuet, post.body.allowStitch], [false, false]);
  s.ui.unmount();
});

test('Direct connected: the direct account loads with no picker; a connected alternative is only an explicit action', async () => {
  const s = await sheet({ available: true, connected: true, status: 'connected', username: 'synthetic_creator' });
  // Default: direct account, even though an alternative is connected.
  assert.equal(s.radios().length, 0, 'no provider picker exists');
  assert.deepEqual(s.sheetGets(), ['/api/social-drafts/video-1/tiktok-post']);
  assert.match(s.ui.text(), /Posting to TikTok as/);
  assert.match(s.ui.text(), /Direct account/);
  assert.doesNotMatch(s.ui.text(), /PostOnce|direct TikTok/i, 'no plumbing in customer copy');
  assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, true, 'no privacy, interaction or consent default');
  s.ready();
  assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, true);
  s.setPrivacy('SELF_ONLY');
  assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, true, 'explicit consent still required');
  s.confirm();
  await s.ui.click('Slide to post to TikTok');
  const [post] = s.calls.filter((c) => c.method === 'POST');
  assert.equal('provider' in post.body, false, 'the direct request body is unchanged');
  assert.equal(post.body.privacy, 'SELF_ONLY');
  assert.equal(post.body.consent, true);
  assert.deepEqual([post.body.allowComment, post.body.allowDuet, post.body.allowStitch], [false, false, false], 'interactions stay off unless chosen');
  s.ui.unmount();
});

test('Direct unavailable: the connected account is offered as one obvious action — never an automatic switch', async () => {
  const s = await sheet(
    { available: true, connected: true, status: 'connected', username: 'synthetic_creator' },
    false,
    { directError: { message: 'Connect your TikTok account to post this video.', status: 409 } },
  );
  // The direct path failed; the sheet offers the connected account explicitly.
  assert.match(s.ui.text(), /Connect your TikTok account to post this video\./);
  assert.match(s.ui.text(), /Your TikTok account \(@synthetic_creator\) is connected to Voom\./);
  const offer = s.ui.button('Continue with @synthetic_creator');
  assert.ok(offer, 'the next action is one obvious button');
  assert.deepEqual(s.sheetGets(), ['/api/social-drafts/video-1/tiktok-post'], 'nothing switched on its own');
  assert.doesNotMatch(s.ui.text(), /PostOnce/i, 'the offer never names the plumbing');
  // Explicit customer action loads the connected account and shows it.
  await s.ui.click('Continue with @synthetic_creator');
  await s.ui.settle(); await s.ui.settle();
  assert.deepEqual(s.sheetGets(), [
    '/api/social-drafts/video-1/tiktok-post',
    '/api/social-drafts/video-1/tiktok-post?provider=postonce',
  ]);
  assert.match(s.ui.text(), /Posting to TikTok as/);
  assert.match(s.ui.text(), /Connected alt account/);
  assert.doesNotMatch(s.ui.text(), /PostOnce/i, 'no plumbing after the switch either');
  // Consent and pilot guards still apply on the alternative path.
  s.ready(); s.setPrivacy('SELF_ONLY'); s.confirm();
  assert.equal(s.ui.button('Slide to post to TikTok').props.disabled, false);
  await s.ui.click('Slide to post to TikTok');
  const [post] = s.calls.filter((c) => c.method === 'POST');
  assert.equal(post.body.provider, 'postonce', 'operators keep the routing truth on the request');
  assert.equal(post.body.privacy, 'SELF_ONLY');
  assert.equal(post.body.consent, true);
  s.ui.unmount();
});
