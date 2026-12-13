// Migration 0095 (PostOnce TikTok provider, INACTIVE) on embedded PostgreSQL.
//
// Every test runs inside its own transaction and rolls back. PGlite is a
// single connection, so "simultaneous" requests are proved here as every
// deterministic interleaving of the entry points; true parallel connections
// are exercised separately on a real PostgreSQL server (see the 0095 doc).
// No network: fetch is replaced with a function that throws.
import { bindForGate } from './helpers/postonce-media.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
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
const ROLLBACK = readFileSync(new URL('../supabase/rollbacks/0095_postonce_tiktok_provider.sql', import.meta.url), 'utf8');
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
/** Runs `sql` in a savepoint and asserts it fails with `re`; the transaction survives. */
async function rejects(sql, args, re) {
  const name = `sp_${++sp}`;
  await db.exec(`savepoint ${name}`);
  try {
    await db.query(sql, args);
  } catch (error) {
    await db.exec(`rollback to savepoint ${name}`);
    assert.match(String(error.message), re);
    return;
  }
  await db.exec(`rollback to savepoint ${name}`);
  assert.fail(`expected ${re} from: ${sql.slice(0, 80)}`);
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
async function seedDraft(owner, { approved = true, consent = POSTONCE_CONSENT, origin = 'user' } = {}, on = db) {
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner], on);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,
      title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','Reviewed title','Reviewed caption',$3,'{"concept":"c"}')
    returning id`, [owner, conv.id, AT], on);
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`,
    [owner, d.id, `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`], on);
  if (approved) {
    await rows(`update mara_drafts set status='approved', approval_origin=$3,
      content_meta = content_meta || jsonb_build_object('tiktokPost', $2::jsonb) where id=$1`,
      [d.id, JSON.stringify(consent), origin], on);
  }
  return one('select * from mara_drafts where id=$1', [d.id], on);
}
const draftRow = (id) => one('select * from mara_drafts where id=$1', [id]);
async function connect(owner, seeded, account = ACCOUNT) {
  return (await one('select record_postonce_tiktok_connection($1,$2,$3,$4,$5,$6) id',
    [owner, seeded.business, seeded.ext, account, 'synthetic', 'Synthetic'])).id;
}
async function syncPostOnce(owner, d, { key = KEY('a'), version = d.content_version, consent = POSTONCE_CONSENT, at = AT } = {}) {
  return (await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
    [owner, d.id, version, at, d.content, JSON.stringify(fieldsFor(consent)), key])).ok;
}
const setConsent = (id, consent) => rows(
  "update mara_drafts set content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1",
  [id, JSON.stringify(consent)]);
async function authorizedReschedule(id, at = '2099-03-01T00:00:00Z') {
  await rows("select set_config('voom.authorized_reschedule',$1,true)", [id]);
  await rows('update mara_drafts set proposed_publish_at=$2 where id=$1', [id, at]);
  await rows("select set_config('voom.authorized_reschedule','',true)");
  return draftRow(id);
}
const syncDirectSql = 'select sync_approved_tiktok_draft($1,$2,$3,$4,$5,$6) ok';
const syncDirectArgs = (owner, d, consent = POSTONCE_CONSENT) =>
  [owner, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(consent))];
const claim = async (draft) => (await one('select provider from draft_tiktok_provider_claims where draft_id=$1', [draft]))?.provider ?? null;
const poRows = (draft) => rows('select * from postonce_tiktok_publish_queue where draft_id=$1 order by approved_content_version, created_at', [draft]);
const poRow = async (draft) => (await poRows(draft)).at(-1);
const directRows = (draft) => rows('select * from tiktok_publish_queue where draft_id=$1', [draft]);
const claimDue = (now = LATER, stale = '15 minutes', max = 5) =>
  rows('select * from claim_due_postonce_tiktok_jobs(10, $1::timestamptz, $3, $2::interval)', [now, stale, max]);
const begin = (job, token = job.claim_token) =>
  bindForGate(rows, { id: job.id, owner: OWNER, token }).then(() => one('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, token]));
const beginSql = 'select * from begin_postonce_tiktok_send($1,$2,$3)';
const uncertain = async (job, token = job.claim_token) =>
  (await one("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout') s", [job.id, OWNER, token])).s;
const accepted = async (job, post = 'po_post_1', raw = 'processing') =>
  (await one('select record_postonce_tiktok_accepted($1,$2,$3,$4) s', [job.id, OWNER, post, raw])).s;
const failSend = async (job, token = job.claim_token) =>
  (await one("select fail_postonce_tiktok_send($1,$2,$3,'validation') ok", [job.id, OWNER, token])).ok;
const returnClaim = async (job, status = 'scheduled', token = job.claim_token) =>
  (await one('select return_postonce_tiktok_claim($1,$2,$3,$4) ok', [job.id, OWNER, token, status])).ok;
/** Simulates a reviewed provider-semantics migration, inside the test transaction only. */
const reviewSemantics = (raw, meaning) => rows(
  "insert into postonce_status_semantics(raw_status, meaning, reviewed_note) values($1,$2,'test-only simulated review')", [raw, meaning]);

async function ready(t, opts) {
  await tx(t);
  const owner = await seedUser(OWNER, 'o');
  await connect(OWNER, owner);
  const d = await seedDraft(OWNER, opts);
  return { owner, d };
}
/** Takes a synced row through claim + persist-before-send. */
async function sent(d, key = KEY('a')) {
  assert.equal(await syncPostOnce(OWNER, d, { key }), true);
  const job = (await claimDue()).find((j) => j.draft_id === d.id);
  assert.ok(job);
  assert.deepEqual(await begin(job), { idempotency_key: key, postonce_account_id: ACCOUNT });
  return job;
}

// ---------------------------------------------------------------------------
test('migration is local-only, additive, redefines no existing function and maps no provider status', async () => {
  const sql = migrationSql('0095_postonce_tiktok_provider.sql');
  for (const existing of ['sync_approved_tiktok_draft', 'upsert_tiktok_publish_queue_item', 'claim_due_tiktok_post_jobs',
    'cancel_tiktok_publish_queue_item', 'guard_paused_automation_claim', 'withdraw_unapproved_draft_jobs',
    'tiktok_publish_queue_guard', 'record_tiktok_publish', 'pause_all_automation', 'set_updated_at']) {
    assert.doesNotMatch(sql, new RegExp(`create (or replace )?function public\\.${existing}\\(`), `${existing} is not redefined`);
  }
  assert.doesNotMatch(sql, /\b(drop|alter)\s+(table|function)\s+(if exists\s+)?public\.(tiktok_publish_queue|tiktok_connections|tiktok_oauth_states|mara_drafts|businesses|content_calendar_items)\b/i);
  assert.doesNotMatch(sql, /access_token|refresh_token|api_key/i, 'no token columns');
  assert.doesNotMatch(sql, /cron\.|net\.http|http_post/i, 'no scheduling or network');
  assert.doesNotMatch(sql, /insert\s+into\s+public\.postonce_status_semantics/i, 'no provider status meaning is invented');
  assert.equal((await one('select count(*)::int n from postonce_status_semantics')).n, 0);
  const lock = sql.indexOf('lock table public.tiktok_publish_queue');
  const trig = sql.indexOf('create trigger tiktok_publish_queue_provider_guard');
  const fill = sql.indexOf("select distinct owner_user_id, draft_id, 'direct'");
  assert.ok(lock > 0 && lock < trig && trig < fill, 'lock, then trigger, then backfill');
});

test('RLS, grants: no browser writes, service-only tables, functions service_role only', async () => {
  const tables = ['draft_tiktok_provider_claims', 'postonce_tiktok_connections', 'postonce_connect_states',
    'postonce_tiktok_publish_queue', 'postonce_status_semantics'];
  for (const table of tables) {
    const r = await one("select relrowsecurity from pg_class where oid=('public.'||$1)::regclass", [table]);
    assert.equal(r.relrowsecurity, true, `${table} has RLS`);
    for (const role of ['anon', 'authenticated']) {
      for (const p of ['INSERT', 'UPDATE', 'DELETE']) {
        assert.equal((await one('select has_table_privilege($1, $2, $3) ok', [role, `public.${table}`, p])).ok, false, `${role} ${p} ${table}`);
      }
    }
  }
  for (const table of ['draft_tiktok_provider_claims', 'postonce_connect_states', 'postonce_status_semantics']) {
    assert.equal((await one("select has_table_privilege('authenticated',$1,'SELECT') ok", [`public.${table}`])).ok, false);
  }
  for (const col of ['external_user_id', 'postonce_account_id', 'business_id']) {
    assert.equal((await one("select has_column_privilege('authenticated','public.postonce_tiktok_connections',$1,'SELECT') ok", [col])).ok, false, col);
  }
  for (const col of ['idempotency_key', 'postonce_post_id', 'platform_post_ref', 'connection_id', 'claim_token',
    'postonce_account_id', 'consent_fingerprint', 'postonce_raw_status']) {
    assert.equal((await one("select has_column_privilege('authenticated','public.postonce_tiktok_publish_queue',$1,'SELECT') ok", [col])).ok, false, col);
  }
  const fns = await rows(`select p.oid::regprocedure::text sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and (p.proname like '%postonce%' or p.proname like '%tiktok_draft_provider%'
      or p.proname = 'tiktok_publish_queue_provider_guard')`);
  assert.ok(fns.length >= 25, `found ${fns.length} functions`);
  for (const { sig } of fns) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await one("select has_function_privilege($1,$2,'EXECUTE') ok", [role, sig])).ok, false, `${role} cannot run ${sig}`);
    }
  }
});

