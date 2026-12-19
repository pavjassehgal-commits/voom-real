/**
 * Draft screens' TikTok connection message (local only, synthetic data):
 * - PostOnce counts as ready only when adapter/routing are enabled, the owner's
 *   connection row is "connected", AND the workspace has an active (non-revoked)
 *   release row (via readPostOnceTikTokSummary + hasPostOnceTikTokRelease).
 * - A connected-but-inactive workspace never displays Ready and explains that
 *   TikTok publishing through PostOnce is not active for that workspace yet.
 * - Direct TikTok "not configured" is distinguished from "configured, but not
 *   connected", and tenant/business isolation is enforced on every read.
 */
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { importApp } from './helpers/rendered-surface.mjs';

const {
  canConnectTikTok,
  postOnceInactiveNoticeText,
  postOnceReconnectNoticeText,
  postOnceTikTokNoticeText,
  tikTokConnectionNotice,
  tikTokNotConnectedNoticeText,
} = await import('../lib/postonce/connection-notice.ts');
const { isPostOnceTikTokAvailable } = await import('../lib/postonce/config.ts');
const { readPostOnceTikTokConnectionForNotice } = await import('../lib/postonce/connect.ts');
const { hasPostOnceTikTokRelease, readPostOnceTikTokSummary } = await import('../lib/postonce/in-flight.ts');
const { readinessChecks } = await importApp('lib/voom/create-readiness.ts');
const { CreatePreview } = await importApp('components/voom/create/CreatePreview.tsx');
const { ModalProvider } = await importApp('lib/voom/modal.tsx');

const OWNER_A = '16d0e9a1-0000-4000-8000-000000000001';
const BIZ_A = '26d0e9a1-0000-4000-8000-000000000001';
const OWNER_B = '16d0e9a1-0000-4000-8000-000000000002';
const BIZ_B = '26d0e9a1-0000-4000-8000-000000000002';

const ENV = {
  POSTONCE_TIKTOK_ROUTING_ENABLED: 'true',
  POSTONCE_TIKTOK_ADAPTER_ENABLED: 'true',
  POSTONCE_API_KEY: 'po_live_TESTONLY_not_a_real_key_0123456789',
  POSTONCE_EXTERNAL_ID_SECRET: 'synthetic-external-id-secret-0123456789abcdef',
  POSTONCE_CONNECT_REDIRECT_URL: 'https://staging.example.test/api/integrations/postonce/callback',
};

const ALLOWED_COLS = {
  businesses: 'id',
  postonce_tiktok_connections: 'business_id,status,username',
  postonce_tiktok_business_releases: 'business_id,owner_user_id,daily_send_limit,revoked_at',
};

/** Multi-tenant fake admin client enforcing allowed tables, columns, and filters. */
function makeDb({ businesses = [], connections = [], releases = [], errors = {}, throwOn = null } = {}) {
  const tables = {
    businesses,
    postonce_tiktok_connections: connections,
    postonce_tiktok_business_releases: releases,
  };
  const calls = [];
  return {
    calls,
    from(table) {
      calls.push(table);
      assert.ok(table in tables, `unexpected table read: ${table}`);
      if (throwOn === table || throwOn === '*') throw new Error(`boom:${table}`);
      const filters = [];
      let selected = null;
      const q = {
        select(cols) {
          assert.equal(cols, ALLOWED_COLS[table], `unexpected columns for ${table}: ${cols}`);
          selected = cols;
          return q;
        },
        eq(col, value) { filters.push(['eq', col, value]); return q; },
        is(col, value) { filters.push(['is', col, value]); return q; },
        async maybeSingle() {
          if (errors[table]) return { data: null, error: errors[table] };
          const matches = tables[table].filter((row) =>
            filters.every(([op, col, val]) => (op === 'eq' ? row[col] === val : row[col] === val)),
          );
          assert.ok(matches.length <= 1, `maybeSingle expected <=1 row on ${table}`);
          if (!matches.length) return { data: null, error: null };
          const cols = selected.split(',');
          const projected = Object.fromEntries(cols.map((c) => [c, matches[0][c] ?? null]));
          return { data: projected, error: null };
        },
      };
      return q;
    },
    rpc() { throw new Error('no RPC may be called for read-only notice'); },
  };
}

