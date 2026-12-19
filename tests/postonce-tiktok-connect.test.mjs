/**
 * PostOnce TikTok connection flow + TikTok post sheet — MOCKED, route level.
 *
 * The REAL route handlers run against embedded PostgreSQL with migration 0095.
 * Only the signed-in user, the service-role client and the cookie jar are test
 * doubles; every PostOnce response comes from a fake of its HTTP API shaped
 * from the isolated POC. Nothing contacts PostOnce or TikTok.
 */
import { bindForGate } from './helpers/postonce-media.mjs';
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { mp4, nativeVideoDb } from './helpers/native-video-db.mjs';

const doubles = (body) => 'data:text/javascript,' + encodeURIComponent(body);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/app/api/')) {
      if (specifier === '@/lib/voom/server-data') return { url: doubles('export async function getCurrentUser(){return globalThis.__po.user}'), shortCircuit: true };
      if (specifier === '@/utils/supabase/admin') return { url: doubles('export function createAdminClient(){return globalThis.__po.admin}'), shortCircuit: true };
      if (specifier === 'next/headers') return { url: doubles('export async function cookies(){return globalThis.__po.cookies}'), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const route = (path) => import(new URL(`../${path}`, import.meta.url).href);
const connectRoute = await route('app/api/integrations/postonce/connect/route.ts');
const callbackRoute = await route('app/api/integrations/postonce/callback/route.ts');
const statusRoute = await route('app/api/integrations/postonce/status/route.ts');
const sheetRoute = await route('app/api/social-drafts/[id]/tiktok-post/route.ts');
const draftRoute = await route('app/api/social-drafts/[id]/route.ts');
const { postOnceExternalUserId } = await import('../lib/postonce/tenant.ts');
const { tiktokConsentFingerprint } = await import('../lib/tiktok/post-consent.ts');
const { tiktokPostFields } = await import('../lib/tiktok/post-settings.ts');
const { syncSocialDraftToTikTokQueue } = await import('../lib/social/server-drafts.ts');

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ACCT = 'acct_synthetic_a';
const ACCT_2 = 'acct_synthetic_b';
const SECRET = 's'.repeat(48);
const ORIGIN = 'https://voom.test';
const REDIRECT = `${ORIGIN}/api/integrations/postonce/callback`;
const ENV = {
  POSTONCE_TIKTOK_ROUTING_ENABLED: 'true', POSTONCE_TIKTOK_ADAPTER_ENABLED: 'true',
  POSTONCE_API_KEY: 'po_live_TESTONLY_not_a_real_key_0123456789', POSTONCE_EXTERNAL_ID_SECRET: SECRET,
  POSTONCE_CONNECT_REDIRECT_URL: REDIRECT,
  POSTONCE_TIKTOK_REAL_SENDING_ENABLED: '', POSTONCE_TIKTOK_APP_STOP: 'engaged',
};
const VIDEO = mp4({ seconds: 6 });
const hash = (nonce) => createHash('sha256').update(nonce).digest('hex');

let db;
test.before(async () => { ({ db } = await createSupabaseLite()); });
/** 0105: the service-only operator release replaces the environment allowlist. */
const releaseBiz = (business) => rows("select release_postonce_tiktok_business($1, 3, 'test_operator')", [business]);
const revokeBiz = (business) => rows("select revoke_postonce_tiktok_business_release($1, 'test_close')", [business]);
test.after(() => db?.close());
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await rows(sql, args))[0];

function cookieJar(initial = {}) {
  const values = new Map(Object.entries(initial));
  const jar = {
    sets: [], deletes: [],
    get: (name) => (values.has(name) ? { name, value: values.get(name) } : undefined),
    set: (name, value, options) => { values.set(name, value); jar.sets.push({ name, value, options }); },
    delete: (name) => { values.delete(name); jar.deletes.push(name); },
  };
  return jar;
}

