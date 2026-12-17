// PostOnce TikTok single-account PILOT gates (lib/postonce/pilot.ts) —
// MOCKED HTTP ONLY. The global fetch throws; every PostOnce and Storage answer
// is synthetic. Embedded PostgreSQL with every migration (0095–0100); one
// rolled-back transaction per test. Proves the APPLICATION gates on top of the
// database gates already covered by postonce-tiktok-0098-database.test.mjs.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { SYNTHETIC_MEDIA_ORIGIN, testMediaSigner } from './helpers/postonce-media.mjs';

const { tiktokConsentFingerprint } = await import('../lib/tiktok/post-consent.ts');
const P = await import('../lib/postonce/pilot.ts');
const { POSTONCE_PUBLIC_POSTING_CONFIRMED } = await import('../lib/postonce/post-sheet.ts');
const { createPostOnceTikTokSenderFromEnv } = await import('../lib/postonce/tiktok-sender.ts');

const SECRET = 's'.repeat(48);
const KEY = 'po_live_synthetic_pilot_key_0001';
const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ACCT = 'acct_synthetic_a';
const ACCT_B = 'acct_synthetic_b';
const AT = '2099-01-01T12:00:00.000Z';
const RUN = new Date('2100-01-01T00:00:00Z');
const H = 3600 * 1000;
const STAGING_URL = 'https://qcdpegwjofrqnfudyrqq.supabase.co';
const PROD_URL = 'https://spqkkbznzxxkdtexyqzh.supabase.co';
const B1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Every application gate open; the business release (0105) lives in the database. */
const openEnv = (over = {}) => ({
  POSTONCE_TIKTOK_APP_STOP: 'released',
  POSTONCE_TIKTOK_REAL_SENDING_ENABLED: 'true',
  POSTONCE_TIKTOK_ROUTING_ENABLED: 'true',
  POSTONCE_TIKTOK_ADAPTER_ENABLED: 'true',
  POSTONCE_API_KEY: KEY,
  POSTONCE_EXTERNAL_ID_SECRET: SECRET,
  NEXT_PUBLIC_SUPABASE_URL: STAGING_URL,
  ...over,
});
const blocked = (env) => P.readPostOncePilotConfig(env).blocked ?? null;

// ================================================================= PURE GATES
test('gates: provider confirmations are recorded in code; the legacy env sender still refuses', () => {
  assert.equal(P.POSTONCE_TIKTOK_OPTIONS_PROVIDER_CONFIRMED, true);
  assert.equal(POSTONCE_PUBLIC_POSTING_CONFIRMED, true);
  assert.equal(createPostOnceTikTokSenderFromEnv({}), null);
  assert.throws(() => createPostOnceTikTokSenderFromEnv(openEnv()), /postonce_real_sending_unavailable_pending_provider_review/);
});

test('gates: the application stop fails closed — only the exact value "released" releases it', () => {
  assert.equal(blocked({}), 'app_stop_engaged');
  for (const value of [undefined, '', 'engaged', 'RELEASED', 'true', '1', 'released ', ' released']) {
    const env = openEnv({ POSTONCE_TIKTOK_APP_STOP: value });
    const expected = String(value ?? '').trim() === 'released' ? null : 'app_stop_engaged';
    assert.equal(blocked(env), expected, `APP_STOP=${JSON.stringify(value)}`);
  }
  assert.equal(P.isPostOnceAppStopReleased({}), false);
});

test('gates: real sending, adapter and routing must all be configured', () => {
  for (const key of ['POSTONCE_TIKTOK_REAL_SENDING_ENABLED', 'POSTONCE_TIKTOK_ROUTING_ENABLED', 'POSTONCE_TIKTOK_ADAPTER_ENABLED', 'POSTONCE_API_KEY', 'POSTONCE_EXTERNAL_ID_SECRET']) {
    assert.equal(blocked(openEnv({ [key]: undefined })), 'real_sending_disabled', key);
  }
});

