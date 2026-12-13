// PostOnce READ-ONLY post reader (GET /v1/posts/{id}) — MOCKED HTTP only.
// Every response here is synthetic; the global fetch throws so nothing can
// reach the network. Shapes follow postonce.to/api/openapi.json (Post,
// PostTarget, `{ data: Post }` envelope) as read on 2026-12-11.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

const { createPostOnceClient, PostOnceApiError } = await import('../lib/postonce/client.ts');
const {
  createPostOnceTikTokPostReader, createPostOnceTikTokPostReaderFromEnv, POSTONCE_POST_READ_TIMEOUT_MS,
} = await import('../lib/postonce/tiktok-sender.ts');
const { selectPostOnceTarget } = await import('../lib/postonce/tiktok-reconcile.ts');

globalThis.fetch = async () => { throw new Error('network is forbidden in this suite'); };

const KEY = 'po_live_synthetic_reader_key_0001';
const POST = '3f2b8c1e-7a4d-4e2b-9c11-5d6e7f8a9b0c';
const ACCT = 'acct_synthetic_a';
const ACCT_2 = 'acct_synthetic_b';
const ENV = {
  POSTONCE_TIKTOK_ADAPTER_ENABLED: 'true', POSTONCE_API_KEY: KEY,
  POSTONCE_EXTERNAL_ID_SECRET: 'external-id-secret-synthetic-0123456789', POSTONCE_TIKTOK_ROUTING_ENABLED: 'true',
};

/** A recording fetch: each call answers from `responder(url, init)`. */
function http(responder) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return responder(url, init); };
  return { calls, fetchImpl };
}
const json = (body, status = 200, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const target = (over = {}) => ({
  target_post_id: 'tp_1', account_id: ACCT, platform: 'tiktok', target_variant: null, username: 'synthetic',
  status: 'published', error: null, platform_post_id: null, platform_post_url: null, scheduled_time: null, ...over,
});
const post = (targets, over = {}) => ({ data: { id: POST, content: 'c', external_id: null, media: [], origin: 'api',
  publish_at: null, status: 'published', created_at: '2026-12-11T00:00:00Z', targets, ...over } });
function reader(responder, timeoutMs) {
  const h = http(responder);
  const client = createPostOnceClient({ apiKey: KEY, fetchImpl: h.fetchImpl, ...(timeoutMs ? { timeoutMs } : {}) });
  return { ...h, reader: createPostOnceTikTokPostReader({ client }) };
}
async function rejects(promise, check) {
  let error = null;
  try { await promise; } catch (e) { error = e; }
  assert.ok(error, 'expected a rejection');
  check(error);
  return error;
}
/** Read-only: exactly one GET of the documented URL, no body, no idempotency key, key only in Authorization. */
function assertReadOnly(calls, n = 1) {
  assert.equal(calls.length, n);
  for (const { url, init } of calls) {
    assert.equal(url, `https://postonce.to/api/public/v1/posts/${POST}`);
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['Idempotency-Key'], undefined);
    assert.equal(init.headers['Content-Type'], undefined);
    assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
    assert.ok(!url.includes(KEY));
  }
}

test('PRIVATE published target: no TikTok id or URL is invented', async () => {
  const r = reader(() => json(post([target()])));
  const status = await r.reader.getPost({ accountId: ACCT, postId: POST });
  assert.deepEqual(status, { postId: POST, rawStatus: 'published',
    targets: [{ accountId: ACCT, status: 'published', platformPostId: null, platformPostUrl: null }] });
  assertReadOnly(r.calls);
});

test('PUBLIC published target: id and URL are passed through exactly', async () => {
  const url = 'https://www.tiktok.com/@synthetic/video/7300000000000000001';
  const r = reader(() => json(post([target({ platform_post_id: '7300000000000000001', platform_post_url: url })])));
  const { targets } = await r.reader.getPost({ accountId: ACCT, postId: POST });
  assert.deepEqual(targets, [{ accountId: ACCT, status: 'published', platformPostId: '7300000000000000001', platformPostUrl: url }]);
  // An id without a URL (or a URL without an id) is never completed from the other.
  const idOnly = reader(() => json(post([target({ platform_post_id: '7300000000000000001' })])));
  assert.deepEqual((await idOnly.reader.getPost({ accountId: ACCT, postId: POST })).targets[0], { accountId: ACCT, status: 'published', platformPostId: '7300000000000000001', platformPostUrl: null });
  const urlOnly = reader(() => json(post([target({ platform_post_url: url })])));
  assert.deepEqual((await urlOnly.reader.getPost({ accountId: ACCT, postId: POST })).targets[0], { accountId: ACCT, status: 'published', platformPostId: null, platformPostUrl: url });
});