/** Fake PostOnce Partner API (+ the signed preview URL of the stored video). */
function fakePostOnce() {
  const fake = {
    calls: [],
    accounts: new Map(),              // external_user_id -> account rows
    creator: { creator_nickname: 'Synthetic', creator_username: 'synthetic_creator',
      privacy_level_options: ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
      comment_disabled: false, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 600 },
    authorizationUrl: 'https://www.tiktok.com/v2/auth/authorize/?client_key=synthetic&state=signed-by-tiktok',
  };
  const ok = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    if (url.hostname === 'preview.invalid') {
      const [, start, end] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get('range'));
      const last = Math.min(Number(end), VIDEO.length - 1);
      return new Response(VIDEO.slice(Number(start), last + 1), { status: 206, headers: { 'content-range': `bytes ${start}-${last}/${VIDEO.length}` } });
    }
    assert.equal(url.origin, 'https://postonce.to', `unexpected host ${url.origin}`);
    const headers = new Headers(init.headers);
    fake.calls.push({ method: init.method ?? 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams), body: init.body ? JSON.parse(init.body) : null, auth: headers.get('authorization') });
    if (url.pathname === '/api/public/v1/accounts/connect/tiktok') return ok({ data: { mode: 'oauth_authorization_url', authorization_url: fake.authorizationUrl } }, 201);
    if (url.pathname === '/api/public/v1/accounts') return ok({ data: fake.accounts.get(url.searchParams.get('external_user_id')) ?? [] });
    if (/^\/api\/public\/v1\/accounts\/[^/]+\/tiktok\/creator-info$/.test(url.pathname)) return ok({ data: fake.creator });
    throw new Error(`unexpected PostOnce call ${url.pathname}`);
  };
  return fake;
}
const account = (id, externalUserId, extra = {}) => ({ id, platform: 'tiktok', username: 'synthetic_creator', status: 'active', external_user_id: externalUserId, ...extra });

async function setup(t, { env = ENV } = {}) {
  await db.exec('begin');
  const saved = { fetch: globalThis.fetch, env: { ...process.env } };
  for (const key of Object.keys(ENV)) delete process.env[key];
  Object.assign(process.env, env);
  t.after(async () => {
    globalThis.fetch = saved.fetch;
    for (const key of Object.keys(ENV)) delete process.env[key];
    Object.assign(process.env, saved.env);
    delete globalThis.__po;
    await db.exec('rollback');
  });
  const businesses = {};
  for (const owner of [OWNER, OTHER]) {
    await rows('insert into auth.users(id) values($1)', [owner]);
    businesses[owner] = (await one("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai') returning id", [owner])).id;
  }
  await releaseBiz(businesses[OWNER]);
  globalThis.__po = { user: { id: OWNER }, admin: nativeVideoDb(db), cookies: cookieJar() };
  const fake = fakePostOnce();
  const ext = (owner) => postOnceExternalUserId(businesses[owner], SECRET);
  return { fake, businesses, ext };
}
const as = (user, cookies = cookieJar()) => { globalThis.__po.user = user ? { id: user } : null; globalThis.__po.cookies = cookies; return cookies; };
const startConnect = (origin = ORIGIN) => connectRoute.POST(new Request(`${ORIGIN}/api/integrations/postonce/connect`, { method: 'POST', headers: origin ? { origin } : {} }));
const callback = (query = '') => callbackRoute.GET(new Request(`${ORIGIN}/api/integrations/postonce/callback${query}`));
const location = (response) => new URL(response.headers.get('location'));
const connection = (owner) => one('select postonce_account_id, status from postonce_tiktok_connections where owner_user_id=$1', [owner]);

/** Starts a connection as `owner` and returns the httpOnly nonce cookie value. */
async function started(owner = OWNER) {
  const jar = as(owner);
  const response = await startConnect();
  assert.equal(response.status, 200);
  return jar.sets.at(-1).value;
}

