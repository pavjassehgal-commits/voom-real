// PostOnce TikTok SENDER FOUNDATION — MOCKED HTTP ONLY. The global fetch throws;
// every PostOnce answer is synthetic. Worker cases run against embedded
// PostgreSQL with every migration (0095 + 0096 + 0097), one rolled-back transaction each.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { SYNTHETIC_MEDIA_ORIGIN, fakeSignedUrl, testMediaSigner } from './helpers/postonce-media.mjs';

const { createPostOnceClient, PostOnceApiError } = await import('../lib/postonce/client.ts');
const { PostOnceAdapterError } = await import('../lib/postonce/tiktok-adapter.ts');
const { postOnceExternalUserId } = await import('../lib/postonce/tenant.ts');
const { tiktokConsentFingerprint } = await import('../lib/tiktok/post-consent.ts');
const S = await import('../lib/postonce/tiktok-sender.ts');
const { runPostOnceTikTokPublishWorker } = await import('../lib/postonce/tiktok-publish-worker.ts');

const SECRET = 's'.repeat(48);
const KEY = 'po_live_synthetic_sender_key_0001';
const OWNER = '11111111-1111-4111-8111-111111111111';
const ACCT = 'acct_synthetic_a';
const AT = '2099-01-01T12:00:00.000Z';
const RUN = new Date('2100-01-01T00:00:00Z');
const later = (minutes) => new Date(RUN.getTime() + minutes * 60 * 1000);
const BUSINESS = '33333333-3333-4333-8333-333333333333';
const DRAFT = '44444444-4444-4444-8444-444444444444';
const POST_KEY = 'voom-post-' + 'k'.repeat(32);
const PATH = `${OWNER}/post-assets/aaaaaaaaaaaaaaaa-${DRAFT}.mp4`;
const BOUND_EXP = Date.parse('2100-01-04T00:00:00Z');
/** The ONE reference the worker would bind for this asset (synthetic signed-URL shape). */
const boundFor = (media) => ({ storagePath: media.storagePath, byteSize: media.byteSize, url: fakeSignedUrl(media.storagePath, BOUND_EXP), expiresAt: new Date(BOUND_EXP).toISOString() });
const withUrl = (request) => ({ ...request, media: { ...request.media, url: boundFor(request.media).url } });

let db;
test.before(async () => {
  globalThis.fetch = async () => { throw new Error('network is forbidden in this suite'); };
  ({ db } = await createSupabaseLite({ stopBefore: '0098' }));
  await db.exec(`create function public.test_claim_due_postonce_json(p_limit integer, p_now timestamptz, p_max_attempts integer, p_stale_after interval)
    returns jsonb language sql as $$ select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      from public.claim_due_postonce_tiktok_jobs(p_limit, p_now, p_max_attempts, p_stale_after) x $$`);
});
test.after(() => db?.close());
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await rows(sql, args))[0];
async function tx(t) { await db.exec('begin'); t.after(async () => { await db.exec('rollback'); }); }