test('owner isolation: owners read only their own rows, never cross-account', async (t) => {
  const { d } = await ready(t);
  const other = await seedUser(OTHER, 'x');
  await connect(OTHER, other, 'acct_other');
  const OTHER_CONSENT = consentFor('postonce:acct_other');
  const od = await seedDraft(OTHER, { consent: OTHER_CONSENT });
  assert.equal(await syncPostOnce(OWNER, d), true);
  assert.equal(await syncPostOnce(OTHER, od, { key: KEY('b'), consent: OTHER_CONSENT }), true);
  assert.equal(await syncPostOnce(OTHER, d, { key: KEY('c') }), false, 'wrong owner finds nothing');
  const [job] = (await claimDue()).filter((j) => j.owner_user_id === OTHER);
  await rejects(beginSql, [job.id, OWNER, job.claim_token], /not_claimed/);
  await db.exec('set local role authenticated');
  for (const [uid, mine] of [[OWNER, d.id], [OTHER, od.id]]) {
    await one("select set_config('request.jwt.claim.sub',$1,true)", [uid]);
    assert.deepEqual((await rows('select draft_id from postonce_tiktok_publish_queue')).map((r) => r.draft_id), [mine]);
    assert.deepEqual((await rows('select owner_user_id from postonce_tiktok_connections')).map((r) => r.owner_user_id), [uid]);
  }
  await one("select set_config('request.jwt.claim.sub','',true)");
  assert.equal((await rows('select id from postonce_tiktok_publish_queue')).length, 0);
  await rejects('select idempotency_key from postonce_tiktok_publish_queue', [], /permission denied/);
  await rejects('select * from draft_tiktok_provider_claims', [], /permission denied/);
  await rejects("update postonce_tiktok_publish_queue set status='published'", [], /permission denied/);
  await rejects(beginSql, [d.id, OWNER, d.id], /permission denied/);
  await db.exec('reset role');
});

test('connections: business must belong to owner; identity immutable; one live account', async (t) => {
  await tx(t);
  const owner = await seedUser(OWNER, 'o');
  const other = await seedUser(OTHER, 'x');
  await rejects('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)',
    [OWNER, other.business, owner.ext, ACCOUNT], /postonce_business_owner_mismatch/);
  await rejects('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)',
    [OWNER, owner.business, owner.business, ACCOUNT], /external_user_id_check/);
  const id = await connect(OWNER, owner);
  assert.equal(await connect(OWNER, owner), id, 're-verification reuses the row');
  await rejects('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)',
    [OWNER, owner.business, EXT('q'), ACCOUNT], /postonce_identity_immutable/);
  await rejects('update postonce_tiktok_connections set external_user_id=$1 where id=$2', [EXT('q'), id], /postonce_identity_immutable/);
  await rejects('select record_postonce_tiktok_connection($1,$2,$3,$4,null,null)',
    [OTHER, other.business, other.ext, ACCOUNT], /account_live_idx/);
  assert.equal((await one("select set_postonce_tiktok_connection_status($1,'disconnected') ok", [OWNER])).ok, true);
  assert.ok(await connect(OTHER, other), 'a disconnected account may be connected elsewhere');
});

test('connect states: owner-bound, single-use, expiring, bounded, globally swept', async (t) => {
  await tx(t);
  await seedUser(OWNER, 'o');
  await seedUser(OTHER, 'x');
  const h = (c) => c.repeat(64);
  await one('select create_postonce_connect_state($1,$2,300)', [OWNER, h('a')]);
  assert.equal((await one('select consume_postonce_connect_state($1,$2) ok', [OTHER, h('a')])).ok, false, 'other owner');
  assert.equal((await one('select consume_postonce_connect_state($1,$2) ok', [OWNER, h('a')])).ok, true);
  assert.equal((await one('select consume_postonce_connect_state($1,$2) ok', [OWNER, h('a')])).ok, false, 'single use');
  await one('select create_postonce_connect_state($1,$2,300)', [OWNER, h('b')]);
  await rows("update postonce_connect_states set created_at = now() - interval '1 minute', expires_at = now() - interval '59 seconds' where state_hash=$1", [h('b')]);
  assert.equal((await one('select consume_postonce_connect_state($1,$2) ok', [OWNER, h('b')])).ok, false, 'expired');
  await rejects('select create_postonce_connect_state($1,$2,3600)', [OWNER, h('c')], /ttl_invalid/);
  await rejects('select create_postonce_connect_state($1,$2,300)', [OWNER, 'not-a-hash'], /state_hash_check/);
  await rows(`insert into postonce_connect_states(state_hash, owner_user_id, created_at, expires_at)
    values($1,$2, now() - interval '3 hours', now() - interval '2 hours 55 minutes')`, [h('9'), OTHER]);
  for (const c of ['1', '2', '3', '4', '5']) await one('select create_postonce_connect_state($1,$2,300)', [OWNER, h(c)]);
  await rejects('select create_postonce_connect_state($1,$2,300)', [OWNER, h('6')], /postonce_connect_state_limit/);
  assert.equal((await rows('select 1 from postonce_connect_states where state_hash=$1', [h('9')])).length, 0, 'swept');
});