// ---------------------------------------------------------------------------
test('CONNECT start: signed-in owner, same origin, hashed single-use state, httpOnly nonce, TikTok link only', async (t) => {
  const { fake, ext } = await setup(t);
  as(null);
  assert.equal((await startConnect()).status, 401);
  as(OWNER);
  assert.equal((await startConnect('https://evil.example')).status, 403);
  assert.equal(fake.calls.length, 0);

  const jar = as(OWNER);
  const response = await startConnect();
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.authorizationUrl, fake.authorizationUrl);
  assert.deepEqual(Object.keys(body), ['authorizationUrl']);
  const [cookie] = jar.sets;
  assert.match(cookie.value, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual({ ...cookie.options, secure: undefined }, { httpOnly: true, secure: undefined, sameSite: 'lax', path: '/api/integrations/postonce/callback', maxAge: 600 });
  const state = await one('select state_hash, owner_user_id, expires_at - created_at as ttl from postonce_connect_states');
  assert.equal(state.state_hash, hash(cookie.value), 'only the hash is stored');
  assert.equal(state.owner_user_id, OWNER);
  const [call] = fake.calls;
  assert.deepEqual(call.body, { external_user_id: ext(OWNER), redirect_url: REDIRECT });
  assert.ok(!JSON.stringify(call).includes(OWNER), 'no raw user or business id is sent');
});

test('CONNECT start: unavailable unless configured; a non-TikTok or insecure link is never returned', async (t) => {
  const { fake } = await setup(t, { env: { ...ENV, POSTONCE_CONNECT_REDIRECT_URL: 'https://voom.test/elsewhere' } });
  as(OWNER);
  assert.equal((await startConnect()).status, 503);
  process.env.POSTONCE_CONNECT_REDIRECT_URL = REDIRECT;
  process.env.POSTONCE_TIKTOK_ROUTING_ENABLED = 'false';
  assert.equal((await startConnect()).status, 503);
  assert.equal(fake.calls.length, 0);
  process.env.POSTONCE_TIKTOK_ROUTING_ENABLED = 'true';
  for (const bad of ['https://tiktok.com.evil.example/x', 'http://www.tiktok.com/x', 'javascript:alert(1)']) {
    fake.authorizationUrl = bad;
    const jar = as(OWNER);
    const response = await startConnect();
    assert.equal(response.status, 503, bad);
    assert.ok(!(await response.text()).includes(bad));
    assert.equal(jar.sets.length, 0, 'no nonce cookie for a refused link');
  }
});

test('CONNECT start: refused on any host other than the registered callback origin (no state, no PostOnce call)', async (t) => {
  const { fake } = await setup(t);
  const jar = as(OWNER);
  for (const host of ['https://voom-approval-staging-abc123-team.vercel.app', 'http://voom.test', 'https://voom.test:8443']) {
    const response = await connectRoute.POST(new Request(`${host}/api/integrations/postonce/connect`, { method: 'POST', headers: { origin: host } }));
    const body = await response.json();
    assert.equal(response.status, 409, host);
    assert.deepEqual(body, { error: 'Open Voom at https://voom.test to connect TikTok through PostOnce.', code: 'postonce_wrong_host' });
  }
  assert.equal(jar.sets.length, 0, 'no nonce cookie');
  assert.equal(fake.calls.length, 0, 'PostOnce never called');
  assert.equal(await one('select count(*)::int n from postonce_connect_states').then((r) => r.n), 0, 'no state stored');
  // The staging callback shape is accepted when the host matches.
  process.env.POSTONCE_CONNECT_REDIRECT_URL = 'https://voom-postonce-staging.vercel.app/api/integrations/postonce/callback';
  const staging = 'https://voom-postonce-staging.vercel.app';
  const ok = await connectRoute.POST(new Request(`${staging}/api/integrations/postonce/connect`, { method: 'POST', headers: { origin: staging } }));
  assert.equal(ok.status, 200);
  assert.equal(fake.calls[0].body.redirect_url, 'https://voom-postonce-staging.vercel.app/api/integrations/postonce/callback');
});

