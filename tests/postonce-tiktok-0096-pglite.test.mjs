// Migration 0096 (PostOnce Partner API contract, INACTIVE) on embedded PostgreSQL.
//
// Every test runs inside its own transaction and rolls back. now() is fixed
// for a transaction, so the 20-hour window is tested by moving first_sent_at
// back with triggers disabled (session_replication_role), never by sleeping.
// The 0095 suite (tests/postonce-tiktok-migration-pglite.test.mjs) runs on the
// same 0095+0096 stack and proves every 0095 invariant still holds; true
// parallel connections are exercised by scripts/postonce/0096-real-postgres-concurrency.mjs.
// No network: fetch is replaced with a function that throws.
import { bindForGate } from './helpers/postonce-media.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSupabaseLite, migrationSql } from './helpers/pglite-supabase.mjs';

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const AT = '2099-01-01T12:00:00.000Z';
const LATER = '2100-01-01T00:00:00.000Z';
const ACCOUNT = 'acct_synthetic_1';
const ACCOUNT_2 = 'acct_synthetic_2';
const EXT = (c) => 'voom-b-' + c.repeat(32);
const KEY = (c) => 'voom-post-' + c.repeat(32);
const TIKTOK_ID = '7300000000000000001';
const TIKTOK_URL = 'https://www.tiktok.com/@synthetic/video/7300000000000000001';
const MIGRATION = '0096_postonce_partner_contract.sql';
const ROLLBACK_0096 = readFileSync(new URL('../supabase/rollbacks/0096_postonce_partner_contract.sql', import.meta.url), 'utf8');
const ROLLBACK_0095 = readFileSync(new URL('../supabase/rollbacks/0095_postonce_tiktok_provider.sql', import.meta.url), 'utf8');
const settings = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: false,
  commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false };
const consentFor = (creatorOpenId, fp = 'a') => ({ version: 1, creatorOpenId, creatorNickname: null, declaration: 'music',
  consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6, fingerprint: fp.repeat(64), settings });