test('gates: no environment allowlist or limit remains; plan limits are capped by the release ceiling', () => {
  const ok = P.readPostOncePilotConfig(openEnv({ POSTONCE_TIKTOK_PILOT_BUSINESS_IDS: 'not-a-uuid', POSTONCE_TIKTOK_PILOT_DAILY_SEND_LIMIT: '99' }));
  assert.deepEqual(Object.keys(ok.config).sort(), ['apiKey', 'externalIdSecret', 'privacyMode'], 'legacy pilot variables are ignored, never trusted');
  assert.deepEqual(P.POSTONCE_TIKTOK_DAILY_SENDS_BY_PLAN, { free: 1, pro: 3, max: 10 });
  assert.equal(P.postOnceDailySendLimit({ plan: 'max', dailySendLimit: 2 }), 2, 'the release ceiling caps the plan');
  assert.equal(P.postOnceDailySendLimit({ plan: 'free', dailySendLimit: 10 }), 1, 'the plan caps the release');
  assert.equal(P.POSTONCE_WORKER_CLAIMS_PER_RUN, 3);
});

test('gates: public sends need a separate explicit release — POSTONCE_TIKTOK_PILOT_PRIVACY defaults to private_only', () => {
  assert.equal(P.readPostOncePilotConfig(openEnv()).config.privacyMode, 'private_only');
  assert.equal(P.readPostOncePilotConfig(openEnv({ POSTONCE_TIKTOK_PILOT_PRIVACY: 'private_only' })).config.privacyMode, 'private_only');
  assert.equal(P.readPostOncePilotConfig(openEnv({ POSTONCE_TIKTOK_PILOT_PRIVACY: 'public_allowed' })).config.privacyMode, 'public_allowed');
  for (const bad of ['PUBLIC_ALLOWED', 'public', 'true', 'yes', 'all', 'public_allowed,private_only']) {
    assert.equal(blocked(openEnv({ POSTONCE_TIKTOK_PILOT_PRIVACY: bad })), 'privacy_mode_invalid', bad);
  }
  // The option contract is confirmed in code, so the staging-only acknowledgement is gone: the database URL no longer decides it.
  assert.equal(blocked(openEnv({ NEXT_PUBLIC_SUPABASE_URL: PROD_URL })), null);
  assert.equal(P.POSTONCE_PILOT_STAGING_SUPABASE_HOST, undefined);
});

