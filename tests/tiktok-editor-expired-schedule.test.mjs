import assert from 'node:assert/strict';
import test from 'node:test';
import { editor } from './helpers/editor-harness.mjs';

// Real SocialEditorModal + handlers with controlled hooks and a fake network.
// "Review TikTok post" must:
//  - with NO unsaved edits: write nothing; re-read the stored draft and open the
//    sheet only if it still matches the editor at the same version (re-saving an
//    approved post would re-queue a version PostOnce may already have, which the
//    database refuses and never re-arms);
//  - with unsaved edits: save them first (version-checked), never discard them;
//  - never resubmit the stored (possibly expired) TikTok time;
//  - never approve: the sheet's own confirmation is the only approval.
// Server-side behaviour: tiktok-provider.test.mjs, postonce-tiktok-integration.test.mjs.

const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const PAST = '2026-12-11T21:32:27.575Z';
const FUTURE = '2035-01-01T22:30:42.123Z';
const ID = '4f61e16a-c894-45c1-8ebf-8d5701d5d1d8';

function tiktokDraft(over = {}) {
  return {
    id: ID, channel: 'tiktok', kind: 'tiktok_video', title: 'Synthetic', caption: 'Synthetic caption',
    script: [], status: 'approved', scheduledAt: PAST, contentVersion: 3, publishStateLabel: 'Approved',
    asset: { displayName: 'clip.mp4', mimeType: 'video/mp4' },
    // A previously attempted PostOnce post: version 3 already reached PostOnce and failed.
    queueFailureMessage: 'PostOnce refused this post.',
    tiktokPost: { settings: { privacy: 'SELF_ONLY' }, creatorNickname: 'voom.staging.test', declaration: 'music', consentedAt: PAST },
    ...over,
  };
}

/** `state.server` is the stored draft; tests may change it to simulate another tab. */
function open(initial) {
  const state = { server: structuredClone(initial), failRead: false };
  const requests = [];
  const ui = editor('components/voom/modals/SocialEditorModal.tsx', { draftId: initial.id }, async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ url, method, body });
    if (method === 'GET') {
      if (state.failRead) return response({ error: 'down' }, 503);
      return response({ draft: state.server });
    }
    if (method === 'PATCH') {
      if (body.contentVersion !== state.server.contentVersion) return response({ error: 'This content changed. Reload it.' }, 409);
      state.server = { ...state.server, title: body.title, caption: body.caption, contentVersion: state.server.contentVersion + 1,
        ...(body.decision ? { status: body.decision } : {}) };
      return response({ draft: state.server });
    }
    throw new Error('unexpected ' + method + ' ' + url);
  });
  const writes = () => requests.filter(r => r.method !== 'GET');
  const reads = () => requests.filter(r => r.method === 'GET').length;
  return { ui, state, requests, writes, reads };
}
const sheetOpen = ui => Boolean(ui.all().find(n => n.props.title === 'Post to TikTok'));
const closeSheet = ui => { ui.all().find(n => n.props.title === 'Post to TikTok').props.onClose(); ui.render(); };

test('clean, previously attempted PostOnce draft: opens the sheet with NO write, after re-reading the stored draft', async () => {
  const { ui, writes, reads } = open(tiktokDraft());
  await ui.settle();
  const before = reads();
  await ui.click('Review TikTok post');
  assert.ok(sheetOpen(ui), 'the owner reaches the sheet to choose Post now or Schedule and reconfirm settings');
  assert.deepEqual(writes(), [], 'no save, no approval, no queue write before confirmation');
  assert.equal(reads(), before + 1, 'the stored draft was re-read, not trusted from the client');
  ui.unmount();
});

test('clean first confirmation (no stored consent, draft status) opens the same way', async () => {
  const { ui, writes } = open(tiktokDraft({ status: 'draft', tiktokPost: null, queueFailureMessage: null, publishStateLabel: 'Draft' }));
  await ui.settle();
  await ui.click('Post to TikTok…');
  assert.ok(sheetOpen(ui));
  assert.deepEqual(writes(), []);
  ui.unmount();
});

test('dirty caption: the edit is saved first (version-checked, no stored time, no decision), then the sheet opens', async () => {
  const { ui, state, writes } = open(tiktokDraft());
  await ui.settle();
  ui.change('Caption', 'Edited caption');
  await ui.click('Review TikTok post');
  assert.equal(writes().length, 1);
  const patch = writes()[0].body;
  assert.equal(patch.caption, 'Edited caption', 'the unsaved edit is kept, never discarded');
  assert.equal(patch.contentVersion, 3);
  assert.equal('scheduledAt' in patch, false, 'the stored (expired) time is not resubmitted');
  assert.equal('decision' in patch, false, 'saving never approves');
  assert.equal(state.server.contentVersion, 4, 'the edit is a new version; the attempted version 3 is never reused');
  assert.ok(sheetOpen(ui));
  ui.unmount();
});