const POSTONCE_CONSENT = consentFor('postonce:' + ACCOUNT);
const fieldsFor = (consent) => ({ consent, privacyLevel: 'SELF_ONLY', disableComment: false, disableDuet: true,
  disableStitch: true, brandContentToggle: false, brandOrganicToggle: false, isAigc: false });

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
async function tx(t) {
  await db.exec('begin');
  t.after(async () => { await db.exec('rollback'); });
}
async function seedUser(id, ch, on = db) {
  await rows('insert into auth.users(id) values($1)', [id], on);
  const b = await one("insert into businesses(owner_user_id, timezone) values($1,'Asia/Dubai') returning id", [id], on);
  return { business: b.id, ext: EXT(ch) };
}
async function seedDraft(owner, { consent = POSTONCE_CONSENT, origin = 'user' } = {}, on = db) {
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner], on);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,
      title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','Reviewed title','Reviewed caption',$3,'{"concept":"c"}')
    returning id`, [owner, conv.id, AT], on);
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`,
    [owner, d.id, `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`], on);
  await rows(`update mara_drafts set status='approved', approval_origin=$3,
    content_meta = content_meta || jsonb_build_object('tiktokPost', $2::jsonb) where id=$1`,
    [d.id, JSON.stringify(consent), origin], on);
  return one('select * from mara_drafts where id=$1', [d.id], on);
}
async function connect(owner, seeded, account = ACCOUNT, on = db) {
  return (await one('select record_postonce_tiktok_connection($1,$2,$3,$4,$5,$6) id',
    [owner, seeded.business, seeded.ext, account, 'synthetic', 'Synthetic'], on)).id;
}
async function syncPostOnce(owner, d, key, on = db) {
  return (await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
    [owner, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(POSTONCE_CONSENT)), key], on)).ok;
}
const poRow = async (draft, on = db) => (await rows('select * from postonce_tiktok_publish_queue where draft_id=$1 order by created_at desc', [draft], on))[0];
const claimDue = (now = LATER, on = db) => rows('select * from claim_due_postonce_tiktok_jobs(10, $1::timestamptz)', [now], on);
// 0097: the worker binds its ONE media reference before the gate.
const begin = async (job, token = job.claim_token, on = db) => {
  await bindForGate((s, a) => rows(s, a, on), { id: job.id, owner: job.owner_user_id, token });
  return one('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, job.owner_user_id, token], on);
};
const uncertain = async (job, token = job.claim_token) =>
  (await one("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout') s", [job.id, job.owner_user_id, token])).s;
const accepted = async (job, post = 'po_post_1', raw = 'queued', on = db) =>
  (await one('select record_postonce_tiktok_accepted($1,$2,$3,$4) s', [job.id, job.owner_user_id, post, raw], on)).s;
const outcomeSql = 'select record_postonce_tiktok_target_outcome($1,$2,$3,$4,$5,$6,$7,$8,$9) s';
const outcome = async (job, { post = 'po_post_1', account = ACCOUNT, target, overall = null, id = null, url = null, code = null } = {}, on = db) =>
  (await one(outcomeSql, [job.id, job.owner_user_id, post, account, target, overall, id, url, code], on)).s;
const attachSql = 'select attach_postonce_tiktok_platform_ref($1,$2,$3,$4,$5,$6) s';
const attach = async (job, id, url, { post = 'po_post_1', account = ACCOUNT } = {}) =>
  (await one(attachSql, [job.id, job.owner_user_id, post, account, id, url])).s;
/** Moves first_sent_at back without the immutability trigger (test-only). */
async function ageSend(job, interval, on = db) {
  await on.exec('set local session_replication_role = replica');
  await on.query(`update postonce_tiktok_publish_queue set first_sent_at = now() - $2::interval where id=$1`, [job.id, interval]);
  await on.exec('set local session_replication_role = origin');
}

async function ready(t) {
  await tx(t);
  const owner = await seedUser(OWNER, 'o');
  await connect(OWNER, owner);
  return owner;
}
/** A synced row taken through claim + persist-before-send. */
async function sent(key = KEY('a'), on = db, owner = OWNER) {
  const d = await seedDraft(owner, {}, on);
  assert.equal(await syncPostOnce(owner, d, key, on), true);
  const job = (await claimDue(LATER, on)).find((j) => j.draft_id === d.id);
  assert.ok(job, 'claimed');
  assert.equal((await begin(job, job.claim_token, on)).idempotency_key, key);
  return { d, job };
}
/** Sent and accepted by PostOnce (post id known). */
async function processing(key = KEY('a'), post = 'po_post_1') {
  const s = await sent(key);
  assert.equal(await accepted(s.job, post), 'provider_processing');
  return s;
}

// ---------------------------------------------------------------------------
test('0096 is local, additive to 0095, invents no overall-status meaning, no network or tokens; 0095 file unchanged', async () => {
  const sql = migrationSql(MIGRATION);
  const sha0095 = createHash('sha256').update(readFileSync(new URL('../supabase/migrations/0095_postonce_tiktok_provider.sql', import.meta.url))).digest('hex');
  assert.equal(sha0095, 'd761902766e391daa406ba59bdea076f8d8154803f62b9b3f5cc24d3a55d6fb2', '0095 (installed on staging) is byte-identical');
  assert.doesNotMatch(sql, /insert\s+into\s+public\.postonce_status_semantics/i, 'overall statuses stay unmapped');
  assert.equal((await one('select count(*)::int n from postonce_status_semantics')).n, 0);
  assert.doesNotMatch(sql, /access_token|refresh_token|api_key|secret/i, 'no credential columns');
  assert.doesNotMatch(sql, /cron\.|net\.http|http_post/i, 'no scheduling or network');
  assert.doesNotMatch(sql, /\b(drop|alter)\s+(table|function)\s+(if exists\s+)?public\.(tiktok_publish_queue|tiktok_connections|mara_drafts|businesses|content_calendar_items)\b/i,
    'direct TikTok and customer tables untouched');
  const redefined = [...sql.matchAll(/create or replace function public\.([a-z_0-9]+)\(/g)].map((m) => m[1]);
  const existing0095 = ['postonce_tiktok_queue_guard', 'claim_due_postonce_tiktok_jobs', 'begin_postonce_tiktok_send', 'record_postonce_tiktok_send_uncertain'];
  const pre = migrationSql('0095_postonce_tiktok_provider.sql');
  for (const name of redefined) {
    if (pre.includes(`create or replace function public.${name}(`)) assert.ok(existing0095.includes(name), `${name} may not be redefined`);
  }
  assert.match(sql, /^begin;/m);
  assert.match(sql, /^commit;\s*$/m);
});

test('privileges: webhook table service-only with RLS; new functions service_role only; overall-status outcome withdrawn', async () => {
  assert.equal((await one("select relrowsecurity r from pg_class where oid='public.postonce_webhook_events'::regclass")).r, true);
  for (const role of ['anon', 'authenticated']) {
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      assert.equal((await one('select has_table_privilege($1,$2,$3) ok', [role, 'public.postonce_webhook_events', p])).ok, false, `${role} ${p}`);
    }
    for (const col of ['postonce_target_account_id', 'postonce_target_status', 'publish_evidence', 'platform_post_url', 'platform_ref_recorded_at']) {
      assert.equal((await one("select has_column_privilege($1,'public.postonce_tiktok_publish_queue',$2,'SELECT') ok", [role, col])).ok, false, `${role} ${col}`);
    }
  }
  const service = ['record_postonce_tiktok_target_outcome(uuid,uuid,text,text,text,text,text,text,text)',
    'attach_postonce_tiktok_platform_ref(uuid,uuid,text,text,text,text)', 'claim_postonce_webhook_event(text,text,timestamp with time zone,interval)',
    'finish_postonce_webhook_event(text,uuid,text,uuid,text,text)', 'prune_postonce_webhook_events(interval,integer)'];
  const helpers = ['postonce_target_status_meaning(text)', 'postonce_target_failure_code(text)', 'postonce_retry_window()',
    'postonce_valid_platform_post_id(text)', 'postonce_valid_platform_post_url(text)'];
  for (const fn of [...service, ...helpers]) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one("select has_function_privilege($1,$2,'EXECUTE') ok", [role, 'public.' + fn])).ok, false, `${role} ${fn}`);
    }
  }
  for (const fn of service) assert.equal((await one("select has_function_privilege('service_role',$1,'EXECUTE') ok", ['public.' + fn])).ok, true, fn);
  for (const p of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
    assert.equal((await one("select has_table_privilege('service_role','public.postonce_webhook_events',$1) ok", [p])).ok, false,
      `service_role ${p}: leases are changed only through the functions`);
  }
  assert.equal((await one("select has_function_privilege('service_role','public.record_postonce_tiktok_outcome(uuid,uuid,text,text,text,text)','EXECUTE') ok")).ok, false,
    'the 0095 overall-status outcome path is withdrawn');
});

test('vocabulary: Nigel\'s target statuses map exactly; anything else is unknown (case-sensitive)', async () => {
  const expected = { pending: 'pending', scheduled: 'pending', processing: 'pending', submitted: 'pending',
    published: 'published', failed: 'failed', skipped: 'failed', cancelled: 'failed',
    queued: 'unknown', partial: 'unknown', Published: 'unknown', '': 'unknown' };
  for (const [raw, meaning] of Object.entries(expected)) {
    assert.equal((await one('select postonce_target_status_meaning($1) m', [raw])).m, meaning, raw);
  }
  assert.equal((await one('select postonce_target_status_meaning(null) m')).m, 'unknown');
  assert.equal((await one('select extract(epoch from postonce_retry_window())::int s')).s, 20 * 3600);
});

