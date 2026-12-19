// Migration 0098 (emergency stop + single-authorization claim) through the
// GENERAL worker that ships in the Production candidate — MOCKED HTTP ONLY.
// The staging-only single-send route and runner are not part of this candidate;
// every send here goes through runPostOnceTikTokPublishWorker and a plain
// sender, so the refusals proven below come from the DATABASE alone.
// The global fetch throws; every PostOnce and Storage answer is synthetic.
// Embedded PostgreSQL with EVERY migration (0095–0098); one rolled-back
// transaction per test. True parallel connections: scripts/postonce/0098-real-postgres-concurrency.mjs.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { BIND_SQL, SYNTHETIC_MEDIA_ORIGIN, fakeSignedUrl, testMediaSigner } from './helpers/postonce-media.mjs';

const { createPostOnceClient } = await import('../lib/postonce/client.ts');
const { PostOnceAdapterError } = await import('../lib/postonce/tiktok-adapter.ts');
const { tiktokConsentFingerprint } = await import('../lib/tiktok/post-consent.ts');
const S = await import('../lib/postonce/tiktok-sender.ts');
const W = await import('../lib/postonce/tiktok-publish-worker.ts');

const SECRET = 's'.repeat(48);
const KEY = 'po_live_synthetic_sender_key_0001';
const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ACCT = 'acct_synthetic_a';
const ACCT_OTHER = 'acct_synthetic_b';
const AT = '2099-01-01T12:00:00.000Z';
const RUN = new Date('2100-01-01T00:00:00Z');
const later = (minutes) => new Date(RUN.getTime() + minutes * 60 * 1000);
const H = 3600 * 1000;
const ROLLBACK = readFileSync(new URL('../supabase/rollbacks/0098_postonce_single_send_authorization.sql', import.meta.url), 'utf8');

let db;
test.before(async () => {
  globalThis.fetch = async () => { throw new Error('network is forbidden in this suite'); };
  ({ db } = await createSupabaseLite());
  await db.exec(`create function public.test_claim_due_postonce_json(p_limit integer, p_now timestamptz, p_max_attempts integer, p_stale_after interval)
    returns jsonb language sql as $$ select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
      from public.claim_due_postonce_tiktok_jobs(p_limit, p_now, p_max_attempts, p_stale_after) x $$`);
});
test.after(() => db?.close());
const rows = async (sql, args = [], on = db) => (await on.query(sql, args)).rows;
const one = async (sql, args = [], on = db) => (await rows(sql, args, on))[0];
async function tx(t) { await db.exec('begin'); t.after(async () => { await db.exec('rollback'); }); }
let sp = 0;
async function rejects(sql, args, re, on = db) {
  const name = `sp_${++sp}`;
  await on.exec(`savepoint ${name}`);
  try {
    await on.query(sql, args);
  } catch (error) {
    await on.exec(`rollback to savepoint ${name}`);
    assert.match(String(error.message), re);
    return;
  }
  await on.exec(`rollback to savepoint ${name}`);
  assert.fail(`expected ${re} from: ${sql.slice(0, 90)}`);
}
async function withTriggersOff(fn) {
  await db.exec('set session_replication_role = replica');
  try { await fn(); } finally { await db.exec('set session_replication_role = origin'); }
}

// ---------------------------------------------------------------- doubles
function postOnceHttp() {
  const h = { requests: [], posts: new Map(), plan: [], n: 0, gets: [] };
  h.fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    if (method === 'GET') {
      h.gets.push(url);
      const id = String(url).split('/').pop();
      const post = [...h.posts.values()].find((p) => p.id === id);
      if (!post) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'm' } }), { status: 404 });
      return new Response(JSON.stringify({ data: { id, status: 'published', targets: [{ account_id: ACCT, platform: 'tiktok',
        status: h.targetStatus ?? 'published', platform_post_id: null, platform_post_url: null }] } }), { status: 200 });
    }
    h.requests.push({ url, method, key: init.headers['Idempotency-Key'], body: init.body });
    const step = h.plan.shift();
    if (step?.status) return new Response(JSON.stringify({ error: { code: 'x', message: 'm' } }), { status: step.status });
    const prior = h.posts.get(init.headers['Idempotency-Key']);
    if (prior && prior.body !== init.body) return new Response(JSON.stringify({ error: { code: 'idempotency_key_reused', message: 'm' } }), { status: 409 });
    const post = prior ?? { id: `5f0c1a2b-0000-4000-8000-${String(++h.n).padStart(12, '0')}`, body: init.body };
    h.posts.set(init.headers['Idempotency-Key'], post);
    if (step === 'accept_then_timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' });
    return new Response(JSON.stringify({ data: { id: post.id, status: 'processing' } }), {
      status: 201, headers: prior ? { 'Idempotency-Replayed': 'true' } : {} });
  };
  return h;
}
function fakeAdapter({ owned = [ACCT], privacy = ['SELF_ONLY', 'FOLLOWER_OF_CREATOR'] } = {}) {
  return {
    async verifyTikTokOwnership({ accountId }) {
      if (!owned.includes(accountId)) throw new PostOnceAdapterError('account_not_owned');
      return { accountId, username: 'synthetic' };
    },
    async getTikTokCreatorCapabilities({ accountId }) {
      if (!owned.includes(accountId)) throw new PostOnceAdapterError('account_not_owned');
      return { accountId, privacyOptions: privacy };
    },
  };
}
function bridge() {
  const admin = nativeVideoDb(db);
  const rpc = admin.rpc.bind(admin);
  admin.afterRpc = {};
  admin.beforeRpc = {};
  admin.rpc = async (name, args) => {
    if (admin.beforeRpc[name]) await admin.beforeRpc[name]();
    const result = await rpc(name === 'claim_due_postonce_tiktok_jobs' ? 'test_claim_due_postonce_json' : name, args);
    if (admin.afterRpc[name]) await admin.afterRpc[name](result);
    return result;
  };
  return admin;
}