async function resolveFromDb(db, ownerId, env = ENV, { directConfigured = false, businessId } = {}) {
  const postOnceAvailable = isPostOnceTikTokAvailable(env);
  const [postOnce, postOnceReleased] = await Promise.all([
    readPostOnceTikTokSummary(db, ownerId, postOnceAvailable, businessId),
    hasPostOnceTikTokRelease(db, ownerId, postOnceAvailable, businessId),
  ]);
  return {
    postOnce,
    postOnceReleased,
    notice: tikTokConnectionNotice({
      directConnected: false,
      directConfigured,
      postOnce,
      postOnceAvailable,
      postOnceReleased,
    }),
  };
}

test('notice decision covers active, inactive, revoked/unreleased, reconnect, disabled, unreadable and unknown', () => {
  assert.deepEqual(
    tikTokConnectionNotice({ directConnected: true, directConfigured: true, postOnce: { state: 'inactive', username: 'x' }, postOnceReleased: false }),
    { kind: 'direct' },
  );
  assert.deepEqual(
    tikTokConnectionNotice({ directConnected: true, directConfigured: true, postOnce: { state: 'connected', username: 'x' }, postOnceReleased: true }),
    { kind: 'direct' },
  );
  for (const directConnected of [null, undefined]) {
    assert.deepEqual(
      tikTokConnectionNotice({ directConnected, directConfigured: false, postOnce: { state: 'connected', username: 'x' }, postOnceReleased: true }),
      { kind: 'unknown' },
    );
  }
  assert.deepEqual(
    tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'connected', username: 'acme' }, postOnceReleased: true, postOnceAvailable: true }),
    { kind: 'postonce', username: 'acme', directConfigured: false },
  );
  // Connected row without release (false or omitted) fails closed to postonce_inactive.
  for (const postOnceReleased of [false, null, undefined]) {
    assert.equal(
      tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'connected', username: 'acme' }, postOnceReleased, postOnceAvailable: true }).kind,
      'postonce_inactive',
    );
  }
  // Inactive summary stays inactive even if a concurrent release read returned true.
  assert.equal(
    tikTokConnectionNotice({ directConnected: false, directConfigured: true, postOnce: { state: 'inactive', username: 'acme' }, postOnceReleased: true, postOnceAvailable: true }).kind,
    'postonce_inactive',
  );
  // Reconnect requires active release; revoked/unreleased downgrades to inactive.
  assert.equal(
    tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'reconnect_required', username: 'acme' }, postOnceReleased: true, postOnceAvailable: true }).kind,
    'postonce_reconnect',
  );
  assert.equal(
    tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'reconnect_required', username: 'acme' }, postOnceReleased: false, postOnceAvailable: true }).kind,
    'postonce_inactive',
  );
  // Disabled adapter/routing beats a stale connected summary.
  assert.deepEqual(
    tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'connected', username: 'acme' }, postOnceReleased: true, postOnceAvailable: false }),
    { kind: 'not_connected', directConfigured: false, postOnceState: 'unavailable', postOnceEligible: false },
  );
  assert.deepEqual(
    tikTokConnectionNotice({ directConnected: false, directConfigured: true, postOnce: { state: 'unreadable' }, postOnceReleased: false, postOnceAvailable: true }),
    { kind: 'not_connected', directConfigured: true, postOnceState: 'unreadable', postOnceEligible: false },
  );
  assert.deepEqual(
    tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'not_connected' }, postOnceReleased: true, postOnceAvailable: true }),
    { kind: 'not_connected', directConfigured: false, postOnceState: 'not_connected', postOnceEligible: true },
  );
});