test('CALLBACK: the nonce owner connects the one PostOnce account tagged for their business', async (t) => {
  const { fake, ext } = await setup(t);
  const nonce = await started();
  fake.accounts.set(ext(OWNER), [account(ACCT, ext(OWNER))]);
  const jar = as(OWNER, cookieJar({ voom_postonce_connect_state: nonce }));
  const response = await callback('?status=connected');
  assert.equal(response.status, 303);
  assert.equal(location(response).searchParams.get('postonce'), 'connected');
  assert.deepEqual(jar.deletes, ['voom_postonce_connect_state']);
  assert.deepEqual(await connection(OWNER), { postonce_account_id: ACCT, status: 'connected' });
  const status = await (await statusRoute.GET()).json();
  assert.deepEqual(status, { available: true, connected: true, status: 'connected', username: 'synthetic_creator' });
  assert.ok(!JSON.stringify(status).includes(ACCT), 'no account id reaches the browser');
});

test('CALLBACK SPOOFING + REPLAY: unsigned return parameters are ignored; only the live nonce of THIS owner works, once', async (t) => {
  const { fake, ext } = await setup(t);
  fake.accounts.set(ext(OWNER), [account(ACCT, ext(OWNER))]);
  const err = (response) => location(response).searchParams.get('postonce_error');

  // Crafted link, no nonce cookie.
  as(OWNER);
  assert.equal(err(await callback(`?status=connected&account_id=${ACCT_2}&external_user_id=${ext(OTHER)}`)), 'invalid_state');
  // Forged or malformed nonce.
  as(OWNER, cookieJar({ voom_postonce_connect_state: 'x'.repeat(43) }));
  assert.equal(err(await callback()), 'invalid_state');
  as(OWNER, cookieJar({ voom_postonce_connect_state: '../../etc' }));
  assert.equal(err(await callback()), 'invalid_state');
  assert.equal(await connection(OWNER), undefined);

  // Signed out: nothing is consumed.
  const nonce = await started();
  as(null, cookieJar({ voom_postonce_connect_state: nonce }));
  assert.equal(location(await callback()).pathname, '/login');
  // Another signed-in owner presenting OWNER's nonce.
  as(OTHER, cookieJar({ voom_postonce_connect_state: nonce }));
  assert.equal(err(await callback()), 'unavailable', 'the unlisted owner is refused before nonce lookup');
  assert.equal(await connection(OTHER), undefined);
  // The rightful owner, once.
  as(OWNER, cookieJar({ voom_postonce_connect_state: nonce }));
  assert.equal(location(await callback()).searchParams.get('postonce'), 'connected');
  // Replay.
  as(OWNER, cookieJar({ voom_postonce_connect_state: nonce }));
  assert.equal(err(await callback()), 'invalid_state');

  // Expired.
  const old = await started();
  await rows('update postonce_connect_states set created_at = now() - interval \'20 minutes\', expires_at = now() - interval \'10 minutes\' where state_hash=$1', [hash(old)]);
  as(OWNER, cookieJar({ voom_postonce_connect_state: old }));
  assert.equal(err(await callback()), 'invalid_state');
});

test('CALLBACK CROSS-ACCOUNT: foreign, missing, ambiguous and already-used accounts are refused', async (t) => {
  const { fake, ext, businesses } = await setup(t);
  // This existing cross-account fixture deliberately connects both synthetic owners.
  await releaseBiz(businesses[OTHER]);
  const err = async (accounts, owner = OWNER) => {
    fake.accounts.set(ext(owner), accounts);
    const nonce = await started(owner);
    as(owner, cookieJar({ voom_postonce_connect_state: nonce }));
    const response = await callback();
    return location(response).searchParams.get('postonce_error') ?? location(response).searchParams.get('postonce');
  };
  assert.equal(await err([account(ACCT, ext(OTHER))]), 'foreign_account', 'an account tagged for another business');
  assert.equal(await err([]), 'not_connected');
  assert.equal(await err([account(ACCT, ext(OWNER), { status: 'disconnected' })]), 'not_connected');
  assert.equal(await err([account(ACCT, ext(OWNER), { platform: 'instagram' })]), 'not_connected');
  assert.equal(await err([account(ACCT, ext(OWNER)), account(ACCT_2, ext(OWNER))]), 'account_ambiguous');
  assert.equal(await connection(OWNER), undefined);
  assert.equal(await err([account(ACCT, ext(OTHER))], OTHER), 'connected');
  assert.equal(await err([account(ACCT, ext(OWNER))]), 'account_in_use', 'one TikTok account, one VOOM business');
  assert.equal(await connection(OWNER), undefined);
});