test('PRIVATE POST: target "published" with no TikTok id or URL is proven publication', async (t) => {
  await ready(t);
  const { d, job } = await processing();
  assert.equal(await outcome(job, { target: 'published', overall: 'published' }), 'published');
  const row = await poRow(d.id);
  assert.equal(row.status, 'published');
  assert.equal(row.publish_evidence, 'target_published');
  assert.equal(row.postonce_target_status, 'published');
  assert.equal(row.postonce_target_account_id, ACCOUNT);
  assert.equal(row.postonce_raw_status, 'published', 'overall status kept for diagnostics');
  assert.equal(row.platform_post_ref, null);
  assert.equal(row.platform_post_url, null);
  assert.equal(row.platform_ref_recorded_at, null);
  assert.ok(row.published_at);
  assert.equal(row.privacy_level, 'SELF_ONLY');
  // Proven facts are frozen.
  await rejects("update postonce_tiktok_publish_queue set status='failed' where id=$1", [job.id], /already_published/);
  await rejects("update postonce_tiktok_publish_queue set publish_evidence=null where id=$1", [job.id], /already_published|evidence/);
  await rejects("update postonce_tiktok_publish_queue set postonce_target_status='failed' where id=$1", [job.id], /already_published/);
  await rejects("update postonce_tiktok_publish_queue set published_at=now() - interval '1 day' where id=$1", [job.id], /already_published/);
  await rejects('delete from postonce_tiktok_publish_queue where id=$1', [job.id], /already_published/);
  assert.equal(await outcome(job, { target: 'failed' }), 'published', 'a later contradictory read changes nothing');
  assert.equal((await poRow(d.id)).postonce_target_status, 'published');
});

test('WRONG TARGET or OVERALL STATUS never proves our target published', async (t) => {
  await ready(t);
  const { d, job } = await processing();
  await rejects(outcomeSql, [job.id, OWNER, 'po_post_1', ACCOUNT_2, 'published', 'published', null, null, null], /target_account_mismatch/);
  await rejects(outcomeSql, [job.id, OWNER, 'po_post_1', null, 'published', 'published', null, null, null], /target_account_mismatch/);
  await rejects(outcomeSql, [job.id, OWNER, 'po_other', ACCOUNT, 'published', null, null, null, null], /post_id_mismatch/);
  await rejects(outcomeSql, [job.id, OTHER, 'po_post_1', ACCOUNT, 'published', null, null, null, null], /row_not_found/);
  assert.equal((await poRow(d.id)).status, 'provider_processing', 'nothing changed');
  // Overall 'published' / 'partial' with our target still in flight: not published.
  assert.equal(await outcome(job, { target: 'submitted', overall: 'published' }), 'provider_processing');
  assert.equal(await outcome(job, { target: 'processing', overall: 'partial' }), 'provider_processing');
  let row = await poRow(d.id);
  assert.deepEqual([row.status, row.postonce_target_status, row.postonce_raw_status], ['provider_processing', 'processing', 'partial']);
  // Direct writes cannot fake the proof either.
  await rejects(`update postonce_tiktok_publish_queue set status='published', published_at=now(), publish_evidence='target_published',
    postonce_target_status='published', postonce_target_account_id=$2 where id=$1`, [job.id, ACCOUNT_2], /publication_unproven|published_is_target_proven/);
  await rejects(`update postonce_tiktok_publish_queue set status='published', published_at=now(), postonce_target_status='published',
    postonce_target_account_id=$2 where id=$1`, [job.id, ACCOUNT], /publication_unproven|published_is_target_proven/);
  await rejects(`update postonce_tiktok_publish_queue set status='published', published_at=now(), publish_evidence='target_published',
    postonce_target_status='submitted', postonce_target_account_id=$2 where id=$1`, [job.id, ACCOUNT], /publication_unproven|published_is_target_proven/);
  // A row PostOnce never accepted cannot be published by any path.
  const s2 = await sent(KEY('b'));
  await rejects(outcomeSql, [s2.job.id, OWNER, 'po_post_1', ACCOUNT, 'published', null, null, null, null], /post_id_mismatch/);
  await rejects(`update postonce_tiktok_publish_queue set status='published', published_at=now(), publish_evidence='target_published',
    postonce_target_status='published', postonce_target_account_id=$2 where id=$1`, [s2.job.id, ACCOUNT], /publication_unproven|published_is_target_proven/);
  row = await poRow(d.id);
  assert.equal(row.status, 'provider_processing');
});

test('raw statuses: unknown values stored verbatim and conclude nothing; unstorable values dropped, not coerced', async (t) => {
  await ready(t);
  const { d, job } = await processing();
  assert.equal(await outcome(job, { target: 'awaiting_moderation.v2', overall: 'queued' }), 'provider_processing');
  let row = await poRow(d.id);
  assert.deepEqual([row.postonce_target_status, row.postonce_raw_status], ['awaiting_moderation.v2', 'queued']);
  assert.equal(await outcome(job, { target: 'Totally New!!', overall: 'x y' }), 'provider_processing');
  row = await poRow(d.id);
  assert.deepEqual([row.postonce_target_status, row.postonce_raw_status], ['awaiting_moderation.v2', 'queued'], 'last storable values kept');
  assert.equal(await outcome(job, { target: 'Published' }), 'provider_processing', 'case-sensitive');
  assert.equal((await poRow(d.id)).status, 'provider_processing');
});

test('failure statuses: failed / skipped / cancelled are terminal failures with distinct codes', async (t) => {
  await ready(t);
  const cases = [['failed', null, 'provider_failed'], ['skipped', null, 'provider_skipped'], ['cancelled', null, 'provider_cancelled'],
    ['failed', 'tiktok_rejected', 'tiktok_rejected'], ['failed', 'Not Safe!', 'provider_failed']];
  let i = 0;
  for (const [target, code, expected] of cases) {
    const c = 'cdefg'[i];
    const { d, job } = await processing(KEY(c), 'po_fail_' + i++);
    assert.equal(await outcome(job, { post: job.postonce_post_id ?? `po_fail_${i - 1}`, target, code }), 'failed');
    const row = await poRow(d.id);
    assert.deepEqual([row.status, row.failure_code, row.postonce_target_status, row.publish_evidence], ['failed', expected, target, null]);
  }
});