// ---------------------------------------------------------------- fixtures
let keyN = 0;
async function ensureOwner(owner, account) {
  let b = await one('select id from businesses where owner_user_id=$1', [owner]);
  if (!b) {
    await rows('insert into auth.users(id) values($1)', [owner]);
    b = await one("insert into businesses(owner_user_id, timezone) values($1,'Asia/Dubai') returning id", [owner]);
    await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [owner, b.id, 'voom-b-' + (owner === OWNER ? 'o' : 'x').repeat(32), account]);
  }
  return b.id;
}
/** One approved, consented, queued row. Defaults are the only shape 0098 may send. */
async function queuedRow(owner = OWNER, { account = ACCT, privacyLevel = 'SELF_ONLY', disableComment = true } = {}) {
  const business = await ensureOwner(owner, account);
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner]);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','t','Synthetic private test #voom',$3,'{}') returning id`, [owner, conv.id, AT]);
  const path = `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [owner, d.id, path]);
  const p = { caption: 'Synthetic private test #voom', privacyLevel, disableComment, disableDuet: true, disableStitch: true,
    brandContentToggle: false, brandOrganicToggle: false, isAigc: false };
  const creatorOpenId = 'postonce:' + account;
  const fingerprint = tiktokConsentFingerprint({ draftId: d.id, creatorOpenId, title: p.caption, privacyLevel, disableComment,
    disableDuet: true, disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false,
    assetStoragePath: path, assetByteSize: 100, videoDurationSec: 6 });
  const consent = { version: 1, creatorOpenId, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6,
    fingerprint, settings: { privacy: privacyLevel, allowComment: !disableComment, allowDuet: false, allowStitch: false,
      commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false } };
  await rows(`update mara_drafts set status='approved', approval_origin='user', content_meta = jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent)]);
  const dv = await one('select * from mara_drafts where id=$1', [d.id]);
  await rows('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [owner, d.id, dv.content_version, AT, dv.content,
    JSON.stringify({ consent, ...fieldsOf(p) }), 'voom-post-' + String(++keyN).padStart(32, '0')]);
  return { business, draft: dv, fingerprint, account, row: await one('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id]) };
}
/** The sync function's exact field set (no caption). */
const fieldsOf = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'caption'));
const GRANT_SQL = 'select grant_postonce_tiktok_send_authorization($1,$2,$3,$4,$5,$6,$7) id';
const grantArgs = (q, over = {}) => [over.owner ?? q.draft.owner_user_id, over.draft ?? q.draft.id, over.version ?? q.draft.content_version,
  over.fingerprint ?? q.fingerprint, over.account ?? q.account, over.expires ?? new Date(Date.now() + H).toISOString(), 'owner.test'];
const grant = async (q, over) => (await one(GRANT_SQL, grantArgs(q, over))).id;
const release = () => rows("select set_postonce_tiktok_emergency_stop(false, 'test_release')");
const engage = () => rows("select set_postonce_tiktok_emergency_stop(true, 'test_engage')");
const qrow = (id) => one('select * from postonce_tiktok_publish_queue where id=$1', [id]);
/** The whole row as JSON text: "byte-identical" means this string is unchanged. */
const snap = async (id) => (await one('select to_jsonb(q)::text j from postonce_tiktok_publish_queue q where id=$1', [id]))?.j ?? null;
const auth = (id) => one('select * from postonce_tiktok_send_authorizations where id=$1', [id]);
/** The general worker with a plain (unguarded) sender: proves the DATABASE alone refuses. */
const plainSender = (http, adapter = fakeAdapter({ owned: [ACCT, ACCT_OTHER] })) => S.createPostOnceTikTokSender({
  client: createPostOnceClient({ apiKey: KEY, fetchImpl: http.fetchImpl, timeoutMs: 50 }),
  adapter, externalIdSecret: SECRET, tiktokOptionsContract: S.POSTONCE_TIKTOK_OPTIONS_CONTRACT,
});
const runAll = (http, now = RUN, admin = bridge()) => W.runPostOnceTikTokPublishWorker({ db: admin, sender: plainSender(http), now,
  signMedia: testMediaSigner(), mediaOrigin: SYNTHETIC_MEDIA_ORIGIN });
/**
 * One general-worker run (limit 1), summarised: what was claimed, the claimed
 * row's outcome and the queue row's status afterwards. Under 0098 the general
 * claim can only ever return the row the live authorization names.
 */
async function sendOnce(q, http, over = {}) {
  const r = await W.runPostOnceTikTokPublishWorker({ db: over.db ?? bridge(), sender: plainSender(http, over.adapter), now: over.now ?? RUN, limit: 1,
    signMedia: testMediaSigner(), mediaOrigin: SYNTHETIC_MEDIA_ORIGIN });
  return { claimed: r.claimed, outcome: Object.values(r.outcomes)[0] ?? null, queueStatus: (await qrow(q.row.id))?.status ?? null };
}