test('wording is provider-neutral: account identity, the next action, and the not-active promise', () => {
  assert.equal(
    postOnceTikTokNoticeText('voom.staging.test'),
    'Connected as @voom.staging.test — your TikTok account is ready to publish.',
  );
  assert.equal(
    postOnceTikTokNoticeText('@voom.staging.test'),
    'Connected as @voom.staging.test — your TikTok account is ready to publish.',
  );
  assert.equal(
    postOnceTikTokNoticeText(null),
    'Connected — your TikTok account is ready to publish.',
  );
  assert.equal(
    postOnceInactiveNoticeText('voom.staging.test'),
    'Connected as @voom.staging.test, but TikTok publishing isn’t active for this workspace yet — scheduled videos won’t be sent until it is.',
  );
  assert.equal(
    postOnceReconnectNoticeText('voom.staging.test'),
    'Your TikTok connection as @voom.staging.test needs to be reconnected before Voom can publish.',
  );

  // Every connectable state names the same next action, whatever the plumbing.
  assert.match(
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: true, postOnceState: 'unavailable', postOnceEligible: false }),
    /Connect your TikTok account to publish/,
  );
  assert.match(
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: false, postOnceState: 'not_connected', postOnceEligible: true }),
    /Connect your TikTok account to publish/,
  );
  assert.match(
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: false, postOnceState: 'unavailable', postOnceEligible: false }),
    /TikTok publishing isn’t available yet/,
  );
  assert.match(
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: false, postOnceState: 'not_connected', postOnceEligible: false }),
    /isn’t active for this workspace yet[\s\S]*won’t be sent until it is/,
  );
  assert.match(
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: false, postOnceState: 'unreadable', postOnceEligible: false }),
    /couldn’t check your TikTok connection/,
  );
  assert.match(
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: null, postOnceState: 'unavailable', postOnceEligible: false }),
    /You can still prepare and approve this post, but Voom can’t publish it until the account is connected/,
  );

  // No provider plumbing leaks into any customer sentence.
  const customerSentences = [
    postOnceTikTokNoticeText('voom.staging.test'),
    postOnceInactiveNoticeText('voom.staging.test'),
    postOnceReconnectNoticeText('voom.staging.test'),
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: true, postOnceState: 'unavailable', postOnceEligible: false }),
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: false, postOnceState: 'not_connected', postOnceEligible: true }),
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: false, postOnceState: 'unavailable', postOnceEligible: false }),
    tikTokNotConnectedNoticeText({ kind: 'not_connected', directConfigured: false, postOnceState: 'unreadable', postOnceEligible: false }),
  ];
  for (const sentence of customerSentences) {
    assert.doesNotMatch(sentence, /PostOnce|direct TikTok/i, `customer copy must not name plumbing: ${sentence}`);
    assert.doesNotMatch(sentence, /is configured|not configured/i, `customer copy must not expose adapter config: ${sentence}`);
  }

  assert.equal(canConnectTikTok({ kind: 'postonce_inactive', username: 'x', directConfigured: false }), false);
  assert.equal(canConnectTikTok({ kind: 'postonce_inactive', username: 'x', directConfigured: true }), true);
  assert.equal(canConnectTikTok({ kind: 'postonce_reconnect', username: 'x', directConfigured: false }), true);
  assert.equal(canConnectTikTok({ kind: 'not_connected', directConfigured: false, postOnceState: 'unavailable', postOnceEligible: false }), false);
  assert.equal(canConnectTikTok({ kind: 'not_connected', directConfigured: false, postOnceState: 'not_connected', postOnceEligible: true }), true);
  assert.equal(canConnectTikTok({ kind: 'not_connected', directConfigured: true, postOnceState: 'unavailable', postOnceEligible: false }), true);
});