test('OVERALL published but OUR target still submitted: the target status is what is reported', async () => {
  const r = reader(() => json(post([target({ status: 'submitted' })], { status: 'published' })));
  const s = await r.reader.getPost({ accountId: ACCT, postId: POST });
  assert.equal(s.rawStatus, 'published', 'overall status kept for diagnostics only');
  assert.equal(s.targets[0].status, 'submitted');
  // Unknown statuses are passed through raw for the database to judge (it concludes nothing).
  const u = reader(() => json(post([target({ status: 'quantum_state' })])));
  assert.equal((await u.reader.getPost({ accountId: ACCT, postId: POST })).targets[0].status, 'quantum_state');
});

test('MULTIPLE, MISSING and AMBIGUOUS targets: mapped one-for-one; only an exact account match is ever selected', async () => {
  const many = reader(() => json(post([
    target({ account_id: ACCT_2, status: 'failed' }),
    target({ target_post_id: 'tp_2', account_id: ACCT, status: 'published' }),
    target({ target_post_id: 'tp_3', account_id: null, platform: null, status: 'published' }),
    target({ target_post_id: 'tp_4', account_id: 'ACCT_SYNTHETIC_A', status: 'published' }),
  ], { status: 'partial' })));
  const s = await many.reader.getPost({ accountId: ACCT, postId: POST });
  assert.deepEqual(s.targets.map((t) => [t.accountId, t.status]), [[ACCT_2, 'failed'], [ACCT, 'published'], [null, 'published'], ['ACCT_SYNTHETIC_A', 'published']]);
  const picked = selectPostOnceTarget(s.targets, ACCT);
  assert.deepEqual(picked.target, { accountId: ACCT, status: 'published', platformPostId: null, platformPostUrl: null });
  // A null account id is never filled in and never matches; case differences never match.
  assert.deepEqual(selectPostOnceTarget(s.targets.filter((t) => t.accountId !== ACCT), ACCT), { refusal: 'target_missing' });
  const none = reader(() => json(post([])));
  assert.deepEqual(selectPostOnceTarget((await none.reader.getPost({ accountId: ACCT, postId: POST })).targets, ACCT), { refusal: 'target_missing' });
  const twice = reader(() => json(post([target(), target({ target_post_id: 'tp_2' })])));
  assert.deepEqual(selectPostOnceTarget((await twice.reader.getPost({ accountId: ACCT, postId: POST })).targets, ACCT), { refusal: 'target_ambiguous' });
});

test('INVALID or MALFORMED responses are errors, never a decision', async () => {
  const cases = {
    'bare Post (no envelope)': post([target()]).data,
    'data is an array': { data: [post([target()]).data] },
    'data is null': { data: null },
    'no id': post([target()], { id: undefined }),
    'id is a number': post([target()], { id: 42 }),
    'targets missing': post(undefined, { targets: undefined }),
    'targets not an array': post([], { targets: { 0: target() } }),
    'target not an object': post(['published']),
    'target status not a string': post([target({ status: 1 })]),
    'account id not a string': post([target({ account_id: { id: ACCT } })]),
    'platform post url not a string': post([target({ platform_post_url: ['https://www.tiktok.com/x'] })]),
    'overall status not a string': post([target()], { status: true }),
    'a different post': post([target()], { id: '00000000-0000-4000-8000-000000000000' }),
    'our target is not TikTok': post([target({ platform: 'instagram' })]),
  };
  for (const [name, body] of Object.entries(cases)) {
    const r = reader(() => json(body));
    await rejects(r.reader.getPost({ accountId: ACCT, postId: POST }), (e) => {
      assert.ok(e instanceof PostOnceApiError, name);
      assert.deepEqual([e.operation, e.kind, e.retryable], ['get_post', 'invalid_response', false], name);
    });
  }
  // Another account's target on another platform is someone else's business: mapped, never matched.
  const other = reader(() => json(post([target({ account_id: ACCT_2, platform: 'instagram' }), target()])));
  assert.equal((await other.reader.getPost({ accountId: ACCT, postId: POST })).targets.length, 2);
  // Unreadable or truncated 2xx bodies are uncertain (retryable), never a decision.
  for (const body of ['', '{"data":{"id":', 'not json']) {
    const r = reader(() => json(body));
    await rejects(r.reader.getPost({ accountId: ACCT, postId: POST }), (e) => assert.deepEqual([e.kind, e.retryable], ['response_interrupted', true]));
  }
  // An id that is not the documented UUID format: no request at all.
  for (const bad of ['po_1', '', `${POST}/../../v1/drafts`, null]) {
    const r = reader(() => { throw new Error('must not be called'); });
    await rejects(r.reader.getPost({ accountId: ACCT, postId: bad }), (e) => assert.deepEqual([e.kind, e.providerCode], ['validation', 'post_id_invalid']));
    assert.equal(r.calls.length, 0);
  }
});