// ================================================================= INSTALL STATE + PRIVILEGES
test('INSTALL: the stop starts ENGAGED; nothing is claimed; tables and functions are service-only', async (t) => {
  await tx(t);
  const q = await queuedRow();
  assert.deepEqual(await one('select engaged, reason from postonce_tiktok_emergency_stop'), { engaged: true, reason: 'installed_engaged' });
  const http = postOnceHttp();
  assert.deepEqual((await runAll(http)).claimed, 0, 'global claim returns nothing while stopped');
  const id = await grant(q);
  await rejects('select * from claim_authorized_postonce_tiktok_send($1, $2::timestamptz)', [id, RUN.toISOString()], /postonce_tiktok_emergency_stop/);
  assert.equal(http.requests.length, 0);
  for (const role of ['anon', 'authenticated']) {
    for (const table of ['postonce_tiktok_send_authorizations', 'postonce_tiktok_emergency_stop']) {
      assert.equal((await one(`select has_table_privilege($1, 'public.${table}', 'select') ok`, [role])).ok, false, `${role} ${table}`);
    }
    for (const fn of ['set_postonce_tiktok_emergency_stop(boolean,text)', 'grant_postonce_tiktok_send_authorization(uuid,uuid,bigint,text,text,timestamptz,text)',
      'revoke_postonce_tiktok_send_authorization(uuid,text)', 'claim_authorized_postonce_tiktok_send(uuid,timestamptz,integer,interval)',
      'begin_postonce_tiktok_send(uuid,uuid,uuid)', 'claim_due_postonce_tiktok_jobs(integer,timestamptz,integer,interval)']) {
      assert.equal((await one(`select has_function_privilege($1, 'public.${fn}', 'execute') ok`, [role])).ok, false, `${role} ${fn}`);
    }
  }
  for (const fn of ['begin_postonce_tiktok_send_0097(uuid,uuid,uuid)', 'claim_due_postonce_tiktok_jobs_0096(integer,timestamptz,integer,interval)']) {
    assert.equal((await one(`select has_function_privilege('service_role', 'public.${fn}', 'execute') ok`)).ok, false, `wrapped original ${fn} is internal`);
  }
  assert.equal((await one("select has_table_privilege('service_role', 'public.postonce_tiktok_send_authorizations', 'insert') ok")).ok, false);
  // The stop row cannot be deleted; a missing row would read as engaged anyway.
  await rejects('delete from postonce_tiktok_emergency_stop', [], /postonce_emergency_stop_row_protected/);
  await rejects("select set_postonce_tiktok_emergency_stop(false, 'Bad Reason')", [], /postonce_emergency_stop_invalid/);
});

// ================================================================= GRANT
test('GRANT: only for an approved, consented, never-sent row with explicit valid settings (0103) on the owner\'s connected account; one live grant at a time', async (t) => {
  await tx(t);
  const q = await queuedRow();
  for (const [over, re] of [
    [{ account: ACCT_OTHER }, /draft_mismatch/],
    [{ version: Number(q.draft.content_version) + 1 }, /draft_mismatch/],
    [{ fingerprint: 'b'.repeat(64) }, /draft_mismatch/],
    [{ owner: OTHER }, /draft_mismatch/],
    [{ expires: new Date(Date.now() + 25 * H).toISOString() }, /authorization_invalid/],
    [{ expires: new Date(Date.now() + 60 * 1000).toISOString() }, /authorization_invalid/],
  ]) await rejects(GRANT_SQL, grantArgs(q, over), re);
  // 0103: audited public posting — a non-private row with interactions on can be granted ...
  const pub = await queuedRow(OWNER, { privacyLevel: 'FOLLOWER_OF_CREATOR', disableComment: false });
  const pubId = await grant(pub);
  assert.equal((await one("select revoke_postonce_tiktok_send_authorization($1,'test_next') ok", [pubId])).ok, true);
  // ... but every setting must be explicit and valid, and branded content is never private.
  for (const set of ['privacy_level = null', 'disable_comment = null', 'disable_duet = null', 'disable_stitch = null',
    'brand_content_toggle = null', 'brand_organic_toggle = null', 'is_aigc = null', 'brand_content_toggle = true']) {
    const bad = await queuedRow(OWNER);
    await withTriggersOff(() => rows(`update postonce_tiktok_publish_queue set ${set} where id=$1`, [bad.row.id]));
    await rejects(GRANT_SQL, grantArgs(bad), /queue_mismatch/);
  }
  // Another tenant's draft cannot be granted under this owner's account.
  const other = await queuedRow(OTHER, { account: ACCT_OTHER });
  await rejects(GRANT_SQL, grantArgs(other, { account: ACCT }), /draft_mismatch/);

  const id = await grant(q);
  await rejects(GRANT_SQL, grantArgs(other), /authorization_exists/, db);
  // Identity is immutable and rows are never deleted.
  await rejects('update postonce_tiktok_send_authorizations set draft_id=$2 where id=$1', [id, other.draft.id], /immutable/);
  await rejects('update postonce_tiktok_send_authorizations set expires_at=expires_at + interval \'1 hour\' where id=$1', [id], /immutable/);
  await rejects('delete from postonce_tiktok_send_authorizations where id=$1', [id], /immutable/);
  // Revoke, then (and only then) another grant is possible; revocation is final.
  assert.equal((await one("select revoke_postonce_tiktok_send_authorization($1,'test_done') ok", [id])).ok, true);
  assert.equal((await one("select revoke_postonce_tiktok_send_authorization($1,'test_done') ok", [id])).ok, false);
  await rejects('update postonce_tiktok_send_authorizations set revoked_at=null, revoked_reason=null where id=$1', [id], /immutable/);
  assert.ok(await grant(other));
});