test('readers: active, inactive (missing release / bad limit), revoked, disconnected, reconnect, disabled adapter/routing, unreadable', async () => {
  const baseBusinesses = [{ id: BIZ_A, owner_user_id: OWNER_A }];
  const activeRelease = [{ business_id: BIZ_A, owner_user_id: OWNER_A, daily_send_limit: 3, revoked_at: null }];
  const connectedConn = [{ business_id: BIZ_A, owner_user_id: OWNER_A, status: 'connected', username: 'voom.staging.test' }];

  // Active
  {
    const db = makeDb({ businesses: baseBusinesses, connections: connectedConn, releases: activeRelease });
    const res = await resolveFromDb(db, OWNER_A, ENV, { directConfigured: false });
    assert.deepEqual(res.notice, { kind: 'postonce', username: 'voom.staging.test', directConfigured: false });
    assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER_A, ENV), { state: 'connected', username: 'voom.staging.test' });
  }

  // Connected but no release row -> inactive
  {
    const db = makeDb({ businesses: baseBusinesses, connections: connectedConn, releases: [] });
    const res = await resolveFromDb(db, OWNER_A, ENV);
    assert.equal(res.postOnce.state, 'inactive');
    assert.equal(res.postOnceReleased, false);
    assert.equal(res.notice.kind, 'postonce_inactive');
    assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER_A, ENV), { state: 'inactive', username: 'voom.staging.test' });
  }

  // Connected with revoked release row -> inactive
  {
    const db = makeDb({
      businesses: baseBusinesses,
      connections: connectedConn,
      releases: [{ business_id: BIZ_A, owner_user_id: OWNER_A, daily_send_limit: 3, revoked_at: '2026-12-18T00:00:00Z' }],
    });
    const res = await resolveFromDb(db, OWNER_A, ENV);
    assert.equal(res.notice.kind, 'postonce_inactive');
    assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER_A, ENV), { state: 'inactive', username: 'voom.staging.test' });
  }

  // Connected with out-of-range daily_send_limit -> inactive
  for (const daily_send_limit of [0, 11, -1]) {
    const db = makeDb({
      businesses: baseBusinesses,
      connections: connectedConn,
      releases: [{ business_id: BIZ_A, owner_user_id: OWNER_A, daily_send_limit, revoked_at: null }],
    });
    assert.equal((await resolveFromDb(db, OWNER_A, ENV)).notice.kind, 'postonce_inactive');
  }

  // Reconnect required: with active release -> postonce_reconnect; with revoked -> postonce_inactive
  {
    const conn = [{ business_id: BIZ_A, owner_user_id: OWNER_A, status: 'reconnect_required', username: 'voom.staging.test' }];
    const activeDb = makeDb({ businesses: baseBusinesses, connections: conn, releases: activeRelease });
    assert.equal((await resolveFromDb(activeDb, OWNER_A, ENV)).notice.kind, 'postonce_reconnect');
    const revokedDb = makeDb({
      businesses: baseBusinesses,
      connections: conn,
      releases: [{ business_id: BIZ_A, owner_user_id: OWNER_A, daily_send_limit: 3, revoked_at: '2026-12-18T00:00:00Z' }],
    });
    assert.equal((await resolveFromDb(revokedDb, OWNER_A, ENV)).notice.kind, 'postonce_inactive');
  }

  // Disconnected / missing / unknown connection status
  for (const connections of [
    [],
    [{ business_id: BIZ_A, owner_user_id: OWNER_A, status: 'disconnected', username: 'a' }],
    [{ business_id: BIZ_A, owner_user_id: OWNER_A, status: 'weird', username: 'a' }],
  ]) {
    const db = makeDb({ businesses: baseBusinesses, connections, releases: activeRelease });
    const res = await resolveFromDb(db, OWNER_A, ENV);
    assert.deepEqual(res.notice, { kind: 'not_connected', directConfigured: false, postOnceState: 'not_connected', postOnceEligible: true });
    assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER_A, ENV), { state: 'not_connected' });
  }

  // Disabled adapter, disabled routing, missing redirect URL, or empty env -> unavailable with 0 DB reads
  for (const disabledEnv of [
    {},
    { ...ENV, POSTONCE_TIKTOK_ADAPTER_ENABLED: 'false' },
    { ...ENV, POSTONCE_TIKTOK_ROUTING_ENABLED: 'false' },
    { ...ENV, POSTONCE_CONNECT_REDIRECT_URL: '' },
    { ...ENV, POSTONCE_API_KEY: 'invalid' },
  ]) {
    const db = makeDb({ businesses: baseBusinesses, connections: connectedConn, releases: activeRelease });
    const res = await resolveFromDb(db, OWNER_A, disabledEnv);
    assert.deepEqual(res.notice, { kind: 'not_connected', directConfigured: false, postOnceState: 'unavailable', postOnceEligible: false });
    assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER_A, disabledEnv), { state: 'unavailable' });
    assert.deepEqual(db.calls, [], 'disabled PostOnce must not read the database');
  }

  // Read error or thrown exception -> unreadable (fails closed)
  for (const db of [
    makeDb({ businesses: baseBusinesses, errors: { postonce_tiktok_connections: { message: 'boom' } } }),
    makeDb({ throwOn: 'businesses' }),
  ]) {
    const res = await resolveFromDb(db, OWNER_A, ENV);
    assert.deepEqual(res.notice, { kind: 'not_connected', directConfigured: false, postOnceState: 'unreadable', postOnceEligible: false });
    assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER_A, ENV), { state: 'unreadable' });
  }

  // Missing relation (pre-0095) -> not_connected (never throws or shows connected)
  {
    const db = makeDb({ businesses: baseBusinesses, errors: { postonce_tiktok_connections: { code: '42P01' } } });
    assert.equal((await resolveFromDb(db, OWNER_A, ENV)).notice.kind, 'not_connected');
  }
});

