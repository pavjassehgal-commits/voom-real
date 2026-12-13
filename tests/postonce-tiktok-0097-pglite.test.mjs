// Migration 0097 (PostOnce durable media reference, INACTIVE) on embedded PostgreSQL.
//
// Every test runs in its own rolled-back transaction. Time is simulated by
// moving stored timestamps with triggers disabled (session_replication_role),
// never by sleeping. Signed URLs are SYNTHETIC (Supabase shape, fake
// signature, non-resolving host). True parallel connections are exercised by
// scripts/postonce/0097-real-postgres-concurrency.mjs. No network.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { BIND_SQL, fakeSignedUrl } from './helpers/postonce-media.mjs';

const { postOnceTikTokDraftLocks, countPostOnceMediaHolds, isMissingRelationError } = await import('../lib/postonce/in-flight.ts');
const M = await import('../lib/postonce/media-binding.ts');

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const AT = '2099-01-01T12:00:00.000Z';
const LATER = '2100-01-01T00:00:00.000Z';
const ACCOUNT = 'acct_synthetic_1';
const EXT = (c) => 'voom-b-' + c.repeat(32);
const KEY = (c) => 'voom-post-' + c.repeat(32);
const ROLLBACK_0097 = readFileSync(new URL('../supabase/rollbacks/0097_postonce_durable_media.sql', import.meta.url), 'utf8');
const ROLLBACK_0096 = readFileSync(new URL('../supabase/rollbacks/0096_postonce_partner_contract.sql', import.meta.url), 'utf8');
const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false,
  commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (creatorOpenId) => ({ version: 1, creatorOpenId, creatorNickname: null, declaration: 'music',
  consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: 'a'.repeat(64), settings });
const fieldsFor = (consent) => ({ consent, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true,
  disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });
const H = 3600 * 1000;

let db;
test.before(async () => {
  globalThis.fetch = async () => { throw new Error('network is forbidden in this suite'); };
  ({ db } = await createSupabaseLite({ stopBefore: '0098' }));
});
test.after(() => db?.close());

const rows = async (sql, args = [], on = db) => (await on.query(sql, args)).rows;
const one = async (sql, args = [], on = db) => (await rows(sql, args, on))[0];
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
async function tx(t) { await db.exec('begin'); t.after(async () => { await db.exec('rollback'); }); }

async function seedOwner(id, ch, on = db) {
  await rows('insert into auth.users(id) values($1)', [id], on);
  const b = await one("insert into businesses(owner_user_id, timezone) values($1,'Asia/Dubai') returning id", [id], on);
  await rows('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)', [id, b.id, EXT(ch), ch === 'o' ? ACCOUNT : ACCOUNT + ch], on);
  return b.id;
}
const pathFor = (owner, draft, tag = 'a') => `${owner}/post-assets/${tag.repeat(16)}-${draft}.mp4`;
async function seedDraft(owner = OWNER, on = db, account = ACCOUNT) {
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner], on);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,
      title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','Reviewed title','Reviewed caption',$3,'{"concept":"c"}') returning id`, [owner, conv.id, AT], on);
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [owner, d.id, pathFor(owner, d.id)], on);
  await rows(`update mara_drafts set status='approved', approval_origin='user',
    content_meta = content_meta || jsonb_build_object('tiktokPost', $2::jsonb) where id=$1`, [d.id, JSON.stringify(consentFor('postonce:' + account))], on);
  return one('select * from mara_drafts where id=$1', [d.id], on);
}
async function queued(key, owner = OWNER, on = db, account = ACCOUNT) {
  const d = await seedDraft(owner, on, account);
  assert.equal((await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
    [owner, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(consentFor('postonce:' + account))), key], on)).ok, true);
  return d;
}
const claimFor = async (d, on = db, now = LATER) =>
  (await rows('select * from claim_due_postonce_tiktok_jobs(10, $1::timestamptz)', [now], on)).find((j) => j.draft_id === d.id);