// ================================================================= GATE: other rows can never send
test('GATE: with the stop released, the general worker sends ONLY the authorized row; no grant = nothing sends', async (t) => {
  await tx(t);
  const a = await queuedRow();
  const b = await queuedRow(OTHER, { account: ACCT_OTHER });
  await release();
  const http = postOnceHttp();
  const before = await snap(b.row.id);
  const beforeA = await snap(a.row.id);
  // No authorization at all: nothing is claimed; neither row changes.
  let r = await runAll(http);
  assert.deepEqual([r.claimed, Object.keys(r.outcomes)], [0, []]);
  assert.deepEqual([await snap(a.row.id), await snap(b.row.id)], [beforeA, before]);
  // Authorize A: the general worker can claim A only; B is never claimed or changed.
  const id = await grant(a);
  r = await runAll(http, later(1));
  assert.deepEqual(r.outcomes, { [a.row.id]: 'accepted' });
  assert.equal(http.requests.length, 1);
  assert.equal(JSON.parse(http.requests[0].body).targets[0].account_id, ACCT);
  assert.equal(await snap(b.row.id), before, 'B byte-identical');
  const bound = await auth(id);
  assert.deepEqual([bound.queue_id, bound.idempotency_key], [a.row.id, a.row.idempotency_key]);
  // The targeted claim never touches B.
  assert.equal((await rows('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [id, later(2).toISOString()])).length, 0);
});

test('GATE: a bound authorization never authorizes a second row or key; expired/revoked refuse; every refusal rolls the gate back', async (t) => {
  await tx(t);
  const a = await queuedRow();
  await release();
  const id = await grant(a);
  const job = (await rows('select * from claim_due_postonce_tiktok_jobs(10,$1::timestamptz)', [RUN.toISOString()])).find((j) => j.id === a.row.id);
  assert.ok(job);
  const path = `${OWNER}/post-assets/aaaaaaaaaaaaaaaa-${a.draft.id}.mp4`;
  await rows(BIND_SQL, [job.id, OWNER, job.claim_token, path, 100, fakeSignedUrl(path, Date.now() + 72 * H), new Date(Date.now() + 72 * H).toISOString()]);
  // Bound to a different row meanwhile (simulated): this row is refused as consumed.
  const decoy = await queuedRow();
  await withTriggersOff(() => rows('update postonce_tiktok_send_authorizations set queue_id=$2, idempotency_key=$3, bound_at=now() where id=$1',
    [id, decoy.row.id, decoy.row.idempotency_key]));
  const BEGIN = 'select * from begin_postonce_tiktok_send($1,$2,$3)';
  await rejects(BEGIN, [job.id, OWNER, job.claim_token], /postonce_tiktok_send_authorization_consumed/);
  // Expired: refused.
  await withTriggersOff(() => rows("update postonce_tiktok_send_authorizations set queue_id=null, idempotency_key=null, bound_at=null, granted_at=now()-interval '2 hours', expires_at=now()-interval '1 hour' where id=$1", [id]));
  await rejects(BEGIN, [job.id, OWNER, job.claim_token], /postonce_tiktok_send_authorization_expired/);
  // Revoked: refused.
  await rows("select revoke_postonce_tiktok_send_authorization($1,'test_revoked')", [id]);
  await rejects(BEGIN, [job.id, OWNER, job.claim_token], /postonce_tiktok_send_not_authorized/);
  // Every refusal rolled back: nothing marked possibly-sent.
  assert.deepEqual([(await qrow(a.row.id)).first_sent_at, (await qrow(a.row.id)).send_count], [null, 0]);
});

// ================================================================= SEND ONCE (the route's entry point)
test('SEND ONCE: one private post, bound to its row; a duplicate request sends nothing more', async (t) => {
  await tx(t);
  const q = await queuedRow();
  const other = await queuedRow(OTHER, { account: ACCT_OTHER });
  await release();
  const id = await grant(q);
  const http = postOnceHttp();
  const r = await sendOnce(q, http);
  assert.deepEqual(r, { claimed: 1, outcome: 'accepted', queueStatus: 'provider_processing' });
  assert.equal(http.requests.length, 1);
  const body = JSON.parse(http.requests[0].body);
  assert.deepEqual(body.targets, [{ account_id: ACCT, platform_options: { privacy: 'private', comments: false, duet: false, stitch: false, ai_generated: false,
    commercialContent: false, yourBrand: false, brandedContent: false, publish_mode: 'direct' } }]);
  assert.equal(JSON.stringify(r).includes('://'), false, 'no URL in the result');
  assert.equal((await auth(id)).queue_id, q.row.id);
  // Duplicates (sequential and concurrent): nothing left to claim, no new request.
  const again = await Promise.all([sendOnce(q, http, { now: later(30) }), sendOnce(q, http, { now: later(30) })]);
  assert.deepEqual(again.map((x) => [x.claimed, x.outcome]), [[0, null], [0, null]]);
  assert.equal(http.requests.length, 1);
  assert.equal((await qrow(other.row.id)).first_sent_at, null, 'the other tenant was never touched');
});

test('SEND ONCE: concurrent first requests produce exactly one dispatch', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  await grant(q);
  const http = postOnceHttp();
  const results = await Promise.all([1, 2, 3].map(() => sendOnce(q, http)));
  assert.equal(results.filter((x) => x.outcome === 'accepted').length, 1);
  assert.equal(http.requests.length, 1);
  assert.equal((await qrow(q.row.id)).send_count, 1);
});

test('TIMEOUT: an accepted-then-timed-out send is retried with identical bytes under the same key; PostOnce replays it', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  await grant(q);
  const http = postOnceHttp();
  http.plan.push('accept_then_timeout');
  assert.equal((await sendOnce(q, http)).outcome, 'uncertain');
  assert.equal((await qrow(q.row.id)).status, 'send_uncertain');
  const r = await sendOnce(q, http, { now: later(30) });
  assert.deepEqual([r.outcome, r.queueStatus], ['accepted', 'provider_processing']);
  assert.equal(http.requests.length, 2);
  assert.equal(http.requests[0].body, http.requests[1].body, 'byte-identical');
  assert.equal(http.requests[0].key, http.requests[1].key);
  assert.equal(http.posts.size, 1, 'one post at PostOnce');
});

test('EXPIRY + REVOCATION: refused before any request; a possibly-delivered row stays uncertain, never failed', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  const id = await grant(q);
  const http = postOnceHttp();
  http.plan.push('accept_then_timeout');
  assert.equal((await sendOnce(q, http)).outcome, 'uncertain');
  // Expired: the general claim returns nothing; the targeted claim raises.
  await withTriggersOff(() => rows("update postonce_tiktok_send_authorizations set granted_at=now()-interval '2 hours', expires_at=now()-interval '1 hour' where id=$1", [id]));
  const expiredBefore = await snap(q.row.id);
  assert.deepEqual(await sendOnce(q, http, { now: later(30) }), { claimed: 0, outcome: null, queueStatus: 'send_uncertain' });
  assert.equal(await snap(q.row.id), expiredBefore, 'expired: the row is not touched');
  await rejects('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [id, later(30).toISOString()], /postonce_tiktok_send_authorization_expired/);
  // Revoked: the general worker claims nothing; the uncertain row is left exactly as it was.
  await rows("select revoke_postonce_tiktok_send_authorization($1,'test_revoked')", [id]);
  const before = await snap(q.row.id);
  const r = await runAll(http, later(60));
  assert.equal(r.claimed, 0);
  assert.equal(await snap(q.row.id), before);
  const row = await qrow(q.row.id);
  assert.deepEqual([row.status, row.failure_code], ['send_uncertain', 'postonce_timeout']);
  assert.equal(http.requests.length, 1, 'nothing re-sent after expiry or revocation');
});

// ================================================================= EMERGENCY STOP
test('EMERGENCY STOP: before the claim and between claim and gate; released, the row is sent once', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  await grant(q);
  const http = postOnceHttp();
  // (a) engaged before: the general claim returns nothing; the targeted claim raises.
  await engage();
  const before = await snap(q.row.id);
  assert.deepEqual(await sendOnce(q, http), { claimed: 0, outcome: null, queueStatus: 'scheduled' });
  assert.equal(await snap(q.row.id), before, 'stopped: the row is not touched');
  const a = await one('select id from postonce_tiktok_send_authorizations where revoked_at is null');
  await rejects('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [a.id, RUN.toISOString()], /postonce_tiktok_emergency_stop/);
  await release();
  // (b) engaged after the claim, before the gate: the gate refuses; the row is handed back unsent.
  const admin = bridge();
  admin.afterRpc.claim_due_postonce_tiktok_jobs = () => engage();
  assert.equal((await sendOnce(q, http, { db: admin })).outcome, 'returned');
  assert.deepEqual([(await qrow(q.row.id)).failure_code, (await qrow(q.row.id)).first_sent_at], ['emergency_stop', null]);
  await release();
  assert.equal(http.requests.length, 0);
  // Released: the handed-back row is sent exactly once, under its key.
  const r = await sendOnce(q, http, { now: later(30) });
  assert.equal(r.outcome, 'accepted');
  const row = await qrow(q.row.id);
  assert.deepEqual([http.requests.length, http.requests[0].key], [1, row.idempotency_key]);
});

test('IN-FLIGHT STOP: engaging waits for a send gate in progress, then blocks every later gate', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  await grant(q);
  // In one session the gate's FOR SHARE and the stop's update serialize; the
  // real-PostgreSQL script races them across connections. Here: the order holds.
  const job = (await rows('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [(await one('select id from postonce_tiktok_send_authorizations')).id, RUN.toISOString()]))[0];
  assert.equal(job.status, 'sending');
  await engage();
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, job.claim_token], /postonce_tiktok_emergency_stop/);
});