test('sync: exact approved version, schedule, consent bound to the PostOnce account; idempotent replay', async (t) => {
  const { d } = await ready(t);
  assert.equal(await syncPostOnce(OWNER, d, { version: Number(d.content_version) + 1 }), false, 'other version');
  assert.equal(await syncPostOnce(OWNER, d, { consent: consentFor('direct-open-id') }), false, 'consent names another creator');
  assert.equal(await syncPostOnce(OWNER, d, { at: '2099-02-01T00:00:00Z' }), false, 'schedule');
  const bad = { ...fieldsFor(POSTONCE_CONSENT), disableComment: true };
  assert.equal((await one('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7) ok',
    [OWNER, d.id, d.content_version, AT, d.content, JSON.stringify(bad), KEY('a')])).ok, false, 'fields derive from consent');
  await rejects('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)',
    [OWNER, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(POSTONCE_CONSENT)), 'ttpub_x'], /idempotency_key_invalid/);
  assert.equal(await claim(d.id), null, 'a refused sync claims nothing');
  assert.equal((await poRows(d.id)).length, 0);

  assert.equal(await syncPostOnce(OWNER, d), true);
  assert.equal(await syncPostOnce(OWNER, d), true, 'retry is idempotent');
  const q = await poRows(d.id);
  assert.equal(q.length, 1);
  assert.equal(q[0].status, 'scheduled');
  assert.equal(q[0].postonce_account_id, ACCOUNT, 'bound to the consented account');
  assert.equal(q[0].consent_fingerprint, 'a'.repeat(64));
  assert.equal(String(q[0].approved_content_version), String(d.content_version));
  assert.equal(await claim(d.id), 'postonce');
  await rejects('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)',
    [OWNER, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(POSTONCE_CONSENT)), KEY('b')], /idempotency_key_mismatch/);
  await rejects('update postonce_tiktok_publish_queue set approved_content_version = approved_content_version + 1 where draft_id=$1', [d.id], /identity_immutable/);
  await rejects('update postonce_tiktok_publish_queue set idempotency_key=$2 where draft_id=$1', [d.id, KEY('c')], /identity_immutable/);
  const unapproved = await seedDraft(OWNER, { approved: false });
  assert.equal(await syncPostOnce(OWNER, unapproved, { key: KEY('d') }), false, 'never grants approval');
});

test('idempotency keys are globally unique across owners', async (t) => {
  const { d } = await ready(t);
  const other = await seedUser(OTHER, 'x');
  await connect(OTHER, other, 'acct_other');
  const OTHER_CONSENT = consentFor('postonce:acct_other');
  const od = await seedDraft(OTHER, { consent: OTHER_CONSENT });
  assert.equal(await syncPostOnce(OWNER, d, { key: KEY('k') }), true);
  await rejects('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)',
    [OTHER, od.id, od.content_version, AT, od.content, JSON.stringify(fieldsFor(OTHER_CONSENT)), KEY('k')], /idempotency_key_key/);
});

for (const order of ['direct-first', 'postonce-first']) {
  test(`exclusivity, ${order}: the loser creates nothing and later retries keep losing`, async (t) => {
    const { d } = await ready(t);
    if (order === 'direct-first') {
      assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d))).ok, true);
      assert.equal(await claim(d.id), 'direct');
      for (let i = 0; i < 3; i++) assert.equal(await syncPostOnce(OWNER, d), false, `PostOnce retry ${i}`);
      assert.equal((await poRows(d.id)).length, 0);
      assert.equal((await directRows(d.id))[0].status, 'scheduled');
    } else {
      assert.equal(await syncPostOnce(OWNER, d), true);
      const calendarBefore = await rows('select * from content_calendar_items where source_draft_id=$1', [d.id]);
      for (let i = 0; i < 3; i++) await rejects(syncDirectSql, syncDirectArgs(OWNER, d), /tiktok_draft_claimed_by_postonce/);
      assert.equal((await directRows(d.id)).length, 0, 'direct queue untouched');
      assert.deepEqual(await rows('select * from content_calendar_items where source_draft_id=$1', [d.id]), calendarBefore);
      await rejects(`insert into tiktok_publish_queue(owner_user_id,draft_id,title,scheduled_at,status,idempotency_key)
        values($1,$2,'t',$3,'scheduled','ttpub_raw_insert_x')`, [OWNER, d.id, AT], /tiktok_draft_claimed_by_postonce/);
      assert.equal(await claim(d.id), 'postonce');
    }
  });
}

test('worker races: a row whose provider lost the claim is skipped, others still run', async (t) => {
  const { d } = await ready(t);
  const d2 = await seedDraft(OWNER);
  assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d))).ok, true);
  assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d2))).ok, true);
  await rows("update draft_tiktok_provider_claims set provider='postonce' where draft_id=$1", [d.id]);
  const claimed = await rows("select * from claim_due_tiktok_post_jobs(10, '2100-01-01'::timestamptz)");
  assert.deepEqual(claimed.map((r) => r.draft_id), [d2.id]);
  assert.equal((await directRows(d.id))[0].status, 'scheduled');
  const d3 = await seedDraft(OWNER);
  assert.equal(await syncPostOnce(OWNER, d3, { key: KEY('3') }), true);
  await rows("update draft_tiktok_provider_claims set provider='direct' where draft_id=$1", [d3.id]);
  assert.equal((await claimDue()).length, 0, 'a PostOnce row that lost the claim is skipped');
});

test('ACCEPTED BUT OUTCOME UNKNOWN: nothing can cancel, release, re-arm or hand the draft to direct', async (t) => {
  const { d } = await ready(t);
  const job = await sent(d);
  assert.equal(await accepted(job), 'provider_processing');
  assert.equal((await one('select cancel_postonce_tiktok_publish_queue_item($1,$2) ok', [OWNER, d.id])).ok, false);
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, false);
  await rejects(syncDirectSql, syncDirectArgs(OWNER, d), /tiktok_draft_claimed_by_postonce/);
  assert.equal(await syncPostOnce(OWNER, d), false, 're-sync cannot re-arm');
  assert.equal((await claimDue()).length, 0);
  for (const s of ['cancelled', 'scheduled']) {
    await rejects(`update postonce_tiktok_publish_queue set status='${s}' where id=$1`, [job.id], /already_sent/);
  }
  await rejects('update postonce_tiktok_publish_queue set first_sent_at=null where id=$1', [job.id], /send_marker_immutable/);
  await rejects("update postonce_tiktok_publish_queue set postonce_post_id='po_other' where id=$1", [job.id], /post_id_immutable/);
  await rejects("update postonce_tiktok_publish_queue set postonce_account_id='acct_x' where id=$1", [job.id], /consent_immutable_after_send/);
  await rows("update mara_drafts set content='edited after send' where id=$1", [d.id]);
  assert.equal((await poRow(d.id)).status, 'provider_processing', 'revocation leaves possibly-delivered posts to reconciliation');
  assert.equal((await one("select record_postonce_tiktok_outcome($1,$2,'po_post_1','published','ref') s", [job.id, OWNER])).s,
    'provider_processing', 'unreviewed "published" is not proof');
  await rejects("select record_postonce_tiktok_outcome($1,$2,'po_post_x','published','ref')", [job.id, OWNER], /post_id_mismatch/);
  assert.deepEqual(await directRows(d.id), []);
});