const urlFor = (path, hours = 72) => fakeSignedUrl(path, Date.now() + hours * H);
const bindArgs = (job, { token = job.claim_token, owner = job.owner_user_id, path, size = 100, hours = 72, url } = {}) => {
  const p = path ?? pathFor(job.owner_user_id, job.draft_id);
  return [job.id, owner, token, p, size, url ?? urlFor(p, hours), new Date(Date.now() + hours * H).toISOString()];
};
const bind = async (job, opts, on = db) => one(BIND_SQL, bindArgs(job, opts), on);
const begin = (job, token = job.claim_token, on = db) => one('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, job.owner_user_id, token], on);
// The queue row plus the URL stored for it (separate table; read here as the test superuser).
const qrow = (id, on = db) => one(`select q.*, u.url as media_url from postonce_tiktok_publish_queue q
  left join postonce_tiktok_media_urls u on u.queue_id = q.id where q.id=$1`, [id], on);
const READ_SQL = 'select * from read_postonce_tiktok_media_binding($1,$2,$3)';
/** Queued, claimed, bound and through the gate (possibly received). */
async function sent(key, owner = OWNER, on = db) {
  const d = await queued(key, owner, on);
  const job = await claimFor(d, on);
  await bind(job, {}, on);
  await begin(job, job.claim_token, on);
  return { d, job };
}
async function withTriggersOff(fn, on = db) {
  await on.exec('set session_replication_role = replica');
  try { await fn(); } finally { await on.exec('set session_replication_role = origin'); }
}

// ================================================================= binding
test('BIND: set once per attempt under the current claim, to the owner\'s current approved asset; only the stored binding is returned', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const d = await queued(KEY('a'));
  const job = await claimFor(d);
  const path = pathFor(OWNER, d.id);
  const first = await bind(job);
  assert.equal(first.storage_path, path);
  assert.equal(Number(first.byte_size), 100);
  const q = await qrow(job.id);
  assert.deepEqual([q.media_storage_path, q.media_url, q.media_bound_claim_token], [path, first.url, job.claim_token]);
  // The same claim binding again gets the FIRST binding back (one URL per attempt).
  const again = await bind(job, { url: urlFor(path, 71) });
  assert.equal(again.url, first.url);
  // The gate accepts it; afterwards bind only returns the stored binding, whatever is offered.
  await begin(job);
  await rows("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [job.id, OWNER, job.claim_token]);
  const retry = await claimFor(d, db, '2100-01-01T00:30:00Z');
  assert.notEqual(retry.claim_token, job.claim_token);
  assert.equal('media_url' in retry, false, 'a claimed row never carries the URL');
  assert.equal((await one(READ_SQL, [job.id, OWNER, retry.claim_token])).url, first.url, 'the retry reads the stored URL back');
  await rejects(READ_SQL, [job.id, OWNER, job.claim_token], /not_claimed/);
  assert.equal((await bind(retry, { url: urlFor(path, 72.5) })).url, first.url, 'never replaced after a possible send');
  assert.equal((await begin(retry)).idempotency_key, KEY('a'));
  assert.equal((await qrow(job.id)).media_url, first.url);
});

test('BIND refusals: wrong claim, other tenant, changed approval or asset, malformed or short-lived URL', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  await seedOwner(OTHER, 't');
  const d = await queued(KEY('a'));
  const job = await claimFor(d);
  const path = pathFor(OWNER, d.id);
  await rejects(BIND_SQL, bindArgs(job, { token: OTHER }), /not_claimed/);
  await rejects(BIND_SQL, bindArgs(job, { owner: OTHER }), /not_claimed/, db);
  // Another tenant's object, a different object, size or bucket: never bound.
  await rejects(BIND_SQL, bindArgs(job, { path: pathFor(OTHER, d.id) }), /media_changed/);
  await rejects(BIND_SQL, bindArgs(job, { path: pathFor(OWNER, d.id, 'b') }), /media_changed/);
  await rejects(BIND_SQL, bindArgs(job, { size: 101 }), /media_changed/);
  for (const url of [
    urlFor(path).replace('/mara-media/', '/youtube-uploads/'),
    urlFor(path).replace('https://', 'http://'),
    urlFor(path).replace('https://', 'https://user:pw@'),
    fakeSignedUrl(pathFor(OWNER, d.id, 'b'), Date.now() + 72 * H),
    urlFor(path) + '&download=1',
    urlFor(path).replace(/token=.*/, 'token=short'),
  ]) await rejects(BIND_SQL, bindArgs(job, { url }), /media_reference_invalid/);
  // Lifetime: at least 48 hours, at most ~72 (+1h clock margin).
  await rejects(BIND_SQL, bindArgs(job, { hours: 47 }), /media_reference_invalid/);
  await rejects(BIND_SQL, bindArgs(job, { hours: 74 }), /media_reference_invalid/);
  // Approval changed after the claim: refused (0095 also withdraws the claimed row at once).
  await rows("update mara_drafts set content = 'edited' where id=$1", [d.id]);
  await rejects(BIND_SQL, bindArgs(job), /approval_changed|not_claimed/);
  assert.equal((await qrow(job.id)).media_url, null, 'nothing was bound');
  // Not executable by browsers.
  await db.exec('set local role authenticated');
  await rejects(BIND_SQL, bindArgs(job), /permission denied/);
  await db.exec('reset role');
});

test('BIND after an asset replacement: refused (the replacement bumps the approved version)', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const d = await queued(KEY('a'));
  const job = await claimFor(d);
  await rows('update post_draft_assets set storage_path=$2 where draft_id=$1', [d.id, pathFor(OWNER, d.id, 'b')]);
  await rejects(BIND_SQL, bindArgs(job, { path: pathFor(OWNER, d.id, 'b') }), /approval_changed|not_claimed/);
  assert.equal((await qrow(job.id)).media_url, null);
});