// ---------------------------------------------------------------------------
async function connectOwner(fake, ext, accountId = ACCT) {
  fake.accounts.set(ext(OWNER), [account(accountId, ext(OWNER))]);
  const nonce = await started();
  as(OWNER, cookieJar({ voom_postonce_connect_state: nonce }));
  assert.equal(location(await callback()).searchParams.get('postonce'), 'connected');
}
async function seedDraft(owner = OWNER) {
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner]);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','Reviewed title','Reviewed caption','2099-01-01T12:00:00Z','{"concept":"c"}') returning *`, [owner, conv.id]);
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',$4,'uploaded_existing','uploaded')`, [owner, d.id, `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`, VIDEO.length]);
  return d;
}
const sheetGet = (id, query = '?provider=postonce') => sheetRoute.GET(new Request(`${ORIGIN}/api/social-drafts/${id}/tiktok-post${query}`), { params: Promise.resolve({ id }) });
const sheetPost = (id, body) => sheetRoute.POST(new Request(`${ORIGIN}/api/social-drafts/${id}/tiktok-post`, { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const choices = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const postBody = async (d, overrides = {}) => ({
  contentVersion: Number((await one('select content_version from mara_drafts where id=$1', [d.id])).content_version),
  caption: 'Reviewed caption', ...choices, scheduledAt: null, videoDurationSec: 6, consent: true, provider: 'postonce', ...overrides,
});
const stored = async (id) => (await one('select content_meta from mara_drafts where id=$1', [id])).content_meta.tiktokPost ?? null;
const poRow = (id) => one('select * from postonce_tiktok_publish_queue where draft_id=$1 order by approved_content_version desc, created_at desc limit 1', [id]);

test('PostOnce entry points stay hidden and refuse connection/consent for a business without an active release (0105)', async (t) => {
  const { fake, ext, businesses } = await setup(t);
  const d = await seedDraft(OTHER);
  as(OTHER);
  assert.deepEqual(await (await statusRoute.GET()).json(), { available: false, connected: false, status: null, username: null });
  assert.equal((await startConnect()).status, 503);
  assert.equal((await sheetGet(d.id)).status, 503);
  assert.equal((await sheetPost(d.id, await postBody(d))).status, 503);
  assert.equal(await stored(d.id), null);
  assert.equal(await poRow(d.id), undefined);
  assert.equal(fake.calls.length, 0);
  await revokeBiz(businesses[OWNER]);
  as(OWNER);
  assert.equal((await (await statusRoute.GET()).json()).available, false);
  assert.equal((await startConnect()).status, 503);
  await releaseBiz(businesses[OWNER]);
  fake.accounts.set(ext(OWNER), [account(ACCT, ext(OWNER))]);
  const nonce = await started();
  await revokeBiz(businesses[OWNER]);
  as(OWNER, cookieJar({ voom_postonce_connect_state: nonce }));
  assert.equal(location(await callback()).searchParams.get('postonce_error'), 'unavailable');
  assert.equal(await connection(OWNER), undefined, 'a pending callback cannot connect after the release is revoked');
});

test('POST SHEET GET: PostOnce creator info, audited mode (PostOnce is audited), explicit choices, no account id', async (t) => {
  const { fake, ext } = await setup(t);
  const d = await seedDraft();
  as(OWNER);
  let response = await sheetGet(d.id);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'Connect TikTok through PostOnce to post this video this way.', code: 'postonce_not_connected' });
  await connectOwner(fake, ext);
  as(OWNER);
  response = await sheetGet(d.id);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.provider, 'postonce');
  assert.equal(body.appAudited, true, 'PostOnce confirmed its TikTok app is audited for public Direct Post');
  assert.deepEqual(body.creator, { nickname: 'Synthetic', username: 'synthetic_creator', avatarUrl: null,
    privacyOptions: ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'], commentDisabled: false, duetDisabled: true, stitchDisabled: true, maxVideoPostDurationSec: 600 });
  assert.equal(body.settings, null, 'no pre-selected privacy or interaction choice');
  assert.ok(!JSON.stringify(body).includes(ACCT), 'no PostOnce account id reaches the browser');
  // PostOnce says the account is no longer this business's: reconnect, nothing else.
  fake.accounts.set(ext(OWNER), []);
  response = await sheetGet(d.id);
  assert.deepEqual([response.status, (await response.json()).code], [409, 'postonce_reconnect']);
  // Without the query the route is the unchanged direct path (TikTok itself is not configured here).
  response = await sheetGet(d.id, '');
  assert.deepEqual([response.status, (await response.json()).error], [503, "TikTok publishing isn't available right now."]);
});

test('POST SHEET POST: only explicit choices creator-info allows; consent names postonce:<account> with the fingerprint', async (t) => {
  const { fake, ext } = await setup(t);
  await connectOwner(fake, ext);
  const d = await seedDraft();
  as(OWNER);
  for (const [overrides, status] of [
    // Not offered by creator-info (it offers PUBLIC_TO_EVERYONE, FOLLOWER_OF_CREATOR, SELF_ONLY).
    [{ privacy: 'MUTUAL_FOLLOW_FRIENDS' }, 400],
    // Never a default: a missing privacy is refused, not posted publicly.
    [{ privacy: undefined }, 400],
    [{ privacy: null }, 400],
    // Branded content can never be private.
    [{ commercial: true, brandedContent: true }, 400],
    // Commercial content must name at least one kind of disclosure.
    [{ commercial: true }, 400],
    // Stitch is disabled for this creator.
    [{ allowStitch: true }, 400],
    [{ allowComment: undefined }, 400],
    [{ allowDuet: true }, 400],
    [{ consent: false }, 400],
  ]) {
    const response = await sheetPost(d.id, await postBody(d, overrides));
    assert.equal(response.status, status, JSON.stringify(overrides));
  }
  assert.equal(await stored(d.id), null, 'nothing recorded for refused choices');
  assert.equal(await poRow(d.id), undefined);

  const response = await sheetPost(d.id, await postBody(d));
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.match(body.message, /isn't switched on yet, so nothing has been sent/);
  const consent = await stored(d.id);
  assert.equal(consent.creatorOpenId, `postonce:${ACCT}`);
  assert.deepEqual(consent.settings, choices);
  const draft = await one('select * from mara_drafts where id=$1', [d.id]);
  assert.equal(consent.fingerprint, tiktokConsentFingerprint({
    draftId: d.id, creatorOpenId: `postonce:${ACCT}`, title: 'Reviewed caption', ...tiktokPostFields(choices),
    assetStoragePath: `${OWNER}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`, assetByteSize: VIDEO.length, videoDurationSec: 6,
  }));
  const row = await poRow(d.id);
  assert.deepEqual([row.status, row.postonce_account_id, row.consent_fingerprint, row.approved_content_version],
    ['scheduled', ACCT, consent.fingerprint, draft.approved_content_version]);
  assert.equal(await one("select count(*)::int n from tiktok_publish_queue where draft_id=$1 and status<>'cancelled'", [d.id]).then((r) => r.n), 0);
  assert.ok(fake.calls.every((c) => c.method === 'GET' || c.path.endsWith('/connect/tiktok')), 'no post, media or draft call to PostOnce');
});

test('POST SHEET POST: a consented mixed Duet/Stitch choice is recorded exactly as chosen (TikTok honors both flags), nothing sent', async (t) => {
  const { fake, ext } = await setup(t);
  await connectOwner(fake, ext);
  fake.creator.duet_disabled = false;
  fake.creator.stitch_disabled = false;
  const d = await seedDraft();
  as(OWNER);
  const response = await sheetPost(d.id, await postBody(d, { allowDuet: true, allowStitch: false }));
  assert.equal(response.status, 200, await response.clone().text());
  const consent = await stored(d.id);
  assert.deepEqual([consent.settings.allowDuet, consent.settings.allowStitch], [true, false]);
  const row = await poRow(d.id);
  assert.deepEqual([row.disable_duet, row.disable_stitch, row.send_count], [false, true, 0]);
  assert.ok(fake.calls.every((c) => c.method === 'GET' || c.path.endsWith('/connect/tiktok')), 'nothing sent');
});

test('POST SHEET POST: prepared sending flags with the app stop engaged do not promise an immediate send', async (t) => {
  const { fake, ext } = await setup(t);
  await connectOwner(fake, ext);
  const d = await seedDraft();
  as(OWNER);
  process.env.POSTONCE_TIKTOK_REAL_SENDING_ENABLED = 'true';
  const response = await sheetPost(d.id, await postBody(d));
  assert.equal(response.status, 200);
  assert.match((await response.json()).message, /isn't switched on yet/);
  assert.equal((await poRow(d.id)).status, 'scheduled');
});

test('POST SHEET POST (audited): an explicit PUBLIC choice with a commercial disclosure is recorded exactly as chosen, nothing sent', async (t) => {
  const { fake, ext } = await setup(t);
  await connectOwner(fake, ext);
  const d = await seedDraft();
  as(OWNER);
  const pub = { ...choices, privacy: 'PUBLIC_TO_EVERYONE', commercial: true, yourBrand: true, brandedContent: true, aiGenerated: true };
  const response = await sheetPost(d.id, await postBody(d, pub));
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const consent = await stored(d.id);
  assert.deepEqual(consent.settings, pub);
  const row = await poRow(d.id);
  assert.deepEqual([row.status, row.privacy_level, row.disable_comment, row.disable_duet, row.disable_stitch,
    row.brand_content_toggle, row.brand_organic_toggle, row.is_aigc],
  ['scheduled', 'PUBLIC_TO_EVERYONE', false, true, true, true, true, true]);
  assert.ok(fake.calls.every((c) => c.method === 'GET' || c.path.endsWith('/connect/tiktok')), 'nothing sent: approval and a send authorization are still required');
});

test('CONSENT VALIDITY: a consent for a replaced account is refused with a clear message; re-confirming binds the new account', async (t) => {
  const { fake, ext } = await setup(t);
  await connectOwner(fake, ext);
  const d = await seedDraft();
  as(OWNER);
  assert.equal((await sheetPost(d.id, await postBody(d))).status, 200);
  // The owner reconnects PostOnce with a different TikTok account.
  await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [OWNER, (await one('select id from businesses where owner_user_id=$1', [OWNER])).id, ext(OWNER), ACCT_2]);
  assert.equal((await poRow(d.id)).status, 'reconnect_required', 'the old consent is parked, never redirected');
  // Re-approving with the stored (old-account) consent is refused, understandably.
  const version = Number((await one('select content_version from mara_drafts where id=$1', [d.id])).content_version);
  const refused = await draftRoute.PATCH(new Request(`${ORIGIN}/api/social-drafts/${d.id}`, { method: 'PATCH', body: JSON.stringify({ contentVersion: version, scheduledAt: '2099-02-01T12:00:00Z', decision: 'approved' }) }), { params: Promise.resolve({ id: d.id }) });
  const refusedBody = await refused.json();
  assert.equal(refused.status, 409, JSON.stringify(refusedBody));
  assert.match(refusedBody.error, /PostOnce didn't accept this approval/);
  assert.equal((await poRow(d.id)).postonce_account_id, ACCT);
  // Confirming again in the sheet records a consent for the NEW account.
  fake.accounts.set(ext(OWNER), [account(ACCT_2, ext(OWNER))]);
  const again = await sheetPost(d.id, await postBody(d));
  assert.equal(again.status, 200, JSON.stringify(await again.clone().json()));
  assert.equal((await stored(d.id)).creatorOpenId, `postonce:${ACCT_2}`);
  assert.deepEqual([(await poRow(d.id)).status, (await poRow(d.id)).postonce_account_id], ['scheduled', ACCT_2]);
});

test('PROVIDER SWITCH from the sheet: direct → PostOnce while unsent; refused once PostOnce may have it', async (t) => {
  const { fake, ext } = await setup(t);
  await connectOwner(fake, ext);
  let d = await seedDraft();
  // Previously confirmed through direct TikTok and queued there.
  const directConsent = { version: 1, creatorOpenId: 'synthetic-direct-open-id', creatorNickname: null, declaration: 'none',
    consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: 'f'.repeat(64), settings: choices };
  await rows(`update mara_drafts set status='approved', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(directConsent)]);
  d = await one('select * from mara_drafts where id=$1', [d.id]);
  await syncSocialDraftToTikTokQueue(nativeVideoDb(db), OWNER, d.id, { status: 'approved', scheduledAt: '2099-01-01T12:00:00.000Z',
    title: d.title, caption: d.content, tiktokPost: directConsent, contentVersion: Number(d.content_version) });
  assert.equal((await one("select status from tiktok_publish_queue where draft_id=$1", [d.id])).status, 'scheduled');

  as(OWNER);
  const switched = await sheetPost(d.id, await postBody(d));
  assert.equal(switched.status, 200, JSON.stringify(await switched.clone().json()));
  assert.equal((await one("select status from tiktok_publish_queue where draft_id=$1", [d.id])).status, 'cancelled');
  assert.equal((await one('select provider from draft_tiktok_provider_claims where draft_id=$1', [d.id])).provider, 'postonce');
  assert.equal((await poRow(d.id)).status, 'scheduled');

  // PostOnce accepts it (as the worker would record), then the owner tries to change it.
  // All migrations: the stop is installed engaged; the business is released (0105) in setup.
  await rows("select set_postonce_tiktok_emergency_stop(false, 'test_release')");
  const [job] = await rows("select * from claim_due_postonce_tiktok_jobs(10, '2100-01-01'::timestamptz)");
  await bindForGate(rows, { id: job.id, owner: OWNER, token: job.claim_token });
  await rows('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, job.claim_token]);
  await rows("select record_postonce_tiktok_accepted($1,$2,'po_post_1','synthetic_accepted')", [job.id, OWNER]);
  const blocked = await sheetGet(d.id);
  // 0097: the draft itself now shows PostOnce's in-flight send as provider-owned,
  // so the sheet refuses at the draft lock, before the PostOnce-specific check.
  const blockedBody = await blocked.json();
  assert.equal(blocked.status, 409);
  assert.match(blockedBody.error, /can't be changed here/);
  const blockedPost = await sheetPost(d.id, await postBody(d));
  assert.equal(blockedPost.status, 409);
  assert.equal((await poRow(d.id)).postonce_post_id, 'po_post_1');
});

test('ROUTING OFF: PostOnce routes and the sheet branch are unavailable; nothing is stored or called', async (t) => {
  const { fake } = await setup(t, { env: {} });
  const d = await seedDraft();
  as(OWNER);
  assert.equal((await startConnect()).status, 503);
  assert.deepEqual(await (await statusRoute.GET()).json(), { available: false, connected: false, status: null, username: null });
  const response = await sheetGet(d.id);
  assert.deepEqual([response.status, (await response.json()).code], [503, 'postonce_unavailable']);
  assert.equal((await sheetPost(d.id, await postBody(d))).status, 503);
  assert.equal(fake.calls.length, 0);
  assert.equal(await one('select count(*)::int n from postonce_connect_states').then((r) => r.n), 0);
});