test('boundary: one route reaches the runner; vercel.json schedules no PostOnce cron', async () => {
  const route = await readFile(new URL('../app/api/cron/postonce-tiktok-publish/route.ts', import.meta.url), 'utf8');
  assert.deepEqual([...route.matchAll(/from "@\/lib\/postonce\/([a-z-]+)"/g)].map((m) => m[1]), ['pilot']);
  assert.match(route, /bearerMatches\(request, secret\)/);
  assert.match(route, /if \(!secret\) return Response\.json\([^)]*\{ status: 503 \}\)/);
  const vercel = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(!/postonce/i.test(JSON.stringify(vercel.crons ?? [])), 'no PostOnce cron');
  const pilot = await readFile(new URL('../lib/postonce/pilot.ts', import.meta.url), 'utf8');
  assert.match(pilot, /^import "server-only";/m);
  assert.ok(!/console\.|fetch\(/.test(pilot), 'the pilot module neither logs nor fetches on its own');
  assert.match(pilot, /runPostOnceTikTokPublishWorker\(\{\s*db, sender, now, limit: POSTONCE_WORKER_CLAIMS_PER_RUN,/, 'bounded claims per run');
});

// ================================================================= DATABASE + MOCKED HTTP
let db;
test.before(async () => {
  globalThis.fetch = async () => { throw new Error('network is forbidden in this suite'); };
  ({ db } = await createSupabaseLite());
  await db.exec(`create function public.test_claim_due_postonce_json(p_limit integer, p_now timestamptz, p_max_attempts integer, p_stale_after interval)
    returns jsonb language sql as $$ select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      from public.claim_due_postonce_tiktok_jobs(p_limit, p_now, p_max_attempts, p_stale_after) x $$`);
});
test.after(() => db?.close());
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await rows(sql, args))[0];
async function tx(t) { await db.exec('begin'); t.after(async () => { await db.exec('rollback'); }); }

/** PostOnce over HTTP: accounts, creator-info, create-post and post reads; records every call. */
function postOnceHttp({ privacy = ['SELF_ONLY', 'FOLLOWER_OF_CREATOR'] } = {}) {
  const h = { posts: [], creates: [], reads: [], n: 0 };
  h.fetchImpl = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    h.reads.push(`${method} ${url.pathname}`);
    const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers });
    if (method === 'GET' && url.pathname.endsWith('/v1/accounts')) {
      const ext = url.searchParams.get('external_user_id');
      return json(200, { data: [ACCT, ACCT_B].map((id) => ({ id, platform: 'tiktok', username: 'synthetic', status: 'active', external_user_id: ext })) });
    }
    if (method === 'GET' && url.pathname.endsWith('/tiktok/creator-info')) {
      return json(200, { data: { creator_username: 'synthetic', privacy_level_options: privacy } });
    }
    if (method === 'GET' && url.pathname.includes('/v1/posts/')) {
      const id = url.pathname.split('/').pop();
      if (!h.posts.some((p) => p.id === id)) return json(404, { error: { code: 'not_found', message: 'm' } });
      const acct = h.posts.find((p) => p.id === id).account;
      return json(200, { data: { id, status: 'published', targets: [{ account_id: acct, platform: 'tiktok', status: 'published', platform_post_id: null, platform_post_url: null }] } });
    }
    if (method === 'POST' && url.pathname.endsWith('/v1/posts')) {
      const key = init.headers['Idempotency-Key'];
      const body = JSON.parse(init.body);
      h.creates.push({ key, body });
      const prior = h.posts.find((p) => p.key === key);
      const post = prior ?? { id: `5f0c1a2b-0000-4000-8000-${String(++h.n).padStart(12, '0')}`, key, account: body.targets[0].account_id };
      if (!prior) h.posts.push(post);
      return json(201, { data: { id: post.id, status: 'processing' } }, prior ? { 'Idempotency-Replayed': 'true' } : {});
    }
    return json(404, { error: { code: 'not_found', message: 'm' } });
  };
  return h;
}
function bridge() {
  const admin = nativeVideoDb(db);
  const rpc = admin.rpc.bind(admin);
  admin.rpc = (name, args) => rpc(name === 'claim_due_postonce_tiktok_jobs' ? 'test_claim_due_postonce_json' : name, args);
  return admin;
}
let keyN = 0;
const acctOf = (owner) => (owner === OWNER ? ACCT : ACCT_B);
async function ensureOwner(owner) {
  let b = await one('select id from businesses where owner_user_id=$1', [owner]);
  if (!b) {
    await rows('insert into auth.users(id) values($1)', [owner]);
    b = await one("insert into businesses(owner_user_id, timezone) values($1,'Asia/Dubai') returning id", [owner]);
    await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [owner, b.id, 'voom-b-' + (owner === OWNER ? 'o' : 'x').repeat(32), acctOf(owner)]);
  }
  return b.id;
}
/** One approved, consented, queued row (same shape as the 0098 suite). */
async function queuedRow(owner = OWNER, { privacyLevel = 'SELF_ONLY' } = {}) {
  const business = await ensureOwner(owner);
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner]);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','t','Synthetic private test #voom',$3,'{}') returning id`, [owner, conv.id, AT]);
  const path = `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [owner, d.id, path]);
  const p = { privacyLevel, disableComment: true, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false };
  const caption = 'Synthetic private test #voom';
  const creatorOpenId = 'postonce:' + acctOf(owner);
  const fingerprint = tiktokConsentFingerprint({ draftId: d.id, creatorOpenId, title: caption, ...p, assetStoragePath: path, assetByteSize: 100, videoDurationSec: 6 });
  const consent = { version: 1, creatorOpenId, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6,
    fingerprint, settings: { privacy: privacyLevel, allowComment: false, allowDuet: false, allowStitch: false,
      commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false } };
  await rows(`update mara_drafts set status='approved', approval_origin='user', content_meta = jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent)]);
  const dv = await one('select * from mara_drafts where id=$1', [d.id]);
  await rows('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [owner, d.id, dv.content_version, AT, dv.content,
    JSON.stringify({ consent, ...p }), 'voom-post-' + String(++keyN).padStart(32, '0')]);
  return { business, draft: dv, fingerprint, row: await one('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id]) };
}
const grant = async (q) => (await one('select grant_postonce_tiktok_send_authorization($1,$2,$3,$4,$5,$6,$7) id',
  [q.draft.owner_user_id, q.draft.id, q.draft.content_version, q.fingerprint, acctOf(q.draft.owner_user_id), new Date(Date.now() + H).toISOString(), 'owner.test'])).id;
const releaseDbStop = () => rows("select set_postonce_tiktok_emergency_stop(false, 'test_release')");
/** 0105: the operator releases a business for routine sends (service-only function). */
const releaseBiz = (business, limit = 3) => rows("select release_postonce_tiktok_business($1, $2, 'test_operator')", [business, limit]);
/** Unit-test double for the sender's three reads: release row, business, rolling send count. */
const fakeDb = ({ release = { business_id: B1, owner_user_id: OWNER, daily_send_limit: 3, revoked_at: null },
  business = { id: B1, owner_user_id: OWNER, plan: 'max' }, releaseError = null, countError = null, sends = [] } = {}) => ({
  rpc: async () => ({}),
  from: (table) => ({ select: () => ({ eq: () => ({
    maybeSingle: async () => table === 'postonce_tiktok_business_releases' ? { data: releaseError ? null : release, error: releaseError }
      : table === 'businesses' ? { data: business, error: null } : { data: null, error: { message: 'unexpected' } },
    gte: () => ({ limit: async () => (countError ? { data: null, error: countError } : { data: sends, error: null }) }),
  }) }) }),
});
const qrow = (id) => one('select status, failure_code, send_count, first_sent_at, postonce_post_id from postonce_tiktok_publish_queue where id=$1', [id]);
const run = (http, env, now = RUN) => P.runPostOnceTikTokPilot({ db: bridge(), env, now, fetchImpl: http.fetchImpl,
  signMedia: testMediaSigner(), mediaOrigin: SYNTHETIC_MEDIA_ORIGIN });
const creates = (http) => http.creates.length;

test('runner: with NO environment it reads only the stops and queue — nothing is built, claimed or sent', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await releaseDbStop();
  await grant(q);
  const http = postOnceHttp();
  const r = await run(http, {});
  assert.deepEqual(r.stops, { app: 'engaged', database: 'released' });
  assert.deepEqual(r.publish, { ran: false, blocked: 'app_stop_engaged', claimed: 0, outcomes: {} });
  assert.equal(r.reconcile.ran, false);
  assert.equal(http.reads.length, 0, 'no provider call at all');
  assert.equal((await qrow(q.row.id)).status, 'scheduled');
  assert.equal(r.queue.scheduled, 1);
});