test('raw provider status: bounded verbatim storage; post id kept even when status is unrecognized', async (t) => {
  const { d } = await ready(t);
  const job = await sent(d);
  assert.equal(await accepted(job, 'po_post_1', 'Totally New Status!!'), 'provider_processing');
  const row = await poRow(d.id);
  assert.equal(row.postonce_post_id, 'po_post_1', 'post id preserved');
  assert.equal(row.postonce_raw_status, null, 'unstorable raw value dropped, not coerced');
  assert.equal((await one("select record_postonce_tiktok_outcome($1,$2,'po_post_1','queued.v2') s", [job.id, OWNER])).s, 'provider_processing');
  assert.equal((await poRow(d.id)).postonce_raw_status, 'queued.v2', 'stored verbatim');
  assert.equal((await one("select record_postonce_tiktok_outcome($1,$2,'po_post_1','failed') s", [job.id, OWNER])).s,
    'provider_processing', 'even "failed" is not trusted until reviewed');
  assert.equal(await accepted(job, 'po_post_1', 'x'), 'provider_processing', 'replayed acceptance is idempotent');
  await rejects("select record_postonce_tiktok_accepted($1,$2,'po_other','x')", [job.id, OWNER], /post_id_mismatch/);
  await rejects("select record_postonce_tiktok_accepted($1,$2,'has space','x')", [job.id, OWNER], /post_id_invalid/);
});

test('publish proof (0095 overall-status path): with 0096 it can no longer publish; reviewed failure still recorded', async (t) => {
  const { d } = await ready(t);
  const job = await sent(d);
  await accepted(job);
  await rejects("update postonce_tiktok_publish_queue set status='published', published_at=now(), platform_post_ref='r', postonce_raw_status='published' where id=$1",
    [job.id], /publication_unproven/);
  await reviewSemantics('published', 'published');
  await reviewSemantics('failed', 'failed');
  assert.equal((await one("select record_postonce_tiktok_outcome($1,$2,'po_post_1','published',null) s", [job.id, OWNER])).s,
    'provider_processing', 'no platform reference, no publication');
  // 0096: an overall post status never proves OUR target published, even when "reviewed".
  await rejects("select record_postonce_tiktok_outcome($1,$2,'po_post_1','published','tiktok:7300000000000000001') s", [job.id, OWNER],
    /publication_unproven/);
  assert.equal((await poRow(d.id)).status, 'provider_processing');
  const d2 = await seedDraft(OWNER);
  const j2 = await sent(d2, KEY('f'));
  await accepted(j2, 'po_post_2');
  assert.equal((await one("select record_postonce_tiktok_outcome($1,$2,'po_post_2','failed',null,'provider_rejected') s", [j2.id, OWNER])).s, 'failed');
});

test('LEASE: an expired worker cannot send, fail, return or mark uncertain; its accepted evidence still lands', async (t) => {
  const { d } = await ready(t);
  assert.equal(await syncPostOnce(OWNER, d), true);
  const [w1] = await claimDue('2099-01-01T12:00:00Z');
  const [w2] = await claimDue('2099-01-01T13:00:00Z');
  assert.equal(w2.id, w1.id, 'stale claim re-claimed');
  assert.notEqual(w2.claim_token, w1.claim_token, 'with a new token');
  await rejects(beginSql, [w1.id, OWNER, w1.claim_token], /not_claimed/);
  assert.equal(await returnClaim(w1), false);
  await begin(w2);
  assert.equal(await uncertain(w1), null, 'stale uncertain is a no-op');
  assert.equal(await failSend(w1), false, 'stale worker cannot fail the post');
  assert.equal((await poRow(d.id)).status, 'sending');
  // The stale worker's earlier request did reach PostOnce: provider truth is recorded.
  assert.equal(await accepted(w1, 'po_post_9'), 'provider_processing');
  assert.equal(await failSend(w2), false, 'the current worker cannot overwrite accepted evidence');
  assert.equal(await uncertain(w2), null, 'nor mark it uncertain');
  assert.equal(await accepted(w2, 'po_post_9'), 'provider_processing', 'same post id is idempotent');
  assert.equal((await poRow(d.id)).postonce_post_id, 'po_post_9');
});

test('LEASE: accepted evidence after a definitive failure is kept (never lost)', async (t) => {
  const { d } = await ready(t);
  const job = await sent(d);
  assert.equal(await failSend(job), true);
  assert.equal(await accepted(job, 'po_late'), 'provider_processing', 'free slot: back to processing');
  // With a newer version live, the late id is kept on the failed row instead.
  const d2 = await seedDraft(OWNER);
  const j2 = await sent(d2, KEY('n'));
  assert.equal(await failSend(j2), true);
  const v2 = await authorizedReschedule(d2.id);
  assert.equal(v2.status, 'approved');
  assert.equal(await syncPostOnce(OWNER, v2, { key: KEY('m'), at: '2099-03-01T00:00:00Z' }), true);
  assert.equal(await accepted(j2, 'po_late_2'), 'failed');
  const old = (await poRows(d2.id)).find((r) => r.id === j2.id);
  assert.deepEqual([old.postonce_post_id, old.failure_code], ['po_late_2', 'accepted_after_failure']);
});

test('UNCERTAIN: retries reuse the same key; budget exhaustion becomes unresolved, never failed', async (t) => {
  const { d } = await ready(t);
  const job = await sent(d);
  const firstSentAt = (await poRow(d.id)).first_sent_at;
  assert.equal(await uncertain(job), 'send_uncertain');
  assert.equal((await one('select cancel_postonce_tiktok_publish_queue_item($1,$2) ok', [OWNER, d.id])).ok, false);
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, false);
  await rejects(syncDirectSql, syncDirectArgs(OWNER, d), /tiktok_draft_claimed_by_postonce/);
  const [retry] = await claimDue();
  assert.equal(retry.id, job.id);
  assert.equal(await returnClaim(retry), false, 'a sent row never returns to pre-send');
  assert.equal((await begin(retry)).idempotency_key, KEY('a'), 'same idempotency key');
  const row = await poRow(d.id);
  assert.equal(row.first_sent_at.getTime(), firstSentAt.getTime());
  assert.equal(row.send_count, 2);
  assert.equal(await uncertain(retry), 'send_uncertain');
  assert.equal((await claimDue(LATER, '15 minutes', 2)).length, 0, 'budget of 2 spent');
  const u = await poRow(d.id);
  assert.deepEqual([u.status, u.failure_code], ['unresolved', 'retry_budget_exhausted']);
  assert.equal((await claimDue()).length, 0, 'unresolved is never retried');
  assert.equal(await syncPostOnce(OWNER, d), false);
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, false);
  await rejects("update postonce_tiktok_publish_queue set status='send_uncertain' where id=$1", [job.id], /unresolved_transition/);
  await rejects("select confirm_postonce_tiktok_not_delivered($1,$2,'provider_said_so')", [job.id, OWNER], /evidence_invalid/);
  assert.equal(await accepted(job, 'po_late'), 'provider_processing', 'late provider evidence closes it');
});