// ================================================================= CANCELLATION + LEASE LOSS
test('CANCELLATION and LEASE LOSS: a cancelled row is never claimed; a lost lease never sends', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  const id = await grant(q);
  const http = postOnceHttp();
  // Lease loss: the first worker's claim goes stale and is taken over; its gate refuses.
  const first = (await rows('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [id, RUN.toISOString()]))[0];
  const second = (await rows('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [id, later(16).toISOString()]))[0];
  assert.notEqual(first.claim_token, second.claim_token);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [first.id, OWNER, first.claim_token], /postonce_tiktok_not_claimed/);
  await rows("select return_postonce_tiktok_claim($1,$2,$3,'scheduled','test_returned')", [second.id, OWNER, second.claim_token]);
  // Cancelled by the owner before sending: nothing to claim, nothing sent.
  assert.equal((await one('select cancel_postonce_tiktok_publish_queue_item($1,$2) ok', [OWNER, q.draft.id])).ok, true);
  assert.equal((await qrow(q.row.id)).status, 'cancelled');
  const r = await sendOnce(q, http, { now: later(60) });
  assert.deepEqual([r.claimed, r.outcome, http.requests.length], [0, null, 0]);
});

// ================================================================= P2-A: unauthorized rows are never touched
test('P2-A: repeated general worker runs never claim, count, re-status or change any unauthorized row (byte-identical)', async (t) => {
  await tx(t);
  const a = await queuedRow();
  const other = await queuedRow(OTHER, { account: ACCT_OTHER });           // another tenant, due
  const sibling = await queuedRow();                                        // same owner, another draft, due
  const uncertain = await queuedRow();                                      // possibly delivered, retry window long passed
  const stale = await queuedRow();                                          // stale lease with its claim budget spent
  await withTriggersOff(async () => {
    await rows(`update postonce_tiktok_publish_queue set status='send_uncertain', first_sent_at=now()-interval '21 hours',
      send_count=1, attempts=2, failure_code='postonce_timeout' where id=$1`, [uncertain.row.id]);
    await rows(`update postonce_tiktok_publish_queue set status='sending', claim_token=gen_random_uuid(),
      claimed_at=$2::timestamptz - interval '2 hours', attempts=5 where id=$1`, [stale.row.id, RUN.toISOString()]);
  });
  const ids = [other, sibling, uncertain, stale].map((q) => q.row.id);
  const before = await Promise.all(ids.map(snap));
  const http = postOnceHttp();
  const check = async (label) => assert.deepEqual(await Promise.all(ids.map(snap)), before, label);
  // (1) stop engaged; (2) released with no authorization; (3) authorized A, repeatedly, far into the future;
  // (4) after revocation; with every claim far past the stale window and the retry window.
  for (let i = 0; i < 3; i++) await runAll(http, later(i * 30));
  await check('stop engaged');
  await release();
  for (let i = 0; i < 6; i++) assert.equal((await runAll(http, later(60 + i * 30))).claimed, 0);
  await check('no authorization');
  const id = await grant(a);
  const claimedIds = [];
  for (let i = 0; i < 8; i++) {
    const r = await runAll(http, later(400 + i * 30));
    claimedIds.push(...Object.keys(r.outcomes));
    const direct = await rows('select id from claim_due_postonce_tiktok_jobs(100, $1::timestamptz)', [later(10_000 + i).toISOString()]);
    claimedIds.push(...direct.map((x) => x.id));
  }
  assert.deepEqual([...new Set(claimedIds)], [a.row.id], 'only the authorized row is ever claimed');
  await check('authorized A');
  await rows("select revoke_postonce_tiktok_send_authorization($1,'test_done')", [id]);
  for (let i = 0; i < 3; i++) assert.equal((await runAll(http, later(20_000 + i * 30))).claimed, 0);
  await check('after revocation');
  assert.equal(http.requests.length, 1, 'only A was ever sent');
});

test('P2-A: the authorized row keeps the 0096 lease, retry-window and budget housekeeping (on itself only)', async (t) => {
  await tx(t);
  await release();
  // Claim budget spent on a never-sent stale lease: failed, not claimed.
  const q = await queuedRow();
  const id = await grant(q);
  await withTriggersOff(() => rows(`update postonce_tiktok_publish_queue set status='sending', claim_token=gen_random_uuid(),
    claimed_at=$2::timestamptz - interval '1 hour', attempts=5 where id=$1`, [q.row.id, RUN.toISOString()]));
  assert.equal((await rows('select * from claim_due_postonce_tiktok_jobs(5, $1::timestamptz)', [RUN.toISOString()])).length, 0);
  assert.deepEqual([(await qrow(q.row.id)).status, (await qrow(q.row.id)).failure_code], ['failed', 'claim_budget_exhausted']);
  await rows("select revoke_postonce_tiktok_send_authorization($1,'test_next')", [id]);
  // A live lease is never taken over before it goes stale.
  const live = await queuedRow();
  const id2 = await grant(live);
  const first = (await rows('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [id2, RUN.toISOString()]))[0];
  assert.equal((await rows('select * from claim_due_postonce_tiktok_jobs(5, $1::timestamptz)', [later(14).toISOString()])).length, 0);
  const taken = (await rows('select * from claim_due_postonce_tiktok_jobs(5, $1::timestamptz)', [later(16).toISOString()]))[0];
  assert.notEqual(taken.claim_token, first.claim_token);
  assert.equal(taken.attempts, 2);
});

// ================================================================= P2-B: 0097 safeguards through the 0098 gate
/**
 * One send-once whose `inject` runs right after the media binding, i.e. after
 * every application-side check and immediately before the database gate, so
 * the refusal can only come from the gate. Returns the outcome and evidence.
 */
async function gateRefusal(t, inject, { prep } = {}) {
  await tx(t);
  const q = await queuedRow();
  if (prep) await prep(q);
  await release();
  const id = await grant(q);
  const http = postOnceHttp();
  const admin = bridge();
  let gates = 0;
  admin.afterRpc.bind_postonce_tiktok_media = () => inject(q);
  admin.beforeRpc.begin_postonce_tiktok_send = () => { gates++; };
  const r = await sendOnce(q, http, { db: admin });
  return { q, r, http, gates, errors: admin.errors, row: await qrow(q.row.id), auth: await auth(id) };
}
const noDispatch = (x, gateError) => {
  assert.equal(x.gates, 1, 'the gate was reached');
  assert.ok(x.errors.some((e) => e.includes(gateError)), `gate refused with ${gateError}: ${x.errors}`);
  assert.equal(x.http.requests.length, 0, 'no publishing request');
  assert.deepEqual([x.row.first_sent_at, x.row.send_count, x.auth.queue_id], [null, 0, null], 'gate rolled back; authorization not bound');
};

test('P2-B APPROVAL VERSION CHANGED at the gate: refused, failed as before, nothing dispatched', async (t) => {
  const x = await gateRefusal(t, (q) => withTriggersOff(() => rows(
    'update mara_drafts set content_version=content_version+1, approved_content_version=approved_content_version+1 where id=$1', [q.draft.id])));
  noDispatch(x, 'postonce_tiktok_approval_changed');
  assert.deepEqual([x.r.outcome, x.row.status, x.row.failure_code], ['returned', 'failed', 'approval_changed']);
});

test('P2-B CONSENT FINGERPRINT CHANGED at the gate: refused, back to needs_declaration, nothing dispatched', async (t) => {
  const x = await gateRefusal(t, (q) => withTriggersOff(() => rows(
    `update mara_drafts set content_meta = jsonb_set(content_meta, '{tiktokPost,fingerprint}', to_jsonb($2::text)) where id=$1`, [q.draft.id, 'b'.repeat(64)])));
  noDispatch(x, 'postonce_tiktok_consent_changed');
  assert.deepEqual([x.r.outcome, x.row.status, x.row.failure_code], ['returned', 'needs_declaration', 'consent_changed']);
});

test('P2-B AUTOMATION PAUSED (Autopilot approval) at the gate: refused, nothing dispatched; the pause trigger path too', async (t) => {
  const autopilot = (q) => withTriggersOff(() => rows("update mara_drafts set approval_origin='autopilot' where id=$1", [q.draft.id]));
  const x = await gateRefusal(t, (q) => withTriggersOff(() => rows('update businesses set automation_paused_at=now() where owner_user_id=$1', [q.draft.owner_user_id])),
    { prep: autopilot });
  noDispatch(x, 'postonce_tiktok_automation_paused');
  assert.deepEqual([x.r.outcome, x.row.status, x.row.failure_code], ['returned', 'scheduled', 'automation_paused']);
});

test('P2-B AUTOMATION PAUSED via the real pause trigger mid-flight: the row is withdrawn, the gate refuses, nothing dispatched', async (t) => {
  const autopilot = (q) => withTriggersOff(() => rows("update mara_drafts set approval_origin='autopilot' where id=$1", [q.draft.id]));
  const x = await gateRefusal(t, (q) => rows('update businesses set automation_paused_at=now() where owner_user_id=$1', [q.draft.owner_user_id]),
    { prep: autopilot });
  assert.equal(x.gates, 1);
  assert.ok(x.errors.some((e) => /postonce_tiktok_(not_claimed|automation_paused)/.test(e)), String(x.errors));
  assert.deepEqual([x.http.requests.length, x.row.first_sent_at, x.auth.queue_id], [0, null, null]);
  assert.notEqual(x.row.status, 'sending');
});

test('P2-B STALE MEDIA BINDING at the gate: refused, handed back, nothing dispatched', async (t) => {
  const x = await gateRefusal(t, (q) => withTriggersOff(() => rows(
    "update postonce_tiktok_publish_queue set media_url_expires_at = now() + interval '10 hours' where id=$1", [q.row.id])));
  noDispatch(x, 'postonce_tiktok_media_binding_stale');
  assert.deepEqual([x.r.outcome, x.row.status, x.row.failure_code], ['returned', 'scheduled', 'media_binding_stale']);
});

test('P2-B LEASE LOSS at the gate: a taken-over lease is refused; only the new holder may proceed; nothing dispatched', async (t) => {
  let takeover;
  const x = await gateRefusal(t, async (q) => {
    const a = await one('select id from postonce_tiktok_send_authorizations where revoked_at is null');
    takeover = (await rows('select * from claim_authorized_postonce_tiktok_send($1,$2::timestamptz)', [a.id, later(16).toISOString()]))[0];
    assert.equal(takeover.id, q.row.id);
  });
  noDispatch(x, 'postonce_tiktok_not_claimed');
  assert.deepEqual([x.r.outcome, x.row.status, x.row.claim_token], ['lease_lost', 'sending', takeover.claim_token]);
});

test('P2-B CANCELLATION at the gate: the owner cancels mid-flight; the gate refuses; the row stays cancelled; nothing dispatched', async (t) => {
  const x = await gateRefusal(t, async (q) => {
    assert.equal((await one('select cancel_postonce_tiktok_publish_queue_item($1,$2) ok', [q.draft.owner_user_id, q.draft.id])).ok, true);
  });
  noDispatch(x, 'postonce_tiktok_not_claimed');
  assert.deepEqual([x.r.outcome, x.row.status], ['lease_lost', 'cancelled']);
});

test('P2-B RETRY WINDOW EXPIRED: under a held lease the gate refuses (never failed); unleased, the claim marks it unresolved; no new request', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  const id = await grant(q);
  const http = postOnceHttp();
  http.plan.push('accept_then_timeout');
  assert.equal((await sendOnce(q, http)).outcome, 'uncertain');
  // (a) The window passes while a retry holds the lease (after the stored binding is read, before the gate).
  const admin = bridge();
  admin.afterRpc.read_postonce_tiktok_media_binding = () => withTriggersOff(() => rows(
    "update postonce_tiktok_publish_queue set first_sent_at = now() - interval '21 hours' where id=$1", [q.row.id]));
  const r = await sendOnce(q, http, { db: admin, now: later(30) });
  assert.ok(admin.errors.some((e) => e.includes('postonce_tiktok_retry_window_expired')), String(admin.errors));
  assert.ok(['uncertain', 'unresolved'].includes(r.outcome), r.outcome);
  let row = await qrow(q.row.id);
  assert.ok(['send_uncertain', 'unresolved'].includes(row.status), row.status);
  assert.equal(http.requests.length, 1, 'no retry was dispatched');
  // (b) Unleased: the next claim applies the 0096 window rule to this row and claims nothing.
  if (row.status === 'send_uncertain') {
    const again = await sendOnce(q, http, { now: later(60) });
    assert.equal(again.claimed, 0);
    row = await qrow(q.row.id);
    assert.deepEqual([row.status, row.failure_code], ['unresolved', 'retry_window_expired']);
  }
  assert.equal(http.requests.length, 1);
  assert.equal((await auth(id)).queue_id, q.row.id, 'still bound to the one row');
});

test('OPTIONS UNAVAILABLE: a creator whose current options lack SELF_ONLY is refused before the gate; nothing is sent', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await release();
  await grant(q);
  const http = postOnceHttp();
  const r = await sendOnce(q, http, { adapter: fakeAdapter({ privacy: ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR'] }) });
  assert.equal(r.outcome, 'returned');
  const row = await qrow(q.row.id);
  assert.deepEqual([row.status, row.failure_code, row.first_sent_at, http.requests.length], ['needs_declaration', 'privacy_not_offered', null, 0]);
});

test('ROLLBACK: restores the 0097 gate and 0096 claim exactly, disables retries of possibly-delivered rows', async () => {
  const { db: x } = await createSupabaseLite();
  const pre = await createSupabaseLite({ stopBefore: '0098' });
  const defs = async (on) => (await on.query(`select p.proname, pg_get_functiondef(p.oid) def, p.proacl::text acl from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace where n.nspname='public'
      and p.proname in ('begin_postonce_tiktok_send','claim_due_postonce_tiktok_jobs') order by 1`)).rows;
  try {
    await x.exec(ROLLBACK);
    const [after, before] = [await defs(x), await defs(pre.db)];
    assert.deepEqual(after.map((r) => r.proname), ['begin_postonce_tiktok_send', 'claim_due_postonce_tiktok_jobs']);
    assert.deepEqual(after.map((r) => r.def), before.map((r) => r.def), 'definitions byte-identical to 0097');
    assert.deepEqual(after.map((r) => r.acl), before.map((r) => r.acl), 'privileges identical to 0097');
    const left = (await x.query(`select count(*)::int n from pg_class where relname in ('postonce_tiktok_send_authorizations','postonce_tiktok_emergency_stop')`)).rows[0].n;
    assert.equal(left, 0);
    assert.equal((await x.query(`select count(*)::int n from pg_proc where proname like '%_009%' and proname like '%postonce%'`)).rows[0].n, 0);
  } finally {
    await x.close();
    await pre.db.close();
  }
});

test('RE-APPROVAL after a definitive 403: a new version gets a NEW row; the failed row and its spent authorization stay byte-identical; the old version is never re-armed', async (t) => {
  await tx(t);
  const q = await queuedRow();
  const authId = await grant(q);
  // The first attempt reached PostOnce and was refused definitively (as on staging).
  await withTriggersOff(() => rows(`update postonce_tiktok_publish_queue set status='failed', failure_code='postonce_forbidden', attempts=1, send_count=1,
    first_sent_at=now(), last_attempt_at=now() where id=$1`, [q.row.id]));
  await withTriggersOff(() => rows('update postonce_tiktok_send_authorizations set queue_id=$2, idempotency_key=$3, bound_at=now() where id=$1',
    [authId, q.row.id, q.row.idempotency_key]));
  const failedBefore = await snap(q.row.id);
  const authBefore = (await one('select to_jsonb(a)::text j from postonce_tiktok_send_authorizations a where id=$1', [authId])).j;
  const claimBefore = (await one('select provider from draft_tiktok_provider_claims where draft_id=$1', [q.draft.id]))?.provider;
  const fields = JSON.stringify({ consent: q.draft.content_meta.tiktokPost, ...fieldsOf({ privacyLevel: 'SELF_ONLY', disableComment: true, disableDuet: true,
    disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false }) });

  // Re-syncing the SAME (already contacted) version is refused: it is never re-armed.
  const same = await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
    [OWNER, q.draft.id, q.draft.content_version, AT, q.draft.content, fields, q.row.idempotency_key]);
  assert.equal(same.ok, false);
  assert.equal(await snap(q.row.id), failedBefore);

  // The owner's fresh confirmation (Post now) is a new version with a new time.
  const NEW_AT = '2099-01-02T12:00:00.000Z';
  await db.exec(`select set_config('voom.authorized_reschedule', '${q.draft.id}', true)`);
  await rows('update mara_drafts set proposed_publish_at=$2 where id=$1', [q.draft.id, NEW_AT]);
  const dv = await one('select * from mara_drafts where id=$1', [q.draft.id]);
  assert.equal(dv.status, 'approved');
  assert.ok(Number(dv.content_version) > Number(q.draft.content_version));
  const synced = await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
    [OWNER, q.draft.id, dv.content_version, NEW_AT, dv.content, fields, 'voom-post-' + 'r'.repeat(32)]);
  assert.equal(synced.ok, true);

  const all = await rows('select id, status, approved_content_version, first_sent_at, attempts from postonce_tiktok_publish_queue where draft_id=$1 order by created_at', [q.draft.id]);
  assert.equal(all.length, 2, 'a NEW row, never a reset of the failed one');
  assert.equal(all[1].status, 'scheduled');
  assert.equal(Number(all[1].approved_content_version), Number(dv.content_version));
  assert.equal(all[1].first_sent_at, null);
  assert.equal(all[1].attempts, 0);
  assert.equal(await snap(q.row.id), failedBefore, 'the failed attempt is preserved byte-identical');
  assert.equal((await one('select to_jsonb(a)::text j from postonce_tiktok_send_authorizations a where id=$1', [authId])).j, authBefore,
    'the spent authorization is unchanged');
  assert.equal((await one('select provider from draft_tiktok_provider_claims where draft_id=$1', [q.draft.id]))?.provider, claimBefore,
    'provider ownership is unchanged');
});