test('LATE PUBLIC REFERENCE: attached once, validated, never replaced', async (t) => {
  await ready(t);
  const { d, job } = await processing();
  await rejects(attachSql, [job.id, OWNER, 'po_post_1', ACCOUNT, TIKTOK_ID, null], /not_published/);
  assert.equal(await outcome(job, { target: 'published' }), 'published');
  // Validation.
  await rejects(attachSql, [job.id, OWNER, 'po_post_1', ACCOUNT, null, null], /platform_ref_invalid/);
  await rejects(attachSql, [job.id, OWNER, 'po_post_1', ACCOUNT, 'has space', null], /platform_ref_invalid/);
  for (const bad of ['http://www.tiktok.com/@a/video/1', 'https://evil.example/tiktok.com/x', 'https://tiktok.com.evil.example/x', 'javascript:alert(1)']) {
    await rejects(attachSql, [job.id, OWNER, 'po_post_1', ACCOUNT, null, bad], /platform_ref_invalid/);
  }
  await rejects(attachSql, [job.id, OWNER, 'po_post_1', ACCOUNT_2, TIKTOK_ID, null], /target_account_mismatch/);
  await rejects(attachSql, [job.id, OWNER, 'po_other', ACCOUNT, TIKTOK_ID, null], /post_id_mismatch/);
  // Id first, then URL later, then replays.
  assert.equal(await attach(job, TIKTOK_ID, null), 'attached');
  const first = await poRow(d.id);
  assert.ok(first.platform_ref_recorded_at);
  assert.equal(await attach(job, TIKTOK_ID, null), 'unchanged');
  assert.equal(await attach(job, null, TIKTOK_URL), 'attached');
  assert.equal(await attach(job, TIKTOK_ID, TIKTOK_URL), 'unchanged');
  const row = await poRow(d.id);
  assert.deepEqual([row.platform_post_ref, row.platform_post_url], [TIKTOK_ID, TIKTOK_URL]);
  assert.equal(row.platform_ref_recorded_at.getTime(), first.platform_ref_recorded_at.getTime(), 'first attachment time kept');
  assert.equal(row.published_at.getTime(), first.published_at.getTime(), 'publication time unchanged');
  // Never replaced: by the function, by a later status read, or by a direct write.
  await rejects(attachSql, [job.id, OWNER, 'po_post_1', ACCOUNT, '7300000000000000002', null], /platform_ref_conflict/);
  await rejects(attachSql, [job.id, OWNER, 'po_post_1', ACCOUNT, null, 'https://www.tiktok.com/@synthetic/video/7300000000000000002'], /platform_ref_conflict/);
  await rejects(outcomeSql, [job.id, OWNER, 'po_post_1', ACCOUNT, 'published', null, '7300000000000000002', null, null], /platform_ref_conflict/);
  await rejects("update postonce_tiktok_publish_queue set platform_post_ref='7300000000000000002' where id=$1", [job.id], /already_published/);
  await rejects('update postonce_tiktok_publish_queue set platform_post_url=null where id=$1', [job.id], /already_published/);
  assert.equal(await outcome(job, { target: 'published', id: TIKTOK_ID, url: TIKTOK_URL }), 'published', 'same reference again is fine');
});

test('LATE REFERENCE via a later status read; reference arriving WITH the publication is kept', async (t) => {
  await ready(t);
  const a = await processing(KEY('h'), 'po_h');
  assert.equal(await outcome(a.job, { post: 'po_h', target: 'published' }), 'published');
  assert.equal(await outcome(a.job, { post: 'po_h', target: 'published', id: TIKTOK_ID }), 'published');
  assert.equal((await poRow(a.d.id)).platform_post_ref, TIKTOK_ID);
  const b = await processing(KEY('i'), 'po_i');
  assert.equal(await outcome(b.job, { post: 'po_i', target: 'published', id: '7300000000000000003', url: 'https://www.tiktok.com/@s/video/7300000000000000003' }), 'published');
  const rb = await poRow(b.d.id);
  assert.deepEqual([rb.platform_post_ref, Boolean(rb.platform_ref_recorded_at)], ['7300000000000000003', true]);
  // Invalid references with a publication: publication still proven, junk not stored.
  const c = await processing(KEY('j'), 'po_j');
  assert.equal(await outcome(c.job, { post: 'po_j', target: 'published', id: 'bad id', url: 'http://insecure.tiktok.com/x' }), 'published');
  const rc = await poRow(c.d.id);
  assert.deepEqual([rc.platform_post_ref, rc.platform_post_url, rc.platform_ref_recorded_at], [null, null, null]);
  // References can never sit on an unpublished row.
  const e = await processing(KEY('k'), 'po_k');
  await rejects(`update postonce_tiktok_publish_queue set platform_post_ref=$2, platform_ref_recorded_at=now() where id=$1`, [e.job.id, TIKTOK_ID], /platform_ref_requires_published/);
});

test('RETRY WINDOW: inside 20h the same key is replayed; past 20h unresolved, never retried, never failed', async (t) => {
  await ready(t);
  const inside = await sent(KEY('l'));
  assert.equal(await uncertain(inside.job), 'send_uncertain');
  await ageSend(inside.job, '19 hours 59 minutes');
  const [retry] = await claimDue();
  assert.equal(retry?.id, inside.job.id, 'still retryable just inside the window');
  assert.equal((await begin(retry)).idempotency_key, KEY('l'), 'same key');

  const outside = await sent(KEY('m'));
  assert.equal(await uncertain(outside.job), 'send_uncertain');
  await ageSend(outside.job, '20 hours 1 minute');
  assert.equal((await claimDue()).find((j) => j.id === outside.job.id), undefined, 'never claimed');
  let row = await poRow(outside.d.id);
  assert.deepEqual([row.status, row.failure_code, row.claim_token], ['unresolved', 'retry_window_expired', null]);
  assert.equal((await claimDue()).find((j) => j.id === outside.job.id), undefined, 'still never claimed');
  assert.equal((await one('select cancel_postonce_tiktok_publish_queue_item($1,$2) ok', [OWNER, outside.d.id])).ok, false, 'not cancellable');
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, outside.d.id])).ok, false, 'not handed to direct');
  await rejects("update postonce_tiktok_publish_queue set status='send_uncertain' where id=$1", [outside.job.id], /unresolved_transition/);
  // Late provider evidence still lands; an operator check still closes it.
  assert.equal(await accepted(outside.job, 'po_late'), 'provider_processing');
});