test('AUTH, TIMEOUT, 429 and 5xx: sanitized errors that never carry the key', async () => {
  const statuses = [
    [401, { error: { code: 'invalid_api_key', message: `bad key ${KEY}`, hint: 'x' } }, 'auth', false],
    [403, { error: { code: 'insufficient_scope', message: 'm' } }, 'forbidden', false],
    [404, { error: { code: 'not_found', message: 'm' } }, 'not_found', false],
    [429, { error: { code: 'rate_limited', message: 'm' } }, 'rate_limited', true],
    [500, 'upstream exploded', 'provider_unavailable', true],
    [503, { error: { code: 'maintenance', message: 'm' } }, 'provider_unavailable', true],
  ];
  for (const [status, body, kind, retryable] of statuses) {
    const r = reader(() => json(body, status, status === 429 ? { 'Retry-After': '30' } : {}));
    const e = await rejects(r.reader.getPost({ accountId: ACCT, postId: POST }), (err) => assert.deepEqual([err.kind, err.retryable, err.status], [kind, retryable, status]));
    assert.ok(!JSON.stringify({ ...e, message: e.message }).includes(KEY), 'the key never appears in an error');
    assertReadOnly(r.calls);
  }
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const t = reader(hang, 40);
  await rejects(t.reader.getPost({ accountId: ACCT, postId: POST }), (e) => assert.deepEqual([e.kind, e.retryable], ['timeout', true]));
  const n = reader(() => { throw new TypeError('fetch failed'); });
  await rejects(n.reader.getPost({ accountId: ACCT, postId: POST }), (e) => assert.deepEqual([e.kind, e.retryable], ['network', true]));
});

test('ENV FACTORY: inert unless adapter AND routing are configured; production timeout is enforced well under 10 s', async () => {
  assert.equal(createPostOnceTikTokPostReaderFromEnv({}), null);
  assert.equal(createPostOnceTikTokPostReaderFromEnv({ ...ENV, POSTONCE_TIKTOK_ROUTING_ENABLED: undefined }), null);
  assert.equal(createPostOnceTikTokPostReaderFromEnv({ ...ENV, POSTONCE_TIKTOK_ADAPTER_ENABLED: 'false' }), null);
  assert.equal(createPostOnceTikTokPostReaderFromEnv({ ...ENV, POSTONCE_API_KEY: 'sk_not_a_partner_key' }), null);
  // Reading does not require (or enable) real sending.
  assert.equal(ENV.POSTONCE_TIKTOK_REAL_SENDING_ENABLED, undefined);
  const h = http(() => json(post([target()])));
  const real = createPostOnceTikTokPostReaderFromEnv(ENV, h.fetchImpl);
  assert.deepEqual(Object.keys(real), ['getPost'], 'read-only surface');
  assert.equal((await real.getPost({ accountId: ACCT, postId: POST })).targets[0].status, 'published');
  assertReadOnly(h.calls);
  // The factory's own timeout (not a test override) aborts a hung read.
  assert.ok(POSTONCE_POST_READ_TIMEOUT_MS >= 1000 && POSTONCE_POST_READ_TIMEOUT_MS <= 6000);
  const started = Date.now();
  const hung = createPostOnceTikTokPostReaderFromEnv(ENV, (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))));
  await rejects(hung.getPost({ accountId: ACCT, postId: POST }), (e) => assert.equal(e.kind, 'timeout'));
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= POSTONCE_POST_READ_TIMEOUT_MS - 50 && elapsed < POSTONCE_POST_READ_TIMEOUT_MS + 1500, `aborted after ${elapsed} ms`);
});
