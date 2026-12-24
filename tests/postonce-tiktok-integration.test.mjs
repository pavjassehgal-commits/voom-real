/**
 * PostOnce TikTok application integration — MOCKED provider, embedded PostgreSQL.
 *
 * Migration 0095 is applied only inside this in-memory test database. Nothing
 * contacts PostOnce or TikTok: fetch throws, and every provider response comes
 * from an in-memory fake that models the behaviour VOOM depends on (ownership
 * by external user, idempotent replay under the same key, interrupted responses).
 * Provider status strings below are SYNTHETIC; PostOnce's real vocabulary is
 * unconfirmed, which is exactly why none of them is treated as published.
 */
import { SYNTHETIC_MEDIA_ORIGIN, testMediaSigner } from './helpers/postonce-media.mjs';
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';

const { syncSocialDraftToTikTokQueue } = await import('../lib/social/server-drafts.ts');
const config = await import('../lib/postonce/config.ts');
const { postOncePostIdempotencyKey, postOnceDraftIdempotencyKey } = await import('../lib/postonce/tenant.ts');
const { PostOnceApiError } = await import('../lib/postonce/client.ts');
const { PostOnceAdapterError } = await import('../lib/postonce/tiktok-adapter.ts');
const { createPostOnceTikTokSenderFromEnv } = await import('../lib/postonce/tiktok-sender.ts');
const { runPostOnceTikTokPublishWorker } = await import('../lib/postonce/tiktok-publish-worker.ts');
const { reconcilePostOnceTikTokPosts } = await import('../lib/postonce/tiktok-reconcile.ts');

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const AT = '2099-01-01T12:00:00.000Z';
const RUN = new Date('2100-01-01T00:00:00Z');
const ACCT = 'acct_synthetic_a';
const ACCT_OTHER = 'acct_synthetic_b';
const SECRET = 's'.repeat(48);
const ROUTING_ENV = { POSTONCE_TIKTOK_ROUTING_ENABLED: 'true', POSTONCE_EXTERNAL_ID_SECRET: SECRET };
const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false,
  commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (creatorOpenId, fp = 'a') => ({ version: 1, creatorOpenId, creatorNickname: null, declaration: 'music',
  consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: fp.repeat(64), settings });

let db;
test.before(async () => {
  globalThis.fetch = async () => { throw new Error('network is forbidden in this suite'); };
  ({ db } = await createSupabaseLite({ stopBefore: '0098' }));
  // Test-only bridge: PostgREST returns a set-returning RPC as an array.
  await db.exec(`create function public.test_claim_due_postonce_json(p_limit integer, p_now timestamptz, p_max_attempts integer, p_stale_after interval)
    returns jsonb language sql as $$ select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      from public.claim_due_postonce_tiktok_jobs(p_limit, p_now, p_max_attempts, p_stale_after) x $$`);
});
test.after(() => db?.close());

const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await rows(sql, args))[0];

function bridge() {
  const admin = nativeVideoDb(db);
  const rpc = admin.rpc.bind(admin);
  const from = admin.from.bind(admin);
  const calls = { rpc: [], from: [] };
  admin.afterRpc = {};
  admin.rpc = async (name, args) => {
    calls.rpc.push(name);
    const result = await rpc(name === 'claim_due_postonce_tiktok_jobs' ? 'test_claim_due_postonce_json' : name, args);
    if (admin.afterRpc[name]) await admin.afterRpc[name](result);
    return result;
  };
  admin.from = (table) => { calls.from.push(table); return from(table); };
  admin.calls = calls;
  return admin;
}

function withEnv(t, env) {
  const saved = {};
  for (const key of Object.keys(env)) { saved[key] = process.env[key]; process.env[key] = env[key]; }
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
}

async function tx(t) {
  await db.exec('begin');
  t.after(async () => { await db.exec('rollback'); });
}