test('runner: the application stop alone blocks a fully authorized send', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await releaseDbStop();
  await grant(q);
  const http = postOnceHttp();
  const r = await run(http, openEnv({ POSTONCE_TIKTOK_APP_STOP: 'engaged' }));
  assert.equal(r.publish.blocked, 'app_stop_engaged');
  assert.equal(creates(http), 0);
  assert.equal((await qrow(q.row.id)).status, 'scheduled');
});

test('runner: the database stop (installed ENGAGED) blocks even with every application gate open', async (t) => {
  await tx(t);
  const q = await queuedRow();
  const http = postOnceHttp();
  const r = await run(http, openEnv());
  assert.deepEqual(r.stops, { app: 'released', database: 'engaged' });
  assert.equal(r.publish.blocked, 'database_stop_engaged');
  assert.equal(creates(http), 0);
});

test('runner: a database stop that cannot be read counts as ENGAGED', async () => {
  const failing = { rpc: async () => ({ data: null, error: { message: 'boom' } }), from: () => { throw new Error('no'); } };
  assert.equal(await P.readPostOnceDbStopReleased(failing), false);
  assert.equal(await P.readPostOnceDbStopReleased({ rpc: async () => ({ data: 'false', error: null }) }), false);
  assert.equal(await P.readPostOnceDbStopReleased({ rpc: async () => { throw new Error('down'); } }), false);
  assert.equal(await P.readPostOnceQueueHealth(failing), null);
});