// ================================================================= gate
test('GATE: requires a binding of the current asset made under THIS claim with >= 24h left; a retry needs an unexpired stored URL', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const d = await queued(KEY('a'));
  let job = await claimFor(d);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, job.claim_token], /media_changed/);
  await bind(job);
  // Too little validity left before the FIRST send.
  await rows("update postonce_tiktok_publish_queue set media_url_expires_at = now() + interval '23 hours' where id=$1", [job.id]);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, job.claim_token], /media_binding_stale/);
  // A binding from an earlier (handed-back) claim is never used for a first send.
  await rows("update postonce_tiktok_publish_queue set media_url_expires_at = now() + interval '70 hours' where id=$1", [job.id]);
  await rows("select return_postonce_tiktok_claim($1,$2,$3,'scheduled')", [job.id, OWNER, job.claim_token]);
  job = await claimFor(d);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, job.claim_token], /media_binding_stale/);
  const rebound = await bind(job);
  assert.equal((await qrow(job.id)).media_bound_claim_token, job.claim_token);
  await begin(job);
  await rows("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [job.id, OWNER, job.claim_token]);
  // Retry: the stored URL, even from an older claim, with no new binding.
  const retry = await claimFor(d, db, '2100-01-01T00:30:00Z');
  await begin(retry);
  await rows("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [retry.id, OWNER, retry.claim_token]);
  // An expired stored URL is never replaced: the retry is refused (stays uncertain, then unresolved).
  await withTriggersOff(() => rows(`update postonce_tiktok_publish_queue
    set media_bound_at = now() - interval '73 hours', media_url_expires_at = now() - interval '1 minute' where id=$1`, [job.id]));
  const expired = await claimFor(d, db, '2100-01-01T01:00:00Z');
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [expired.id, OWNER, expired.claim_token], /media_expired/);
  assert.equal((await bind(expired)).url, rebound.url, 'bind returns the stored URL, never a new one');
  assert.equal((await qrow(job.id)).media_url, rebound.url);
});

test('GATE keeps every 0095/0096 safeguard ahead of the media checks', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const d = await queued(KEY('a'));
  const job = await claimFor(d);
  await bind(job);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, OTHER], /not_claimed/);
  await rows("update mara_drafts set approval_origin='autopilot' where id=$1", [d.id]);
  await rows('update businesses set automation_paused_at = now() where owner_user_id=$1', [OWNER]);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, job.claim_token], /automation_paused|not_claimed/);
  await rows('update businesses set automation_paused_at = null where owner_user_id=$1', [OWNER]);
  assert.equal((await qrow(job.id)).first_sent_at, null, 'paused: nothing marked sent');
  const d2 = await queued(KEY('b'));
  const j2 = await claimFor(d2);
  await bind(j2);
  await rows("select set_postonce_tiktok_connection_status($1,'reconnect_required')", [OWNER]);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [j2.id, OWNER, j2.claim_token], /connection_unavailable|not_claimed/);
  assert.equal((await qrow(j2.id)).first_sent_at, null);
});