test('RETRY WINDOW: a worker already holding a lease is stopped at the send gate; its uncertain report becomes unresolved', async (t) => {
  await ready(t);
  const { d, job } = await sent(KEY('n'));
  assert.equal(await uncertain(job), 'send_uncertain');
  const [retry] = await claimDue();
  assert.equal(retry.id, job.id);
  await ageSend(job, '20 hours');
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [retry.id, OWNER, retry.claim_token], /retry_window_expired/);
  assert.equal(await uncertain(retry), 'unresolved');
  const row = await poRow(d.id);
  assert.deepEqual([row.status, row.failure_code, row.send_count], ['unresolved', 'retry_window_expired', 1], 'no second send counted');
});

test('RETRY WINDOW: stale in-flight claims past the window become unresolved; the window ignores caller clocks', async (t) => {
  await ready(t);
  const stale = await sent(KEY('p'));
  await ageSend(stale.job, '21 hours');
  // Its lease (claimed at LATER) has lapsed by the next run.
  assert.equal((await claimDue('2100-01-02T00:00:00Z')).find((j) => j.id === stale.job.id), undefined);
  assert.deepEqual([(await poRow(stale.d.id)).status, (await poRow(stale.d.id)).failure_code], ['unresolved', 'retry_window_expired']);
  // A fresh uncertain send is not expired by a far-future p_now ...
  const fresh = await sent(KEY('q'));
  assert.equal(await uncertain(fresh.job), 'send_uncertain');
  const [r] = await rows("select * from claim_due_postonce_tiktok_jobs(10, '2999-01-01'::timestamptz)");
  assert.equal(r?.id, fresh.job.id, 'caller time cannot shorten the window');
  // ... and an expired one is not revived by an old p_now.
  const old = await sent(KEY('r'));
  assert.equal(await uncertain(old.job), 'send_uncertain');
  await ageSend(old.job, '22 hours');
  await rows("select * from claim_due_postonce_tiktok_jobs(10, '2000-01-01'::timestamptz)");
  assert.equal((await poRow(old.d.id)).status, 'unresolved', 'caller time cannot stretch the window');
  // Never-sent rows are unaffected by the window.
  const d = await seedDraft(OWNER);
  assert.equal(await syncPostOnce(OWNER, d, KEY('s')), true);
  assert.ok((await claimDue()).find((j) => j.draft_id === d.id), 'unsent rows claim normally');
});

test('approval and consent checks still precede the window; revoked approval stays unresolved, not window-expired', async (t) => {
  await ready(t);
  const { d, job } = await sent(KEY('t'));
  await rows("update mara_drafts set content='edited after send' where id=$1", [d.id]);
  const row = await poRow(d.id);
  assert.equal(row.status, 'sending', 'claimed row stays with its worker');
  assert.equal(await uncertain(job), 'unresolved');
  assert.equal((await poRow(d.id)).failure_code, 'approval_changed_after_send');
});

const claimEv = async (id, type = 'post.published', lease = '2 minutes', on = db) =>
  one("select result, lease_token from claim_postonce_webhook_event($1,$2,now(),$3::interval)", [id, type, lease], on);
const finishSql = 'select finish_postonce_webhook_event($1,$2,$3,$4,$5,$6) ok';
const finishEv = async (id, token, outcome = 'reconciled', owner = null, post = null, account = null, on = db) =>
  (await one(finishSql, [id, token, outcome, owner, post, account], on)).ok;
const expireLease = (id) => rows("update postonce_webhook_events set claimed_at = now() - interval '3 minutes' where event_id=$1", [id]);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('WEBHOOK DEDUP: one lease per event id; processed events are duplicates; failed processing can be retried', async (t) => {
  await ready(t);
  const first = await claimEv('evt_1');
  assert.equal(first.result, 'new');
  assert.match(first.lease_token, UUID_V4, 'unpredictable (random v4) lease token');
  assert.deepEqual(await claimEv('evt_1'), { result: 'in_progress', lease_token: null }, 'second delivery while the first is processing');
  await rejects("select * from claim_postonce_webhook_event('evt_1','post.failed',now())", [], /event_type_mismatch/);
  // The first processor crashed: after the lease a redelivery re-claims it with a NEW token.
  await expireLease('evt_1');
  const second = await claimEv('evt_1');
  assert.equal(second.result, 'retry');
  assert.match(second.lease_token, UUID_V4);
  assert.notEqual(second.lease_token, first.lease_token);
  assert.equal((await one("select attempts from postonce_webhook_events where event_id='evt_1'")).attempts, 2);
  assert.equal(await finishEv('evt_1', second.lease_token), true);
  await rejects(finishSql, ['evt_1', second.lease_token, 'reconciled', null, null, null], /already_processed/, db);
  const row = await one("select claim_token, outcome from postonce_webhook_events where event_id='evt_1'");
  assert.deepEqual([row.claim_token, row.outcome], [null, 'reconciled'], 'token cleared when finished');
  assert.deepEqual(await claimEv('evt_1'), { result: 'duplicate', lease_token: null });
  await rows("update postonce_webhook_events set claimed_at = now() - interval '1 day' where event_id='evt_1'");
  assert.equal((await claimEv('evt_1')).result, 'duplicate', 'a processed event is never re-run');
  // Validation and the signed-time tolerance (defense in depth).
  await rejects("select * from claim_postonce_webhook_event('bad id','post.published',now())", [], /event_invalid/);
  await rejects("select * from claim_postonce_webhook_event('evt_2','Post Published',now())", [], /event_invalid/);
  await rejects("select * from claim_postonce_webhook_event('evt_2','post.published',now() - interval '6 minutes')", [], /signature_stale/);
  await rejects("select * from claim_postonce_webhook_event('evt_2','post.published',now() + interval '6 minutes')", [], /signature_stale/);
  await rejects("select * from claim_postonce_webhook_event('evt_2','post.published',now(),interval '1 second')", [], /lease_invalid/);
  assert.equal((await one("select count(*)::int n from postonce_webhook_events where event_id='evt_2'")).n, 0);
  await rejects(finishSql, ['evt_missing', first.lease_token, 'reconciled', null, null, null], /event_not_found/);
  // No payload is stored.
  const cols = (await rows("select column_name c from information_schema.columns where table_name='postonce_webhook_events'")).map((r) => r.c);
  assert.ok(!cols.some((c) => /payload|body|data|signature|secret/.test(c)), cols.join(','));
});