test('UNCERTAIN + approval revoked or version changed: unresolved, never retried; operator check closes it', async (t) => {
  const { d } = await ready(t);
  const job = await sent(d);
  assert.equal(await uncertain(job), 'send_uncertain');
  await rows("update mara_drafts set content='changed' where id=$1", [d.id]);
  const u = await poRow(d.id);
  assert.deepEqual([u.status, u.failure_code], ['unresolved', 'approval_revoked_after_send']);
  assert.equal((await claimDue()).length, 0);
  assert.equal((await one("select confirm_postonce_tiktok_not_delivered($1,$2,'operator_verified_absent') ok", [job.id, OWNER])).ok, true);
  assert.equal((await poRow(d.id)).status, 'failed');
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, false, 'a sent row is never released');
  // In flight when the version changes: the uncertain report itself parks it.
  const d2 = await seedDraft(OWNER);
  const j2 = await sent(d2, KEY('2'));
  await authorizedReschedule(d2.id);
  assert.equal(await uncertain(j2), 'unresolved', 'never retried for a version the owner no longer approves');
  // Uncertain, then the version changes: the draft trigger parks it.
  const d3 = await seedDraft(OWNER);
  const j3 = await sent(d3, KEY('3'));
  assert.equal(await uncertain(j3), 'send_uncertain');
  await authorizedReschedule(d3.id);
  assert.deepEqual([(await poRow(d3.id)).status, (await poRow(d3.id)).failure_code], ['unresolved', 'version_changed_after_send']);
});

test('ACCOUNT BINDING: a replaced account never receives content consented for another', async (t) => {
  const { owner, d } = await ready(t);
  const d2 = await seedDraft(OWNER);
  const d3 = await seedDraft(OWNER);
  assert.equal(await syncPostOnce(OWNER, d), true);
  assert.equal(await syncPostOnce(OWNER, d2, { key: KEY('2') }), true);
  assert.equal(await syncPostOnce(OWNER, d3, { key: KEY('3') }), true);
  const jobs = Object.fromEntries((await claimDue()).map((j) => [j.draft_id, j]));
  await begin(jobs[d3.id]);
  assert.equal(await uncertain(jobs[d3.id]), 'send_uncertain');
  await returnClaim(jobs[d2.id]);
  // Replace the account in place while d is claimed (unsent) and d3 is uncertain.
  await connect(OWNER, owner, ACCOUNT_2);
  await rejects(beginSql, [jobs[d.id].id, OWNER, jobs[d.id].claim_token], /not_claimed/);
  assert.equal((await poRow(d.id)).status, 'reconnect_required');
  assert.equal((await poRow(d2.id)).status, 'reconnect_required');
  assert.equal((await poRow(d3.id)).status, 'unresolved', 'uncertain send for the old account is not replayed');
  assert.equal((await claimDue()).length, 0, 'nothing claimable for the old account');
  assert.equal(await syncPostOnce(OWNER, d2, { key: KEY('2') }), false, 'old consent does not name the new account');
  // Owner re-consents for the new account: the unsent row is re-bound.
  const NEW = consentFor('postonce:' + ACCOUNT_2, 'b');
  await setConsent(d2.id, NEW);
  const d2b = await draftRow(d2.id);
  assert.equal(String(d2b.content_version), String(d2.content_version), 'consent does not bump the version');
  assert.equal(d2b.status, 'approved');
  assert.equal(await syncPostOnce(OWNER, d2b, { key: KEY('2'), consent: NEW }), true);
  const rebound = await poRow(d2.id);
  assert.deepEqual([rebound.status, rebound.postonce_account_id], ['scheduled', ACCOUNT_2]);
  const [job] = await claimDue();
  assert.equal(job.draft_id, d2.id);
  assert.equal((await begin(job)).postonce_account_id, ACCOUNT_2);
  // Switching back restores rows parked for the original account only.
  await connect(OWNER, owner, ACCOUNT);
  assert.equal((await poRow(d.id)).status, 'scheduled', 'restored for the account it was consented to');
});

test('ACCOUNT BINDING, in flight: a send outstanding during an account switch is never stranded or replayed', async (t) => {
  const { owner, d } = await ready(t);
  const d2 = await seedDraft(OWNER);
  const j1 = await sent(d);
  const j2 = await sent(d2, KEY('2'));
  await connect(OWNER, owner, ACCOUNT_2);
  assert.equal((await poRow(d.id)).status, 'sending', 'in flight: not parked');
  assert.equal(await uncertain(j1), 'unresolved', 'the uncertain report itself resolves it');
  // A crashed worker leaves j2 in 'sending'; the next pass resolves it instead of stranding it.
  assert.equal((await claimDue('2100-01-02T00:00:00Z')).length, 0);
  const r2 = await poRow(d2.id);
  assert.deepEqual([r2.status, r2.failure_code], ['unresolved', 'account_changed_after_send']);
  assert.equal(await accepted(j2, 'po_found'), 'provider_processing', 'late evidence still lands');
});

test('CONSENT changed after sync without re-sync: the send gate refuses', async (t) => {
  const { d } = await ready(t);
  assert.equal(await syncPostOnce(OWNER, d), true);
  await setConsent(d.id, consentFor('postonce:' + ACCOUNT, 'c'));
  const [job] = await claimDue();
  await rejects(beginSql, [job.id, OWNER, job.claim_token], /consent_changed/);
});

test('reconnect: reconnect_required parks pre-send rows; reconnecting the same account restores them', async (t) => {
  const { owner, d } = await ready(t);
  const d2 = await seedDraft(OWNER);
  assert.equal(await syncPostOnce(OWNER, d), true);
  assert.equal(await syncPostOnce(OWNER, d2, { key: KEY('2') }), true);
  const jobs = await claimDue();
  assert.equal(await returnClaim(jobs[0], 'waiting_for_media'), true);
  assert.equal((await one("select set_postonce_tiktok_connection_status($1,'reconnect_required') ok", [OWNER])).ok, true);
  assert.deepEqual((await rows('select status from postonce_tiktok_publish_queue')).map((r) => r.status),
    ['reconnect_required', 'reconnect_required']);
  assert.equal((await claimDue()).length, 0);
  await rejects(beginSql, [jobs[1].id, OWNER, jobs[1].claim_token], /not_claimed/);
  await connect(OWNER, owner, ACCOUNT);
  const statuses = Object.fromEntries((await rows('select draft_id, status from postonce_tiktok_publish_queue')).map((r) => [r.draft_id, r.status]));
  assert.equal(statuses[jobs[0].draft_id], 'waiting_for_media', 'original pre-send status restored');
  assert.equal(statuses[jobs[1].draft_id], 'scheduled', 'claimed-at-park row restored as scheduled');
});

test('deletion: removing a connection row nulls the link, keeps history, and blocks sending', async (t) => {
  const { d } = await ready(t);
  const d2 = await seedDraft(OWNER);
  const job = await sent(d);
  await accepted(job);
  assert.equal(await syncPostOnce(OWNER, d2, { key: KEY('2') }), true);
  await rows('delete from postonce_tiktok_connections where owner_user_id=$1', [OWNER]);
  const all = await rows('select connection_id, postonce_post_id from postonce_tiktok_publish_queue');
  assert.equal(all.length, 2, 'queue history kept');
  assert.ok(all.every((r) => r.connection_id === null));
  assert.ok(all.some((r) => r.postonce_post_id === 'po_post_1'), 'post id kept');
  assert.equal((await claimDue()).length, 0, 'no connection, no claim');
  await rejects('update postonce_tiktok_publish_queue set connection_id=gen_random_uuid() where draft_id=$1', [d2.id], /identity_immutable/);
});