// ================================================================= freeze + insert
test('FREEZE: title, settings and the media binding cannot change after a possible send; rows are born unbound', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const { job } = await sent(KEY('a'));
  for (const set of ["title='edited'", "privacy_level='PUBLIC_TO_EVERYONE'", 'disable_comment=true', 'disable_duet=false',
    'disable_stitch=false', 'brand_content_toggle=true', 'brand_organic_toggle=true', 'is_aigc=true',
    `media_storage_path='${pathFor(OWNER, job.draft_id, 'b')}'`, "media_url_expires_at = media_url_expires_at + interval '1 hour'",
    `media_bound_claim_token='${OTHER}'`]) {
    await rejects(`update postonce_tiktok_publish_queue set ${set} where id=$1`, [job.id], /request_immutable_after_send/);
  }
  // The stored URL is frozen too: neither replaced nor removed.
  await rejects('update postonce_tiktok_media_urls set url=$2 where queue_id=$1', [job.id, urlFor(pathFor(OWNER, job.draft_id), 70)], /request_immutable_after_send/);
  await rejects('delete from postonce_tiktok_media_urls where queue_id=$1', [job.id], /request_immutable_after_send/);
  // Clearing the binding is refused too (and would break the all-or-nothing shape).
  await rejects(`update postonce_tiktok_publish_queue set media_storage_path=null, media_byte_size=null,
    media_url_expires_at=null, media_bound_at=null, media_bound_claim_token=null where id=$1`, [job.id], /request_immutable_after_send/);
  // A row can never be inserted pre-bound.
  const d2 = await seedDraft();
  await rejects(`insert into postonce_tiktok_publish_queue(owner_user_id,connection_id,postonce_account_id,draft_id,approved_content_version,
      idempotency_key,title,scheduled_at,media_storage_path,media_byte_size,media_url_expires_at,media_bound_at,media_bound_claim_token)
    select $1,c.id,$2,$3,1,$4,'t',now(),$5,100,now()+interval '72 hours',now(),$1 from postonce_tiktok_connections c where c.owner_user_id=$1`,
    [OWNER, ACCOUNT, d2.id, KEY('z'), pathFor(OWNER, d2.id)], /media_bound_at_insert/);
  // Shape: another tenant's path, a partial binding: refused by constraints.
  const d3 = await queued(KEY('c'));
  const j3 = await claimFor(d3);
  await rejects(`update postonce_tiktok_publish_queue set media_storage_path=$2, media_byte_size=100,
    media_url_expires_at=now()+interval '72 hours', media_bound_at=now(), media_bound_claim_token=$3 where id=$1`,
    [j3.id, pathFor(OTHER, d3.id), j3.claim_token], /media_binding_shape/);
  await rejects('update postonce_tiktok_publish_queue set media_storage_path=$2 where id=$1', [j3.id, pathFor(OWNER, d3.id)], /media_binding_(whole|shape)/);
  // The URL row: only for an existing row of the same owner, only for exactly that object.
  await rejects(`insert into postonce_tiktok_media_urls(queue_id, owner_user_id, storage_path, bound_claim_token, url)
    values ($1,$2,$3,$4,$5)`, [j3.id, OTHER, pathFor(OTHER, d3.id), j3.claim_token, urlFor(pathFor(OTHER, d3.id))], /media_binding_orphan/);
  await rejects(`insert into postonce_tiktok_media_urls(queue_id, owner_user_id, storage_path, bound_claim_token, url)
    values ($1,$2,$3,$4,$5)`, [j3.id, OWNER, pathFor(OWNER, d3.id), j3.claim_token, urlFor(pathFor(OWNER, d3.id, 'c'))], /media_urls_shape/);
});

test('PRIVILEGES: browsers can read their own queue rows but never the media binding', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  await sent(KEY('a'));
  await db.exec(`set local role authenticated; set local request.jwt.claims = '{"sub":"${OWNER}","role":"authenticated"}'`);
  assert.equal((await rows('select status from postonce_tiktok_publish_queue')).length >= 0, true);
  for (const col of ['media_storage_path', 'media_byte_size', 'media_url_expires_at', 'media_bound_at', 'media_bound_claim_token']) {
    await rejects(`select ${col} from postonce_tiktok_publish_queue`, [], /permission denied/);
  }
  // The URL table and the read function are out of reach of every browser role.
  await rejects('select url from postonce_tiktok_media_urls', [], /permission denied/);
  await rejects(READ_SQL, [OWNER, OWNER, OWNER], /permission denied/);
  await db.exec('reset role');
  // Not even the service role reads the URL table directly (only the definer functions do).
  await db.exec('set local role service_role');
  await rejects('select url from postonce_tiktok_media_urls', [], /permission denied/);
  await rejects('select postonce_stored_media_url(q) from postonce_tiktok_publish_queue q', [], /permission denied/);
  await db.exec('reset role');
  const urlGrants = await rows(`select grantee, privilege_type from information_schema.role_table_grants
    where table_schema='public' and table_name='postonce_tiktok_media_urls' and grantee in ('anon','authenticated','service_role','PUBLIC')`);
  assert.deepEqual(urlGrants, []);
  const grants = await rows(`select column_name from information_schema.column_privileges
    where table_schema='public' and table_name='postonce_tiktok_publish_queue' and grantee in ('anon','authenticated') and column_name like 'media%'`);
  assert.deepEqual(grants, []);
});