test('WEBHOOK LEASE: a stale worker cannot finish after its lease is taken over; outcomes never conflict', async (t) => {
  await ready(t);
  const a = await claimEv('evt_lease');
  await rejects(finishSql, ['evt_lease', null, 'reconciled', null, null, null], /claim_stale/);
  await rejects(finishSql, ['evt_lease', '00000000-0000-4000-8000-000000000000', 'reconciled', null, null, null], /claim_stale/, db);
  await expireLease('evt_lease');
  const b = await claimEv('evt_lease');
  assert.equal(b.result, 'retry');
  // Worker A (slow, lease lost) tries to finish with a different outcome: refused.
  await rejects(finishSql, ['evt_lease', a.lease_token, 'ignored', null, null, null], /claim_stale/);
  assert.equal((await one("select processed_at from postonce_webhook_events where event_id='evt_lease'")).processed_at, null);
  // Worker B finishes; A is still refused afterwards; the single outcome is B's.
  assert.equal(await finishEv('evt_lease', b.lease_token, 'reconciled'), true);
  await rejects(finishSql, ['evt_lease', a.lease_token, 'ignored', null, null, null], /already_processed/);
  assert.equal((await one("select outcome from postonce_webhook_events where event_id='evt_lease'")).outcome, 'reconciled');
  // A lease holder whose time ran out but nobody took over may still finish (its token is current).
  const c = await claimEv('evt_slow');
  await expireLease('evt_slow');
  assert.equal(await finishEv('evt_slow', c.lease_token), true);
});

test('WEBHOOK TENANCY: owner A post + owner B account is refused; owners bind only to identifiers that are all theirs', async (t) => {
  await ready(t);
  const { job } = await processing(KEY('u'), 'po_owned_a');
  const other = await seedUser(OTHER, 'x');
  await connect(OTHER, other, ACCOUNT_2);
  const ev = await claimEv('evt_t1');
  const fin = (owner, post, account, outcome = 'reconciled') => [ 'evt_t1', ev.lease_token, outcome, owner, post, account ];
  // Mixed tenants: A's post with B's account, under either owner or none.
  for (const owner of [OWNER, OTHER, null]) {
    await rejects(finishSql, fin(owner, 'po_owned_a', ACCOUNT_2), /owner_mismatch/);
  }
  // A single identifier belonging to someone else.
  await rejects(finishSql, fin(OTHER, 'po_owned_a', null), /owner_mismatch/);
  await rejects(finishSql, fin(OWNER, null, ACCOUNT_2), /owner_mismatch/);
  // An owner with no identifier at all is never bound.
  await rejects(finishSql, fin(OWNER, null, null), /owner_mismatch/);
  await rejects(finishSql, fin(null, 'bad id', null), /reference_invalid/);
  await rejects(finishSql, fin(null, null, null, 'Not Valid'), /outcome_invalid/);
  assert.equal((await one("select processed_at from postonce_webhook_events where event_id='evt_t1'")).processed_at, null, 'refusals change nothing');
  // Post and account of the SAME row, under their real owner.
  assert.equal(await finishEv(...fin(OWNER, 'po_owned_a', ACCOUNT)), true);
  const e = await one("select owner_user_id, postonce_post_id, postonce_account_id from postonce_webhook_events where event_id='evt_t1'");
  assert.deepEqual([e.owner_user_id, e.postonce_post_id, e.postonce_account_id], [OWNER, 'po_owned_a', ACCOUNT]);
  // Account-only events (e.g. reconnect required) bind to the account's owner.
  const ev2 = await claimEv('evt_t2', 'account.reconnect_required');
  assert.equal(await finishEv('evt_t2', ev2.lease_token, 'connection_marked', OTHER, null, ACCOUNT_2), true);
  assert.ok(job);
});