test('PAUSE ALL: unsent Autopilot rows cancelled like direct; sent rows untouched; resume does not revive', async (t) => {
  const { d } = await ready(t, { origin: 'autopilot' });
  const claimedAuto = await seedDraft(OWNER, { origin: 'autopilot' });
  const sentAuto = await seedDraft(OWNER, { origin: 'autopilot' });
  const manual = await seedDraft(OWNER);
  assert.equal(await syncPostOnce(OWNER, d), true);
  assert.equal(await syncPostOnce(OWNER, claimedAuto, { key: KEY('c') }), true);
  assert.equal(await syncPostOnce(OWNER, sentAuto, { key: KEY('s') }), true);
  assert.equal(await syncPostOnce(OWNER, manual, { key: KEY('m') }), true);
  await rows("update postonce_tiktok_publish_queue set scheduled_at='2200-01-01' where draft_id=$1", [d.id]);
  const jobs = Object.fromEntries((await claimDue()).map((j) => [j.draft_id, j]));
  await begin(jobs[sentAuto.id]);
  assert.equal(await uncertain(jobs[sentAuto.id]), 'send_uncertain');
  await returnClaim(jobs[manual.id]);
  // The real Pause all entry point (0080), unchanged.
  await rows("select pause_all_automation($1, 'pause-test-key-0001')", [OWNER]);
  const status = async (id) => (await poRow(id)).status;
  assert.equal(await status(d.id), 'cancelled', 'unsent Autopilot cancelled');
  assert.equal(await status(claimedAuto.id), 'cancelled', 'claimed-but-unsent Autopilot cancelled');
  await rejects(beginSql, [jobs[claimedAuto.id].id, OWNER, jobs[claimedAuto.id].claim_token], /not_claimed/);
  assert.equal(await status(sentAuto.id), 'send_uncertain', 'possibly-delivered row untouched');
  assert.equal(await status(manual.id), 'scheduled', 'owner-approved post unaffected');
  assert.deepEqual((await claimDue()).map((j) => j.draft_id), [manual.id], 'uncertain Autopilot retry held while paused');
  await rows('update businesses set automation_paused_at=null where owner_user_id=$1', [OWNER]);
  assert.equal(await syncPostOnce(OWNER, d), false, 'resume + automatic sync does not revive');
  assert.equal(await status(d.id), 'cancelled');
});

test('PAUSE ALL: failed-but-never-sent Autopilot rows are cancelled and cannot be re-armed after resume', async (t) => {
  const { d: neverSent } = await ready(t, { origin: 'autopilot' });
  const definitive = await seedDraft(OWNER, { origin: 'autopilot' });
  const acceptedLate = await seedDraft(OWNER, { origin: 'autopilot' });
  const uncertainAuto = await seedDraft(OWNER, { origin: 'autopilot' });
  const manualFailed = await seedDraft(OWNER);
  for (const [x, k] of [[neverSent, 'n'], [definitive, 'f'], [acceptedLate, 'l'], [uncertainAuto, 'u'], [manualFailed, 'm']]) {
    assert.equal(await syncPostOnce(OWNER, x, { key: KEY(k) }), true);
  }
  const jobs = Object.fromEntries((await claimDue()).map((j) => [j.draft_id, j]));
  // Worker gives the claim back as failed before any send (e.g. media invalid).
  assert.equal(await returnClaim(jobs[neverSent.id], 'failed'), true);
  assert.equal(await returnClaim(jobs[manualFailed.id], 'failed'), true);
  // A send that reached PostOnce and was definitively rejected.
  await begin(jobs[definitive.id]);
  assert.equal(await failSend(jobs[definitive.id]), true);
  // A failure that later turned out to be accepted (post id kept on a failed row).
  await begin(jobs[acceptedLate.id]);
  assert.equal(await failSend(jobs[acceptedLate.id]), true);
  assert.equal(await accepted(jobs[acceptedLate.id], 'po_late'), 'provider_processing');
  // Possibly delivered, outcome unknown.
  await begin(jobs[uncertainAuto.id]);
  assert.equal(await uncertain(jobs[uncertainAuto.id]), 'send_uncertain');
  const before = Object.fromEntries((await rows('select draft_id, status, first_sent_at, postonce_post_id from postonce_tiktok_publish_queue')).map((r) => [r.draft_id, r]));
  assert.equal(before[neverSent.id].status, 'failed');
  assert.equal(before[neverSent.id].first_sent_at, null);

  await rows("select pause_all_automation($1, 'pause-test-key-0010')", [OWNER]);
  const after = Object.fromEntries((await rows('select draft_id, status, first_sent_at, postonce_post_id from postonce_tiktok_publish_queue')).map((r) => [r.draft_id, r]));
  assert.equal(after[neverSent.id].status, 'cancelled', 'failed-but-never-sent Autopilot cancelled');
  assert.deepEqual(after[definitive.id], before[definitive.id], 'reached PostOnce: preserved');
  assert.deepEqual(after[acceptedLate.id], before[acceptedLate.id], 'post id present: preserved');
  assert.deepEqual(after[uncertainAuto.id], before[uncertainAuto.id], 'uncertain: preserved for reconciliation');
  assert.equal(after[manualFailed.id].status, 'failed', 'owner-approved post untouched by Autopilot pause');

  await rows('update businesses set automation_paused_at=null where owner_user_id=$1', [OWNER]);
  assert.equal(await syncPostOnce(OWNER, neverSent, { key: KEY('n') }), false, 'resume + automatic sync does not re-arm');
  assert.equal((await poRow(neverSent.id)).status, 'cancelled');
  const claimable = (await claimDue('2100-01-02T00:00:00Z')).map((j) => j.draft_id);
  assert.equal(claimable.includes(neverSent.id), false, 'never claimable again');
  assert.equal(claimable.includes(definitive.id), false, 'definitive failure is never retried');
});

test('PAUSE ALL: direct TikTok pause behaviour is identical with and without 0095', async () => {
  const run = async (opts) => {
    const { db: x } = await createSupabaseLite(opts);
    try {
      await seedUser(OWNER, 'o', x);
      const out = {};
      const creator = consentFor('synthetic-creator');
      for (const [name, origin, status, claimed] of [
        ['autoScheduled', 'autopilot', 'scheduled', false], ['autoFailed', 'autopilot', 'failed', false],
        ['autoFailedClaimed', 'autopilot', 'failed', true], ['manualScheduled', 'user', 'scheduled', false]]) {
        const d = await seedDraft(OWNER, { consent: creator, origin }, x);
        assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d, creator), x)).ok, true);
        await x.query('update tiktok_publish_queue set status=$2, claimed_at=$3 where draft_id=$1',
          [d.id, status, claimed ? '2099-01-01T00:00:00Z' : null]);
        out[name] = d.id;
      }
      await x.query("select pause_all_automation($1, 'pause-test-key-0011')", [OWNER]);
      const res = {};
      for (const [name, id] of Object.entries(out)) res[name] = (await one('select status from tiktok_publish_queue where draft_id=$1', [id], x)).status;
      return res;
    } finally {
      await x.close();
    }
  };
  const before = await run({ stopBefore: '0095' });
  const after = await run();
  assert.deepEqual(after, before);
  assert.deepEqual(before, { autoScheduled: 'cancelled', autoFailed: 'cancelled', autoFailedClaimed: 'failed', manualScheduled: 'scheduled' });
});