// ================================================================= deletion
test('DELETE: in-flight rows survive draft, row and account deletes; assets stay; final or never-sent rows are deletable', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const inflight = [];
  // sending (gate passed), send_uncertain, unresolved, provider_processing
  const s1 = await sent(KEY('a')); inflight.push(s1);
  const s2 = await sent(KEY('b')); inflight.push(s2);
  await rows("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [s2.job.id, OWNER, s2.job.claim_token]);
  const s3 = await sent(KEY('c')); inflight.push(s3);
  await rows("update postonce_tiktok_publish_queue set status='unresolved', claim_token=null, claimed_at=null, failure_code='x' where id=$1", [s3.job.id]);
  const s4 = await sent(KEY('d')); inflight.push(s4);
  await rows("select record_postonce_tiktok_accepted($1,$2,'po_p4','processing')", [s4.job.id, OWNER]);
  // Calendar mirrors are RESTRICT-protected already; drop them to reach the cascade paths.
  await rows('delete from content_calendar_items where owner_user_id=$1', [OWNER]);
  for (const { d, job } of inflight) {
    await rejects('delete from mara_drafts where id=$1', [d.id], /send_in_flight|media_in_use/);
    await rejects('delete from postonce_tiktok_publish_queue where id=$1', [job.id], /send_in_flight/);
    await rejects('delete from post_draft_assets where draft_id=$1', [d.id], /media_in_use/);
    await rejects('update post_draft_assets set storage_path=$2 where draft_id=$1', [d.id, pathFor(OWNER, d.id, 'b')], /media_in_use/);
    await rejects('update post_draft_assets set byte_size=101 where draft_id=$1', [d.id], /media_in_use/);
  }
  // Cosmetic asset edits stay allowed.
  await rows("update post_draft_assets set display_name='renamed.mp4' where draft_id=$1", [s1.d.id]);
  // Account deletion would cascade through both tables: refused while a send is in flight.
  await rejects('delete from auth.users where id=$1', [OWNER], /send_in_flight|media_in_use/);
  // Once final (operator-confirmed not delivered -> failed), everything is deletable again.
  await rows("update postonce_tiktok_publish_queue set status='failed', claim_token=null, claimed_at=null where id=$1", [s2.job.id]);
  await rows('delete from mara_drafts where id=$1', [s2.d.id]);
  // A never-sent (even bound) row is deletable with its draft.
  const d5 = await queued(KEY('e'));
  await bind(await claimFor(d5));
  await rows('delete from content_calendar_items where source_draft_id=$1', [d5.id]);
  await rows('delete from mara_drafts where id=$1', [d5.id]);
  assert.equal(await qrow(s1.job.id).then((q) => q.status), 'sending');
});

// ================================================================= tenant + exclusivity
test('TENANT + EXCLUSIVITY: one owner can never bind or reach another owner\'s row or object; a direct-TikTok draft has no PostOnce row to bind', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  await seedOwner(OTHER, 't');
  const mine = await queued(KEY('a'));
  const theirs = await queued(KEY('b'), OTHER, db, ACCOUNT + 't');
  const jobs = await rows('select * from claim_due_postonce_tiktok_jobs(10, $1::timestamptz)', [LATER]);
  const mj = jobs.find((j) => j.draft_id === mine.id);
  const tj = jobs.find((j) => j.draft_id === theirs.id);
  await rejects(BIND_SQL, [tj.id, OWNER, tj.claim_token, pathFor(OWNER, mine.id), 100, urlFor(pathFor(OWNER, mine.id)), new Date(Date.now() + 72 * H).toISOString()], /not_claimed/);
  await rejects(BIND_SQL, [mj.id, OWNER, mj.claim_token, pathFor(OTHER, theirs.id), 100, urlFor(pathFor(OTHER, theirs.id)), new Date(Date.now() + 72 * H).toISOString()], /media_changed/);
  await bind(mj); await bind(tj);
  assert.notEqual((await qrow(mj.id)).media_url, (await qrow(tj.id)).media_url);
  // Media holds and draft locks are per owner.
  await begin(mj);
  const ndb = nativeVideoDb(db);
  assert.equal(await countPostOnceMediaHolds(ndb, OWNER, pathFor(OWNER, mine.id)), 1);
  assert.equal(await countPostOnceMediaHolds(ndb, OTHER, pathFor(OWNER, mine.id)), 0);
  assert.deepEqual([...(await postOnceTikTokDraftLocks(ndb, OTHER, [mine.id])).entries()], []);
  // Direct TikTok: the draft's provider claim is 'direct'; sync to PostOnce is refused, so nothing exists to bind.
  const direct = await seedDraft();
  await rows("select claim_tiktok_draft_provider($1,$2,'direct')", [OWNER, direct.id]);
  assert.equal((await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
    [OWNER, direct.id, direct.content_version, AT, direct.content, JSON.stringify(fieldsFor(consentFor('postonce:' + ACCOUNT))), KEY('d')]).catch(() => ({ ok: false }))).ok, false);
  assert.equal((await rows('select 1 from postonce_tiktok_publish_queue where draft_id=$1', [direct.id])).length, 0);
});