// ---------------------------------------------------------------- doubles
/** A mocked PostOnce HTTP endpoint with real idempotency semantics. `plan` scripts per-request behaviour. */
function postOnceHttp() {
  const h = { requests: [], posts: new Map(), plan: [], n: 0 };
  h.fetchImpl = async (url, init) => {
    h.requests.push({ url, method: init.method, key: init.headers['Idempotency-Key'], body: init.body });
    const step = h.plan.shift();
    if (step?.throw) throw Object.assign(new Error(step.throw), { name: step.throw });
    if (step?.status) return new Response(JSON.stringify(step.body ?? { error: { code: step.code ?? 'x', message: 'm' } }), { status: step.status });
    const prior = h.posts.get(init.headers['Idempotency-Key']);
    if (prior && prior.body !== init.body) return new Response(JSON.stringify({ error: { code: 'idempotency_key_reused', message: 'm' } }), { status: 409 });
    const post = prior ?? { id: `5f0c1a2b-0000-4000-8000-${String(++h.n).padStart(12, '0')}`, body: init.body };
    h.posts.set(init.headers['Idempotency-Key'], post);
    if (step === 'accept_then_timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
    if (step?.raw) return new Response(step.raw, { status: 201 });
    return new Response(JSON.stringify({ data: { id: post.id, status: 'processing' } }), {
      status: 201, headers: prior ? { 'Idempotency-Replayed': 'true' } : {} });
  };
  return h;
}
function fakeAdapter({ owned = [ACCT], privacy = ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR'], interactions = {}, caps } = {}) {
  const a = { privacy, owned, capabilityError: null, reads: 0 };
  a.verifyTikTokOwnership = async ({ accountId }) => {
    if (!a.owned.includes(accountId)) throw new PostOnceAdapterError('account_not_owned');
    return { accountId, username: 'synthetic' };
  };
  a.getTikTokCreatorCapabilities = async ({ accountId }) => {
    a.reads++;
    if (a.capabilityError) throw a.capabilityError;
    if (!a.owned.includes(accountId)) throw new PostOnceAdapterError('account_not_owned');
    // interactions: { commentDisabled, duetDisabled, stitchDisabled } as creator-info reports them (absent = unknown).
    return caps !== undefined ? caps : { accountId, privacyOptions: a.privacy, ...interactions };
  };
  return a;
}
function sender(http, adapter = fakeAdapter()) {
  return S.createPostOnceTikTokSender({
    client: createPostOnceClient({ apiKey: KEY, fetchImpl: http.fetchImpl, timeoutMs: 50 }),
    adapter, externalIdSecret: SECRET, tiktokOptionsContract: S.POSTONCE_TIKTOK_OPTIONS_CONTRACT,
  });
}

// ---------------------------------------------------------------- unit fixtures
const baseRequest = (over = {}) => ({
  accountId: ACCT, idempotencyKey: POST_KEY, caption: 'Launch day #voom', privacyLevel: 'SELF_ONLY',
  disableComment: true, disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false,
  isAigc: false, media: { storagePath: PATH, mimeType: 'video/mp4', byteSize: 100 }, ...over,
});
function consentFor(request, { draftId = DRAFT, duration = 6, account = request.accountId } = {}) {
  const creatorOpenId = 'postonce:' + account;
  const fingerprint = tiktokConsentFingerprint({ draftId, creatorOpenId, title: request.caption, privacyLevel: request.privacyLevel,
    disableComment: request.disableComment, disableDuet: request.disableDuet, disableStitch: request.disableStitch,
    brandContentToggle: request.brandContentToggle, brandOrganicToggle: request.brandOrganicToggle, isAigc: request.isAigc,
    assetStoragePath: request.media.storagePath, assetByteSize: request.media.byteSize, videoDurationSec: duration });
  return { version: 1, creatorOpenId, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: duration,
    fingerprint, settings: { privacy: request.privacyLevel, allowComment: !request.disableComment, allowDuet: !request.disableDuet,
      allowStitch: !request.disableStitch, commercial: false, yourBrand: false, brandedContent: false, aiGenerated: Boolean(request.isAigc) } };
}
/** A send input whose fake gate returns `gate` (default: the planned request, carrying the bound URL). */
function input(planned, { consent = consentFor(planned), gate, clock = () => 0, budget = 10, versions = ['3', '3', '3'], media = planned.media, bind = () => boundFor(media) } = {}) {
  const st = { authorized: 0, binds: 0, dispatchBy: -Infinity };
  return {
    st,
    value: {
      media, clock, deadline: () => st.dispatchBy,
      async bindMedia() { st.binds++; return bind(); },
      async authorize() { st.authorized++; st.dispatchBy = clock() + budget; return gate ?? withUrl(planned); },
      context: { businessId: BUSINESS, draftId: DRAFT, approvedContentVersion: versions[0], draftContentVersion: versions[1],
        draftApprovedContentVersion: versions[2], consent, planned },
    },
  };
}
async function refused(promise, code, status) {
  let error = null;
  try { await promise; } catch (e) { error = e; }
  assert.ok(error instanceof S.PostOnceSendRefusal, `expected refusal ${code}, got ${error}`);
  assert.deepEqual([error.code, error.status], [code, status]);
}

// ================================================================= UNIT
test('CANONICAL REQUEST: one POST /v1/posts of exact bytes with external ids, the consented target and the row key', async () => {
  const http = postOnceHttp();
  const planned = baseRequest();
  const { value, st } = input(planned);
  const accepted = await sender(http).createPost(value);
  assert.equal(st.authorized, 1);
  assert.equal(http.requests.length, 1);
  const [r] = http.requests;
  assert.deepEqual([r.url, r.method, r.key], ['https://postonce.to/api/public/v1/posts', 'POST', POST_KEY]);
  assert.equal(r.body, JSON.stringify({
    content: 'Launch day #voom', external_id: POST_KEY, external_user_id: postOnceExternalUserId(BUSINESS, SECRET),
    media: [{ type: 'video', url: boundFor(planned.media).url }],
    targets: [{ account_id: ACCT, platform_options: { privacy: 'private', comments: false, duet: false, stitch: false, ai_generated: false,
      commercialContent: false, yourBrand: false, brandedContent: false, publish_mode: 'direct' } }],
  }), 'exact bytes, fixed field order, every option explicit, no publish_at (VOOM sends at its own scheduled time)');
  assert.deepEqual(accepted, { postId: http.posts.get(POST_KEY).id, rawStatus: 'processing', replayed: null });
  // Every privacy maps one-to-one; it is never omitted or substituted.
  for (const [voom, po] of [['MUTUAL_FOLLOW_FRIENDS', 'friends'], ['FOLLOWER_OF_CREATOR', 'followers'], ['PUBLIC_TO_EVERYONE', 'public']]) {
    const p = baseRequest({ privacyLevel: voom });
    const h = postOnceHttp();
    await sender(h, fakeAdapter({ privacy: [voom] })).createPost(input(p).value);
    assert.equal(JSON.parse(h.requests[0].body).targets[0].platform_options.privacy, po);
  }
});

test('AUDITED OPTIONS: public, interactions and commercial disclosure are sent explicitly, exactly as consented', async () => {
  const KEYS = ['privacy', 'comments', 'duet', 'stitch', 'ai_generated', 'commercialContent', 'yourBrand', 'brandedContent', 'publish_mode'];
  const open = { commentDisabled: false, duetDisabled: false, stitchDisabled: false };
  const cases = [
    [{ privacyLevel: 'PUBLIC_TO_EVERYONE', disableComment: false, disableDuet: false, disableStitch: false },
      { privacy: 'public', comments: true, duet: true, stitch: true, ai_generated: false, commercialContent: false, yourBrand: false, brandedContent: false, publish_mode: 'direct' }],
    [{ privacyLevel: 'FOLLOWER_OF_CREATOR', brandOrganicToggle: true, isAigc: true },
      { privacy: 'followers', comments: false, duet: false, stitch: false, ai_generated: true, commercialContent: true, yourBrand: true, brandedContent: false, publish_mode: 'direct' }],
    [{ privacyLevel: 'MUTUAL_FOLLOW_FRIENDS', brandContentToggle: true, brandOrganicToggle: true, disableComment: false },
      { privacy: 'friends', comments: true, duet: false, stitch: false, ai_generated: false, commercialContent: true, yourBrand: true, brandedContent: true, publish_mode: 'direct' }],
  ];
  for (const [over, expected] of cases) {
    const planned = baseRequest(over);
    const h = postOnceHttp();
    await sender(h, fakeAdapter({ privacy: ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'PUBLIC_TO_EVERYONE'], interactions: open }))
      .createPost(input(planned).value);
    assert.equal(h.requests.length, 1, JSON.stringify(over));
    const options = JSON.parse(h.requests[0].body).targets[0].platform_options;
    assert.deepEqual(options, expected);
    assert.deepEqual(Object.keys(options), KEYS, 'every key, fixed order: nothing left to PostOnce defaults');
  }
});

test('BYTE IDENTITY: every retry of one approved version sends identical bytes under the same key', async () => {
  const http = postOnceHttp();
  http.plan.push('accept_then_timeout');
  const planned = baseRequest();
  await assert.rejects(sender(http).createPost(input(planned).value), (e) => e instanceof PostOnceApiError && e.kind === 'timeout');
  const replay = await sender(http).createPost(input(structuredClone(planned)).value);
  assert.equal(http.requests.length, 2);
  assert.equal(http.requests[0].body, http.requests[1].body);
  assert.equal(http.requests[0].key, http.requests[1].key);
  assert.deepEqual([http.posts.size, replay.replayed], [1, true]);
  // A media URL regenerated per attempt would change the bytes: PostOnce answers 409 key-reused.
  // (The worker never does this: a retry reuses the stored binding; see WORKER MEDIA below.)
  const regenerated = (n) => ({ ...boundFor(planned.media), url: fakeSignedUrl(PATH, BOUND_EXP + n * 1000) });
  const h2 = postOnceHttp();
  for (const n of [1, 2]) {
    const attempt = input(planned, { bind: () => regenerated(n), gate: { ...planned, media: { ...planned.media, url: regenerated(n).url } } });
    if (n === 1) await sender(h2).createPost(attempt.value);
    else await assert.rejects(sender(h2).createPost(attempt.value), (e) => e.kind === 'idempotency_conflict');
  }
});

test('AUTHORIZATION TO DISPATCH: past the deadline nothing is sent; the gate answer must equal the planned request', async () => {
  const http = postOnceHttp();
  const planned = baseRequest();
  let t = 0;
  const late = input(planned, { clock: () => t, budget: 10 });
  late.value.authorize = async () => { late.st.authorized++; late.st.dispatchBy = 10; t = 11; return withUrl(planned); };
  await refused(sender(http).createPost(late.value), 'dispatch_deadline_missed', 'scheduled');
  // Exactly at the deadline is still allowed; a never-set deadline always refuses.
  t = 0;
  const edge = input(planned, { clock: () => t });
  edge.value.authorize = async () => { edge.st.dispatchBy = 10; t = 10; return withUrl(planned); };
  await sender(http).createPost(edge.value);
  const unset = input(planned);
  unset.value.authorize = async () => withUrl(planned);
  await refused(sender(postOnceHttp()).createPost(unset.value), 'dispatch_deadline_missed', 'scheduled');
  // A gate answer that differs from the planned request in ANY field is never sent.
  for (const gate of [{ ...planned, accountId: 'acct_other' }, { ...planned, idempotencyKey: 'voom-post-' + 'z'.repeat(32) },
    { ...planned, privacyLevel: 'PUBLIC_TO_EVERYONE' }, { ...planned, caption: 'edited' }, { ...planned, media: { ...planned.media, byteSize: 101 } }].map(withUrl)) {
    const h = postOnceHttp();
    await refused(sender(h).createPost(input(planned, { gate }).value), 'send_request_mismatch', 'scheduled');
    assert.equal(h.requests.length, 0);
  }
  // The gate's answer must carry exactly the URL the body was built with (0097).
  for (const url of [undefined, fakeSignedUrl(PATH, BOUND_EXP + 1000)]) {
    const h = postOnceHttp();
    await refused(sender(h).createPost(input(planned, { gate: { ...planned, media: { ...planned.media, url } } }).value), 'media_reference_mismatch', 'scheduled');
    assert.equal(h.requests.length, 0);
  }
  assert.equal(http.requests.length, 1, 'only the on-time dispatch was sent');
});

test('CONSENT: recomputed against the approved content, the actual media and the consented account', async () => {
  const planned = baseRequest();
  const cases = [
    [{ consent: null }, 'consent_missing', 'needs_declaration'],
    [{ consent: { ...consentFor(planned), fingerprint: 'f'.repeat(64) } }, 'consent_stale', 'needs_declaration'],
    [{ consent: consentFor(baseRequest({ caption: 'An earlier caption' })) }, 'consent_stale', 'needs_declaration'],
    [{ consent: consentFor(baseRequest({ disableDuet: false })) }, 'consent_stale', 'needs_declaration'],
    // A duration edited without re-consent breaks the fingerprint (the duration itself is taken from the consent record).
    [{ consent: { ...consentFor(planned), videoDurationSec: 7 } }, 'consent_stale', 'needs_declaration'],
    [{ consent: consentFor(baseRequest({ media: { ...planned.media, storagePath: `${OWNER}/post-assets/bbbbbbbbbbbbbbbb-${DRAFT}.mp4` } })) }, 'consent_stale', 'needs_declaration'],
    [{ consent: consentFor(planned, { account: 'acct_other' }) }, 'consent_account_mismatch', 'needs_declaration'],
    [{ versions: ['3', '4', '3'] }, 'approval_changed', 'failed'],
    [{ versions: ['3', '3', '2'] }, 'approval_changed', 'failed'],
    [{ media: { ...planned.media, byteSize: 101 } }, 'media_identity_changed', 'waiting_for_media'],
  ];
  for (const [opts, code, status] of cases) {
    const http = postOnceHttp();
    const { value, st } = input(planned, opts);
    await refused(sender(http).createPost(value), code, status);
    assert.deepEqual([st.authorized, http.requests.length], [0, 0], `${code}: refused before the gate`);
  }
  const unknownSize = baseRequest({ media: { ...planned.media, byteSize: null } });
  await refused(sender(postOnceHttp()).createPost(input(unknownSize, { consent: consentFor(planned) }).value), 'media_identity_unknown', 'waiting_for_media');
});

test('PRIVACY FAILS CLOSED and unsupported settings are refused before the gate', async () => {
  const cases = [
    [baseRequest(), { privacy: ['MUTUAL_FOLLOW_FRIENDS'] }, 'privacy_not_offered', 'needs_declaration'],
    [baseRequest({ privacyLevel: 'PUBLIC_TO_EVERYONE' }), { privacy: ['SELF_ONLY'] }, 'privacy_not_offered', 'needs_declaration'],
    // A privacy VOOM cannot store never even parses as a consent: refused first, as missing consent.
    [baseRequest({ privacyLevel: 'SECRET' }), {}, 'consent_missing', 'needs_declaration'],
    // TikTok: branded content can never be private.
    [baseRequest({ brandContentToggle: true }), {}, 'branded_content_private', 'needs_declaration'],
    // Every setting must be explicit (PostOnce defaults to PUBLIC and interactions ON).
    [baseRequest({ brandOrganicToggle: null }), {}, 'post_setting_missing', 'needs_declaration'],
    [baseRequest({ disableStitch: null }), {}, 'post_setting_missing', 'needs_declaration'],
    [baseRequest({ disableComment: undefined }), {}, 'post_setting_missing', 'needs_declaration'],
    [baseRequest({ isAigc: null }), {}, 'post_setting_missing', 'needs_declaration'],
    // An interaction ON needs creator-info to say it is NOT disabled; unknown counts as disabled.
    [baseRequest({ disableComment: false }), {}, 'comment_not_offered', 'needs_declaration'],
    [baseRequest({ disableComment: false }), { interactions: { commentDisabled: true } }, 'comment_not_offered', 'needs_declaration'],
    [baseRequest({ disableDuet: false }), { interactions: { duetDisabled: null } }, 'duet_not_offered', 'needs_declaration'],
    [baseRequest({ disableStitch: false }), { interactions: { stitchDisabled: true } }, 'stitch_not_offered', 'needs_declaration'],
    // Creator-info that is missing or malformed: nothing is assumed.
    [baseRequest(), { caps: null }, 'creator_info_unavailable', 'scheduled'],
    [baseRequest(), { caps: { privacyOptions: 'SELF_ONLY' } }, 'creator_info_unavailable', 'scheduled'],
    [baseRequest(), { privacy: [] }, 'privacy_not_offered', 'needs_declaration'],
    [baseRequest({ caption: 'x'.repeat(2201) }), {}, 'caption_over_limit', 'needs_declaration'],
    [baseRequest({ caption: '#a #b #c #d #e #f' }), {}, 'hashtags_over_limit', 'needs_declaration'],
    [baseRequest({ media: { storagePath: PATH, mimeType: 'image/gif', byteSize: 100 } }), {}, 'media_format_unsupported', 'waiting_for_media'],
  ];
  for (const [planned, adapterOpts, code, status] of cases) {
    const http = postOnceHttp();
    const { value, st } = input(planned);
    await refused(sender(http, fakeAdapter(adapterOpts)).createPost(value), code, status);
    assert.deepEqual([st.authorized, http.requests.length], [0, 0], code);
  }
  // The mapping itself never omits or substitutes privacy (defence in depth behind the queue's check constraint):
  // PostOnce posts PUBLICLY when privacy is omitted, so a missing privacy can never reach a request.
  for (const privacyLevel of ['SECRET', null, undefined, '', 'self_only', 'public', 'PUBLIC']) {
    assert.deepEqual(S.postOnceTikTokPlatformOptions(baseRequest({ privacyLevel })), { refusal: 'privacy_unmappable' });
  }
  // Boundaries that are allowed: exactly 2,200 characters (code points) and exactly 5 hashtags.
  for (const caption of ['é'.repeat(2200), '#a #b #c #d #e']) {
    const h = postOnceHttp();
    await sender(h).createPost(input(baseRequest({ caption })).value);
    assert.equal(h.requests.length, 1);
  }
  // A missing, non-signed, other-object, other-bucket or other-size binding: fail closed, nothing sent.
  const okBound = boundFor(baseRequest().media);
  for (const bind of [() => null, () => ({ ...okBound, url: 'http://media.synthetic.test/v.mp4' }), () => ({ ...okBound, url: 'not a url' }),
    () => ({ ...okBound, url: okBound.url.replace('https://', 'https://u:p@') }),
    () => ({ ...okBound, url: okBound.url.replace('/mara-media/', '/youtube-uploads/') }),
    () => ({ ...okBound, url: fakeSignedUrl(`${OWNER}/post-assets/bbbbbbbbbbbbbbbb-${DRAFT}.mp4`, BOUND_EXP) }),
    () => ({ ...okBound, storagePath: `${OWNER}/post-assets/bbbbbbbbbbbbbbbb-${DRAFT}.mp4` }), () => ({ ...okBound, byteSize: 101 })]) {
    const h = postOnceHttp();
    const i = input(baseRequest(), { bind });
    await refused(sender(h).createPost(i.value), 'media_reference_unavailable', 'waiting_for_media');
    assert.deepEqual([h.requests.length, i.st.authorized], [0, 0], 'refused before the gate');
  }
  // A binding refusal (the worker's) propagates unchanged; nothing is sent.
  const boom = new Error('worker refusal');
  const h3 = postOnceHttp();
  await assert.rejects(sender(h3).createPost(input(baseRequest(), { bind: () => { throw boom; } }).value), (e) => e === boom);
  assert.equal(h3.requests.length, 0);
  // Only a send that passed every local check gets a URL: refusals never bind.
  const refusedEarly = input(baseRequest({ caption: '#a #b #c #d #e #f' }));
  await refused(sender(postOnceHttp()).createPost(refusedEarly.value), 'hashtags_over_limit', 'needs_declaration');
  assert.equal(refusedEarly.st.binds, 0);
  // Creator info unavailable or account no longer this business's: refused, never a fallback.
  const a = fakeAdapter(); a.capabilityError = new PostOnceApiError('tiktok_creator_info', 'timeout', null, null);
  await refused(sender(postOnceHttp(), a).createPost(input(baseRequest()).value), 'creator_info_unavailable', 'scheduled');
  a.capabilityError = new PostOnceAdapterError('creator_mismatch');
  await refused(sender(postOnceHttp(), a).createPost(input(baseRequest()).value), 'account_not_verified', 'reconnect_required');
  // The sender cannot be constructed without acknowledging the unconfirmed option contract; no env builds one.
  assert.throws(() => S.createPostOnceTikTokSender({ client: {}, adapter: {}, externalIdSecret: SECRET }), /postonce_tiktok_options_unconfirmed/);
  assert.equal(S.createPostOnceTikTokSenderFromEnv({}), null);
  assert.throws(() => S.createPostOnceTikTokSenderFromEnv({ POSTONCE_TIKTOK_REAL_SENDING_ENABLED: 'true', POSTONCE_TIKTOK_ROUTING_ENABLED: 'true',
    POSTONCE_EXTERNAL_ID_SECRET: SECRET, POSTONCE_TIKTOK_ADAPTER_ENABLED: 'true', POSTONCE_API_KEY: KEY }), /postonce_real_sending_unavailable_pending_provider_review/);
});

// ================================================================= WORKER + REAL SENDER
function bridge() {
  const admin = nativeVideoDb(db);
  const rpc = admin.rpc.bind(admin);
  admin.afterRpc = {};
  admin.rpc = async (name, args) => {
    const result = await rpc(name === 'claim_due_postonce_tiktok_jobs' ? 'test_claim_due_postonce_json' : name, args);
    if (admin.afterRpc[name]) await admin.afterRpc[name](result);
    return result;
  };
  return admin;
}
/** A monotonic clock whose next read can be scheduled to jump. */
function clock() {
  const c = { t: 1_000, bumpAfterRead: 0 };
  c.now = () => { const v = c.t; if (c.bumpAfterRead) { c.t += c.bumpAfterRead; c.bumpAfterRead = 0; } return v; };
  return c;
}
let keyN = 0;
/** One approved, consented, queued PostOnce TikTok row (fingerprint computed from the row and asset). */
async function queuedRow(owner = OWNER, over = {}) {
  let b = await one('select id from businesses where owner_user_id=$1', [owner]);
  if (!b) {
    await rows('insert into auth.users(id) values($1)', [owner]);
    b = await one("insert into businesses(owner_user_id, timezone) values($1,'Asia/Dubai') returning id", [owner]);
    await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [owner, b.id, 'voom-b-' + 'o'.repeat(32), ACCT]);
  }
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner]);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','t',$3,$4,'{}') returning id`, [owner, conv.id, over.caption ?? 'Launch day #voom', AT]);
  const path = `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [owner, d.id, path]);
  const request = baseRequest({ caption: over.caption ?? 'Launch day #voom', media: { storagePath: path, mimeType: 'video/mp4', byteSize: 100 } });
  const consent = consentFor(request, { draftId: d.id });
  await rows(`update mara_drafts set status='approved', approval_origin='user', content_meta = jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent)]);
  const dv = await one('select * from mara_drafts where id=$1', [d.id]);
  const fields = JSON.stringify({ consent, privacyLevel: request.privacyLevel, disableComment: true, disableDuet: true, disableStitch: true,
    brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
  await rows('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [owner, d.id, dv.content_version, AT, dv.content, fields, 'voom-post-' + String(++keyN).padStart(32, '0')]);
  return { business: b.id, draft: dv, row: await one('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id]) };
}
// The queue row plus its stored URL (kept in a separate table; read here as the test superuser).
const qrow = (id) => one(`select q.*, u.url as media_url from postonce_tiktok_publish_queue q
  left join postonce_tiktok_media_urls u on u.queue_id = q.id where q.id=$1`, [id]);
const run = (admin, s, now = RUN, opts = {}) => runPostOnceTikTokPublishWorker({ db: admin, sender: s, now, signMedia: testMediaSigner(), mediaOrigin: SYNTHETIC_MEDIA_ORIGIN, ...opts });

test('WORKER: accepted once; a timeout after PostOnce accepted is retried with identical bytes and replayed', async (t) => {
  await tx(t);
  const { business, row } = await queuedRow();
  const http = postOnceHttp();
  http.plan.push('accept_then_timeout');
  let r = await run(bridge(), sender(http));
  assert.deepEqual(Object.values(r.outcomes), ['uncertain']);
  let q = await qrow(row.id);
  assert.deepEqual([q.status, q.failure_code, q.send_count], ['send_uncertain', 'postonce_timeout', 1]);
  r = await run(bridge(), sender(http), later(30));
  assert.deepEqual([Object.values(r.outcomes), Object.values(r.replayed)], [['accepted'], [true]]);
  q = await qrow(row.id);
  assert.deepEqual([q.status, q.postonce_post_id, q.send_count], ['provider_processing', http.posts.get(row.idempotency_key).id, 2]);
  assert.equal(http.requests.length, 2);
  assert.equal(http.requests[0].body, http.requests[1].body, 'byte-identical');
  assert.deepEqual([http.requests[0].key, http.posts.size], [row.idempotency_key, 1]);
  const body = JSON.parse(http.requests[0].body);
  assert.deepEqual([body.external_user_id, body.external_id, body.targets[0].account_id, body.targets[0].platform_options.privacy],
    [postOnceExternalUserId(business, SECRET), row.idempotency_key, ACCT, 'private']);
});

test('WORKER: hold clock starts before the claim; a late dispatch after the gate sends nothing and retries identically', async (t) => {
  await tx(t);
  const { row } = await queuedRow();
  const http = postOnceHttp();
  // A slow CLAIM alone exhausts the hold budget: refused before the gate, handed back unsent.
  let c = clock(); let admin = bridge();
  admin.afterRpc.claim_due_postonce_tiktok_jobs = () => { c.t += 451_000; };
  assert.deepEqual(Object.values((await run(admin, sender(http), RUN, { clock: c.now })).outcomes), ['returned']);
  let q = await qrow(row.id);
  assert.deepEqual([q.status, q.failure_code, q.first_sent_at, http.requests.length], ['scheduled', 'claim_stalled', null, 0]);
  // The gate passes inside its budget, then dispatch slips past the deadline: nothing is sent.
  c = clock(); admin = bridge();
  admin.afterRpc.begin_postonce_tiktok_send = () => { c.t += 9_500; c.bumpAfterRead = 1_000; };
  assert.deepEqual(Object.values((await run(admin, sender(http), RUN, { clock: c.now })).outcomes), ['uncertain']);
  q = await qrow(row.id);
  assert.deepEqual([q.status, q.failure_code, http.requests.length], ['send_uncertain', 'dispatch_deadline_missed', 0]);
  assert.ok(q.first_sent_at, 'the gate committed: possibly received, never failed');
  // The retry sends exactly once, under the row key.
  assert.deepEqual(Object.values((await run(bridge(), sender(http), later(30), { clock: clock().now })).outcomes), ['accepted']);
  assert.deepEqual([http.requests.length, http.requests[0].key], [1, row.idempotency_key]);
});

test('WORKER: consent and privacy changes before the gate hand the row back unsent', async (t) => {
  await tx(t);
  const { row, draft } = await queuedRow();
  const http = postOnceHttp();
  // The creator no longer offers the consented privacy: refused, never a fallback.
  const adapter = fakeAdapter({ privacy: ['PUBLIC_TO_EVERYONE'] });
  assert.deepEqual(Object.values((await run(bridge(), sender(http, adapter))).outcomes), ['returned']);
  let q = await qrow(row.id);
  assert.deepEqual([q.status, q.failure_code, q.first_sent_at], ['needs_declaration', 'privacy_not_offered', null]);
  // The stored consent no longer matches (tampered fingerprint): refused before the gate.
  await rows("update postonce_tiktok_publish_queue set status='scheduled', failure_code=null where id=$1", [row.id]);
  await rows(`update mara_drafts set content_meta = jsonb_set(content_meta, '{tiktokPost,videoDurationSec}', '9') where id=$1`, [draft.id]);
  assert.deepEqual(Object.values((await run(bridge(), sender(http))).outcomes), ['returned']);
  q = await qrow(row.id);
  assert.deepEqual([q.status, q.failure_code, q.first_sent_at], ['needs_declaration', 'consent_stale', null]);
  // No signer (or the db client cannot sign): fail closed, nothing bound or sent.
  await rows("update postonce_tiktok_publish_queue set status='scheduled', failure_code=null where id=$1", [row.id]);
  await rows(`update mara_drafts set content_meta = jsonb_set(content_meta, '{tiktokPost,videoDurationSec}', '6') where id=$1`, [draft.id]);
  assert.deepEqual(Object.values((await run(bridge(), sender(http), RUN, { signMedia: null })).outcomes), ['returned']);
  q = await qrow(row.id);
  assert.deepEqual([q.status, q.failure_code, q.first_sent_at, q.media_url], ['scheduled', 'media_sign_failed', null, null]);
  assert.equal(http.requests.length, 0, 'nothing was ever sent');
});

test('WORKER: provider errors — 401 fails a first attempt; 429/5xx/in-progress/unknown 409/unreadable 201 stay uncertain; key-reused is unresolved', async (t) => {
  const cases = [
    [{ status: 401, code: 'invalid_api_key' }, 'failed', 'failed', 'postonce_auth'],
    [{ status: 429, code: 'rate_limited' }, 'uncertain', 'send_uncertain', 'postonce_rate_limited'],
    [{ status: 503, code: 'maintenance' }, 'uncertain', 'send_uncertain', 'postonce_provider_unavailable'],
    [{ status: 409, code: 'idempotency_request_in_progress' }, 'uncertain', 'send_uncertain', 'postonce_idempotency_in_progress'],
    [{ status: 409, code: 'undocumented_conflict' }, 'uncertain', 'send_uncertain', 'postonce_conflict'],
    [{ raw: '{"data":{"status":"processing"}}' }, 'uncertain', 'send_uncertain', 'postonce_response_interrupted'],
    [{ status: 409, code: 'idempotency_key_reused' }, 'unresolved', 'unresolved', 'postonce_idempotency_key_reused'],
  ];
  for (const [step, outcome, status, failure] of cases) {
    // Each case in its own rolled-back transaction (a possibly-sent row can never be withdrawn).
    await t.test(failure, async (st) => {
      await tx(st);
      const { row } = await queuedRow();
      const http = postOnceHttp();
      http.plan.push(step);
      const r = await run(bridge(), sender(http));
      assert.deepEqual(Object.values(r.outcomes), [outcome]);
      const q = await qrow(row.id);
      assert.deepEqual([q.status, q.failure_code, q.postonce_post_id, http.requests.length], [status, failure, null, 1]);
    });
  }
});

// ================================================================= WORKER MEDIA (0097)
test('WORKER MEDIA: ONE signed URL per publishing attempt; an uncertain retry never signs and sends identical bytes', async (t) => {
  await tx(t);
  const { row } = await queuedRow();
  const http = postOnceHttp();
  http.plan.push('accept_then_timeout');
  const signer = testMediaSigner();
  assert.deepEqual(Object.values((await run(bridge(), sender(http), RUN, { signMedia: signer })).outcomes), ['uncertain']);
  const bound = await qrow(row.id);
  assert.equal(signer.calls.length, 1);
  assert.deepEqual(signer.calls[0], { path: bound.media_storage_path, ttl: 72 * 3600 });
  assert.equal(JSON.parse(http.requests[0].body).media[0].url, bound.media_url, 'the body carries the stored URL');
  // Retry: the stored binding, no new signature, byte-identical body, replayed by PostOnce.
  const r = await run(bridge(), sender(http), later(30), { signMedia: signer });
  assert.deepEqual([Object.values(r.outcomes), Object.values(r.replayed)], [['accepted'], [true]]);
  assert.equal(signer.calls.length, 1, 'never re-signed after a possible send');
  assert.equal(http.requests[0].body, http.requests[1].body);
  assert.equal((await qrow(row.id)).media_url, bound.media_url);
});

test('WORKER MEDIA: a signer failure, a URL for another object or an unreadable lifetime binds and sends nothing', async (t) => {
  await tx(t);
  const { row } = await queuedRow();
  const http = postOnceHttp();
  for (const [override, failure] of [
    [() => null, 'media_sign_failed'],
    [(path) => fakeSignedUrl(path.replace('aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'), Date.now() + 72 * 3600 * 1000), 'media_reference_invalid'],
    [(path) => fakeSignedUrl(path, Date.now() + 72 * 3600 * 1000, { payloadUrl: 'mara-media/someone-else.mp4' }), 'media_reference_invalid'],
    [(path) => fakeSignedUrl(path, Date.now() + 72 * 3600 * 1000).replace(/token=.*/, 'token=' + 'x'.repeat(40)), 'media_reference_invalid'],
    [(path) => fakeSignedUrl(path, Date.now() + 10 * 3600 * 1000), 'media_reference_invalid'], // too short-lived: the database refuses it
    // Another host, even with the right path and a readable token: never the configured project.
    [(path) => fakeSignedUrl(path, Date.now() + 72 * 3600 * 1000, { host: 'other-project.supabase.invalid' }), 'media_reference_invalid'],
  ]) {
    await rows("update postonce_tiktok_publish_queue set status='scheduled', failure_code=null, attempts=0 where id=$1", [row.id]);
    assert.deepEqual(Object.values((await run(bridge(), sender(http), RUN, { signMedia: testMediaSigner({ override }) })).outcomes), ['returned'], failure);
    const q = await qrow(row.id);
    assert.deepEqual([q.status, q.failure_code, q.first_sent_at, q.media_url], ['scheduled', failure, null, null], failure);
  }
  // No configured project origin: nothing is signed, bound or sent.
  const unsigned = testMediaSigner();
  for (const mediaOrigin of [null, 'http://synthetic-project.supabase.invalid']) {
    await rows("update postonce_tiktok_publish_queue set status='scheduled', failure_code=null, attempts=0 where id=$1", [row.id]);
    const { postOnceMediaOrigin } = await import('../lib/postonce/media-binding.ts');
    assert.deepEqual(Object.values((await run(bridge(), sender(http), RUN, { signMedia: unsigned, mediaOrigin: postOnceMediaOrigin(mediaOrigin ?? undefined) })).outcomes), ['returned']);
    const q = await qrow(row.id);
    assert.deepEqual([q.status, q.failure_code, q.media_url], ['scheduled', 'media_origin_unconfigured', null]);
  }
  assert.equal(unsigned.calls.length, 0);
  assert.equal(http.requests.length, 0);
});

test('WORKER MEDIA: the asset replaced between binding and the gate is never sent; an expired stored URL is never replaced on retry', async (t) => {
  await tx(t);
  const { row, draft } = await queuedRow();
  const http = postOnceHttp();
  // Replacement right after binding: the version bump withdraws the row; the gate refuses; nothing is sent.
  const admin = bridge();
  admin.afterRpc.bind_postonce_tiktok_media = async () => {
    await rows("update post_draft_assets set storage_path = replace(storage_path, 'aaaaaaaaaaaaaaaa', 'cccccccccccccccc') where draft_id=$1", [draft.id]);
  };
  assert.deepEqual(Object.values((await run(admin, sender(http))).outcomes), ['lease_lost']);
  let q = await qrow(row.id);
  assert.deepEqual([q.first_sent_at, http.requests.length], [null, 0]);
  assert.notEqual(q.status, 'sending');

  // A possibly-delivered row whose stored URL expired: refused at the gate, kept uncertain, never re-signed.
  const second = await queuedRow(OWNER, { caption: 'Second #voom' });
  const h2 = postOnceHttp();
  h2.plan.push({ throw: 'TimeoutError' });
  assert.deepEqual(Object.values((await run(bridge(), sender(h2))).outcomes), ['uncertain']);
  await db.exec('set session_replication_role = replica');
  await rows(`update postonce_tiktok_publish_queue set media_bound_at = now() - interval '73 hours',
    media_url_expires_at = now() - interval '1 minute' where id=$1`, [second.row.id]);
  await db.exec('set session_replication_role = origin');
  const signer = testMediaSigner();
  assert.deepEqual(Object.values((await run(bridge(), sender(h2), later(30), { signMedia: signer })).outcomes), ['uncertain']);
  q = await qrow(second.row.id);
  assert.deepEqual([q.status, q.failure_code, signer.calls.length, h2.requests.length], ['send_uncertain', 'media_expired', 0, 1]);
});
