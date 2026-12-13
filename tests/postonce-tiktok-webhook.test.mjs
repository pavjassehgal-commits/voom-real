// PostOnce signed webhook receiver — MOCKED. Signed synthetic payloads, a fake
// PostOnce post reader and account verifier, embedded PostgreSQL with every
// migration (0095 + 0096). Each test runs in its own transaction and rolls back.
// No network: fetch is replaced with a function that throws.
import { bindForGate } from './helpers/postonce-media.mjs';
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';

const doubles = (body) => 'data:text/javascript,' + encodeURIComponent(body);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/app/api/integrations/postonce/webhook/') && specifier === '@/utils/supabase/admin') {
      return { url: doubles('export function createAdminClient(){ globalThis.__wh.adminCalls++; return globalThis.__wh.admin; }'), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { handlePostOnceWebhook, verifyPostOnceSignature, readPostOnceWebhookSecret } = await import('../lib/postonce/webhook.ts');
const { PostOnceApiError, createPostOnceClient } = await import('../lib/postonce/client.ts');
const { createPostOnceTikTokPostReader } = await import('../lib/postonce/tiktok-sender.ts');
const { PostOnceAdapterError } = await import('../lib/postonce/tiktok-adapter.ts');
const webhookRoute = await import(new URL('../app/api/integrations/postonce/webhook/route.ts', import.meta.url).href);

const SECRET = 'whsec_synthetic_test_only_0123456789abcdef';
const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ACCT = 'acct_synthetic_a';
const ACCT_2 = 'acct_synthetic_b';
const AT = '2099-01-01T12:00:00.000Z';
const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false,
  commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (acct) => ({ version: 1, creatorOpenId: 'postonce:' + acct, creatorNickname: null, declaration: 'music',
  consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: 'a'.repeat(64), settings });
const fieldsFor = (c) => JSON.stringify({ consent: c, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true,
  disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });

let db;
test.before(async () => {
  globalThis.fetch = async () => { throw new Error('network is forbidden in this suite'); };
  ({ db } = await createSupabaseLite({ stopBefore: '0098' }));
});
test.after(() => db?.close());
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await rows(sql, args))[0];
async function tx(t) { await db.exec('begin'); t.after(async () => { await db.exec('rollback'); }); }