async function seedOwner(owner, ch, account = ACCT) {
  await rows('insert into auth.users(id) values($1)', [owner]);
  const b = await one("insert into businesses(owner_user_id, timezone) values($1,'Asia/Dubai') returning id", [owner]);
  if (account) {
    await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [owner, b.id, 'voom-b-' + ch.repeat(32), account]);
  }
  return b.id;
}
async function seedDraft(owner, { consent = consentFor('postonce:' + ACCT), origin = 'user' } = {}) {
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner]);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,
      title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','Reviewed title','Reviewed caption',$3,'{"concept":"c"}') returning id`,
    [owner, conv.id, AT]);
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [owner, d.id, `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`]);
  await rows(`update mara_drafts set status='approved', approval_origin=$3,
    content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent), origin]);
  return one('select * from mara_drafts where id=$1', [d.id]);
}
const setConsent = async (id, consent) => {
  await rows("update mara_drafts set content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1", [id, JSON.stringify(consent)]);
  return one('select * from mara_drafts where id=$1', [id]);
};
const snapshot = (d, consent) => ({ status: 'approved', scheduledAt: AT, title: d.title, caption: d.content,
  tiktokPost: consent ?? d.content_meta.tiktokPost, contentVersion: Number(d.content_version) });
const sync = (admin, owner, d, consent) => syncSocialDraftToTikTokQueue(admin, owner, d.id, snapshot(d, consent));
const poRow = (id) => one('select * from postonce_tiktok_publish_queue where draft_id=$1 order by created_at desc limit 1', [id]);
const directLive = async (id) => (await rows("select status from tiktok_publish_queue where draft_id=$1 and status<>'cancelled'", [id])).map((r) => r.status);
const holder = async (id) => (await one('select provider from draft_tiktok_provider_claims where draft_id=$1', [id]))?.provider ?? null;
// 0097: the worker signs ONE media URL per attempt; tests use a synthetic signer.
const runWorker = (admin, sender, now = RUN, opts = {}) => runPostOnceTikTokPublishWorker({ db: admin, sender, now, signMedia: testMediaSigner(), mediaOrigin: SYNTHETIC_MEDIA_ORIGIN, ...opts });

/** In-memory PostOnce. `owned`: business id -> account ids tagged for it. */
function fakePostOnce(owned) {
  const posts = new Map();
  const statuses = new Map();
  const calls = [];
  const plan = [];
  let n = 0;
  const apiError = (kind, status = null, providerCode = null) => new PostOnceApiError('create_internal_draft', kind, status, providerCode);
  return {
    posts, statuses, calls, plan, authorizations: 0,
    hooks: { beforeVerify: null, beforeAuthorize: null },
    async verifyAccount({ businessId, accountId }) {
      if (this.hooks.beforeVerify) { const hook = this.hooks.beforeVerify; this.hooks.beforeVerify = null; await hook(); }
      if (!owned[businessId]?.includes(accountId)) throw new PostOnceAdapterError('account_not_owned');
    },
    // Follows the sender contract: media prep, then authorize() immediately
    // before the (simulated) HTTP request; never sends if authorize() throws.
    async createPost({ authorize }) {
      if (this.hooks.beforeAuthorize) { const hook = this.hooks.beforeAuthorize; this.hooks.beforeAuthorize = null; await hook(); }
      const request = await authorize();
      this.authorizations++;
      calls.push(request);
      const step = plan.shift();
      if (step === 'timeout_before') throw apiError('timeout');
      if (step?.reject) throw apiError(step.reject);
      if (step === 'in_progress') throw apiError('idempotency_in_progress', 409, 'idempotency_request_in_progress');
      let post = posts.get(request.idempotencyKey);
      if (post && JSON.stringify(post.request) !== JSON.stringify(request)) throw apiError('idempotency_conflict', 409, 'idempotency_key_reused');
      const replayed = Boolean(post);
      if (!post) { post = { postId: `po_post_${++n}`, request }; posts.set(request.idempotencyKey, post); }
      if (step?.gate) await step.gate;
      if (step === 'interrupt_after_create') throw apiError('response_interrupted');
      return { postId: post.postId, rawStatus: 'synthetic_accepted', replayed };
    },
    async getPost({ postId }) {
      const s = statuses.get(postId);
      if (!s) throw apiError('provider_unavailable');
      return { postId: s.postId ?? postId, rawStatus: s.rawStatus ?? null, targets: s.targets ?? [] };
    },
  };
}

// ---------------------------------------------------------------------------
test('switches: routing and real sending are off by default; no real sender can be created', () => {
  assert.equal(config.readPostOnceRoutingConfig({}), null);
  assert.equal(config.readPostOnceRoutingConfig({ ...ROUTING_ENV, POSTONCE_TIKTOK_ROUTING_ENABLED: 'TRUE' }), null);
  assert.equal(config.readPostOnceRoutingConfig({ ...ROUTING_ENV, POSTONCE_EXTERNAL_ID_SECRET: 'short' }), null);
  assert.deepEqual(config.readPostOnceRoutingConfig(ROUTING_ENV), { externalIdSecret: SECRET });
  const full = { ...ROUTING_ENV, POSTONCE_TIKTOK_ADAPTER_ENABLED: 'true', POSTONCE_API_KEY: 'po_live_TESTONLY_not_a_real_key_0123' };
  assert.equal(config.isPostOnceRealSendingEnabled(full), false, 'routing + adapter do not enable sending');
  assert.equal(createPostOnceTikTokSenderFromEnv(full), null);
  assert.equal(createPostOnceTikTokSenderFromEnv({}), null);
  const on = { ...full, POSTONCE_TIKTOK_REAL_SENDING_ENABLED: 'true' };
  assert.equal(config.isPostOnceRealSendingEnabled(on), true);
  assert.throws(() => createPostOnceTikTokSenderFromEnv(on), /postonce_real_sending_unavailable_pending_provider_review/);
});

test('idempotency key: matches 0095, bound to business + draft + approved version, distinct from the internal-draft key', () => {
  const id = { businessId: OWNER, draftId: OTHER, approvedContentVersion: 3 };
  const key = postOncePostIdempotencyKey(id, SECRET);
  assert.match(key, /^voom-post-[A-Za-z0-9_-]{32}$/);
  assert.equal(postOncePostIdempotencyKey(id, SECRET), key);
  assert.notEqual(postOncePostIdempotencyKey({ ...id, approvedContentVersion: 4 }, SECRET), key);
  assert.notEqual(postOncePostIdempotencyKey({ ...id, draftId: OWNER }, SECRET), key);
  assert.notEqual(postOnceDraftIdempotencyKey(id, SECRET).slice(-32), key.slice(-32));
  assert.throws(() => postOncePostIdempotencyKey({ ...id, approvedContentVersion: 0 }, SECRET), /invalid_approved_content_version/);
});

test('ROUTING OFF: exactly the direct TikTok path; no PostOnce table or function is touched', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  for (const consent of [consentFor('synthetic-creator'), consentFor('postonce:' + ACCT)]) {
    const d = await seedDraft(OWNER, { consent });
    const admin = bridge();
    await sync(admin, OWNER, d);
    assert.deepEqual(admin.calls.rpc, ['sync_approved_tiktok_draft']);
    assert.deepEqual(admin.calls.from, []);
    assert.equal(await poRow(d.id), undefined);
  }
});

test('ROUTING ON: a PostOnce consent queues for PostOnce with the bound account and key; a direct consent stays direct', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const po = await seedDraft(OWNER);
  const direct = await seedDraft(OWNER, { consent: consentFor('synthetic-creator') });
  await sync(bridge(), OWNER, po);
  await sync(bridge(), OWNER, direct);
  const row = await poRow(po.id);
  assert.equal(row.status, 'scheduled');
  assert.equal(row.postonce_account_id, ACCT);
  assert.equal(row.idempotency_key, postOncePostIdempotencyKey({ businessId: business, draftId: po.id, approvedContentVersion: Number(po.content_version) }, SECRET));
  assert.deepEqual([await holder(po.id), await directLive(po.id)], ['postonce', []]);
  assert.deepEqual([await holder(direct.id), await directLive(direct.id), await poRow(direct.id)], ['direct', ['scheduled'], undefined]);
  // A consent for an account that is not the connected one is refused, never re-targeted.
  const foreign = await seedDraft(OWNER, { consent: consentFor('postonce:' + ACCT_OTHER) });
  await assert.rejects(sync(bridge(), OWNER, foreign), /postonce_tiktok_sync_refused/);
  assert.equal(await poRow(foreign.id), undefined);
});

test('WORKER: does nothing without a sender (real sending off)', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  await seedOwner(OWNER, 'o');
  const d = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d);
  const admin = bridge();
  assert.deepEqual(await runWorker(admin, null), { ran: false, reason: 'sending_disabled', claimed: 0, outcomes: {} });
  assert.deepEqual(admin.calls.rpc, []);
  assert.equal((await poRow(d.id)).status, 'scheduled');
});

test('WORKER + RECONCILE: one post to the consented account; unknown statuses never become published', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const d = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d);
  const po = fakePostOnce({ [business]: [ACCT] });
  const result = await runWorker(bridge(), po);
  assert.equal(result.claimed, 1);
  const row = await poRow(d.id);
  assert.deepEqual(Object.values(result.outcomes), ['accepted']);
  assert.equal(po.calls.length, 1);
  const [req] = po.calls;
  assert.equal(req.accountId, ACCT);
  assert.equal(req.idempotencyKey, row.idempotency_key);
  assert.equal(req.caption, 'Reviewed caption');
  assert.deepEqual([req.privacyLevel, req.disableComment, req.disableDuet, req.disableStitch, req.isAigc], ['SELF_ONLY', false, true, true, false]);
  assert.equal(req.media.storagePath, `${OWNER}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`);
  assert.deepEqual([row.status, row.postonce_post_id, row.postonce_raw_status], ['provider_processing', 'po_post_1', 'synthetic_accepted']);

  // Nothing is due any more: a second run sends nothing.
  assert.equal((await runWorker(bridge(), po)).claimed, 0);
  assert.equal(po.calls.length, 1);

  // Unknown or unreviewed TARGET statuses are stored verbatim and never mean
  // published, whatever the overall post status says.
  for (const [target, overall] of [['processing', 'processing'], ['submitted', 'published'], ['PUBLISH_COMPLETE', 'published'], ['Published', 'published']]) {
    po.statuses.set('po_post_1', { rawStatus: overall, targets: [tgt(ACCT, target, { id: TT_ID })] });
    const r = await reconcilePostOnceTikTokPosts({ db: bridge(), sender: po });
    assert.deepEqual(Object.values(r.states), ['provider_processing'], target);
    const now = await poRow(d.id);
    assert.deepEqual([now.status, now.postonce_target_status, now.postonce_raw_status, now.platform_post_ref],
      ['provider_processing', target, overall, null]);
  }
  // A status about a different post is ignored.
  po.statuses.set('po_post_1', { postId: 'po_post_999', rawStatus: 'published', targets: [tgt(ACCT, 'published')] });
  const other = await reconcilePostOnceTikTokPosts({ db: bridge(), sender: po });
  assert.deepEqual([other.errors, Object.values(other.refused)], [1, ['post_mismatch']]);
  // Provider unreachable: unchanged.
  po.statuses.clear();
  assert.equal((await reconcilePostOnceTikTokPosts({ db: bridge(), sender: po })).errors, 1);
  assert.equal((await poRow(d.id)).status, 'provider_processing');
  // A "reviewed" OVERALL meaning (simulated inside this test transaction) proves nothing.
  await rows("insert into postonce_status_semantics(raw_status, meaning, reviewed_note) values('synthetic_done','published','test-only simulated review')");
  po.statuses.set('po_post_1', { rawStatus: 'synthetic_done', targets: [tgt(ACCT, 'processing')] });
  await reconcilePostOnceTikTokPosts({ db: bridge(), sender: po });
  assert.equal((await poRow(d.id)).status, 'provider_processing', 'only our target can prove publication');
  // The retired 0095 overall-status function is never called.
  const admin = bridge();
  await reconcilePostOnceTikTokPosts({ db: admin, sender: po });
  assert.deepEqual(admin.calls.rpc, ['record_postonce_tiktok_target_outcome']);
});

// ---------------------------------------------------------------------------
// Reconciliation on the 0095 + 0096 stack: target-scoped proof.

const TT_ID = '7300000000000000001';
const TT_URL = 'https://www.tiktok.com/@synthetic/video/7300000000000000001';
function tgt(accountId, status, { id = null, url = null } = {}) {
  return { accountId, status, platformPostId: id, platformPostUrl: url };
}
/** One accepted (provider_processing) PostOnce row for OWNER, privacy as given. */
async function acceptedRow(t, { privacy = 'SELF_ONLY' } = {}) {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const consent = { ...consentFor('postonce:' + ACCT), settings: { ...settings, privacy } };
  const d = await seedDraft(OWNER, { consent });
  await sync(bridge(), OWNER, d, consent);
  const po = fakePostOnce({ [business]: [ACCT] });
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['accepted']);
  const row = await poRow(d.id);
  assert.deepEqual([row.status, row.privacy_level], ['provider_processing', privacy]);
  return { d, po, postId: row.postonce_post_id, row };
}
const reconcile = (po, now) => reconcilePostOnceTikTokPosts({ db: bridge(), sender: po, ...(now ? { now } : {}) });

test('RECONCILE WRONG ACCOUNT: a published target for any other account never publishes our row', async (t) => {
  const { d, po, postId } = await acceptedRow(t);
  const before = await poRow(d.id);
  // Only another account's target: refused before the database is called.
  po.statuses.set(postId, { rawStatus: 'published', targets: [tgt(ACCT_OTHER, 'published', { id: TT_ID, url: TT_URL })] });
  let admin = bridge();
  let r = await reconcilePostOnceTikTokPosts({ db: admin, sender: po });
  assert.deepEqual([r.refused[before.id], r.errors, r.states], ['target_missing', 1, {}]);
  assert.deepEqual(admin.calls.rpc, [], 'nothing recorded');
  assert.deepEqual(await poRow(d.id), before, 'row unchanged');
  // No targets at all / a malformed target list.
  for (const targets of [[], undefined, [null, 'x', { status: 'published' }]]) {
    po.statuses.set(postId, { rawStatus: 'published', targets });
    r = await reconcile(po);
    assert.equal(r.refused[before.id], 'target_missing');
  }
  // Another account published, ours still submitted: ours decides.
  po.statuses.set(postId, { rawStatus: 'partial', targets: [tgt(ACCT_OTHER, 'published', { id: TT_ID }), tgt(ACCT, 'submitted')] });
  r = await reconcile(po);
  assert.deepEqual(Object.values(r.states), ['provider_processing']);
  let row = await poRow(d.id);
  assert.deepEqual([row.status, row.postonce_target_status, row.postonce_target_account_id, row.publish_evidence],
    ['provider_processing', 'submitted', ACCT, null]);
  // Ours failed while another published: failed with PostOnce's distinct code.
  po.statuses.set(postId, { rawStatus: 'partial', targets: [tgt(ACCT_OTHER, 'published'), tgt(ACCT, 'skipped')] });
  r = await reconcile(po);
  row = await poRow(d.id);
  assert.deepEqual([row.status, row.failure_code, row.published_at], ['failed', 'provider_skipped', null]);
  // The database also refuses a forged target account directly.
  admin = bridge();
  const forged = await admin.rpc('record_postonce_tiktok_target_outcome', { p_id: before.id, p_owner: OWNER, p_post_id: postId,
    p_target_account_id: ACCT_OTHER, p_target_status: 'published', p_post_status: null, p_platform_post_id: null,
    p_platform_post_url: null, p_failure_code: null });
  assert.match(String(forged.error?.message ?? forged.error), /postonce_tiktok_target_account_mismatch/);
});

test('RECONCILE AMBIGUOUS: two targets for our account refuse attribution; nothing is marked published', async (t) => {
  const { d, po, postId } = await acceptedRow(t);
  const before = await poRow(d.id);
  for (const targets of [
    [tgt(ACCT, 'published', { id: TT_ID }), tgt(ACCT, 'published', { id: TT_ID })],
    [tgt(ACCT, 'published'), tgt(ACCT, 'failed')],
    [tgt(ACCT, 'submitted'), tgt(ACCT_OTHER, 'published'), tgt(ACCT, 'published')],
  ]) {
    po.statuses.set(postId, { rawStatus: 'published', targets });
    const admin = bridge();
    const r = await reconcilePostOnceTikTokPosts({ db: admin, sender: po });
    assert.deepEqual([r.refused[before.id], r.states], ['target_ambiguous', {}]);
    assert.deepEqual(admin.calls.rpc, []);
    assert.deepEqual(await poRow(d.id), before);
  }
});

test('RECONCILE PRIVATE POST: target published with no TikTok id or URL is verified completion', async (t) => {
  const { d, po, postId, row: accepted } = await acceptedRow(t, { privacy: 'SELF_ONLY' });
  // Pending vocabulary first: still processing.
  for (const status of ['pending', 'scheduled', 'processing', 'submitted']) {
    po.statuses.set(postId, { rawStatus: 'processing', targets: [tgt(ACCT, status)] });
    assert.deepEqual(Object.values((await reconcile(po)).states), ['provider_processing'], status);
  }
  po.statuses.set(postId, { rawStatus: 'published', targets: [tgt(ACCT, 'published')] });
  const r = await reconcile(po);
  assert.deepEqual(Object.values(r.states), ['published']);
  const row = await poRow(d.id);
  assert.deepEqual([row.status, row.publish_evidence, row.postonce_target_status, row.postonce_target_account_id,
    row.platform_post_ref, row.platform_post_url, row.platform_ref_recorded_at],
    ['published', 'target_published', 'published', ACCT, null, null, null]);
  assert.ok(row.published_at);
  assert.deepEqual([row.idempotency_key, row.approved_content_version, row.postonce_post_id, row.first_sent_at?.toString()],
    [accepted.idempotency_key, accepted.approved_content_version, postId, accepted.first_sent_at?.toString()]);
  // A private post is never polled again for a reference, and its evidence is immutable.
  assert.equal((await reconcile(po)).checked, 0);
  await assert.rejects(rows("update postonce_tiktok_publish_queue set publish_evidence=null, status='failed' where id=$1", [row.id]));
  assert.equal(po.calls.length, 1, 'exactly one create-post call overall');
});

test('RECONCILE DELAYED PUBLIC REFERENCE: attached once when it arrives; never replaced; only inside the window', async (t) => {
  const { d, po, postId } = await acceptedRow(t, { privacy: 'PUBLIC_TO_EVERYONE' });
  // Published before TikTok exposes an id/URL: proven by the target alone.
  po.statuses.set(postId, { rawStatus: 'published', targets: [tgt(ACCT, 'published')] });
  assert.deepEqual(Object.values((await reconcile(po)).states), ['published']);
  let row = await poRow(d.id);
  assert.deepEqual([row.status, row.platform_post_ref, row.platform_post_url], ['published', null, null]);
  const publishedAt = row.published_at;
  // Still no reference: polled again, nothing changes.
  let r = await reconcile(po);
  assert.deepEqual([r.checked, Object.values(r.states)], [1, ['published']]);
  // An invalid reference (non-TikTok URL, malformed id) is never stored.
  po.statuses.set(postId, { rawStatus: 'published', targets: [tgt(ACCT, 'published', { id: 'bad id!', url: 'https://evil.example/v/1' })] });
  await reconcile(po);
  assert.equal((await poRow(d.id)).platform_ref_recorded_at, null);
  // A reference reported on ANOTHER account's target is never attached to ours.
  po.statuses.set(postId, { rawStatus: 'published', targets: [tgt(ACCT, 'published'), tgt(ACCT_OTHER, 'published', { id: TT_ID, url: TT_URL })] });
  await reconcile(po);
  assert.equal((await poRow(d.id)).platform_post_ref, null);
  // Outside the late-reference window the row is no longer polled.
  assert.equal((await reconcile(po, new Date(Date.now() + 27 * 3600 * 1000))).checked, 0);
  // The validated reference arrives: attached once, publication unchanged.
  po.statuses.set(postId, { rawStatus: 'published', targets: [tgt(ACCT, 'published', { id: TT_ID, url: TT_URL })] });
  r = await reconcile(po);
  assert.deepEqual(Object.values(r.states), ['published']);
  row = await poRow(d.id);
  assert.deepEqual([row.platform_post_ref, row.platform_post_url, row.publish_evidence, String(row.published_at)],
    [TT_ID, TT_URL, 'target_published', String(publishedAt)]);
  assert.ok(row.platform_ref_recorded_at);
  // Once a reference exists the row is no longer polled; a forced conflicting one is refused.
  assert.equal((await reconcile(po)).checked, 0);
  const conflict = await bridge().rpc('record_postonce_tiktok_target_outcome', { p_id: row.id, p_owner: OWNER, p_post_id: postId,
    p_target_account_id: ACCT, p_target_status: 'published', p_post_status: null, p_platform_post_id: '7300000000000000999',
    p_platform_post_url: null, p_failure_code: null });
  assert.match(String(conflict.error?.message ?? conflict.error), /postonce_tiktok_platform_ref_conflict/);
  assert.equal((await poRow(d.id)).platform_post_ref, TT_ID);
});

test('RECONCILE TENANCY: rows of two owners each use only their own consented account', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const a = await seedOwner(OWNER, 'o');
  const b = await seedOwner(OTHER, 'p', ACCT_OTHER);
  const da = await seedDraft(OWNER);
  const db2 = await seedDraft(OTHER, { consent: consentFor('postonce:' + ACCT_OTHER) });
  await sync(bridge(), OWNER, da);
  await sync(bridge(), OTHER, db2);
  const po = fakePostOnce({ [a]: [ACCT], [b]: [ACCT_OTHER] });
  await runWorker(bridge(), po);
  const [ra, rb] = [await poRow(da.id), await poRow(db2.id)];
  // PostOnce (wrongly) reports the same target list for both posts: each row
  // takes only the target for its own account.
  const targets = [tgt(ACCT, 'published'), tgt(ACCT_OTHER, 'failed')];
  po.statuses.set(ra.postonce_post_id, { rawStatus: 'partial', targets });
  po.statuses.set(rb.postonce_post_id, { rawStatus: 'partial', targets });
  const r = await reconcile(po);
  assert.deepEqual([r.states[ra.id], r.states[rb.id]], ['published', 'failed']);
  assert.deepEqual([(await poRow(da.id)).postonce_target_account_id, (await poRow(db2.id)).postonce_target_account_id], [ACCT, ACCT_OTHER]);
});

test('INTERRUPTED RESPONSE + DUPLICATE RETRIES: retries reuse the key; PostOnce holds exactly one post', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const d = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d);
  const po = fakePostOnce({ [business]: [ACCT] });
  po.plan.push('interrupt_after_create', 'timeout_before');
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['uncertain']);
  assert.equal((await poRow(d.id)).status, 'send_uncertain');
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['uncertain']);
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['accepted']);
  assert.equal(po.calls.length, 3);
  assert.equal(new Set(po.calls.map((c) => c.idempotencyKey)).size, 1, 'one key for every attempt');
  assert.equal(po.posts.size, 1, 'no duplicate post');
  const row = await poRow(d.id);
  assert.deepEqual([row.status, row.postonce_post_id, row.send_count], ['provider_processing', 'po_post_1', 3]);
  // Re-syncing the same approved version never re-arms it.
  await assert.rejects(sync(bridge(), OWNER, d), /postonce_tiktok_sync_refused/);
});

test('STALE LEASE: an expired worker and its replacement send under one key; one post, accepted evidence kept', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const d = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d);
  const po = fakePostOnce({ [business]: [ACCT] });
  let release;
  po.plan.push({ gate: new Promise((r) => { release = r; }) });
  const slow = runWorker(bridge(), po);
  while (po.calls.length < 1) await new Promise((r) => setTimeout(r, 5));
  const later = new Date(RUN.getTime() + 20 * 60 * 1000);
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later)).outcomes), ['accepted']);
  release();
  assert.deepEqual(Object.values((await slow).outcomes), ['accepted']);
  assert.equal(po.posts.size, 1);
  const row = await poRow(d.id);
  assert.deepEqual([row.status, row.postonce_post_id], ['provider_processing', 'po_post_1']);
});

test('DEFINITIVE REJECTION fails only a first attempt; a rejected retry stays uncertain, never failed', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const d1 = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d1);
  const po = fakePostOnce({ [business]: [ACCT] });
  po.plan.push({ reject: 'validation' });
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['failed']);
  assert.deepEqual([(await poRow(d1.id)).status, (await poRow(d1.id)).failure_code], ['failed', 'postonce_validation']);
  const d2 = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d2);
  po.plan.push('timeout_before', { reject: 'auth' });
  await runWorker(bridge(), po);
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['uncertain']);
  assert.equal((await poRow(d2.id)).status, 'send_uncertain');
});

test('CROSS-ACCOUNT ISOLATION: each row goes only to its own consented, owned account', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const businessA = await seedOwner(OWNER, 'o', ACCT);
  const businessB = await seedOwner(OTHER, 'x', ACCT_OTHER);
  const a = await seedDraft(OWNER);
  const b = await seedDraft(OTHER, { consent: consentFor('postonce:' + ACCT_OTHER) });
  await sync(bridge(), OWNER, a);
  await sync(bridge(), OTHER, b);
  // PostOnce tags ACCT_OTHER for business A, not B: B's row must not be sent.
  const po = fakePostOnce({ [businessA]: [ACCT, ACCT_OTHER, 'acct_synthetic_c'], [businessB]: [] });
  await runWorker(bridge(), po);
  assert.deepEqual(po.calls.map((c) => c.accountId), [ACCT]);
  assert.deepEqual([(await poRow(b.id)).status, (await poRow(b.id)).first_sent_at], ['reconnect_required', null]);
  // Another owner can never be addressed through this owner's ids.
  await assert.rejects(syncSocialDraftToTikTokQueue(bridge(), OTHER, a.id, snapshot(a)), /postonce_tiktok_sync_refused|social_draft/);
  // Replacing OWNER's account parks unsent rows; nothing goes to the new account.
  const a2 = await seedDraft(OWNER);
  await sync(bridge(), OWNER, a2);
  await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [OWNER, businessA, 'voom-b-' + 'o'.repeat(32), 'acct_synthetic_c']);
  await runWorker(bridge(), po);
  assert.equal(po.calls.length, 1);
  assert.equal((await poRow(a2.id)).status, 'reconnect_required');
});

test('APPROVAL REVOCATION: before claim, between claim and send gate, and after an uncertain send', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const po = fakePostOnce({ [business]: [ACCT] });
  const before = await seedDraft(OWNER);
  await sync(bridge(), OWNER, before);
  await rows("update mara_drafts set content='edited' where id=$1", [before.id]);
  assert.equal((await poRow(before.id)).status, 'cancelled');
  assert.equal((await runWorker(bridge(), po)).claimed, 0);

  const mid = await seedDraft(OWNER);
  await sync(bridge(), OWNER, mid);
  po.hooks.beforeVerify = () => rows("update mara_drafts set content='edited mid-flight' where id=$1", [mid.id]);
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['lease_lost']);
  assert.deepEqual([(await poRow(mid.id)).status, (await poRow(mid.id)).first_sent_at], ['cancelled', null]);

  const after = await seedDraft(OWNER);
  await sync(bridge(), OWNER, after);
  po.plan.push('interrupt_after_create');
  await runWorker(bridge(), po);
  await rows("update mara_drafts set content='edited after send' where id=$1", [after.id]);
  assert.deepEqual([(await poRow(after.id)).status, (await poRow(after.id)).failure_code], ['unresolved', 'approval_revoked_after_send']);
  assert.equal((await runWorker(bridge(), po)).claimed, 0, 'unresolved is never retried');
  assert.equal(po.calls.length, 1);
});

test('PROVIDER SWITCH: re-consent moves an unsent draft between providers; never after PostOnce may have it', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  let d = await seedDraft(OWNER, { consent: consentFor('synthetic-creator') });
  await sync(bridge(), OWNER, d);
  assert.deepEqual([await holder(d.id), await directLive(d.id)], ['direct', ['scheduled']]);
  d = await setConsent(d.id, consentFor('postonce:' + ACCT));
  await sync(bridge(), OWNER, d);
  assert.deepEqual([await holder(d.id), await directLive(d.id), (await poRow(d.id)).status], ['postonce', [], 'scheduled']);
  d = await setConsent(d.id, consentFor('synthetic-creator', 'c'));
  await sync(bridge(), OWNER, d);
  assert.deepEqual([await holder(d.id), await directLive(d.id), (await poRow(d.id)).status], ['direct', ['scheduled'], 'cancelled']);
  d = await setConsent(d.id, consentFor('postonce:' + ACCT, 'd'));
  await sync(bridge(), OWNER, d);
  const po = fakePostOnce({ [business]: [ACCT] });
  await runWorker(bridge(), po);
  assert.equal((await poRow(d.id)).status, 'provider_processing');
  d = await setConsent(d.id, consentFor('synthetic-creator', 'e'));
  await assert.rejects(sync(bridge(), OWNER, d), /social_draft_provider_owned/);
  assert.deepEqual([await holder(d.id), await directLive(d.id)], ['postonce', []]);
});

test('EMERGENCY PAUSE: Autopilot PostOnce posts are cancelled, never sent, and not revived after resume', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const po = fakePostOnce({ [business]: [ACCT] });
  const queued = await seedDraft(OWNER, { origin: 'autopilot' });
  const inFlight = await seedDraft(OWNER, { origin: 'autopilot' });
  const manual = await seedDraft(OWNER);
  await sync(bridge(), OWNER, queued);
  await rows("update postonce_tiktok_publish_queue set scheduled_at='2200-01-01' where draft_id=$1", [queued.id]);
  await sync(bridge(), OWNER, inFlight);
  await sync(bridge(), OWNER, manual);
  // Pause lands after the worker claimed, before the send gate.
  po.hooks.beforeVerify = () => rows("select pause_all_automation($1,'pause-int-key-0001')", [OWNER]);
  await runWorker(bridge(), po);
  assert.equal((await poRow(queued.id)).status, 'cancelled');
  assert.deepEqual([(await poRow(inFlight.id)).status, (await poRow(inFlight.id)).first_sent_at], ['cancelled', null]);
  assert.deepEqual(po.calls.map((c) => c.accountId), [ACCT], 'only the owner-approved post was sent');
  assert.equal((await poRow(manual.id)).status, 'provider_processing');
  await rows('update businesses set automation_paused_at=null where owner_user_id=$1', [OWNER]);
  await assert.rejects(sync(bridge(), OWNER, queued), /postonce_tiktok_sync_refused/);
  assert.equal((await runWorker(bridge(), po, new Date('2300-01-01T00:00:00Z'))).claimed, 0);
  assert.equal(po.calls.length, 1);
});

test('CANCELLATION: unscheduling withdraws an unsent PostOnce row; an accepted one is provider-owned', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const d = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d);
  await syncSocialDraftToTikTokQueue(bridge(), OWNER, d.id, { ...snapshot(d), scheduledAt: null });
  assert.equal((await poRow(d.id)).status, 'cancelled');
  const sent = await seedDraft(OWNER);
  await sync(bridge(), OWNER, sent);
  await runWorker(bridge(), fakePostOnce({ [business]: [ACCT] }));
  await assert.rejects(syncSocialDraftToTikTokQueue(bridge(), OWNER, sent.id, { ...snapshot(sent), scheduledAt: null }), /social_draft_provider_owned/);
  assert.equal((await poRow(sent.id)).status, 'provider_processing');
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Worker safety (0096): last-moment send gate, stalls, takeover, 20-hour window,
// idempotency outcomes. Fake monotonic clock; mocked PostOnce only.

function fakeClock() { const c = { t: 1_000, now: () => c.t }; return c; }
async function queued(t, { origin = 'user' } = {}) {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const d = await seedDraft(OWNER, { origin });
  await sync(bridge(), OWNER, d);
  return { business, d, po: fakePostOnce({ [business]: [ACCT] }) };
}
const ageFirstSend = async (id, interval) => {
  await rows('set local session_replication_role = replica');
  await rows("update postonce_tiktok_publish_queue set first_sent_at = now() - $2::interval where id=$1", [id, interval]);
  await rows('set local session_replication_role = origin');
};
const later = (minutes) => new Date(RUN.getTime() + minutes * 60 * 1000);

test('STALL BEFORE SEND: a claim held past the hold budget is handed back unsent; the next run sends once', async (t) => {
  const { d, po } = await queued(t);
  const clock = fakeClock();
  po.hooks.beforeVerify = () => { clock.t += 451_000; }; // > half of the 900 s stale window
  const admin = bridge();
  assert.deepEqual(Object.values((await runWorker(admin, po, RUN, { clock: clock.now })).outcomes), ['returned']);
  assert.ok(!admin.calls.rpc.includes('begin_postonce_tiktok_send'), 'the send gate is never reached');
  let row = await poRow(d.id);
  assert.deepEqual([row.status, row.failure_code, row.first_sent_at, po.calls.length], ['scheduled', 'claim_stalled', null, 0]);
  assert.deepEqual(Object.values((await runWorker(bridge(), po, RUN, { clock: fakeClock().now })).outcomes), ['accepted']);
  row = await poRow(d.id);
  assert.deepEqual([row.status, po.calls.length, po.posts.size], ['provider_processing', 1, 1]);
});

test('STALL AFTER THE SEND GATE: nothing is sent; kept uncertain; the retry uses the same key and body', async (t) => {
  const { d, po } = await queued(t);
  const clock = fakeClock();
  const admin = bridge();
  admin.afterRpc.begin_postonce_tiktok_send = () => { clock.t += 11_000; }; // gate round-trip > 10 s budget
  assert.deepEqual(Object.values((await runWorker(admin, po, RUN, { clock: clock.now })).outcomes), ['uncertain']);
  let row = await poRow(d.id);
  assert.deepEqual([row.status, row.failure_code, po.calls.length, po.authorizations], ['send_uncertain', 'send_stalled', 0, 0]);
  assert.ok(row.first_sent_at, 'the gate committed, so the row counts as possibly received');
  // Held too long overall while the gate ran: also refused.
  const r2 = bridge(); const c2 = fakeClock();
  r2.afterRpc.begin_postonce_tiktok_send = () => { c2.t += 451_000; };
  assert.deepEqual(Object.values((await runWorker(r2, po, later(1), { clock: c2.now, gateBudgetMs: 1e9 })).outcomes), ['uncertain']);
  assert.equal(po.calls.length, 0);
  // A clean retry sends once, with the row's one key.
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(2), { clock: fakeClock().now })).outcomes), ['accepted']);
  row = await poRow(d.id);
  assert.deepEqual([row.status, po.calls.length, po.posts.size, po.calls[0].idempotencyKey], ['provider_processing', 1, 1, row.idempotency_key]);
});

test('LEASE TAKEOVER: a stalled worker with a superseded claim token never sends', async (t) => {
  const { d, po } = await queued(t);
  let release; const stalled = new Promise((r) => { release = r; });
  po.hooks.beforeAuthorize = () => stalled;
  const slow = runWorker(bridge(), po);
  while (po.hooks.beforeAuthorize) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 20));
  const oldToken = (await poRow(d.id)).claim_token;
  // 16 minutes later the lease is stale: a second worker takes over and sends.
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(16))).outcomes), ['accepted']);
  assert.notEqual((await poRow(d.id)).claim_token, oldToken);
  release();
  assert.deepEqual(Object.values((await slow).outcomes), ['lease_lost']);
  assert.deepEqual([po.calls.length, po.posts.size, (await poRow(d.id)).status], [1, 1, 'provider_processing']);
  // The old token is refused by the database directly too.
  const gate = await bridge().rpc('begin_postonce_tiktok_send', { p_id: (await poRow(d.id)).id, p_owner: OWNER, p_claim_token: oldToken });
  assert.match(String(gate.error?.message), /postonce_tiktok_not_claimed/);
});

test('TWO WORKERS RACING for the same post: one claim, one send', async (t) => {
  const { d, po } = await queued(t);
  const results = await Promise.all([runWorker(bridge(), po), runWorker(bridge(), po), runWorker(bridge(), po)]);
  assert.deepEqual(results.map((r) => r.claimed).sort(), [0, 0, 1]);
  assert.deepEqual([po.calls.length, po.posts.size, (await poRow(d.id)).status], [1, 1, 'provider_processing']);
  // Racing retries of an uncertain send: still one request in flight per run.
  const d2 = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d2);
  po.plan.push('timeout_before');
  await runWorker(bridge(), po);
  const retries = await Promise.all([runWorker(bridge(), po, later(1)), runWorker(bridge(), po, later(1))]);
  assert.deepEqual(retries.map((r) => r.claimed).sort(), [0, 1]);
  assert.equal(new Set(po.calls.slice(1).map((c) => c.idempotencyKey)).size, 1);
  assert.equal((await poRow(d2.id)).status, 'provider_processing');
});

test('20-HOUR BOUNDARY: retried just inside the window; refused at and past it (claim and send gate)', async (t) => {
  const { d, po } = await queued(t);
  po.plan.push('timeout_before');
  await runWorker(bridge(), po);
  // Just inside: retried with the same key.
  await ageFirstSend((await poRow(d.id)).id, '19 hours 59 minutes');
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(1))).outcomes), ['accepted']);
  assert.deepEqual([po.calls.length, new Set(po.calls.map((c) => c.idempotencyKey)).size], [2, 1]);

  // Exactly at the window: the claim moves it to unresolved without a send.
  const d2 = await seedDraft(OWNER); await sync(bridge(), OWNER, d2);
  po.plan.push('timeout_before');
  await runWorker(bridge(), po, later(2));
  await ageFirstSend((await poRow(d2.id)).id, '20 hours');
  const calls = po.calls.length;
  assert.equal((await runWorker(bridge(), po, later(3))).claimed, 0);
  assert.deepEqual([(await poRow(d2.id)).status, (await poRow(d2.id)).failure_code, po.calls.length], ['unresolved', 'retry_window_expired', calls]);

  // Crosses the window while the worker is stalled after claiming: the send gate refuses.
  const d3 = await seedDraft(OWNER); await sync(bridge(), OWNER, d3);
  po.plan.push('timeout_before');
  await runWorker(bridge(), po, later(4));
  await ageFirstSend((await poRow(d3.id)).id, '19 hours 59 minutes');
  const id3 = (await poRow(d3.id)).id;
  po.hooks.beforeAuthorize = () => ageFirstSend(id3, '20 hours 1 minute');
  const before = po.calls.length;
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(5))).outcomes), ['unresolved']);
  assert.deepEqual([(await poRow(d3.id)).status, (await poRow(d3.id)).failure_code, po.calls.length], ['unresolved', 'retry_window_expired', before]);
});

test('IDEMPOTENCY: replay is reported; 409 in-progress retries the same request; 409 key-reused stops as unresolved', async (t) => {
  const { d, po } = await queued(t);
  // Accepted but the response was lost: the retry is a replay of the same post.
  po.plan.push('interrupt_after_create');
  await runWorker(bridge(), po);
  const replay = await runWorker(bridge(), po, later(1));
  assert.deepEqual([Object.values(replay.outcomes), Object.values(replay.replayed)], [['accepted'], [true]]);
  assert.deepEqual([po.posts.size, JSON.stringify(po.calls[0]) === JSON.stringify(po.calls[1])], [1, true], 'same key and byte-identical body');
  assert.deepEqual([(await poRow(d.id)).status, (await poRow(d.id)).postonce_post_id], ['provider_processing', 'po_post_1']);
  const fresh = await seedDraft(OWNER); await sync(bridge(), OWNER, fresh);
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(2))).replayed), [false]);

  // 409 idempotency_request_in_progress: uncertain, retried later with the same request.
  const d2 = await seedDraft(OWNER); await sync(bridge(), OWNER, d2);
  po.plan.push('in_progress');
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(3))).outcomes), ['uncertain']);
  assert.deepEqual([(await poRow(d2.id)).status, (await poRow(d2.id)).failure_code], ['send_uncertain', 'postonce_idempotency_in_progress']);
  const n = po.calls.length;
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(4))).outcomes), ['accepted']);
  assert.equal(JSON.stringify(po.calls[n - 1]), JSON.stringify(po.calls[n]));

  // 409 idempotency_key_reused: PostOnce holds a DIFFERENT request under this key.
  const d3 = await seedDraft(OWNER); await sync(bridge(), OWNER, d3);
  const key = (await poRow(d3.id)).idempotency_key;
  po.posts.set(key, { postId: 'po_post_foreign', request: { idempotencyKey: key, caption: 'something else' } });
  const before = po.calls.length;
  assert.deepEqual(Object.values((await runWorker(bridge(), po, later(5))).outcomes), ['unresolved']);
  const row = await poRow(d3.id);
  assert.deepEqual([row.status, row.failure_code, row.claim_token, row.postonce_post_id], ['unresolved', 'postonce_idempotency_key_reused', null, null]);
  assert.ok(row.first_sent_at);
  assert.equal((await runWorker(bridge(), po, later(60))).claimed, 0, 'never retried');
  assert.equal(po.calls.length, before + 1);
  // A first-attempt key-reuse is never treated as a definitive failure either.
  assert.notEqual(row.status, 'failed');
});

test('PAUSE ALL and CANCELLATION during a stall: the last-moment gate refuses; nothing is sent', async (t) => {
  const { d, po } = await queued(t, { origin: 'autopilot' });
  po.hooks.beforeAuthorize = () => rows("select pause_all_automation($1,'pause-stall-key-0001')", [OWNER]);
  await runWorker(bridge(), po);
  let row = await poRow(d.id);
  assert.deepEqual([row.status, row.first_sent_at, po.calls.length], ['cancelled', null, 0]);
  await rows('update businesses set automation_paused_at=null where owner_user_id=$1', [OWNER]);

  const manual = await seedDraft(OWNER); await sync(bridge(), OWNER, manual);
  po.hooks.beforeAuthorize = () => syncSocialDraftToTikTokQueue(bridge(), OWNER, manual.id, { ...snapshot(manual), scheduledAt: null });
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['lease_lost']);
  row = await poRow(manual.id);
  assert.deepEqual([row.status, row.first_sent_at, po.calls.length], ['cancelled', null, 0]);

  // Approval edited during the stall: refused, never sent.
  const edited = await seedDraft(OWNER); await sync(bridge(), OWNER, edited);
  po.hooks.beforeAuthorize = () => rows("update mara_drafts set content='edited during stall' where id=$1", [edited.id]);
  await runWorker(bridge(), po);
  assert.deepEqual([(await poRow(edited.id)).first_sent_at, po.calls.length], [null, 0]);
});

test('CROSS-PROVIDER during a stall: the direct TikTok path cannot take a draft PostOnce may have', async (t) => {
  const { d, po } = await queued(t);
  // While the worker is stalled before the gate, re-consenting to direct TikTok
  // withdraws the unsent PostOnce row; the stalled worker then cannot send.
  po.hooks.beforeAuthorize = async () => {
    const direct = await setConsent(d.id, consentFor('synthetic-creator', 'f'));
    await sync(bridge(), OWNER, direct);
  };
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['lease_lost']);
  assert.deepEqual([await holder(d.id), await directLive(d.id), po.calls.length], ['direct', ['scheduled'], 0]);

  // Once PostOnce may have it (gate passed, outcome unclear), direct is refused.
  const d2 = await seedDraft(OWNER); await sync(bridge(), OWNER, d2);
  po.plan.push('timeout_before');
  await runWorker(bridge(), po);
  const toDirect = await setConsent(d2.id, consentFor('synthetic-creator', 'g'));
  await assert.rejects(sync(bridge(), OWNER, toDirect), /social_draft_provider_owned|claimed_by_postonce|postonce_tiktok_sync_refused/);
  assert.deepEqual([await holder(d2.id), await directLive(d2.id)], ['postonce', []]);
});

test('SENDER CONTRACT: authorize() runs once; a sender that never authorizes cannot send', async (t) => {
  const { d, po } = await queued(t);
  const twice = { ...po, verifyAccount: po.verifyAccount.bind(po), async createPost({ authorize }) { await authorize(); await authorize(); return { postId: 'x', rawStatus: null, replayed: null }; } };
  await runWorker(bridge(), twice);
  let row = await poRow(d.id);
  assert.equal(row.postonce_post_id, null, 'a second authorize is refused');
  const d2 = await seedDraft(OWNER); await sync(bridge(), OWNER, d2);
  const rogue = { verifyAccount: po.verifyAccount.bind(po), async createPost() { return { postId: 'po_forged', rawStatus: null, replayed: null }; } };
  assert.deepEqual(Object.values((await runWorker(bridge(), rogue)).outcomes).slice(-1), ['returned']);
  row = await poRow(d2.id);
  assert.deepEqual([row.status, row.postonce_post_id, row.first_sent_at], ['scheduled', null, null]);
});

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');
async function sourceFiles(dir) {
  const out = [];
  for (const entry of await readdir(new URL(dir, root), { withFileTypes: true })) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) out.push(...await sourceFiles(`${path}/`));
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) out.push(path);
  }
  return out;
}

test('boundary: only the unscheduled pilot route reaches the worker (via lib/postonce/pilot); only the (unregistered) webhook route reaches the reconciler via its reader factory', async () => {
  const WEBHOOK_ROUTE = 'app/api/integrations/postonce/webhook/route.ts';
  const PILOT_ROUTE = 'app/api/cron/postonce-tiktok-publish/route.ts';
  const pilotImporters = [];
  for (const file of [...await sourceFiles('app/'), ...await sourceFiles('components/'), ...await sourceFiles('lib/')]) {
    if (file.startsWith('lib/postonce/')) continue;
    const text = await read(file);
    if (/postonce\/pilot/.test(text)) pilotImporters.push(file);
    if (file === PILOT_ROUTE) {
      assert.deepEqual([...text.matchAll(/from "@\/lib\/postonce\/([a-z-]+)"/g)].map((m) => m[1]), ['pilot']);
      continue;
    }
    if (file === WEBHOOK_ROUTE) {
      assert.deepEqual([...text.matchAll(/from "@\/lib\/postonce\/([a-z-]+)"/g)].map((m) => m[1]).sort(), ['tiktok-adapter', 'tiktok-sender', 'webhook']);
      assert.match(text, /import \{ createPostOnceTikTokPostReaderFromEnv \} from "@\/lib\/postonce\/tiktok-sender"/);
      assert.ok(!/publish-worker|createPostOnceTikTokSenderFromEnv|createPost\b/.test(text), 'the webhook never sends');
      continue;
    }
    assert.ok(!/postonce\/(tiktok-(publish-worker|reconcile|sender)|webhook)/.test(text), `${file} must not reach the PostOnce worker`);
  }
  // Customer routes may ask lib/postonce/pilot whether this owner is allowed (read-only); only the pilot route can send.
  const GATES = {
    'app/api/integrations/postonce/callback/route.ts': ['isPostOncePilotOwnerAllowed'],
    'app/api/integrations/postonce/connect/route.ts': ['isPostOncePilotOwnerAllowed'],
    'app/api/integrations/postonce/status/route.ts': ['isPostOncePilotOwnerAllowed'],
    'app/api/social-drafts/[id]/tiktok-post/route.ts': ['isPostOnceAppStopReleased', 'isPostOncePilotOwnerAllowed'],
  };
  assert.deepEqual(pilotImporters.sort(), [PILOT_ROUTE, ...Object.keys(GATES)].sort(), 'no other file reaches the pilot module');
  for (const [file, names] of Object.entries(GATES)) {
    const text = await read(file);
    const imports = [...text.matchAll(/import\s*\{([^}]*)\}\s*from "@\/lib\/postonce\/pilot"/g)];
    assert.equal(text.match(/postonce\/pilot/g).length, 1, `${file} imports it once, statically`);
    assert.deepEqual(imports.flatMap((m) => m[1].split(',').map((n) => n.trim()).filter(Boolean)).sort(), names, `${file} uses only the permission checks`);
  }
  const senders = [];
  for (const file of [...await sourceFiles('app/'), ...await sourceFiles('components/'), ...await sourceFiles('lib/')]) {
    if (!file.startsWith('lib/postonce/') && /\b(runPostOnceTikTokPilot|createPostOncePilotSender)\b/.test(await read(file))) senders.push(file);
  }
  assert.deepEqual(senders, [PILOT_ROUTE], 'the pilot route is the one application entry point to sending');
  const webhook = await read('lib/postonce/webhook.ts');
  assert.ok(!/publish-worker|createPost\b|begin_postonce_tiktok_send/.test(webhook), 'the webhook module never sends');
  // The real reader is read-only and gated on adapter + routing configuration (none is set anywhere).
  const senderSrc = await read('lib/postonce/tiktok-sender.ts');
  assert.match(senderSrc, /createPostOnceTikTokPostReaderFromEnv\([\s\S]*?if \(!config \|\| !readPostOnceRoutingConfig\(env\)\) return null;/);
  assert.match(senderSrc, /createPostOnceTikTokSenderFromEnv[\s\S]*?throw new Error\("postonce_real_sending_unavailable_pending_provider_review"\)/, 'still no real sender');
  const drafts = await read('lib/social/server-drafts.ts');
  assert.deepEqual([...drafts.matchAll(/from "@\/lib\/postonce\/([a-z-]+)"/g)].map((m) => m[1]).sort(), ['config', 'in-flight', 'tiktok-routing']);
  // 0097: asset cleanup only asks whether a PostOnce send still holds the object.
  const postData = await read('lib/post/server-data.ts');
  assert.deepEqual([...postData.matchAll(/from "@\/lib\/postonce\/([a-z-]+)"/g)].map((m) => m[1]), ['in-flight']);
  // The signed media URL lives in its own table that only the binding module's
  // two RPCs reach; no application file names that table or a URL column.
  for (const file of [...await sourceFiles('app/'), ...await sourceFiles('components/'), ...await sourceFiles('lib/')]) {
    const text = await read(file);
    assert.ok(!/postonce_tiktok_media_urls|postonce_stored_media_url/.test(text), `${file} never touches the stored media URL`);
    // (Instagram has its own, unrelated media_url column: only PostOnce code is checked for the name.)
    if (/postonce/i.test(text)) assert.ok(!/media_url(?!_expires_at|_matches)/.test(text), `${file} never names a PostOnce media URL column`);
    if (file === 'lib/postonce/media-binding.ts') continue;
    assert.ok(!/rpc\(\s*["'`](bind_postonce_tiktok_media|read_postonce_tiktok_media_binding)/.test(text), `${file} never calls the media RPCs directly`);
  }
  for (const name of ['media-binding.ts', 'tiktok-publish-worker.ts', 'tiktok-sender.ts', 'in-flight.ts']) {
    assert.ok(!/console\./.test(await read(`lib/postonce/${name}`)), `${name} never logs`);
  }
  const vercel = await read('vercel.json');
  assert.ok(!/postonce/i.test(JSON.stringify(JSON.parse(vercel).crons ?? [])), 'no PostOnce cron');
  for (const name of ['tiktok-routing.ts', 'tiktok-sender.ts', 'tiktok-publish-worker.ts', 'tiktok-reconcile.ts', 'connect.ts', 'post-sheet.ts', 'webhook.ts', 'media-binding.ts', 'in-flight.ts']) {
    const text = await read(`lib/postonce/${name}`);
    assert.match(text, /^import "server-only";/m, name);
    assert.ok(!/fetch\(/.test(text), `${name} makes no network call of its own`);
  }
  const client = (await read('lib/postonce/client.ts')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!client.includes('/v1/media'), 'still no media endpoint');
  assert.deepEqual([...client.matchAll(/"(GET|POST)", [`"]\/v1\/posts/g)].map((m) => m[1]).sort(), ['GET', 'POST'], 'one post read and one create-post call, nothing else');
  // Only the (never environment-constructed) sender reaches create-post; the webhook and reconciler never do.
  for (const name of ['webhook.ts', 'tiktok-reconcile.ts', 'tiktok-publish-worker.ts', 'tiktok-adapter.ts']) {
    assert.ok(!/\.createPost\(\{\s*body/.test(await read(`lib/postonce/${name}`)), `${name} never calls the client's create-post`);
  }
});

test('0097 corrections: one provider-owned TikTok rule, distinct unknown-outcome labels, used by every editing lock', async () => {
  const publishState = await import('../lib/social/publish-state.ts');
  const { postOnceDraftLock, postOnceTikTokQueuedDraftIds } = await import('../lib/postonce/in-flight.ts');
  const { tikTokQueueLabel } = await import('../lib/social/server-drafts.ts');
  for (const status of ['posting', 'send_uncertain', 'unresolved', 'provider_processing', 'published']) {
    assert.equal(publishState.isTikTokProviderOwnedQueueStatus(status), true, status);
  }
  for (const status of ['scheduled', 'waiting_for_media', 'needs_declaration', 'permission_required', 'failed', 'cancelled', null, undefined, '']) {
    assert.equal(publishState.isTikTokProviderOwnedQueueStatus(status), false, String(status));
  }
  // Distinct states, never collapsed into "posting"; the lifecycle stays "submitting" (not processing/published/failed).
  const sent = '2026-12-11T00:00:00Z';
  assert.equal(postOnceDraftLock({ status: 'sending', first_sent_at: sent }), 'posting');
  assert.equal(postOnceDraftLock({ status: 'send_uncertain', first_sent_at: sent }), 'send_uncertain');
  assert.equal(postOnceDraftLock({ status: 'unresolved', first_sent_at: sent }), 'unresolved');
  assert.equal(postOnceDraftLock({ status: 'sending', first_sent_at: null }), null);
  assert.equal(publishState.publishStateFromTikTokQueue('send_uncertain'), 'submitting');
  assert.equal(publishState.publishStateFromTikTokQueue('unresolved'), 'submitting');
  const labels = new Set(['posting', 'send_uncertain', 'unresolved', 'provider_processing', 'published'].map(tikTokQueueLabel));
  assert.equal(labels.size, 5, 'every provider-owned state has its own wording');
  assert.equal(tikTokQueueLabel('send_uncertain'), 'Confirming with TikTok');
  assert.equal(tikTokQueueLabel('unresolved'), 'Not confirmed by TikTok — Voom is checking');

  // Every lock site uses the shared rule; no hand-written TikTok list remains.
  const sites = {
    'components/voom/operating/PlanItemCard.tsx': 2,
    'lib/campaign/server.ts': 2,
    'app/api/posts/[id]/asset/route.ts': 1,
    'app/api/social-drafts/[id]/tiktok-post/route.ts': 2,
    'lib/social/server-drafts.ts': 1,
  };
  for (const [file, uses] of Object.entries(sites)) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.equal(source.match(/isTikTokProviderOwnedQueueStatus\(/g)?.length ?? 0, uses, file);
    assert.doesNotMatch(source, /\["posting", "uploading", "provider_processing", "published"\]/, file);
    assert.doesNotMatch(source, /=== "posting" \|\| [a-zA-Z.]+ === "provider_processing" \|\| [a-zA-Z.]+ === "published"/, file);
  }
  // Plan cards, campaigns and plan reconcile read PostOnce on the server client.
  const read = await readFile(new URL('../lib/voom/workflow/read.ts', import.meta.url), 'utf8');
  assert.match(read, /postOnceTikTokDraftDetails\(admin, ownerId, tiktokIds\)/);
  const campaign = await readFile(new URL('../lib/campaign/server.ts', import.meta.url), 'utf8');
  assert.match(campaign, /postOnceTikTokDraftStates\(assetDb, ownerId, draftIds\)\.catch\(\(\) => \{\s*throw new Error\(\"campaign_queue_state_read_failed\"\)/, 'an uncertain read never unlocks');
  assert.match(campaign, /postOnceTikTokDraftLocks\(admin, ownerId, \[action\.draft_id\]\)/);
  const service = await readFile(new URL('../lib/voom/workflow/service.ts', import.meta.url), 'utf8');
  assert.match(service, /new Set<string>\(postOnceQueued\)/);

  // Plan reconcile: a live PostOnce row protects its draft; cancelled does not; absent table = none; other errors throw.
  const fake = (result) => ({ from: () => { const q = { select: () => q, eq: () => q, in: () => Promise.resolve(result) }; return q; } });
  const live = await postOnceTikTokQueuedDraftIds(fake({ data: [{ draft_id: 'a', status: 'scheduled' }, { draft_id: 'b', status: 'cancelled' }], error: null }), 'o', ['a', 'b']);
  assert.deepEqual([...live], ['a']);
  assert.deepEqual([...await postOnceTikTokQueuedDraftIds(fake({ data: null, error: { code: '42P01' } }), 'o', ['a'])], []);
  await assert.rejects(() => postOnceTikTokQueuedDraftIds(fake({ data: null, error: { code: 'XX000' } }), 'o', ['a']), /postonce_tiktok_queue_read_failed/);
});

test('RE-APPROVAL AFTER A DEFINITIVE 403: re-saving the attempted version is refused and changes nothing; only a fresh confirmation (new version) queues a NEW row', async (t) => {
  await tx(t); withEnv(t, ROUTING_ENV);
  const business = await seedOwner(OWNER, 'o');
  const d = await seedDraft(OWNER);
  await sync(bridge(), OWNER, d);
  const po = fakePostOnce({ [business]: [ACCT] });
  po.plan.push({ reject: 'forbidden' });
  assert.deepEqual(Object.values((await runWorker(bridge(), po)).outcomes), ['failed']);
  const failed = await poRow(d.id);
  assert.deepEqual([failed.status, failed.failure_code, failed.send_count], ['failed', 'postonce_forbidden', 1]);
  const failedJson = async () => (await one('select to_jsonb(q)::text j from postonce_tiktok_publish_queue q where id=$1', [failed.id])).j;
  const before = await failedJson();

  // What the editor's pre-sheet save used to do: re-sync the SAME approved version.
  // Correctly refused (that version reached PostOnce; it is never re-armed) and
  // nothing changes — which is why a clean editor must not re-save.
  await assert.rejects(sync(bridge(), OWNER, d), /postonce_tiktok_sync_refused/);
  assert.equal(await failedJson(), before);
  assert.equal(Number((await one('select count(*) n from postonce_tiktok_publish_queue where draft_id=$1', [d.id])).n), 1);

  // The owner's fresh confirmation in the sheet ("Post now"): a new schedule is a
  // new content version with a fresh consent; that version queues a NEW row.
  const NOW_AT = '2099-01-02T09:00:00.000Z';
  await db.exec(`select set_config('voom.authorized_reschedule', '${d.id}', true)`);
  await rows('update mara_drafts set proposed_publish_at=$2 where id=$1', [d.id, NOW_AT]);
  const fresh = await setConsent(d.id, consentFor('postonce:' + ACCT, 'b'));
  assert.equal(fresh.status, 'approved');
  assert.ok(Number(fresh.content_version) > Number(d.content_version), 'a new approved version, not version reuse');
  await syncSocialDraftToTikTokQueue(bridge(), OWNER, d.id, { ...snapshot(fresh), scheduledAt: NOW_AT });
  const all = await rows('select id, status, approved_content_version, idempotency_key, send_count from postonce_tiktok_publish_queue where draft_id=$1 order by created_at', [d.id]);
  assert.equal(all.length, 2);
  assert.equal(all[1].status, 'scheduled');
  assert.equal(Number(all[1].approved_content_version), Number(fresh.content_version));
  assert.equal(all[1].send_count, 0);
  assert.notEqual(all[1].idempotency_key, failed.idempotency_key, 'a new PostOnce key: the failed post is never retried');
  assert.equal(await failedJson(), before, 'the failed attempt stays byte-identical');
  assert.deepEqual([await holder(d.id), await directLive(d.id)], ['postonce', []], 'provider ownership unchanged; no direct row');
});