test('tenant isolation: another owner never inherits connection or active release, even with foreign businessId', async () => {
  const db = makeDb({
    businesses: [
      { id: BIZ_A, owner_user_id: OWNER_A },
      { id: BIZ_B, owner_user_id: OWNER_B },
    ],
    connections: [
      { business_id: BIZ_A, owner_user_id: OWNER_A, status: 'connected', username: 'tenant.a' },
      // Owner B is connected in DB but has NO release for BIZ_B.
      { business_id: BIZ_B, owner_user_id: OWNER_B, status: 'connected', username: 'tenant.b' },
    ],
    releases: [
      { business_id: BIZ_A, owner_user_id: OWNER_A, daily_send_limit: 5, revoked_at: null },
    ],
  });

  // Owner A is active.
  assert.deepEqual((await resolveFromDb(db, OWNER_A, ENV)).notice, { kind: 'postonce', username: 'tenant.a', directConfigured: false });
  // Owner B is strictly inactive (never inherits Owner A's release).
  assert.deepEqual((await resolveFromDb(db, OWNER_B, ENV)).notice, { kind: 'postonce_inactive', username: 'tenant.b', directConfigured: false });
  // Owner B passing Owner A's businessId explicitly is rejected.
  const spoofed = await resolveFromDb(db, OWNER_B, ENV, { businessId: BIZ_A });
  assert.equal(spoofed.postOnceReleased, false);
  assert.equal(spoofed.notice.kind, 'not_connected');
  assert.deepEqual(await readPostOnceTikTokConnectionForNotice(db, OWNER_B, ENV, BIZ_A), { state: 'not_connected' });

  // Owner B row referencing foreign business_id BIZ_A is ignored when reading BIZ_B.
  const foreignRowDb = makeDb({
    businesses: [{ id: BIZ_B, owner_user_id: OWNER_B }],
    connections: [{ business_id: BIZ_A, owner_user_id: OWNER_B, status: 'connected', username: 'spoof' }],
    releases: [{ business_id: BIZ_B, owner_user_id: OWNER_B, daily_send_limit: 5, revoked_at: null }],
  });
  const foreign = await resolveFromDb(foreignRowDb, OWNER_B, ENV, { businessId: BIZ_B });
  assert.equal(foreign.postOnce.state, 'not_connected');
  assert.equal(foreign.notice.kind, 'not_connected');
});

const draft = (channel, overrides = {}) => ({
  id: '4f61e16a-c894-45c1-8ebf-8d5701d5d1d8', contentVersion: 2, timeZone: 'Asia/Dubai', editor: 'social',
  kind: channel === 'tiktok' ? 'tiktok_video' : 'youtube_short', channel,
  typeLabel: channel === 'tiktok' ? 'TikTok Video' : 'YouTube Short', title: 'SYNTHETIC TEST', caption: 'SYNTHETIC TEST caption',
  description: null, hashtags: [], format: '9:16', previewUrl: null, mimeType: 'video/mp4', mediaName: 'synthetic.mp4',
  mediaReady: true, status: 'draft', scheduledAt: null, privacy: null, madeForKids: null,
  tiktokPrivacy: channel === 'tiktok' ? 'SELF_ONLY' : null,
  tiktokConsent: channel === 'tiktok',
  ...overrides,
});
const render = (record, props) => renderToStaticMarkup(React.createElement(ModalProvider, null,
  React.createElement(CreatePreview, { draft: record, checks: readinessChecks(record), ...props })));

