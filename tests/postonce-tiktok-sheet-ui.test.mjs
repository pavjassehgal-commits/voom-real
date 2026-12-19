/**
 * TikTok post sheet with PostOnce — the REAL component under the editor
 * harness (controlled hooks, fake network). Proves the direct flow is
 * unchanged, PostOnce is only ever an explicit choice, and no privacy or
 * interaction setting is pre-selected.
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

async function sheet(status, interactionsAvailable = false) {
  const calls = [];
  const ui = editor('components/voom/modals/TikTokPostSheet.tsx', { draftId: 'video-1', onCancel() {}, onPosted() {} }, async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url === '/api/integrations/postonce/status') return response(status);
    if (init.body) return response({ message: 'Confirmed' });
    return response(url.endsWith('?provider=postonce') ? data('Via PostOnce', 'postonce', interactionsAvailable) : data('Direct account'));
  });
  await ui.settle(); await ui.settle();
  const radios = () => { ui.render(); return ui.all().filter((n) => n.type === 'input' && n.props.name === 'tiktok-provider'); };
  const ready = () => { ui.render(); ui.all().find((n) => n.type === 'video').props.onCanPlay({ currentTarget: { duration: 6 } }); ui.render(); };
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
  assert.equal(s.ui.button('Post to TikTok').props.disabled, true, 'nothing pre-selected');
  s.ready(); s.setPrivacy('SELF_ONLY'); s.confirm();
  await s.ui.click('Post to TikTok');
  const [post] = s.calls.filter((c) => c.method === 'POST');
  assert.equal(post.url, '/api/social-drafts/video-1/tiktok-post');
  assert.equal('provider' in post.body, false, 'the direct request body is unchanged');
  s.ui.unmount();
});

test('PostOnce pilot: offered Duet and Stitch ON choices block confirmation until the owner turns both OFF', async () => {
  const s = await sheet({ available: true, connected: true, status: 'connected', username: 'synthetic_creator' }, true);
  s.radios()[1].props.onChange();
  await s.ui.settle(); await s.ui.settle();
  s.ready(); s.setPrivacy('SELF_ONLY'); s.confirm();
  const interaction = (label) => { s.ui.render(); return s.ui.all().find((n) => n.type?.name === 'Check' && n.props.label === label); };
  assert.equal(s.ui.button('Post to TikTok').props.disabled, false);
  for (const label of ['Duet', 'Stitch']) {
    interaction(label).props.onChange(true);
    s.confirm();
    assert.equal(s.ui.button('Post to TikTok').props.disabled, true);
    interaction(label).props.onChange(false);
    s.confirm();
    assert.equal(s.ui.button('Post to TikTok').props.disabled, false);
  }
  assert.equal(s.calls.filter((c) => c.method === 'POST').length, 0);
  await s.ui.click('Post to TikTok');
  const [post] = s.calls.filter((c) => c.method === 'POST');
  assert.deepEqual([post.body.allowDuet, post.body.allowStitch], [false, false]);
  s.ui.unmount();
});

test('PostOnce connected: direct still loads first; PostOnce only by explicit choice, with no defaults', async () => {
  const s = await sheet({ available: true, connected: true, status: 'connected', username: 'synthetic_creator' });
  const [direct, postonce] = s.radios();
  assert.deepEqual([direct.props.checked, postonce.props.checked], [true, false]);
  assert.deepEqual(s.sheetGets(), ['/api/social-drafts/video-1/tiktok-post']);
  postonce.props.onChange();
  await s.ui.settle(); await s.ui.settle();
  assert.deepEqual(s.sheetGets(), ['/api/social-drafts/video-1/tiktok-post', '/api/social-drafts/video-1/tiktok-post?provider=postonce']);
  assert.match(s.ui.text(), /Posting to TikTok through PostOnce as/);
  assert.match(s.ui.text(), /Via PostOnce/);
  assert.match(s.ui.text(), /Duet and Stitch apply to this post\. TikTok\u2019s broader|Duet and Stitch apply to this post\. TikTok's broader/);
  assert.equal(s.ui.button('Post to TikTok').props.disabled, true, 'no privacy, interaction or consent default');
  s.ready();
  assert.equal(s.ui.button('Post to TikTok').props.disabled, true);
  s.setPrivacy('SELF_ONLY');
  assert.equal(s.ui.button('Post to TikTok').props.disabled, true, 'explicit consent still required');
  s.confirm();
  await s.ui.click('Post to TikTok');
  const [post] = s.calls.filter((c) => c.method === 'POST');
  assert.equal(post.body.provider, 'postonce');
  assert.equal(post.body.privacy, 'SELF_ONLY');
  assert.equal(post.body.consent, true);
  assert.deepEqual([post.body.allowComment, post.body.allowDuet, post.body.allowStitch], [false, false, false], 'interactions stay off unless chosen');
  s.ui.unmount();
});