test('runner: every gate open + released + authorized -> exactly ONE private send; then reconciled, never re-sent', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await releaseDbStop();
  await releaseBiz(q.business);
  await grant(q);
  const http = postOnceHttp();
  const env = openEnv();
  const r = await run(http, env);
  assert.deepEqual(r.publish, { ran: true, blocked: null, claimed: 1, outcomes: { accepted: 1 } });
  assert.equal(creates(http), 1);
  assert.equal(http.creates[0].body.targets[0].platform_options.privacy, 'private');
  assert.equal(http.creates[0].key, q.row.idempotency_key, 'the row\'s own idempotency key');
  assert.equal((await qrow(q.row.id)).status, 'provider_processing');
  assert.ok(!JSON.stringify(r).includes(q.row.id) && !JSON.stringify(r).includes(ACCT), 'counts only: no row ids or accounts');

  // The one-shot authorization is consumed: the next run claims nothing and only reconciles.
  const r2 = await run(http, env, new Date(RUN.getTime() + 10 * 60 * 1000));
  assert.equal(r2.publish.claimed, 0);
  assert.equal(r2.reconcile.checked, 1);
  assert.equal(creates(http), 1, 'still exactly one create-post');
  assert.equal((await qrow(q.row.id)).status, 'published');
});

test('runner (0105): a RELEASED business sends its approved, consented row with NO operator grant; once only', async (t) => {
  await tx(t);
  const q = await queuedRow();
  const other = await queuedRow(OTHER);
  await releaseDbStop();
  await releaseBiz(q.business);
  const http = postOnceHttp();
  const r = await run(http, openEnv());
  assert.deepEqual(r.publish, { ran: true, blocked: null, claimed: 1, outcomes: { accepted: 1 } });
  assert.equal(creates(http), 1);
  assert.equal(http.creates[0].key, q.row.idempotency_key);
  assert.equal((await qrow(other.row.id)).status, 'scheduled', 'the unreleased business is never claimed');
  assert.equal((await one('select count(*)::int n from postonce_tiktok_send_authorizations')).n, 0, 'no grant was needed or created');
  const again = await run(http, openEnv(), new Date(RUN.getTime() + 10 * 60 * 1000));
  assert.equal(again.publish.claimed, 0);
  assert.equal(creates(http), 1, 'never re-sent');
});

test('runner: an unreleased business is handed back before ANY provider call, even with a grant', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await releaseDbStop();
  await grant(q);
  const http = postOnceHttp();
  const r = await run(http, openEnv());
  assert.deepEqual(r.publish.outcomes, { returned: 1 });
  assert.deepEqual(http.reads.filter((x) => !x.startsWith('GET /api/public/v1/posts')), [], 'no account lookup, no creator-info, no create-post');
  const row = await qrow(q.row.id);
  assert.equal(row.status, 'scheduled');
  assert.equal(row.failure_code, 'business_not_released');
  assert.equal(row.send_count, 0);
});