let keyN = 0;
async function seedOwner(owner, ch, account) {
  await rows('insert into auth.users(id) values($1)', [owner]);
  const b = await one("insert into businesses(owner_user_id, timezone) values($1,'Asia/Dubai') returning id", [owner]);
  if (account) await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [owner, b.id, 'voom-b-' + ch.repeat(32), account]);
  return b.id;
}
/** A queue row whose create-post call is in flight (sending, no post id recorded yet). */
async function sendingRow(owner, account) {
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner]);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','t','c',$3,'{}') returning id`, [owner, conv.id, AT]);
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [owner, d.id, `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`]);
  const consent = consentFor(account);
  await rows(`update mara_drafts set status='approved', approval_origin='user', content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent)]);
  const dv = await one('select * from mara_drafts where id=$1', [d.id]);
  await rows('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [owner, d.id, dv.content_version, AT, dv.content, fieldsFor(consent), 'voom-post-' + String(++keyN).padStart(32, '0')]);
  const job = await one("select * from claim_due_postonce_tiktok_jobs(1000, '2100-01-01'::timestamptz) where draft_id=$1", [d.id]);
  await bindForGate(rows, { id: job.id, owner, token: job.claim_token });
  await rows('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, owner, job.claim_token]);
  return one('select * from postonce_tiktok_publish_queue where id=$1', [job.id]);
}
const accept = async (row, postId) => {
  await rows("select record_postonce_tiktok_accepted($1,$2,$3,'queued')", [row.id, row.owner_user_id, postId]);
  return one('select * from postonce_tiktok_publish_queue where id=$1', [row.id]);
};
/** A queue row accepted by PostOnce (provider_processing) with the given post id. */
const acceptedRow = async (owner, account, postId) => accept(await sendingRow(owner, account), postId);
const qrow = (id) => one('select * from postonce_tiktok_publish_queue where id=$1', [id]);
const event = (id) => one('select * from postonce_webhook_events where event_id=$1', [id]);
const expireLease = (id) => rows("update postonce_webhook_events set claimed_at = claimed_at - interval '3 minutes' where event_id=$1", [id]);

function sign(body, { secret = SECRET, t = Math.floor(Date.now() / 1000), extra = '' } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const v1 = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return { raw, header: `t=${t},v1=${v1}${extra}` };
}
function delivery({ id = 'evt_1', type = 'post.published', data = { id: 'po_1' }, body, signature, headers = {} } = {}) {
  const payload = body ?? { id, type, created_at: '2026-12-11T00:00:00Z', data };
  const s = sign(payload);
  const h = new Headers({ 'PostOnce-Signature': signature ?? s.header, 'PostOnce-Event-Id': id, 'PostOnce-Event-Type': type, ...headers });
  for (const [k, v] of Object.entries(headers)) if (v === null) h.delete(k);
  return { headers: h, rawBody: new TextEncoder().encode(s.raw) };
}
const tgt = (accountId, status, { id = null, url = null } = {}) => ({ accountId, status, platformPostId: id, platformPostUrl: url });

/** Fake PostOnce: post reads and tenant-scoped account status. */
function fake() {
  const f = {
    posts: new Map(), accounts: new Map(), reads: 0, accountReads: 0, hooks: { beforeRead: null, beforeAccountRead: null },
    reader: {
      async getPost({ postId }) {
        f.reads++;
        if (f.hooks.beforeRead) { const h = f.hooks.beforeRead; f.hooks.beforeRead = null; await h(); }
        const p = f.posts.get(postId);
        if (p instanceof Error) throw p;
        if (!p) throw new PostOnceApiError('create_internal_draft', 'not_found', 404, null);
        return { postId, rawStatus: p.overall ?? 'published', targets: p.targets };
      },
    },
    verifier: {
      async getTikTokAccountStatus({ businessId, accountId }) {
        f.accountReads++;
        if (f.hooks.beforeAccountRead) { const h = f.hooks.beforeAccountRead; f.hooks.beforeAccountRead = null; await h(); }
        const a = f.accounts.get(accountId);
        if (a instanceof Error) throw a;
        return a && a.businessId === businessId ? { accountId, status: a.status } : null;
      },
    },
  };
  return f;
}
function deps(f, extra = {}) {
  const spy = { dbCalls: 0, bridge: null };
  return {
    spy,
    deps: {
      secret: SECRET,
      db: () => { spy.dbCalls++; spy.bridge = nativeVideoDb(db); return spy.bridge; },
      reader: f.reader, accounts: f.verifier, ...extra,
    },
  };
}
const handle = (d, f, extra) => handlePostOnceWebhook(d, deps(f, extra).deps);

// ---------------------------------------------------------------------------
test('signature: t=<unix>,v1=<hex> over <t>.<raw body>, constant-time, 5-minute tolerance', () => {
  const now = Date.now();
  const t = Math.floor(now / 1000);
  const body = new TextEncoder().encode('{"a":1}');
  const good = sign('{"a":1}', { t }).header;
  assert.deepEqual(verifyPostOnceSignature(good, body, SECRET, now), { ok: true, timestamp: t });
  assert.equal(verifyPostOnceSignature(good.toUpperCase().replace('T=', 't=').replace('V1=', 'v1='), body, SECRET, now).ok, true, 'hex is case-insensitive');
  const cases = {
    signature_missing: [null, ''],
    signature_malformed: ['garbage', `t=${t}`, 'v1=' + 'a'.repeat(64), `t=${t},v1=zz`, `t=${t},v1=${'a'.repeat(63)}`, `t=abc,v1=${'a'.repeat(64)}`,
      `t=${t},t=${t},v1=${'a'.repeat(64)}`, `t=${t},=x,v1=${'a'.repeat(64)}`, 'x'.repeat(2000)],
    signature_stale: [sign('{"a":1}', { t: t - 301 }).header, sign('{"a":1}', { t: t + 301 }).header],
    signature_invalid: [sign('{"a":1}', { t, secret: 'another_secret_value_0123456789' }).header, sign('{"a":2}', { t }).header,
      `t=${t + 1},${good.split(',')[1]}`],
  };
  for (const [code, headers] of Object.entries(cases)) {
    for (const h of headers) assert.deepEqual(verifyPostOnceSignature(h || null, body, SECRET, now), { ok: false, code }, `${code}: ${String(h).slice(0, 40)}`);
  }
  // Rotation: any one valid v1 among several is accepted; the boundary is inclusive.
  assert.equal(verifyPostOnceSignature(`${good},v1=${'b'.repeat(64)}`, body, SECRET, now).ok, true);
  assert.equal(verifyPostOnceSignature(sign('{"a":1}', { t: t - 300 }).header, body, SECRET, t * 1000).ok, true);
  // A separate secret: absent, short, or reused from another variable is refused.
  assert.equal(readPostOnceWebhookSecret({}), null);
  assert.equal(readPostOnceWebhookSecret({ POSTONCE_WEBHOOK_SECRET: 'short' }), null);
  assert.equal(readPostOnceWebhookSecret({ POSTONCE_WEBHOOK_SECRET: SECRET, POSTONCE_EXTERNAL_ID_SECRET: SECRET }), null);
  assert.equal(readPostOnceWebhookSecret({ POSTONCE_WEBHOOK_SECRET: SECRET, POSTONCE_API_KEY: SECRET }), null);
  assert.equal(readPostOnceWebhookSecret({ POSTONCE_WEBHOOK_SECRET: SECRET }), SECRET);
});

test('REJECTED BEFORE THE DATABASE: unconfigured, unsigned, forged, stale, malformed or mismatched deliveries', async (t) => {
  await tx(t);
  const f = fake();
  const t0 = Math.floor(Date.now() / 1000);
  const bad = [
    [{ ...delivery() }, { secret: null }, 503, 'webhook_unconfigured'],
    [delivery({ signature: '' }), {}, 401, 'signature_missing'],
    [delivery({ signature: `t=${t0},v1=${'0'.repeat(64)}` }), {}, 401, 'signature_invalid'],
    [delivery({ signature: sign({ id: 'evt_1', type: 'post.published', data: { id: 'po_1' } }, { t: t0 - 400 }).header }), {}, 401, 'signature_stale'],
    [delivery({ headers: { 'PostOnce-Event-Id': null } }), {}, 400, 'event_headers_invalid'],
    [delivery({ headers: { 'PostOnce-Event-Type': 'Post Published' } }), {}, 400, 'event_headers_invalid'],
    // Header/body identity disagreement (headers are unsigned): rejected, never processed.
    [delivery({ body: { id: 'evt_other', type: 'post.published', data: { id: 'po_1' } } }), {}, 400, 'event_identity_mismatch'],
    [delivery({ body: { id: 'evt_1', type: 'post.failed', data: { id: 'po_1' } } }), {}, 400, 'event_identity_mismatch'],
    [delivery({ body: { id: 'EVT_1', type: 'post.published', data: { id: 'po_1' } } }), {}, 400, 'event_identity_mismatch'],
    // Signed but not the documented shape: provider-contract uncertainty, retriable, never final.
    [delivery({ body: 'not json' }), {}, 503, 'payload_unrecognized'],
    [delivery({ body: '[1,2]' }), {}, 503, 'payload_unrecognized'],
    [delivery({ body: { event_id: 'evt_1', event_type: 'post.published', data: { id: 'po_1' } } }), {}, 503, 'payload_unrecognized'],
    [delivery({ body: { id: 'evt_1', data: { id: 'po_1' } } }), {}, 503, 'payload_unrecognized'],
    [delivery({ body: { id: 'evt_1', type: 'post.published', data: { post_id: 'po_1' } } }), {}, 503, 'payload_unrecognized'],
    [delivery({ data: {} }), {}, 503, 'payload_unrecognized'],
    [delivery({ data: { id: 42 } }), {}, 503, 'payload_unrecognized'],
    [delivery({ type: 'account.reconnect_required', data: { id: 'bad id!' } }), {}, 503, 'payload_unrecognized'],
    [delivery(), { reader: null }, 503, 'post_reader_unavailable'],
    [delivery({ type: 'account.reconnect_required', data: { id: ACCT } }), { accounts: null }, 503, 'account_verifier_unavailable'],
  ];
  // A tampered body under a valid signature for the original body.
  const original = delivery();
  bad.push([{ headers: original.headers, rawBody: new TextEncoder().encode(JSON.stringify({ id: 'evt_1', type: 'post.published', data: { id: 'po_2' } })) }, {}, 401, 'signature_invalid']);
  for (const [d, extra, status, code] of bad) {
    const { deps: dd, spy } = deps(f, extra);
    const r = await handlePostOnceWebhook(d, dd);
    assert.deepEqual([r.status, r.body.code], [status, code], code);
    assert.equal(spy.dbCalls, 0, `${code}: no database client`);
  }
  assert.equal((await one('select count(*)::int n from postonce_webhook_events')).n, 0);
  assert.equal(f.reads + f.accountReads, 0, 'PostOnce never called');
});

test('POST PUBLISHED: proof comes from a fresh read of OUR target, not the payload; duplicates are 2xx no-ops', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const row = await acceptedRow(OWNER, ACCT, 'po_1');
  const f = fake();
  // The payload claims publication; PostOnce says our target is only submitted.
  f.posts.set('po_1', { overall: 'published', targets: [tgt(ACCT, 'submitted')] });
  const lagging = delivery({ id: 'evt_a', data: { id: 'po_1', status: 'published', targets: [{ account_id: ACCT, status: 'published' }] } });
  let r = await handle(lagging, f);
  assert.deepEqual([r.status, r.body.code, r.headers?.['Retry-After']], [503, 'awaiting_final_status', '120'], 'read lags the event: unfinished');
  assert.equal((await qrow(row.id)).status, 'provider_processing', 'payload is never proof');
  assert.equal((await event('evt_a')).processed_at, null);
  // PostOnce's next scheduled retry, after the read caught up: completes once.
  await expireLease('evt_a');
  f.posts.set('po_1', { overall: 'published', targets: [tgt(ACCT, 'published')] });
  r = await handle(lagging, f);
  assert.deepEqual([r.status, r.body.code, (await event('evt_a')).attempts], [200, 'reconciled_published', 2]);
  assert.equal((await handle(lagging, f)).body.code, 'duplicate');
  // Another delivery of a final event for the same, now published, post.
  r = await handle(delivery({ id: 'evt_b' }), f);
  assert.deepEqual([r.status, r.body.code], [200, 'reconciled_published']);
  const q = await qrow(row.id);
  assert.deepEqual([q.status, q.publish_evidence, q.postonce_target_account_id], ['published', 'target_published', ACCT]);
  const e = await event('evt_b');
  assert.deepEqual([e.outcome, e.owner_user_id, e.postonce_post_id, e.postonce_account_id, e.claim_token], ['reconciled_published', OWNER, 'po_1', ACCT, null]);
  // Replays of a completed event: 2xx, no PostOnce read, no change.
  const reads = f.reads;
  for (let i = 0; i < 3; i++) {
    r = await handle(delivery({ id: 'evt_b' }), f);
    assert.deepEqual([r.status, r.body.code], [200, 'duplicate']);
  }
  assert.equal(f.reads, reads);
  // The same event id with a different type is refused.
  r = await handle(delivery({ id: 'evt_b', type: 'post.failed' }), f);
  assert.deepEqual([r.status, r.body.code], [400, 'event_type_mismatch']);
  // Already published: a further event for the same post finishes as published (no change).
  r = await handle(delivery({ id: 'evt_c' }), f);
  assert.deepEqual([r.status, r.body.code], [200, 'reconciled_published']);
});

test('POST FAILED / PARTIALLY PUBLISHED: only the consented account\'s target decides; wrong-account targets refused', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const a = await acceptedRow(OWNER, ACCT, 'po_a');
  const b = await acceptedRow(OWNER, ACCT, 'po_b');
  const c = await acceptedRow(OWNER, ACCT, 'po_c');
  const f = fake();
  f.posts.set('po_a', { overall: 'partial', targets: [tgt(ACCT_2, 'failed'), tgt(ACCT, 'published')] });
  f.posts.set('po_b', { overall: 'failed', targets: [tgt(ACCT, 'failed')] });
  f.posts.set('po_c', { overall: 'published', targets: [tgt(ACCT_2, 'published', { id: '7300000000000000009' })] });
  assert.equal((await handle(delivery({ id: 'e1', type: 'post.partially_published', data: { id: 'po_a' } }), f)).body.code, 'reconciled_published');
  assert.equal((await handle(delivery({ id: 'e2', type: 'post.failed', data: { id: 'po_b' } }), f)).body.code, 'reconciled_failed');
  const r = await handle(delivery({ id: 'e3', data: { id: 'po_c' } }), f);
  assert.deepEqual([r.status, r.body.code], [503, 'refused_target_missing']);
  assert.equal((await event('e3')).processed_at, null, 'never acknowledged while our target is missing');
  assert.deepEqual([(await qrow(a.id)).status, (await qrow(b.id)).status, (await qrow(b.id)).failure_code, (await qrow(c.id)).status],
    ['published', 'failed', 'provider_failed', 'provider_processing']);
  // Ambiguous targets for our account: refused, unchanged.
  const d = await acceptedRow(OWNER, ACCT, 'po_d');
  f.posts.set('po_d', { targets: [tgt(ACCT, 'published'), tgt(ACCT, 'failed')] });
  assert.equal((await handle(delivery({ id: 'e4', data: { id: 'po_d' } }), f)).body.code, 'refused_target_ambiguous');
  assert.equal((await event('e4')).processed_at, null);
  assert.equal((await qrow(d.id)).status, 'provider_processing');
  // A post VOOM has not recorded: never acknowledged as final.
  const r5 = await handle(delivery({ id: 'e5', data: { id: 'po_unknown' } }), f);
  assert.deepEqual([r5.status, r5.body.code], [503, 'post_not_recorded_yet']);
  const e = await event('e5');
  assert.deepEqual([e.processed_at, e.owner_user_id, e.postonce_post_id], [null, null, null]);
});

test('PROVIDER ERRORS AND RETRIES: 503 leaves the event unfinished; a live lease is in_progress; the retry completes once', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const row = await acceptedRow(OWNER, ACCT, 'po_1');
  const f = fake();
  f.posts.set('po_1', new PostOnceApiError('create_internal_draft', 'provider_unavailable', 502, null));
  let r = await handle(delivery({ id: 'evt_r' }), f);
  assert.deepEqual([r.status, r.body.code, r.headers?.['Retry-After']], [503, 'processing_failed', '120']);
  let e = await event('evt_r');
  assert.deepEqual([e.processed_at, e.attempts], [null, 1]);
  // Immediate redelivery while the lease is live: retriable, nothing processed.
  const reads = f.reads;
  r = await handle(delivery({ id: 'evt_r' }), f);
  assert.deepEqual([r.status, r.body.code], [503, 'in_progress']);
  assert.equal(f.reads, reads);
  // After the lease: the retry re-claims under a new token and completes.
  await expireLease('evt_r');
  f.posts.set('po_1', { targets: [tgt(ACCT, 'published')] });
  r = await handle(delivery({ id: 'evt_r' }), f);
  assert.deepEqual([r.status, r.body.code], [200, 'reconciled_published']);
  e = await event('evt_r');
  assert.deepEqual([e.attempts, e.outcome], [2, 'reconciled_published']);
  assert.equal((await qrow(row.id)).status, 'published');
});

test('SLOW WORKER TAKEOVER: a worker whose lease expired cannot finish; the event records exactly one outcome', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const row = await acceptedRow(OWNER, ACCT, 'po_1');
  const f = fake();
  f.posts.set('po_1', { targets: [tgt(ACCT, 'published')] });
  let release; const stalled = new Promise((r) => { release = r; });
  let entered; const inRead = new Promise((r) => { entered = r; });
  f.hooks.beforeRead = async () => { entered(); await stalled; };
  const slow = handle(delivery({ id: 'evt_s' }), f);
  await inRead;
  await expireLease('evt_s');
  const fast = await handle(delivery({ id: 'evt_s' }), f);
  assert.deepEqual([fast.status, fast.body.code], [200, 'reconciled_published']);
  release();
  const late = await slow;
  assert.deepEqual([late.status, late.body.code], [200, 'duplicate'], 'already finished by the new holder; its own effect was idempotent');
  const e = await event('evt_s');
  assert.deepEqual([e.outcome, e.attempts, e.claim_token], ['reconciled_published', 2, null]);
  assert.equal((await qrow(row.id)).status, 'published');
  assert.deepEqual([(await handle(delivery({ id: 'evt_s' }), f)).body.code], ['duplicate']);

  // The new holder has claimed but not finished when the slow worker resumes:
  // the slow worker's token is stale, so it cannot record anything.
  const row2 = await acceptedRow(OWNER, ACCT, 'po_2');
  f.posts.set('po_2', { targets: [tgt(ACCT, 'failed')] });
  let release2; const stalled2 = new Promise((r) => { release2 = r; });
  let entered2; const inRead2 = new Promise((r) => { entered2 = r; });
  f.hooks.beforeRead = async () => { entered2(); await stalled2; };
  const slow2 = handle(delivery({ id: 'evt_t', type: 'post.failed', data: { id: 'po_2' } }), f);
  await inRead2;
  await expireLease('evt_t');
  const taken = await one("select * from claim_postonce_webhook_event('evt_t','post.failed', now())");
  assert.equal(taken.result, 'retry');
  release2();
  const late2 = await slow2;
  assert.deepEqual([late2.status, late2.body.code], [503, 'lease_lost']);
  assert.equal((await event('evt_t')).processed_at, null, 'the stale worker recorded no outcome');
  assert.equal((await qrow(row2.id)).status, 'failed', 'its idempotent effect is the same one the holder would apply');
  // The holder's lease lapses too: PostOnce's next retry completes the event once.
  await expireLease('evt_t');
  const done = await handle(delivery({ id: 'evt_t', type: 'post.failed', data: { id: 'po_2' } }), f);
  assert.deepEqual([done.status, done.body.code, (await event('evt_t')).attempts], [200, 'reconciled_failed', 3]);
});

test('ACCOUNT RECONNECT REQUIRED: acts only for the current owner, only when PostOnce confirms it for that business', async (t) => {
  await tx(t);
  const businessA = await seedOwner(OWNER, 'o', ACCT);
  const f = fake();
  const reconnect = (id, account = ACCT) => delivery({ id, type: 'account.reconnect_required', data: { id: account } });
  const conn = () => one('select status from postonce_tiktok_connections where owner_user_id=$1', [OWNER]);
  // PostOnce still reports the account active: the payload alone changes nothing.
  f.accounts.set(ACCT, { businessId: businessA, status: 'active' });
  assert.equal((await handle(reconnect('r1'), f)).body.code, 'account_active_no_change');
  assert.equal((await conn()).status, 'connected');
  // PostOnce lists it under ANOTHER business: never acted on.
  f.accounts.set(ACCT, { businessId: '99999999-9999-4999-8999-999999999999', status: 'auth_required' });
  assert.equal((await handle(reconnect('r2'), f)).body.code, 'ownership_unverified');
  assert.equal((await conn()).status, 'connected');
  // Confirmed for this business and not active: marked reconnect_required, bound to the owner.
  f.accounts.set(ACCT, { businessId: businessA, status: 'auth_required' });
  let r = await handle(reconnect('r3'), f);
  assert.deepEqual([r.status, r.body.code], [200, 'connection_reconnect_required']);
  assert.equal((await conn()).status, 'reconnect_required');
  const e = await event('r3');
  assert.deepEqual([e.owner_user_id, e.postonce_account_id, e.postonce_post_id], [OWNER, ACCT, null]);
  // Replay: duplicate. A new event for the same state: idempotent.
  assert.equal((await handle(reconnect('r3'), f)).body.code, 'duplicate');
  assert.equal((await handle(reconnect('r4'), f)).body.code, 'already_reconnect_required');
  // An account nobody in VOOM currently holds: attributed to nobody, nothing changes.
  r = await handle(reconnect('r5', 'acct_nobody'), f);
  assert.deepEqual([r.body.code, (await event('r5')).owner_user_id], ['account_not_connected', null]);
  // Adapter refusals and provider errors.
  f.accounts.set(ACCT, new PostOnceAdapterError('foreign_account_returned'));
  await rows("update postonce_tiktok_connections set status='connected' where owner_user_id=$1", [OWNER]);
  assert.equal((await handle(reconnect('r6'), f)).body.code, 'ownership_unverified');
  f.accounts.set(ACCT, new PostOnceApiError('list_accounts', 'timeout', null, null));
  r = await handle(reconnect('r7'), f);
  assert.deepEqual([r.status, r.body.code, (await event('r7')).processed_at], [503, 'processing_failed', null]);
  assert.equal((await conn()).status, 'connected');
});

test('ACCOUNT TRANSFER: a former owner is never attributed or changed; only the current owner, if PostOnce agrees', async (t) => {
  await tx(t);
  const businessA = await seedOwner(OWNER, 'o', ACCT);
  const sentA = await acceptedRow(OWNER, ACCT, 'po_a');
  await rows("select set_postonce_tiktok_connection_status($1,'disconnected')", [OWNER]);
  const businessB = await seedOwner(OTHER, 'x', ACCT);
  const f = fake();
  const status = async (owner) => (await one('select status from postonce_tiktok_connections where owner_user_id=$1', [owner])).status;
  // PostOnce still lists the account under A's (former) business: no one is changed.
  f.accounts.set(ACCT, { businessId: businessA, status: 'auth_required' });
  let r = await handle(delivery({ id: 't1', type: 'account.reconnect_required', data: { id: ACCT } }), f);
  assert.deepEqual([r.body.code, await status(OWNER), await status(OTHER)], ['ownership_unverified', 'disconnected', 'connected']);
  assert.equal((await event('t1')).owner_user_id, null);
  // PostOnce lists it under B's business: only B is changed and attributed.
  f.accounts.set(ACCT, { businessId: businessB, status: 'auth_required' });
  r = await handle(delivery({ id: 't2', type: 'account.reconnect_required', data: { id: ACCT } }), f);
  assert.deepEqual([r.body.code, await status(OWNER), await status(OTHER)], ['connection_reconnect_required', 'disconnected', 'reconnect_required']);
  assert.equal((await event('t2')).owner_user_id, OTHER);
  // A's earlier post still reconciles to A only (its row's account), never to B.
  f.posts.set('po_a', { targets: [tgt(ACCT, 'published')] });
  r = await handle(delivery({ id: 't3', data: { id: 'po_a' } }), f);
  const e = await event('t3');
  assert.deepEqual([r.body.code, e.owner_user_id, (await qrow(sentA.id)).status], ['reconciled_published', OWNER, 'published']);
});

test('EARLY ARRIVAL: a final event before VOOM recorded the post id stays unfinished until the outcome is durable', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const row = await sendingRow(OWNER, ACCT);
  const f = fake();
  f.posts.set('po_early', { overall: 'published', targets: [tgt(ACCT, 'published')] });
  const d = delivery({ id: 'evt_early', data: { id: 'po_early' } });
  // The create-post response has not been recorded: no VOOM row carries this post id.
  let r = await handle(d, f);
  assert.deepEqual([r.status, r.body.code, r.headers?.['Retry-After']], [503, 'post_not_recorded_yet', '120']);
  let e = await event('evt_early');
  assert.deepEqual([e.processed_at, e.outcome, e.owner_user_id], [null, null, null]);
  assert.equal(f.reads, 0, 'no PostOnce read for a post VOOM cannot attribute');
  assert.equal((await qrow(row.id)).status, 'sending');
  // An immediate redelivery while the lease is live is in_progress, not a hot loop of work.
  r = await handle(d, f);
  assert.deepEqual([r.status, r.body.code], [503, 'in_progress']);
  // The worker records the accepted response; PostOnce's next scheduled retry completes it.
  await accept(row, 'po_early');
  await expireLease('evt_early');
  r = await handle(d, f);
  assert.deepEqual([r.status, r.body.code], [200, 'reconciled_published']);
  e = await event('evt_early');
  assert.deepEqual([e.attempts, e.owner_user_id, e.postonce_post_id, (await qrow(row.id)).status], [2, OWNER, 'po_early', 'published']);
  assert.equal((await handle(d, f)).body.code, 'duplicate');
});

test('POST READ LAG and refusals: a final event is never acknowledged while PostOnce lags or our target is unproven', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const row = await acceptedRow(OWNER, ACCT, 'po_lag');
  const f = fake();
  const d = delivery({ id: 'evt_lag', type: 'post.failed', data: { id: 'po_lag' } });
  const attempt = async (code) => {
    const r = await handle(d, f);
    assert.deepEqual([r.status, r.body.code], [503, code], code);
    assert.equal((await event('evt_lag')).processed_at, null, `${code}: unfinished`);
    await expireLease('evt_lag');
  };
  f.posts.set('po_lag', { overall: 'processing', targets: [tgt(ACCT, 'submitted')] });
  await attempt('awaiting_final_status');           // read still shows the target in progress
  f.posts.set('po_lag', { overall: 'failed', targets: [] });
  await attempt('refused_target_missing');          // read lists no target yet
  f.posts.set('po_lag', { overall: 'failed', targets: [tgt(ACCT_2, 'failed')] });
  await attempt('refused_target_missing');          // only a wrong-account target
  f.posts.set('po_lag', new PostOnceApiError('get_post', 'server_error', 502, null));
  await attempt('processing_failed');               // provider error
  assert.equal((await qrow(row.id)).status, 'provider_processing', 'nothing decided from the payload');
  f.posts.set('po_lag', { overall: 'failed', targets: [tgt(ACCT, 'failed')] });
  const r = await handle(d, f);
  assert.deepEqual([r.status, r.body.code, (await event('evt_lag')).attempts, (await qrow(row.id)).status], [200, 'reconciled_failed', 5, 'failed']);
});

test('RECONNECT RACE: a reconnect between the first read and the update is never overwritten by a stale event', async (t) => {
  await tx(t);
  const businessA = await seedOwner(OWNER, 'o', ACCT);
  const f = fake();
  const conn = () => one('select status, postonce_account_id from postonce_tiktok_connections where owner_user_id=$1', [OWNER]);
  const reconnect = (id) => delivery({ id, type: 'account.reconnect_required', data: { id: ACCT } });
  f.accounts.set(ACCT, { businessId: businessA, status: 'auth_required' });
  // Same account re-authorised while PostOnce's status was being read (verified_at refreshed).
  f.hooks.beforeAccountRead = () => rows("update postonce_tiktok_connections set verified_at = verified_at + interval '1 second' where owner_user_id=$1", [OWNER]);
  let r = await handle(reconnect('race1'), f);
  assert.deepEqual([r.status, r.body.code, (await conn()).status], [200, 'connection_changed', 'connected']);
  assert.equal((await event('race1')).owner_user_id, null, 'attributed to nobody');
  // Owner switched to a different account meanwhile: the old account's event never touches it.
  f.hooks.beforeAccountRead = () => rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [OWNER, businessA, 'voom-b-' + 'o'.repeat(32), ACCT_2]);
  r = await handle(reconnect('race2'), f);
  const now2 = await conn();
  assert.deepEqual([r.status, r.body.code, now2.status, now2.postonce_account_id], [200, 'connection_changed', 'connected', ACCT_2]);
  assert.equal((await event('race2')).owner_user_id, null);
});

test('ACCOUNT STATUS and ping: undocumented statuses are retried, never acted on; pings touch nothing', async (t) => {
  await tx(t);
  const businessA = await seedOwner(OWNER, 'o', ACCT);
  const f = fake();
  f.accounts.set(ACCT, { businessId: businessA, status: 'suspended_by_platform' });
  const r = await handle(delivery({ id: 's1', type: 'account.reconnect_required', data: { id: ACCT } }), f);
  assert.deepEqual([r.status, r.body.code, (await event('s1')).processed_at], [503, 'account_status_unrecognized', null]);
  assert.equal((await one('select status from postonce_tiktok_connections where owner_user_id=$1', [OWNER])).status, 'connected');
  // disconnected at PostOnce is documented as unusable: acted on.
  await expireLease('s1');
  f.accounts.set(ACCT, { businessId: businessA, status: 'disconnected' });
  assert.equal((await handle(delivery({ id: 's1', type: 'account.reconnect_required', data: { id: ACCT } }), f)).body.code, 'connection_reconnect_required');
  const { deps: dd, spy } = deps(f);
  const ping = await handlePostOnceWebhook(delivery({ id: 'evt_ping', type: 'ping', body: { anything: true } }), dd);
  assert.deepEqual([ping.status, ping.body.code, spy.dbCalls], [200, 'pong', 0]);
  assert.equal(await event('evt_ping'), undefined);
});

test('REAL READER over mocked HTTP: auth, 429, timeout and 5xx retry; a lagging target waits; only OUR target concludes', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const PID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const row = await acceptedRow(OWNER, ACCT, PID);
  const f = fake();
  const calls = [];
  let answer = null;
  const fetchImpl = async (url, init) => { calls.push({ url, method: init.method, body: init.body, key: init.headers['Idempotency-Key'] }); return answer(init); };
  const reader = createPostOnceTikTokPostReader({ client: createPostOnceClient({ apiKey: 'po_live_synthetic_reader_key_0001', fetchImpl, timeoutMs: 40 }) });
  const res = (body, status = 200) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  const pt = (over = {}) => ({ target_post_id: 'tp', account_id: ACCT, platform: 'tiktok', status: 'published', error: null,
    platform_post_id: null, platform_post_url: null, ...over });
  const body = (targets, status = 'published') => ({ data: { id: PID, status, targets } });
  const d = delivery({ id: 'evt_real', data: { id: PID, status: 'published' } });
  const step = async (respond, status, code) => {
    answer = respond;
    const r = await handle(d, f, { reader });
    assert.deepEqual([r.status, r.body.code], [status, code], code);
    if (status !== 200) { assert.equal((await event('evt_real')).processed_at, null, `${code}: unfinished`); await expireLease('evt_real'); }
    return r;
  };
  await step(res({ error: { code: 'invalid_api_key', message: 'm' } }, 401), 503, 'processing_failed');
  await step(res({ error: { code: 'rate_limited', message: 'm' } }, 429), 503, 'processing_failed');
  await step((init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))), 503, 'processing_failed');
  await step(res('bad gateway', 502), 503, 'processing_failed');
  await step(res({ data: [] }), 503, 'processing_failed');                                          // malformed
  await step(res(body([pt({ status: 'submitted' })])), 503, 'awaiting_final_status');               // overall published, ours submitted
  await step(res(body([pt({ account_id: ACCT_2 })])), 503, 'refused_target_missing');               // only another account's target
  await step(res(body([pt(), pt({ target_post_id: 'tp2' })])), 503, 'refused_target_ambiguous');
  assert.equal((await qrow(row.id)).status, 'provider_processing', 'nothing concluded from errors, lag or wrong targets');
  // Private post: published with no TikTok id or URL.
  await step(res(body([pt({ account_id: ACCT_2, status: 'failed' }), pt()], 'partial')), 200, 'reconciled_published');
  let q = await qrow(row.id);
  assert.deepEqual([q.status, q.publish_evidence, q.platform_post_ref, q.platform_post_url, (await event('evt_real')).attempts],
    ['published', 'target_published', null, null, 9]);
  const before = calls.length;
  assert.equal((await handle(d, f, { reader })).body.code, 'duplicate');
  assert.equal(calls.length, before, 'a completed event is not re-read');
  // A later event with a public reference: attached once, never replaced.
  const url = 'https://www.tiktok.com/@synthetic/video/7300000000000000009';
  answer = res(body([pt({ platform_post_id: '7300000000000000009', platform_post_url: url })]));
  assert.equal((await handle(delivery({ id: 'evt_real_2', data: { id: PID } }), f, { reader })).body.code, 'reconciled_published');
  q = await qrow(row.id);
  assert.deepEqual([q.platform_post_ref, q.platform_post_url], ['7300000000000000009', url]);
  // Read-only: every request was a GET of this one post, with no body or idempotency key.
  assert.ok(calls.length >= 9);
  for (const c of calls) assert.deepEqual([c.url, c.method, c.body, c.key], [`https://postonce.to/api/public/v1/posts/${PID}`, 'GET', undefined, undefined]);
});