test('approval changes: version change retires unsent rows as superseded; revocation withdraws claimed rows', async (t) => {
  const { d } = await ready(t, { origin: 'autopilot' });
  assert.equal(await syncPostOnce(OWNER, d), true);
  const [job] = await claimDue();
  const v2 = await authorizedReschedule(d.id);
  assert.equal(v2.status, 'approved');
  const old = await poRow(d.id);
  assert.deepEqual([old.status, old.failure_code], ['failed', 'superseded']);
  await rejects(beginSql, [job.id, OWNER, job.claim_token], /not_claimed/);
  assert.equal(await syncPostOnce(OWNER, v2, { key: KEY('v'), at: '2099-03-01T00:00:00Z' }), true,
    'an Autopilot draft can still re-sync its new version');
  const [j2] = await claimDue();
  await rows("update mara_drafts set content='edited' where id=$1", [d.id]);
  assert.equal((await poRow(d.id)).status, 'cancelled', 'claimed but unsent row withdrawn on revocation');
  await rejects(beginSql, [j2.id, OWNER, j2.claim_token], /not_claimed/);
});

test('provider switch is possible only when the holder provably never sent', async (t) => {
  const { d } = await ready(t);
  assert.equal(await syncPostOnce(OWNER, d), true);
  const [job] = await claimDue();
  assert.equal(await returnClaim(job), true);
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, false, 'live row blocks release');
  assert.equal((await one('select cancel_postonce_tiktok_publish_queue_item($1,$2) ok', [OWNER, d.id])).ok, true);
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, true);
  assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d))).ok, true, 'direct may now take it');
  assert.equal((await one('select cancel_tiktok_publish_queue_item($1,$2) ok', [OWNER, d.id])).ok, true);
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, true);
  assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d))).ok, true);
  await rows("select * from claim_due_tiktok_post_jobs(10, '2100-01-01'::timestamptz)");
  await rows("update tiktok_publish_queue set status='failed' where draft_id=$1", [d.id]);
  assert.equal((await one('select release_tiktok_draft_provider($1,$2) ok', [OWNER, d.id])).ok, false, 'attempted direct row never released');
  assert.equal(await syncPostOnce(OWNER, d), false);
});

test('direct path unchanged when PostOnce is unused', async (t) => {
  await tx(t);
  await seedUser(OWNER, 'o');
  const d = await seedDraft(OWNER, { consent: consentFor('synthetic-creator') });
  assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d, consentFor('synthetic-creator')))).ok, true);
  assert.equal(await claim(d.id), 'direct');
  const [job] = await rows("select * from claim_due_tiktok_post_jobs(10, '2100-01-01'::timestamptz)");
  assert.equal(job.status, 'posting');
  await rows("select record_tiktok_publish($1,$2,'v_pub_1',null,100)", [job.id, OWNER]);
  assert.equal((await directRows(d.id))[0].tiktok_publish_id, 'v_pub_1');
  await rejects("update tiktok_publish_queue set status='published' where id=$1", [job.id], /published_is_real/);
  assert.equal((await one('select cancel_tiktok_publish_queue_item($1,$2) ok', [OWNER, d.id])).ok, false);
  await rows("select pause_all_automation($1, 'pause-test-key-0002')", [OWNER]);
});

test('backfill: existing live or attempted direct rows are claimed direct; no direct row is modified', async () => {
  const { db: old, applyPending } = await createSupabaseLite({ stopBefore: '0095' });
  try {
    await old.query('insert into auth.users(id) values($1)', [OWNER]);
    await old.query("insert into businesses(owner_user_id,timezone) values($1,'Asia/Dubai')", [OWNER]);
    const conv = (await old.query('insert into mara_conversations(owner_user_id) values($1) returning id', [OWNER])).rows[0];
    const ids = [];
    for (const [status, attempts] of [['scheduled', 0], ['cancelled', 0], ['cancelled', 2], ['failed', 1], ['provider_processing', 1]]) {
      const d = (await old.query(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,title,content)
        values($1,$2,'tiktok_video','tiktok','t','c') returning id`, [OWNER, conv.id])).rows[0];
      await old.query(`insert into tiktok_publish_queue(owner_user_id,draft_id,title,scheduled_at,status,attempts,idempotency_key,tiktok_publish_id)
        values($1,$2,'t',$3,$4,$5,$6,$7)`, [OWNER, d.id, AT, status, attempts, 'ttpub_backfill_' + ids.length,
        status === 'provider_processing' ? 'v_pub_backfill' : null]);
      ids.push(d.id);
    }
    const before = (await old.query('select * from tiktok_publish_queue order by id')).rows;
    await applyPending();
    const byDraft = Object.fromEntries((await old.query('select draft_id, provider from draft_tiktok_provider_claims')).rows
      .map((c) => [c.draft_id, c.provider]));
    assert.deepEqual(ids.map((id) => byDraft[id] ?? null), ['direct', null, 'direct', 'direct', 'direct']);
    assert.deepEqual((await old.query('select * from tiktok_publish_queue order by id')).rows, before, 'no existing direct row is modified');
  } finally {
    await old.close();
  }
});

const catalog = async (on) => ({
  functions: (await on.query(`select p.oid::regprocedure::text s from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' order by 1`)).rows.map((r) => r.s),
  triggers: (await on.query(`select tgrelid::regclass::text || ':' || tgname s from pg_trigger where not tgisinternal order by 1`)).rows.map((r) => r.s),
  tables: (await on.query("select table_name s from information_schema.tables where table_schema='public' order by 1")).rows.map((r) => r.s),
  grants: (await on.query(`select table_name || ':' || grantee || ':' || privilege_type s from information_schema.role_table_grants
    where table_schema='public' and table_name in ('tiktok_publish_queue','mara_drafts','businesses') order by 1`)).rows.map((r) => r.s),
});
const [ROLLBACK_STAGE1, ROLLBACK_STAGE2] = (() => {
  const i = ROLLBACK.indexOf('-- ===================== STAGE 2');
  return [ROLLBACK.slice(0, i), ROLLBACK.slice(i)];
})();
const GUARD = 'tiktok_publish_queue_provider_guard';
const hasGuard = async (x) => (await rows('select 1 from pg_trigger where tgname=$1', [GUARD], x)).length === 1;
/** Re-consent a draft through direct TikTok (new creator consent) and sync it to the direct queue. */
async function reconsentDirect(x, d) {
  const creator = consentFor('synthetic-creator', 'b');
  await x.query("update mara_drafts set content_meta = content_meta || jsonb_build_object('tiktokPost',$2::jsonb) where id=$1",
    [d.id, JSON.stringify(creator)]);
  const fresh = await one('select * from mara_drafts where id=$1', [d.id], x);
  return (await one(syncDirectSql, syncDirectArgs(OWNER, fresh, creator), x)).ok;
}
async function seedSent(x, accept) {
  await seedUser(OWNER, 'o', x);
  const d = await seedDraft(OWNER, {}, x);
  await x.query('select record_postonce_tiktok_connection($1,(select id from businesses where owner_user_id=$1),$2,$3,null,null)', [OWNER, EXT('o'), ACCOUNT]);
  await x.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)',
    [OWNER, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(POSTONCE_CONSENT)), KEY('a')]);
  if (!accept) { await x.query('select cancel_postonce_tiktok_publish_queue_item($1,$2)', [OWNER, d.id]); return d; }
  const [job] = await rows("select * from claim_due_postonce_tiktok_jobs(10, '2100-01-01'::timestamptz)", [], x);
  await bindForGate((s, a) => rows(s, a, x), { id: job.id, owner: OWNER, token: job.claim_token });
  await x.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [job.id, OWNER, job.claim_token]);
  await x.query("select record_postonce_tiktok_accepted($1,$2,'po_post_1','processing')", [job.id, OWNER]);
  return d;
}