// ================================================================= app helpers on the real schema
test('APP: draft locks map possibly-delivered rows onto provider-owned states; media holds are exact; a missing table means none', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const ndb = nativeVideoDb(db);
  const unsent = await queued(KEY('a'));
  const s = await sent(KEY('b'));
  const u = await sent(KEY('c'));
  await rows("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [u.job.id, OWNER, u.job.claim_token]);
  const p = await sent(KEY('d'));
  await rows("select record_postonce_tiktok_accepted($1,$2,'po_p','processing')", [p.job.id, OWNER]);
  const locks = await postOnceTikTokDraftLocks(ndb, OWNER, [unsent.id, s.d.id, u.d.id, p.d.id]);
  assert.deepEqual(Object.fromEntries(locks), { [s.d.id]: 'posting', [u.d.id]: 'posting', [p.d.id]: 'provider_processing' });
  assert.equal(await countPostOnceMediaHolds(ndb, OWNER, pathFor(OWNER, s.d.id)), 1);
  assert.equal(await countPostOnceMediaHolds(ndb, OWNER, pathFor(OWNER, unsent.id)), 0);
  // A failed (final) row no longer holds its object.
  await rows("update postonce_tiktok_publish_queue set status='failed', claim_token=null, claimed_at=null where id=$1", [u.job.id]);
  assert.equal(await countPostOnceMediaHolds(ndb, OWNER, pathFor(OWNER, u.d.id)), 0);
  // No PostOnce table (production before 0095): truthfully none. Any other error: unknown / fail closed.
  const fake = (error) => ({ from: () => { const q = { select: () => q, eq: () => q, in: () => Promise.resolve({ data: null, count: null, error }) }; return q; } });
  assert.equal(isMissingRelationError({ code: '42P01' }), true);
  assert.equal(await countPostOnceMediaHolds(fake({ code: '42P01' }), OWNER, 'x'), 0);
  assert.equal(await countPostOnceMediaHolds(fake({ code: 'PGRST205' }), OWNER, 'x'), 0);
  assert.equal(await countPostOnceMediaHolds(fake({ code: '57014' }), OWNER, 'x'), null);
  assert.equal((await postOnceTikTokDraftLocks(fake({ code: '42P01' }), OWNER, ['d'])).size, 0);
  await assert.rejects(postOnceTikTokDraftLocks(fake({ code: '57014' }), OWNER, ['d']), /postonce_tiktok_queue_read_failed/);
});

test('APP: the URL helpers mirror the database shape checks and read the token expiry', () => {
  const path = pathFor(OWNER, '44444444-4444-4444-8444-444444444444');
  const exp = Date.parse('2100-01-04T00:00:00Z');
  const url = fakeSignedUrl(path, exp);
  assert.equal(M.postOnceSignedMediaUrlMatches(url, path), true);
  assert.equal(M.postOnceSignedMediaExpiry(url, path), exp);
  assert.equal(M.postOnceSignedMediaExpiry(fakeSignedUrl(path, exp, { payloadUrl: 'mara-media/other.mp4' }), path), null, 'token for another object');
  for (const bad of [url.replace('https', 'http'), url.replace('/mara-media/', '/youtube-uploads/'), url + '&x=1', url.replace(/token=.*/, 'token=abc')]) {
    assert.equal(M.postOnceSignedMediaUrlMatches(bad, path), false, bad.slice(0, 60));
  }
  for (const bad of ['../x.mp4', `${OWNER}/../x.mp4`, `${OWNER}//x.mp4`, `${OWNER}/youtube-uploads/${OWNER}.mp4`, 'not-a-uuid/x.mp4']) {
    assert.equal(M.postOnceValidMediaPath(bad), false, bad);
  }
});

// ================================================================= rollback
const fullCatalog = async (on) => ({
  relations: (await on.query(`select c.relname || ':' || c.relkind::text || ':' || coalesce(c.relacl::text,'') s from pg_class c
    join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p','v','i') order by 1`)).rows.map((r) => r.s),
  functions: (await on.query(`select p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text,'') s
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' order by 1`)).rows.map((r) => r.s),
  triggers: (await on.query(`select tgrelid::regclass::text || ':' || tgname s from pg_trigger where not tgisinternal order by 1`)).rows.map((r) => r.s),
  queueColumns: (await on.query(`select column_name || ':' || data_type || ':' || is_nullable s from information_schema.columns
    where table_schema='public' and table_name='postonce_tiktok_publish_queue' order by 1`)).rows.map((r) => r.s),
  queueConstraints: (await on.query(`select conname || ' ' || pg_get_constraintdef(oid) s from pg_constraint
    where conrelid=to_regclass('public.postonce_tiktok_publish_queue') order by 1`)).rows.map((r) => r.s),
  queueIndexes: (await on.query(`select indexname || ' ' || indexdef s from pg_indexes where tablename='postonce_tiktok_publish_queue' order by 1`)).rows.map((r) => r.s),
  queueGrants: (await on.query(`select grantee || ':' || privilege_type || ':' || column_name s from information_schema.column_privileges
    where table_schema='public' and table_name='postonce_tiktok_publish_queue' and grantee in ('anon','authenticated','service_role') order by 1`)).rows.map((r) => r.s),
});

