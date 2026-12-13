/**
 * Draft screens' TikTok connection message (local only, synthetic data):
 * a verified PostOnce connection replaces "TikTok isn't connected" with
 * provider-specific wording; direct readiness is unchanged and is never shown
 * as connected; an unreadable PostOnce status keeps the warning.
 */
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { importApp } from './helpers/rendered-surface.mjs';

const { tikTokConnectionNotice, postOnceTikTokNoticeText } = await import('../lib/postonce/connection-notice.ts');
const { readPostOnceTikTokConnectionForNotice } = await import('../lib/postonce/connect.ts');
const { readinessChecks } = await importApp('lib/voom/create-readiness.ts');
const { CreatePreview } = await importApp('components/voom/create/CreatePreview.tsx');
const { ModalProvider } = await importApp('lib/voom/modal.tsx');

const OWNER = '16d0e9a1-0000-4000-8000-000000000001';
const ENV = {
  POSTONCE_TIKTOK_ROUTING_ENABLED: 'true', POSTONCE_TIKTOK_ADAPTER_ENABLED: 'true',
  POSTONCE_API_KEY: 'po_live_TESTONLY_not_a_real_key_0123456789',
  POSTONCE_EXTERNAL_ID_SECRET: 'synthetic-external-id-secret-0123456789abcdef',
  POSTONCE_CONNECT_REDIRECT_URL: 'https://staging.example.test/api/integrations/postonce/callback',
};
const WORDING = 'Connected through PostOnce as @voom.staging.test. Voom’s direct TikTok connection is not configured.';
const WARNING = /TikTok isn’t connected/;

/** Fake admin client: only the owner-scoped PostOnce connection read is allowed. */
function fakeDb({ row = null, error = null } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      calls.push(table);
      assert.equal(table, 'postonce_tiktok_connections', 'no other table is read');
      const q = {
        select(cols) { assert.equal(cols, 'status,username', 'no credential column is read'); return q; },
        eq(col, value) { assert.deepEqual([col, value], ['owner_user_id', OWNER]); return q; },
        async maybeSingle() { return { data: row, error }; },
      };
      return q;
    },
    rpc() { throw new Error('no RPC may be called'); },
  };
}

const CASES = {
  'direct only': { direct: true, postOnce: { state: 'not_connected' }, kind: 'direct' },
  'PostOnce only': { direct: false, postOnce: { state: 'connected', username: 'voom.staging.test' }, kind: 'postonce' },
  'both': { direct: true, postOnce: { state: 'connected', username: 'voom.staging.test' }, kind: 'direct' },
  'neither': { direct: false, postOnce: { state: 'not_connected' }, kind: 'not_connected' },
  'unreadable PostOnce status': { direct: false, postOnce: { state: 'unreadable' }, kind: 'not_connected' },
};

for (const [name, c] of Object.entries(CASES)) {
  test(`notice decision — ${name}`, () => {
    assert.equal(tikTokConnectionNotice({ directConnected: c.direct, postOnce: c.postOnce }).kind, c.kind);
  });
}

test('notice decision — PostOnce disabled, and unknown direct readiness, change nothing', () => {
  assert.equal(tikTokConnectionNotice({ directConnected: false, postOnce: { state: 'unavailable' } }).kind, 'not_connected');
  assert.equal(tikTokConnectionNotice({ directConnected: false, postOnce: null }).kind, 'not_connected');
  // Direct readiness unreadable: no warning today, and PostOnce never adds a claim about direct TikTok.
  for (const directConnected of [null, undefined]) {
    assert.equal(tikTokConnectionNotice({ directConnected, postOnce: { state: 'connected', username: 'x' } }).kind, 'unknown');
  }
});

test('wording names PostOnce and never implies direct TikTok is connected', () => {
  assert.equal(postOnceTikTokNoticeText('voom.staging.test'), WORDING);
  assert.equal(postOnceTikTokNoticeText('@voom.staging.test'), WORDING);
  assert.equal(postOnceTikTokNoticeText(null), 'Connected through PostOnce. Voom’s direct TikTok connection is not configured.');
});