test('ROLLBACK, nothing sent: both stages restore the exact pre-0095 catalog; direct publishing works', async () => {
  const pre = await createSupabaseLite({ stopBefore: '0095' });
  const expected = await catalog(pre.db);
  await pre.db.close();
  // 0095 as installed on staging; 0096 is rolled back first by its own script.
  const { db: x } = await createSupabaseLite({ stopBefore: '0096' });
  try {
    await seedSent(x, false);
    await x.exec(ROLLBACK);
    assert.deepEqual(await catalog(x), expected);
    const d2 = await seedDraft(OWNER, { consent: consentFor('synthetic-creator') }, x);
    assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d2, consentFor('synthetic-creator')), x)).ok, true);
    assert.equal((await rows("select * from claim_due_tiktok_post_jobs(10, '2100-01-01'::timestamptz)", [], x)).length, 1);
    await x.query("select pause_all_automation($1, 'pause-test-key-0003')", [OWNER]);
  } finally {
    await x.close();
  }
});

test('ROLLBACK stage 1, nothing sent: exclusivity guard removed; the former PostOnce draft re-consents through direct', async () => {
  // 0095 as installed on staging; 0096 is rolled back first by its own script.
  const { db: x } = await createSupabaseLite({ stopBefore: '0096' });
  try {
    await seedUser(OWNER, 'o', x);
    await x.query('select record_postonce_tiktok_connection($1,(select id from businesses where owner_user_id=$1),$2,$3,null,null)', [OWNER, EXT('o'), ACCOUNT]);
    const d = await seedDraft(OWNER, {}, x);
    await x.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)',
      [OWNER, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(POSTONCE_CONSENT)), KEY('a')]);
    // Claimed by a worker but never sent.
    await rows("select * from claim_due_postonce_tiktok_jobs(10, '2100-01-01'::timestamptz)", [], x);
    await x.exec(ROLLBACK_STAGE1);
    assert.equal(await hasGuard(x), false, 'no PostOnce send ever: exact pre-0095 direct path');
    assert.deepEqual((await rows('select status, claim_token from postonce_tiktok_publish_queue', [], x)),
      [{ status: 'cancelled', claim_token: null }], 'unsendable row cancelled, not deleted');
    assert.equal((await rows("select 1 from draft_tiktok_provider_claims where provider='postonce'", [], x)).length, 0);
    assert.equal(await reconsentDirect(x, d), true);
    assert.equal((await rows("select * from claim_due_tiktok_post_jobs(10, '2100-01-01'::timestamptz)", [], x)).length, 1);
    await x.exec(ROLLBACK_STAGE2);
    assert.equal((await rows("select 1 from information_schema.tables where table_name='postonce_tiktok_publish_queue'", [], x)).length, 0);
  } finally {
    await x.close();
  }
});

test('ROLLBACK, potentially sent rows exist: exclusivity kept for those drafts; stage 2 refuses; evidence kept', async () => {
  // 0095 as installed on staging; 0096 is rolled back first by its own script.
  const { db: x } = await createSupabaseLite({ stopBefore: '0096' });
  try {
    const delivered = await seedSent(x, true); // accepted: post id recorded
    const uncertainD = await seedDraft(OWNER, {}, x); // sent, outcome uncertain, no post id
    const neverSent = await seedDraft(OWNER, {}, x); // queued, never sent
    for (const [d, k] of [[uncertainD, 'u'], [neverSent, 'n']]) {
      await x.query('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)',
        [OWNER, d.id, d.content_version, AT, d.content, JSON.stringify(fieldsFor(POSTONCE_CONSENT)), KEY(k)]);
    }
    const jobs = await rows("select * from claim_due_postonce_tiktok_jobs(10, '2100-01-02'::timestamptz)", [], x);
    const uj = jobs.find((j) => j.draft_id === uncertainD.id);
    await x.query('select * from begin_postonce_tiktok_send($1,$2,$3)', [uj.id, OWNER, uj.claim_token]);
    await x.query("select record_postonce_tiktok_send_uncertain($1,$2,$3,'timeout')", [uj.id, OWNER, uj.claim_token]);

    await assert.rejects(x.exec(ROLLBACK), /postonce_rollback_blocked_potentially_delivered_rows/);
    await x.exec('rollback');
    const kept = Object.fromEntries((await rows('select draft_id, status, postonce_post_id from postonce_tiktok_publish_queue', [], x))
      .map((r) => [r.draft_id, [r.status, r.postonce_post_id]]));
    assert.deepEqual(kept, {
      [delivered.id]: ['provider_processing', 'po_post_1'],
      [uncertainD.id]: ['send_uncertain', null],
      [neverSent.id]: ['cancelled', null],
    }, 'no row deleted; only the never-sent row cancelled');
    const claims = Object.fromEntries((await rows('select draft_id, provider from draft_tiktok_provider_claims', [], x)).map((r) => [r.draft_id, r.provider]));
    assert.deepEqual(claims, { [delivered.id]: 'postonce', [uncertainD.id]: 'postonce' }, 'claims kept only for possibly-sent drafts');
    assert.equal(await hasGuard(x), true, 'direct-queue exclusivity guard kept');
    const trig = await rows(`select tgname from pg_trigger where tgname in ('mara_drafts_withdraw_unapproved_postonce_jobs','businesses_pause_postonce_tiktok_jobs')`, [], x);
    assert.deepEqual(trig, [], 'approval and pause triggers detached');
    for (const [fn, expected] of [
      ['public.claim_due_postonce_tiktok_jobs(integer,timestamptz,integer,interval)', false],
      ['public.begin_postonce_tiktok_send(uuid,uuid,uuid)', false],
      ['public.sync_approved_postonce_tiktok_draft(uuid,uuid,bigint,timestamptz,text,jsonb,text)', false],
      ['public.record_postonce_tiktok_outcome(uuid,uuid,text,text,text,text)', true],
      ['public.record_postonce_tiktok_accepted(uuid,uuid,text,text)', true],
    ]) {
      assert.equal((await one("select has_function_privilege('service_role',$1,'EXECUTE') ok", [fn], x)).ok, expected, fn);
    }
    // Re-consenting through direct TikTok after rollback.
    for (const d of [delivered, uncertainD]) {
      await assert.rejects(reconsentDirect(x, d), /tiktok_draft_claimed_by_postonce/, 'possibly-sent draft cannot be published again via direct');
      assert.equal((await rows("select 1 from tiktok_publish_queue where draft_id=$1 and status<>'cancelled'", [d.id], x)).length, 0);
    }
    assert.equal(await reconsentDirect(x, neverSent), true, 'never-sent draft is released to direct');
    const d2 = await seedDraft(OWNER, { consent: consentFor('synthetic-creator') }, x);
    assert.equal((await one(syncDirectSql, syncDirectArgs(OWNER, d2, consentFor('synthetic-creator')), x)).ok, true, 'unrelated direct drafts unaffected');
    assert.equal((await rows("select * from claim_due_tiktok_post_jobs(10, '2100-01-01'::timestamptz)", [], x)).length, 2);
    // Late provider evidence still lands after rollback.
    assert.equal((await one("select record_postonce_tiktok_accepted($1,$2,'po_found','processing') s", [uj.id, OWNER], x)).s, 'provider_processing');
  } finally {
    await x.close();
  }
});