test('ROLLBACK 0097: refused while any worker holds a sending lease; then exact 0096 catalog, and possibly-delivered retryable rows become unresolved first and can never be re-sent or re-queued', async () => {
  const pre = await createSupabaseLite({ stopBefore: '0097' });
  const expected = await fullCatalog(pre.db);
  await pre.db.close();
  const { db: x } = await createSupabaseLite({ stopBefore: '0098' });
  try {
    await seedOwner(OWNER, 'o', x);
    const live = await sent(KEY('a'), OWNER, x); // sending, gate passed, live lease
    const unc = await sent(KEY('b'), OWNER, x);
    await rows("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [unc.job.id, OWNER, unc.job.claim_token], x);
    const proc = await sent(KEY('c'), OWNER, x);
    await rows("select record_postonce_tiktok_accepted($1,$2,'po_rb','processing')", [proc.job.id, OWNER], x);
    const unsentD = await queued(KEY('d'), OWNER, x);
    const unsentJob = await claimFor(unsentD, x);
    await bind(unsentJob, {}, x);
    await rows("select return_postonce_tiktok_claim($1,$2,$3,'scheduled')", [unsentJob.id, OWNER, unsentJob.claim_token], x);
    // A second worker, mid-attempt before the gate (live lease, never sent).
    const preGateD = await queued(KEY('e'), OWNER, x);
    const preGate = await claimFor(preGateD, x);
    await bind(preGate, {}, x);

    // Refused while ANY sending lease is live (after the gate, or before it): nothing changes.
    const with0097 = await fullCatalog(x);
    const snapshot = async () => rows('select id, status, claim_token, failure_code from postonce_tiktok_publish_queue order by id', [], x);
    const statesBefore = await snapshot();
    for (const leaseHolder of [[live.job.id], [preGate.id]]) {
      // Only one lease left live at a time: each alone must block the rollback.
      await rows(`update postonce_tiktok_publish_queue set claimed_at = case when id = any($1::uuid[]) then now() - interval '1 minute'
        else now() - interval '2 hours' end where status='sending'`, [leaseHolder], x);
      await assert.rejects(x.exec(ROLLBACK_0097), /postonce_rollback_refused_active_lease/);
      await x.exec('rollback');
      assert.deepEqual(await fullCatalog(x), with0097, 'refused: 0097 left fully in place');
      assert.deepEqual(await snapshot(), statesBefore, 'refused: no row changed');
      assert.equal((await qrow(live.job.id, x)).media_url !== null, true, 'refused: the stored URL is kept');
    }
    // A lease inside the conservative one-hour window still counts as live.
    await rows("update postonce_tiktok_publish_queue set claimed_at = now() - interval '50 minutes' where status='sending'", [], x);
    await assert.rejects(x.exec(ROLLBACK_0097), /postonce_rollback_refused_active_lease/);
    await x.exec('rollback');

    // Every lease stale (workers stopped): the rollback runs.
    await rows("update postonce_tiktok_publish_queue set claimed_at = now() - interval '2 hours' where status='sending'", [], x);
    await x.exec(ROLLBACK_0097);
    assert.deepEqual(await fullCatalog(x), expected, 'exact 0096 catalog');

    const st = async (id) => (await one('select status, failure_code, claim_token, postonce_post_id from postonce_tiktok_publish_queue where id=$1', [id], x));
    assert.deepEqual(await st(live.job.id), { status: 'unresolved', failure_code: 'rollback_retry_disabled', claim_token: null, postonce_post_id: null });
    assert.deepEqual(await st(unc.job.id), { status: 'unresolved', failure_code: 'rollback_retry_disabled', claim_token: null, postonce_post_id: null });
    assert.deepEqual((await st(proc.job.id)).status, 'provider_processing');
    // The 0096 worker can never claim (re-send) them; the never-sent rows are claimable as before.
    const claimed = (await rows("select * from claim_due_postonce_tiktok_jobs(10, '2100-02-01'::timestamptz)", [], x)).map((j) => j.draft_id);
    assert.deepEqual(claimed.sort(), [unsentD.id, preGateD.id].sort());
    // The same approved version cannot be re-queued while unresolved (one live row per draft).
    assert.equal((await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
      [OWNER, unc.d.id, unc.d.content_version, AT, unc.d.content, JSON.stringify(fieldsFor(consentFor('postonce:' + ACCOUNT))), KEY('b')], x)).ok, false);
    // Late provider evidence still lands.
    await rows("select record_postonce_tiktok_accepted($1,$2,'po_late','processing')", [unc.job.id, OWNER], x);
    assert.equal((await st(unc.job.id)).status, 'provider_processing');
    // And the 0096 rollback chains afterwards (back to the 0095 schema).
    await rows("update postonce_tiktok_publish_queue set status='failed', claim_token=null, claimed_at=null where status in ('sending','send_uncertain')", [], x);
    await x.exec(ROLLBACK_0096);
  } finally {
    await x.close();
  }
});

test('ROLLBACK 0097 on an empty queue, then re-applying 0097, is clean', async () => {
  const { db: x } = await createSupabaseLite({ stopBefore: '0098' });
  try {
    const before = await fullCatalog(x);
    await x.exec(ROLLBACK_0097);
    await x.exec(readFileSync(new URL('../supabase/migrations/0097_postonce_durable_media.sql', import.meta.url), 'utf8'));
    assert.deepEqual(await fullCatalog(x), before);
  } finally {
    await x.close();
  }
});