test('OTHER EVENTS and preserved invariants: acknowledged as ignored; exclusivity and sends untouched', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o', ACCT);
  const row = await acceptedRow(OWNER, ACCT, 'po_1');
  const f = fake();
  const claims = await rows('select draft_id, provider from draft_tiktok_provider_claims order by 1');
  for (const type of ['account.connected', 'account.disconnected', 'post.scheduled']) {
    const r = await handle(delivery({ id: 'o_' + type, type, data: { id: ACCT } }), f);
    assert.deepEqual([r.status, r.body.code], [200, 'ignored_event_type'], type);
  }
  assert.deepEqual(await rows('select draft_id, provider from draft_tiktok_provider_claims order by 1'), claims);
  const q = await qrow(row.id);
  assert.deepEqual([q.status, q.send_count, f.reads, f.accountReads], ['provider_processing', row.send_count, 0, 0]);
});

test('ROUTE: inert without the secret; never creates a database client for an invalid or unserviceable delivery', async (t) => {
  await tx(t);
  globalThis.__wh = { adminCalls: 0, admin: nativeVideoDb(db) };
  const saved = { ...process.env };
  t.after(() => { for (const k of ['POSTONCE_WEBHOOK_SECRET', 'POSTONCE_TIKTOK_ADAPTER_ENABLED', 'POSTONCE_API_KEY', 'POSTONCE_EXTERNAL_ID_SECRET']) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  const post = (d, extra = {}) => webhookRoute.POST(new Request('https://voom.test/api/integrations/postonce/webhook', {
    method: 'POST', headers: d.headers, body: d.rawBody, ...extra }));
  delete process.env.POSTONCE_WEBHOOK_SECRET;
  let res = await post(delivery());
  assert.deepEqual([res.status, (await res.json()).code, res.headers.get('cache-control')], [503, 'webhook_unconfigured', 'no-store']);
  process.env.POSTONCE_WEBHOOK_SECRET = SECRET;
  res = await post(delivery({ signature: 't=1,v1=' + 'a'.repeat(64) }));
  assert.equal(res.status, 401);
  // No real post reader exists yet: signed post events are 503 and nothing is written.
  res = await post(delivery());
  const body = await res.json();
  assert.deepEqual([res.status, body.code], [503, 'post_reader_unavailable']);
  assert.ok(!JSON.stringify(body).includes(SECRET));
  // Oversized bodies are refused before reading.
  const big = delivery({ body: { id: 'evt_1', type: 'post.published', data: { id: 'po_1', pad: 'x'.repeat(300 * 1024) } } });
  res = await post(big);
  assert.equal(res.status, 413);
  assert.equal(globalThis.__wh.adminCalls, 0);
  assert.equal((await one('select count(*)::int n from postonce_webhook_events')).n, 0);
});