test('Create preview — active PostOnce vs inactive vs reconnect vs disabled vs direct configured', () => {
  // Active PostOnce, direct not configured
  let html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'connected', username: 'voom.staging.test' }, postOnceReleased: true }),
  });
  assert.match(html, />Ready</);
  assert.match(html, /Connected as @voom\.staging\.test — your TikTok account is ready to publish\./);

  // Active PostOnce, direct configured but not connected
  html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: true, postOnce: { state: 'connected', username: 'voom.staging.test' }, postOnceReleased: true }),
  });
  assert.match(html, />Ready</);
  assert.match(html, /Connected as @voom\.staging\.test — your TikTok account is ready to publish\./);

  // Connected but inactive workspace (direct not configured): NEVER displays Ready
  html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'inactive', username: 'voom.staging.test' }, postOnceReleased: false }),
  });
  assert.doesNotMatch(html, />Ready</);
  assert.doesNotMatch(html, /Ready for 1 channel/);
  assert.match(html, /Publishing not active/);
  assert.match(html, />Not active</);
  assert.match(html, /TikTok publishing isn’t active for this workspace yet/);
  assert.match(html, /scheduled videos won’t be sent until it is/);
  assert.match(html, /View TikTok/);
  assert.doesNotMatch(html, /Connect TikTok/);

  // Connected but inactive workspace (direct configured): still never Ready, offers Connect TikTok
  html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: true, postOnce: { state: 'inactive', username: 'voom.staging.test' }, postOnceReleased: false }),
  });
  assert.doesNotMatch(html, />Ready</);
  assert.match(html, /scheduled videos won’t be sent until it is/);
  assert.match(html, /Connect TikTok/);

  // Reconnect required
  html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'reconnect_required', username: 'voom.staging.test' }, postOnceReleased: true }),
  });
  assert.doesNotMatch(html, />Ready</);
  assert.match(html, />Reconnect</);
  assert.match(html, /Reconnect TikTok/);

  // Disabled PostOnce + direct not configured: no Connect CTA, shows Not configured
  html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'unavailable' }, postOnceAvailable: false, postOnceReleased: false }),
  });
  assert.doesNotMatch(html, />Ready</);
  assert.match(html, />Unavailable</);
  assert.doesNotMatch(html, /Connect TikTok/);

  // Disabled PostOnce + direct configured: shows Not connected + Connect TikTok
  html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: true, postOnce: { state: 'unavailable' }, postOnceAvailable: false, postOnceReleased: false }),
  });
  assert.doesNotMatch(html, />Ready</);
  assert.match(html, />Not connected</);
  assert.match(html, /Connect TikTok/);

  // Unreadable PostOnce + direct not configured: Status unavailable
  html = render(draft('tiktok'), {
    connected: false,
    tikTokNotice: tikTokConnectionNotice({ directConnected: false, directConfigured: false, postOnce: { state: 'unreadable' }, postOnceAvailable: true, postOnceReleased: false }),
  });
  assert.doesNotMatch(html, />Ready</);
  assert.match(html, />Status unavailable</);
});

test('Create preview — a PostOnce notice never affects another channel', () => {
  const notice = { kind: 'postonce', username: 'voom.staging.test', directConfigured: false };
  const html = render(draft('youtube'), { connected: false, tikTokNotice: notice });
  assert.match(html, /YouTube isn’t connected/);
  assert.doesNotMatch(html, /PostOnce/);
  // Callers passing no notice keep the default warning.
  assert.match(render(draft('tiktok'), { connected: false }), /TikTok isn’t connected/);
});

test('pages and loader wire summary/release checks, directConfigured, and Planning only copy', async () => {
  const connections = await readFile(new URL('../app/app/(shell)/connections/page.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(connections, /Planning connected:/, 'connections page must not say "Planning connected:"');
  assert.equal((connections.match(/Planning only:/g) ?? []).length, 3);
  assert.match(connections, /Your TikTok account is connected and ready to publish/);
  assert.doesNotMatch(connections, /Connected via PostOnce|Connected through PostOnce/);

  const page = await readFile(new URL('../app/app/(shell)/content/[id]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /readPostOnceTikTokSummary\(admin, user\.id, postOnceAvailable\)/);
  assert.match(page, /hasPostOnceTikTokRelease\(admin, user\.id, postOnceAvailable\)/);
  assert.match(page, /directConfigured: connection\.configured/);
  assert.match(page, /postOnceInactiveNoticeText/);

  const loader = await readFile(new URL('../lib/voom/create-draft.ts', import.meta.url), 'utf8');
  assert.match(loader, /readPostOnceTikTokSummary\(admin, ownerId, postOnceAvailable, business\.id\)/);
  assert.match(loader, /hasPostOnceTikTokRelease\(admin, ownerId, postOnceAvailable, business\.id\)/);
  assert.match(loader, /directConfigured/);

  const readiness = await readFile(new URL('../lib/social/readiness.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(readiness, /postonce/i, 'shared readiness stays direct-only');
});