test('APP: removePostAssetObject keeps an object a PostOnce send may still fetch; the draft view shows the PostOnce lock', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const { removePostAssetObject } = await import('../lib/post/server-data.ts');
  const { getSocialDraft, listSocialDrafts } = await import('../lib/social/server-drafts.ts');
  const ndb = nativeVideoDb(db);
  const s = await sent(KEY('a'));
  const held = pathFor(OWNER, s.d.id);
  // Simulate the asset registry no longer naming the object (e.g. a path that bypassed the guard):
  // the PostOnce hold alone must keep it.
  await withTriggersOff(() => rows('update post_draft_assets set storage_path=$2 where draft_id=$1', [s.d.id, pathFor(OWNER, s.d.id, 'b')]));
  await ndb.storage.from('mara-media').upload(held, new Uint8Array([1]));
  await removePostAssetObject(ndb, OWNER, held);
  assert.equal(ndb.objects.has(held), true, 'kept while the send may still fetch it');
  await rows("update postonce_tiktok_publish_queue set status='failed', claim_token=null, claimed_at=null where id=$1", [s.job.id]);
  await removePostAssetObject(ndb, OWNER, held);
  assert.equal(ndb.objects.has(held), false, 'removed once the send is final');
  // Draft view: possibly-delivered PostOnce rows read as provider-owned states.
  const p = await sent(KEY('c'));
  await rows("select record_postonce_tiktok_accepted($1,$2,'po_view','processing')", [p.job.id, OWNER]);
  const u = await sent(KEY('d'));
  const unsent = await queued(KEY('e'));
  assert.equal((await getSocialDraft(ndb, OWNER, p.d.id)).queueStatus, 'provider_processing');
  assert.equal((await getSocialDraft(ndb, OWNER, u.d.id)).queueStatus, 'posting');
  const list = Object.fromEntries((await listSocialDrafts(ndb, OWNER)).map((v) => [v.id, v.queueStatus]));
  assert.deepEqual([list[p.d.id], list[u.d.id]], ['provider_processing', 'posting']);
  assert.notEqual(list[unsent.id], 'posting', 'a never-sent row is not locked');
});

test('SECRECY: a failing queue write never carries the stored signed URL in its error, for the owner or the service role', async (t) => {
  await tx(t);
  await seedOwner(OWNER, 'o');
  const s = await sent(KEY('a'));
  const unsentD = await queued(KEY('b'));
  const unsentJob = await claimFor(unsentD);
  await bind(unsentJob);
  const secrets = [];
  for (const id of [s.job.id, unsentJob.id]) {
    const url = (await qrow(id)).media_url;
    assert.match(url, /\?token=/);
    secrets.push(url, url.slice(url.indexOf('?token=') + 7));
  }
  // Supabase grants the service role full table access by default; the local
  // scaffold does not, so emulate it inside this rolled-back transaction.
  await db.exec(`grant select, update on public.postonce_tiktok_publish_queue to service_role;
    grant execute on function public.postonce_valid_platform_post_id(text), public.postonce_valid_platform_post_url(text) to service_role`);
  const captured = [];
  const fail = async (sql, args, role) => {
    await db.exec('savepoint secrecy');
    if (role) await db.exec(`set local role ${role}`);
    try {
      await db.query(sql, args);
      assert.fail('expected a constraint failure');
    } catch (error) {
      captured.push(error);
    } finally {
      await db.exec('rollback to savepoint secrecy');
    }
  };
  for (const role of [null, 'service_role']) {
    for (const id of [s.job.id, unsentJob.id]) {
      // Status and failure-code CHECKs report the whole failing queue row.
      await fail("update postonce_tiktok_publish_queue set status='not_a_status' where id=$1", [id], role);
      await fail("update postonce_tiktok_publish_queue set failure_code='NOT A CODE!' where id=$1", [id], role);
    }
  }
  assert.equal(captured.length, 8);
  // Every one is a CHECK failure that reports the full row, binding fields included
  // (so the test is meaningful): only the URL is absent, because it is not on the row.
  for (const error of captured) {
    assert.equal(error.code, '23514', String(error.message));
    assert.match(String(error.detail), /^Failing row contains/);
  }
  // (PostgreSQL shortens each value to 64 characters in this detail; the binding's path prefix shows.)
  assert.ok(captured.some((e) => String(e.detail).includes(`${OWNER}/post-assets/`)), 'binding fields are in the detail');
  // No prefix of the URL either: nothing from the Storage signing endpoint appears.
  for (const error of captured) assert.equal(String(error.detail).includes('/storage/v1/object/sign/'), false);
  for (const error of captured) {
    const text = [error.message, error.detail, error.hint, error.where].map(String).join('\n');
    for (const secret of secrets) assert.equal(text.includes(secret), false, 'the URL and its token never appear');
  }
});