test('WEBHOOK TENANCY: an account-only event binds only to the account\'s current owner; former or ambiguous owners refused', async (t) => {
  await ready(t);
  // Owner A disconnects TikTok account X; owner B connects the same account X.
  assert.equal((await one("select set_postonce_tiktok_connection_status($1,'disconnected') ok", [OWNER])).ok, true);
  const b = await seedUser(OTHER, 'x');
  await connect(OTHER, b, ACCOUNT);
  const ev = await claimEv('evt_acct', 'account.reconnect_required');
  await rejects(finishSql, ['evt_acct', ev.lease_token, 'connection_marked', OWNER, null, ACCOUNT], /owner_mismatch/, db);
  assert.equal((await one("select processed_at from postonce_webhook_events where event_id='evt_acct'")).processed_at, null);
  assert.equal(await finishEv('evt_acct', ev.lease_token, 'connection_marked', OTHER, null, ACCOUNT), true);
  assert.equal((await one("select owner_user_id from postonce_webhook_events where event_id='evt_acct'")).owner_user_id, OTHER);
  // No live owner at all: refused.
  assert.equal((await one("select set_postonce_tiktok_connection_status($1,'disconnected') ok", [OTHER])).ok, true);
  const ev2 = await claimEv('evt_acct_none', 'account.reconnect_required');
  for (const owner of [OWNER, OTHER]) {
    await rejects(finishSql, ['evt_acct_none', ev2.lease_token, 'connection_marked', owner, null, ACCOUNT], /owner_mismatch/);
  }
  // Ambiguous: two live connections for one account (only possible if the 0095
  // unique index were missing; simulated inside this rolled-back transaction).
  await rows('drop index postonce_tiktok_connections_account_live_idx');
  await rows("update postonce_tiktok_connections set status='connected', disconnected_at=null");
  assert.equal((await one("select count(*)::int n from postonce_tiktok_connections where postonce_account_id=$1 and status<>'disconnected'", [ACCOUNT])).n, 2);
  const ev3 = await claimEv('evt_acct_amb', 'account.reconnect_required');
  for (const owner of [OWNER, OTHER]) {
    await rejects(finishSql, ['evt_acct_amb', ev3.lease_token, 'connection_marked', owner, null, ACCOUNT], /owner_mismatch/);
  }
  assert.equal((await one("select processed_at from postonce_webhook_events where event_id='evt_acct_amb'")).processed_at, null);
});

test('WEBHOOK TENANCY: post events still bind after a disconnect via the same row; mixed tenants still refused', async (t) => {
  await ready(t);
  await processing(KEY('v'), 'po_a_disc');
  const b = await seedUser(OTHER, 'x');
  await connect(OTHER, b, ACCOUNT_2);
  assert.equal((await one("select set_postonce_tiktok_connection_status($1,'disconnected') ok", [OWNER])).ok, true);
  const ev = await claimEv('evt_post_disc');
  for (const [owner, account] of [[OWNER, ACCOUNT_2], [OTHER, ACCOUNT_2], [null, ACCOUNT_2]]) {
    await rejects(finishSql, ['evt_post_disc', ev.lease_token, 'reconciled', owner, 'po_a_disc', account], /owner_mismatch/);
  }
  assert.equal(await finishEv('evt_post_disc', ev.lease_token, 'reconciled', OWNER, 'po_a_disc', ACCOUNT), true, 'same row, real owner');
});

test('WEBHOOK retention: never prunes inside 2 days (covers ~21h of retries); prunes old ids only', async (t) => {
  await ready(t);
  await rejects("select prune_postonce_webhook_events(interval '1 day')", [], /retention_too_short/);
  await rejects('select prune_postonce_webhook_events(null)', [], /retention_too_short/);
  for (const [id, age] of [['evt_old', '40 days'], ['evt_mid', '3 days'], ['evt_new', '1 hour']]) {
    await rows("insert into postonce_webhook_events(event_id,event_type,signed_at,received_at,claimed_at) values($1,'post.failed',now()-$2::interval,now()-$2::interval,now()-$2::interval)", [id, age]);
  }
  assert.equal((await one('select prune_postonce_webhook_events() n')).n, 1);
  assert.equal((await one("select prune_postonce_webhook_events(interval '2 days') n")).n, 1);
  assert.deepEqual((await rows('select event_id from postonce_webhook_events order by 1')).map((r) => r.event_id), ['evt_new']);
});

// ---------------------------------------------------------------------------
// Rollback compatibility with 0095
const fullCatalog = async (on) => ({
  functions: (await on.query(`select p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text,'') s
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' order by 1`)).rows.map((r) => r.s),
  triggers: (await on.query(`select tgrelid::regclass::text || ':' || tgname s from pg_trigger where not tgisinternal order by 1`)).rows.map((r) => r.s),
  tables: (await on.query("select table_name s from information_schema.tables where table_schema='public' order by 1")).rows.map((r) => r.s),
  queueColumns: (await on.query(`select column_name || ':' || data_type || ':' || is_nullable s from information_schema.columns
    where table_schema='public' and table_name='postonce_tiktok_publish_queue' order by 1`)).rows.map((r) => r.s),
  queueConstraints: (await on.query(`select conname || ' ' || pg_get_constraintdef(oid) s from pg_constraint
    where conrelid=to_regclass('public.postonce_tiktok_publish_queue') order by 1`)).rows.map((r) => r.s),
  queueGrants: (await on.query(`select grantee || ':' || privilege_type || ':' || column_name s from information_schema.column_privileges
    where table_schema='public' and table_name='postonce_tiktok_publish_queue' and grantee in ('anon','authenticated','service_role') order by 1`)).rows.map((r) => r.s),
});

/** Moves first_sent_at back outside a transaction (test-only, triggers off). */
async function ageOn(x, id, interval) {
  await x.exec('set session_replication_role = replica');
  await x.query('update postonce_tiktok_publish_queue set first_sent_at = now() - $2::interval where id=$1', [id, interval]);
  await x.exec('set session_replication_role = origin');
}