test('reader: one owner-scoped DB read, no API call, fails closed', async () => {
  let db = fakeDb({ row: { status: 'connected', username: 'voom.staging.test' } });
  assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER, ENV), { state: 'connected', username: 'voom.staging.test' });
  assert.deepEqual(db.calls, ['postonce_tiktok_connections']);

  for (const row of [null, { status: 'reconnect_required', username: 'a' }, { status: 'disconnected', username: 'a' }, { status: 'weird', username: 'a' }]) {
    assert.deepEqual(await readPostOnceTikTokConnectionForNotice(fakeDb({ row }), OWNER, ENV), { state: 'not_connected' });
  }
  assert.deepEqual(await readPostOnceTikTokConnectionForNotice(fakeDb({ error: { message: 'boom' } }), OWNER, ENV), { state: 'unreadable' });
  const throwing = { from() { throw new Error('network'); } };
  assert.deepEqual(await readPostOnceTikTokConnectionForNotice(throwing, OWNER, ENV), { state: 'unreadable' });

  db = fakeDb({ row: { status: 'connected', username: 'x' } });
  assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER, {}), { state: 'unavailable' });
  assert.deepEqual(db.calls, [], 'PostOnce disabled: nothing is read');
});

const draft = (channel) => ({
  id: '4f61e16a-c894-45c1-8ebf-8d5701d5d1d8', contentVersion: 2, timeZone: 'Asia/Dubai', editor: 'social',
  kind: channel === 'tiktok' ? 'tiktok_video' : 'youtube_short', channel,
  typeLabel: channel === 'tiktok' ? 'TikTok Video' : 'YouTube Short', title: 'SYNTHETIC TEST', caption: 'SYNTHETIC TEST caption',
  description: null, hashtags: [], format: '9:16', previewUrl: null, mimeType: 'video/mp4', mediaName: 'synthetic.mp4',
  mediaReady: true, status: 'draft', scheduledAt: null, privacy: null, madeForKids: null, tiktokPrivacy: null, tiktokConsent: false,
});
const render = (record, props) => renderToStaticMarkup(React.createElement(ModalProvider, null,
  React.createElement(CreatePreview, { draft: record, checks: readinessChecks(record), ...props })));

for (const [name, c] of Object.entries(CASES)) {
  test(`Create preview — ${name}`, () => {
    const notice = tikTokConnectionNotice({ directConnected: c.direct, postOnce: c.postOnce });
    const html = render(draft('tiktok'), { connected: c.direct, tikTokNotice: notice });
    assert.equal(html.includes(WORDING), c.kind === 'postonce', 'PostOnce wording only for PostOnce-only');
    assert.equal(WARNING.test(html), c.kind === 'not_connected', 'warning only when nothing verified is connected');
    assert.equal(/>Not connected</.test(html), c.kind === 'not_connected');
  });
}

test('Create preview — a PostOnce notice never affects another channel', () => {
  const notice = { kind: 'postonce', username: 'voom.staging.test' };
  const html = render(draft('youtube'), { connected: false, tikTokNotice: notice });
  assert.match(html, /YouTube isn’t connected/);
  assert.doesNotMatch(html, /PostOnce/);
  // Existing callers that pass no notice behave exactly as before.
  assert.match(render(draft('tiktok'), { connected: false }), WARNING);
});

test('content details page and Create loader read PostOnce only for TikTok without a direct connection', async () => {
  const page = await readFile(new URL('../app/app/(shell)/content/[id]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /item\.channel === "tiktok" && connection && !connection\.connected\s*\?\s*tikTokConnectionNotice\(\{ directConnected: false, postOnce: await readPostOnceTikTokConnectionForNotice\(admin, user\.id\) \}\)/);
  assert.match(page, /const notConnected = connection && !connection\.connected && !viaPostOnce;/);
  assert.match(page, /postOnceTikTokNoticeText\(viaPostOnce\.username\)/);
  const loader = await readFile(new URL('../lib/voom/create-draft.ts', import.meta.url), 'utf8');
  assert.match(loader, /channel === "tiktok"/);
  assert.match(loader, /connected === false \? await readPostOnceTikTokConnectionForNotice\(admin, ownerId\) : null/);
  const readiness = await readFile(new URL('../lib/social/readiness.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(readiness, /postonce/i, 'shared readiness stays direct-only');
});