test('privacy switch: private_only hands a public row back unsent; only public_allowed lets it reach the sender', async () => {
  let innerCalls = 0;
  const inner = { verifyAccount: async () => {}, getPost: async () => ({}), createPost: async () => { innerCalls++; return { postId: 'x' }; } };
  const context = (privacyLevel) => ({ businessId: B1, consent: { settings: { allowDuet: false, allowStitch: false } },
    planned: { privacyLevel, idempotencyKey: 'k', disableDuet: true, disableStitch: true } });
  for (const privacyMode of [undefined, 'private_only']) {
    const s = P.createPostOncePilotSender({ inner, db: fakeDb(), ...(privacyMode ? { privacyMode } : {}) });
    for (const privacyLevel of ['FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'PUBLIC_TO_EVERYONE']) {
      await assert.rejects(s.createPost({ context: context(privacyLevel) }),
        (e) => e.code === 'public_posting_not_released' && e.status === 'scheduled', `${privacyMode} ${privacyLevel}`);
    }
    await s.createPost({ context: context('SELF_ONLY') });
  }
  assert.equal(innerCalls, 2, 'only the private sends reached the sender');
  const pub = P.createPostOncePilotSender({ inner, db: fakeDb(), privacyMode: 'public_allowed' });
  await pub.createPost({ context: context('PUBLIC_TO_EVERYONE') });
  assert.equal(innerCalls, 3);
  // Duet/Stitch: TikTok honored both flags either way (2026-12-17 evidence), so any
  // consented combination now reaches the inner sender, which re-validates consent.
  for (const [disableDuet, disableStitch] of [[false, true], [true, false], [false, false]]) {
    const c = context('PUBLIC_TO_EVERYONE');
    Object.assign(c.planned, { disableDuet, disableStitch });
    Object.assign(c.consent.settings, { allowDuet: !disableDuet, allowStitch: !disableStitch });
    await pub.createPost({ context: c });
  }
  assert.equal(innerCalls, 6);
});

test('runner: a granted PUBLIC row waits unsent under private_only, then sends publicly once public_allowed is released', async (t) => {
  await tx(t);
  const q = await queuedRow(OWNER, { privacyLevel: 'FOLLOWER_OF_CREATOR' });
  await releaseDbStop();
  await grant(q);
  const http = postOnceHttp();
  await releaseBiz(q.business);
  const held = await run(http, openEnv());
  assert.deepEqual(held.publish.outcomes, { returned: 1 });
  assert.equal(creates(http), 0);
  const row = await qrow(q.row.id);
  assert.deepEqual([row.status, row.failure_code, row.send_count], ['scheduled', 'public_posting_not_released', 0]);
  const sent = await run(http, openEnv({ POSTONCE_TIKTOK_PILOT_PRIVACY: 'public_allowed' }),
    new Date(RUN.getTime() + 60 * 1000));
  assert.deepEqual(sent.publish.outcomes, { accepted: 1 });
  assert.equal(creates(http), 1);
  assert.deepEqual(http.creates[0].body.targets[0].platform_options, { privacy: 'followers', comments: false, duet: false, stitch: false,
    ai_generated: false, commercialContent: false, yourBrand: false, brandedContent: false, publish_mode: 'direct' });
});

test('runner: the per-business 24-hour limit refuses a second send for the same business (no grants)', async (t) => {
  await tx(t);
  const first = await queuedRow();
  const second = await queuedRow();
  await releaseDbStop();
  await releaseBiz(first.business, 1);
  const http = postOnceHttp();
  const r = await run(http, openEnv());
  assert.deepEqual(r.publish.outcomes, { accepted: 1, returned: 1 });
  assert.equal(creates(http), 1, 'one create-post');
  const held = [await qrow(first.row.id), await qrow(second.row.id)].find((row) => row.status === 'scheduled');
  assert.equal(held.failure_code, 'daily_send_limit_reached');
  assert.equal(held.send_count, 0);
  const next = await run(http, openEnv(), new Date(RUN.getTime() + 10 * 60 * 1000));
  assert.equal(next.publish.claimed, 0, 'the database claim skips a business at its limit');
});

test('runner: the limit is per business — another released business may still send in the same run', async (t) => {
  await tx(t);
  const mine = await queuedRow(OWNER);
  const theirs = await queuedRow(OTHER);
  await releaseDbStop();
  await releaseBiz(mine.business, 1);
  await releaseBiz(theirs.business, 1);
  const http = postOnceHttp();
  assert.deepEqual((await run(http, openEnv())).publish.outcomes, { accepted: 2 });
  assert.equal(creates(http), 2);
});

test('pilot sender: unreadable or revoked release, or an unreadable count, refuses (fail closed) before the inner sender', async () => {
  let innerCalls = 0;
  const inner = { verifyAccount: async () => { innerCalls++; }, getPost: async () => ({}), createPost: async () => { innerCalls++; return { postId: 'x' }; } };
  const input = { context: { businessId: B1, consent: { settings: { allowDuet: false, allowStitch: false } },
    planned: { privacyLevel: 'SELF_ONLY', idempotencyKey: 'k', disableDuet: true, disableStitch: true } } };
  const counted = P.createPostOncePilotSender({ inner, db: fakeDb({ countError: { message: 'down' } }) });
  await assert.rejects(counted.createPost(input), (e) => e.code === 'send_limit_unverifiable' && e.status === 'scheduled');
  for (const db of [fakeDb({ releaseError: { message: 'down' } }), fakeDb({ release: null }),
    fakeDb({ release: { business_id: B1, owner_user_id: OWNER, daily_send_limit: 3, revoked_at: AT } }),
    fakeDb({ release: { business_id: B1, owner_user_id: OTHER, daily_send_limit: 3, revoked_at: null } })]) {
    const s = P.createPostOncePilotSender({ inner, db });
    await assert.rejects(s.createPost(input), (e) => e.code === 'business_not_released' && e.status === 'scheduled');
    await assert.rejects(s.verifyAccount({ businessId: B1, accountId: ACCT }), (e) => e.code === 'business_not_released');
  }
  await assert.rejects(counted.createPost({}), (e) => e.code === 'sender_context_missing');
  assert.equal(innerCalls, 0);
});