test('ROLLBACK 0096: exact 0095 catalog; every possibly-delivered send is disabled first, so 0095 can never re-send it', async () => {
  const pre = await createSupabaseLite({ stopBefore: '0096' });
  const expected = await fullCatalog(pre.db);
  await pre.db.close();
  const { db: x } = await createSupabaseLite({ stopBefore: '0097' });
  try {
    await seedUser(OWNER, 'o', x);
    await connect(OWNER, { business: (await one('select id from businesses where owner_user_id=$1', [OWNER], x)).id, ext: EXT('o') }, ACCOUNT, x);
    const accepted = await sent(KEY('b'), x);
    await x.query("select record_postonce_tiktok_accepted($1,$2,'po_rb','queued')", [accepted.job.id, OWNER]);
    const old = await sent(KEY('a'), x);                       // uncertain, 25 h old (past PostOnce's 24 h key retention)
    await x.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [old.job.id, OWNER, old.job.claim_token]);
    const fresh = await sent(KEY('c'), x);                     // uncertain, just sent
    await x.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [fresh.job.id, OWNER, fresh.job.claim_token]);
    const live = await sent(KEY('d'), x);                      // sending, live lease, already through the gate
    const failedSend = await sent(KEY('e'), x);                // definitively rejected after a send
    await x.query("select fail_postonce_tiktok_send($1,$2,$3,'validation')", [failedSend.job.id, OWNER, failedSend.job.claim_token]);
    const unsentDraft = await seedDraft(OWNER, {}, x);         // claimed, never sent: still safe to send under 0095
    assert.equal(await syncPostOnce(OWNER, unsentDraft, KEY('f'), x), true);
    const [unsent] = (await claimDue(LATER, x)).filter((j) => j.draft_id === unsentDraft.id);
    await x.query("select return_postonce_tiktok_claim($1,$2,$3,'scheduled')", [unsent.id, OWNER, unsent.claim_token]);
    const claimsBefore = (await rows("select draft_id, provider from draft_tiktok_provider_claims order by 1", [], x));
    const ev = await one("select lease_token from claim_postonce_webhook_event('evt_rb','post.failed',now())", [], x);
    assert.ok(ev.lease_token);

    // Setup claim runs re-claimed the retryable rows; report them uncertain again with their current tokens.
    for (const s of [old, fresh]) {
      const r = await poRow(s.d.id, x);
      if (r.status === 'sending') await x.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [r.id, OWNER, r.claim_token]);
    }
    // Aged last, with no 0096 worker run since: still 'send_uncertain' at 25 h when the rollback runs.
    await ageOn(x, old.job.id, '25 hours');
    assert.equal((await poRow(old.d.id, x)).status, 'send_uncertain');
    assert.equal((await poRow(live.d.id, x)).status, 'sending');
    await x.exec(ROLLBACK_0096);
    assert.deepEqual(await fullCatalog(x), expected, 'exact 0095 catalog');
    for (const s of [old, fresh, live]) {
      const r = await poRow(s.d.id, x);
      assert.deepEqual([r.status, r.failure_code, r.claim_token], ['unresolved', 'rollback_retry_disabled', null], 'possibly delivered: disabled');
      assert.ok(r.first_sent_at, 'send marker kept');
    }
    const acc = await poRow(accepted.d.id, x);
    assert.deepEqual([acc.status, acc.postonce_post_id], ['provider_processing', 'po_rb'], 'accepted post id kept');
    assert.deepEqual([(await poRow(failedSend.d.id, x)).status, (await poRow(failedSend.d.id, x)).failure_code], ['failed', 'validation']);
    assert.deepEqual(await rows("select draft_id, provider from draft_tiktok_provider_claims order by 1", [], x), claimsBefore, 'provider claims kept');
    // 0095's worker, at any clock, claims only the never-sent row.
    for (const now of [LATER, '2100-01-03T00:00:00Z', '2200-01-01T00:00:00Z']) {
      const got = await claimDue(now, x);
      assert.ok(got.every((j) => j.first_sent_at === null), `no possibly-delivered row claimed at ${now}`);
      for (const j of got) await x.query("select return_postonce_tiktok_claim($1,$2,$3,'scheduled')", [j.id, OWNER, j.claim_token]);
    }
    assert.equal((await claimDue(LATER, x)).find((j) => j.draft_id === unsentDraft.id)?.idempotency_key, KEY('f'), 'unsent row still sends under 0095');
    // No sent draft can be handed to direct TikTok.
    for (const s of [old, fresh, live, accepted, failedSend]) {
      assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, s.d.id], x)).ok, false);
    }
    // Late provider evidence still lands on a disabled row.
    assert.equal((await one("select record_postonce_tiktok_accepted($1,$2,'po_late','queued') s", [old.job.id, OWNER], x)).s, 'provider_processing');
  } finally {
    await x.close();
  }
});

test('ROLLBACK 0096 refuses (changes nothing) when a row holds evidence only 0096 can represent; then 0095 rollback chains', async () => {
  const { db: x } = await createSupabaseLite({ stopBefore: '0097' });
  try {
    await seedUser(OWNER, 'o', x);
    await connect(OWNER, { business: (await one('select id from businesses where owner_user_id=$1', [OWNER], x)).id, ext: EXT('o') }, ACCOUNT, x);
    const p = await sent(KEY('a'), x);
    await x.query("select record_postonce_tiktok_accepted($1,$2,'po_pub','queued')", [p.job.id, OWNER]);
    await x.query("select record_postonce_tiktok_target_outcome($1,$2,'po_pub',$3,'published')", [p.job.id, OWNER, ACCOUNT]);
    await assert.rejects(x.exec(ROLLBACK_0096), /postonce_0096_rollback_blocked_target_evidence/);
    await x.exec('rollback');
    assert.equal((await poRow(p.d.id, x)).status, 'published', 'evidence untouched');
    assert.equal((await rows("select 1 from information_schema.tables where table_name='postonce_webhook_events'", [], x)).length, 1);
  } finally {
    await x.close();
  }
  // Clean chain: 0096 rollback, then both 0095 stages, restores the pre-0095 catalog.
  const pre = await createSupabaseLite({ stopBefore: '0095' });
  const expected = await fullCatalog(pre.db);
  await pre.db.close();
  const { db: y } = await createSupabaseLite({ stopBefore: '0097' });
  try {
    await y.exec(ROLLBACK_0096);
    await y.exec(ROLLBACK_0095);
    const got = await fullCatalog(y);
    delete got.queueColumns; delete got.queueConstraints; delete got.queueGrants;
    delete expected.queueColumns; delete expected.queueConstraints; delete expected.queueGrants;
    assert.deepEqual(got, expected, 'pre-0095 catalog after 0096 + 0095 rollbacks');
  } finally {
    await y.close();
  }
});