test('dirty edit with a stale version: the save is refused, the edit stays in the editor, no sheet', async () => {
  const { ui, state, writes } = open(tiktokDraft());
  await ui.settle();
  ui.change('Caption', 'My unsaved caption');
  state.server = { ...state.server, contentVersion: 5, caption: 'Changed in another tab' };
  await ui.click('Review TikTok post');
  assert.equal(writes().length, 1);
  assert.equal(sheetOpen(ui), false);
  assert.equal(ui.field('Caption').props.value, 'My unsaved caption', 'nothing typed is lost');
  assert.match(ui.text(), /changed/i);
  ui.unmount();
});

for (const [label, change] of [
  ['caption edited in another tab', s => ({ ...s, caption: 'Changed elsewhere', contentVersion: 4 })],
  ['media replaced in another tab (new version, same text)', s => ({ ...s, asset: { displayName: 'other.mp4', mimeType: 'video/mp4' }, contentVersion: 4 })],
  ['approval withdrawn in another tab (same version)', s => ({ ...s, status: 'draft', publishStateLabel: 'Draft' })],
  ['rescheduled in another tab', s => ({ ...s, scheduledAt: FUTURE, contentVersion: 4 })],
]) test(`clean editor but stale stored draft (${label}): no sheet, no write, the editor shows the latest saved version`, async () => {
  const { ui, state, writes } = open(tiktokDraft());
  await ui.settle();
  state.server = change(state.server);
  await ui.click('Review TikTok post');
  assert.equal(sheetOpen(ui), false, 'a client-side clean flag is not proof the server is unchanged');
  assert.deepEqual(writes(), []);
  assert.match(ui.text(), /changed since you opened it/);
  await ui.settle();
  assert.equal(ui.field('Caption').props.value, state.server.caption, 'reloaded from the server');
  // After reloading, a second attempt opens on the latest version, still with no write.
  await ui.click(state.server.tiktokPost ? 'Review TikTok post' : 'Post to TikTok…');
  assert.ok(sheetOpen(ui));
  assert.deepEqual(writes(), []);
  ui.unmount();
});

test('clean editor whose re-read fails: no sheet, no write, a plain retry message', async () => {
  const { ui, state, writes } = open(tiktokDraft());
  await ui.settle();
  state.failRead = true;
  await ui.click('Review TikTok post');
  assert.equal(sheetOpen(ui), false);
  assert.deepEqual(writes(), []);
  assert.match(ui.text(), /couldn.t check the saved post. Nothing was changed/);
  ui.unmount();
});

test('repeated opening and closing of the sheet never writes, never approves', async () => {
  const { ui, writes } = open(tiktokDraft());
  await ui.settle();
  for (let attempt = 1; attempt <= 3; attempt++) {
    await ui.click('Review TikTok post');
    assert.ok(sheetOpen(ui), `attempt ${attempt} opens the sheet`);
    closeSheet(ui);
    assert.equal(sheetOpen(ui), false);
  }
  assert.deepEqual(writes(), []);
  ui.unmount();
});

test('direct TikTok draft (consent for the creator\'s own TikTok connection) behaves the same: clean opens without a write', async () => {
  const { ui, writes } = open(tiktokDraft({ queueFailureMessage: null, scheduledAt: FUTURE,
    tiktokPost: { settings: { privacy: 'SELF_ONLY' }, creatorNickname: 'Direct creator', declaration: 'music', consentedAt: PAST } }));
  await ui.settle();
  await ui.click('Review TikTok post');
  assert.ok(sheetOpen(ui));
  assert.deepEqual(writes(), []);
  ui.unmount();
});

test('Save draft and Move back to draft still write (and never resend the stored TikTok time)', async () => {
  let { ui, writes } = open(tiktokDraft({ scheduledAt: FUTURE }));
  await ui.settle();
  await ui.click('Save draft');
  assert.equal(writes().length, 1);
  assert.equal('scheduledAt' in writes()[0].body, false);
  ui.unmount();
  ({ ui, writes } = open(tiktokDraft()));
  await ui.settle();
  await ui.click('Move back to draft');
  assert.equal(writes()[0].body.decision, 'draft');
  assert.equal('scheduledAt' in writes()[0].body, false);
  ui.unmount();
});

test('other channels are unchanged: YouTube still submits its own schedule field, expired or not', async () => {
  for (const scheduledAt of [PAST, FUTURE]) {
    const draft = { id: 'video-1', channel: 'youtube', kind: 'youtube_video', title: 'Video', caption: 'Caption', description: 'Description', script: [],
      status: 'draft', scheduledAt, contentVersion: 7, privacy: 'unlisted', madeForKids: false, publishStateLabel: 'Draft', asset: null };
    const { ui, writes } = open(draft);
    await ui.settle();
    assert.ok(ui.field('Schedule (optional)'));
    await ui.click('Save draft');
    assert.equal(writes()[0].body.scheduledAt, scheduledAt, 'the YouTube editor still sends (and the server still validates) its schedule');
    ui.unmount();
  }
});
