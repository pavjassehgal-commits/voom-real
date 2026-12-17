// Migration 0105 (PostOnce TikTok customer release): routine sends for
// operator-released businesses. File integrity, forward/rollback on PGlite,
// privileges, and the DATABASE alone refusing (plain sender, mocked HTTP only).
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { SYNTHETIC_MEDIA_ORIGIN, testMediaSigner } from './helpers/postonce-media.mjs';

const { createPostOnceClient } = await import('../lib/postonce/client.ts');
const { PostOnceAdapterError } = await import('../lib/postonce/tiktok-adapter.ts');
const { tiktokConsentFingerprint } = await import('../lib/tiktok/post-consent.ts');
const S = await import('../lib/postonce/tiktok-sender.ts');
const W = await import('../lib/postonce/tiktok-publish-worker.ts');

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const M0098 = read('supabase/migrations/0098_postonce_single_send_authorization.sql');
const M0103 = read('supabase/migrations/0103_postonce_public_send_authorization.sql');
const M0105 = read('supabase/migrations/0105_postonce_customer_release.sql');
const ROLLBACK = read('supabase/rollbacks/0105_postonce_customer_release.sql');
const fnText = (sql, name) => sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?end \\$\\$;`))[0];
const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex');
const prosrc = (fn) => fn.match(/ as \$\$([\s\S]*)\$\$;$/)[1];

const SECRET = 's'.repeat(48);
const KEY = 'po_live_synthetic_sender_key_0001';
const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ACCT = 'acct_synthetic_a';
const ACCT_OTHER = 'acct_synthetic_b';
const AT = '2099-01-01T12:00:00.000Z';
const RUN = new Date('2100-01-01T00:00:00Z');
const later = (minutes) => new Date(RUN.getTime() + minutes * 60 * 1000);

// ================================================================= FILES
test('0105 file: guards pin the live 0103/0098 bodies; the one-shot path survives line for line; rollback restores them verbatim', () => {
  const begin0103 = fnText(M0103, 'begin_postonce_tiktok_send');
  const claimDue0098 = fnText(M0098, 'claim_due_postonce_tiktok_jobs');
  assert.equal(md5(prosrc(begin0103)), '621fefce95c4135b1ee62d6e4cd76681');
  assert.equal(md5(prosrc(claimDue0098)), 'dae6dd65b62eb54f41b3c0933b0b2df2');
  assert.match(M0105, /is distinct from '621fefce95c4135b1ee62d6e4cd76681'/);
  assert.match(M0105, /is distinct from 'dae6dd65b62eb54f41b3c0933b0b2df2'/);
  assert.match(M0105, /raise exception 'postonce_0105_requires_engaged_stop'/);
  // Every line of the 0103 gate is still present, in order: 0105 only ADDS a release path.
  const neu = fnText(M0105, 'begin_postonce_tiktok_send').split('\n');
  let i = 0;
  // The ONE replaced line: "no live grant" now falls through to the release check instead of raising at once.
  const replaced = "  if a.id is null then raise exception 'postonce_tiktok_send_not_authorized'; end if;";
  assert.ok(begin0103.includes(replaced) && !neu.includes(replaced));
  for (const line of begin0103.split('\n').filter((l) => l !== replaced)) {
    while (i < neu.length && neu[i] !== line) i++;
    assert.ok(i < neu.length, `0103 line missing or reordered: ${line}`);
  }
  assert.equal(fnText(ROLLBACK, 'begin_postonce_tiktok_send'), begin0103);
  assert.equal(fnText(ROLLBACK, 'claim_due_postonce_tiktok_jobs'), claimDue0098);
  // Never to customers; service_role reads the table only; the inner claim is owner-only.
  assert.doesNotMatch(M0105, /^grant [^;]* to [^;]*\b(public|anon|authenticated)\b/m);
  assert.match(M0105, /revoke all on table public\.postonce_tiktok_business_releases from public, anon, authenticated, service_role;/);
  assert.deepEqual([...M0105.matchAll(/^grant .*$/gm)].map((m) => m[0]), [
    'grant select on table public.postonce_tiktok_business_releases to service_role;',
    'grant execute on function public.release_postonce_tiktok_business(uuid, integer, text) to service_role;',
    'grant execute on function public.revoke_postonce_tiktok_business_release(uuid, text) to service_role;',
    'grant execute on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) to service_role;',
    'grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;',
  ]);
  assert.doesNotMatch(M0105, /\bbusinesses\b.*\b(alter|policy)\b|instagram|tiktok_upload_sessions/i, 'no businesses, Instagram or uploader change');
});

// ================================================================= FORWARD + ROLLBACK
test('PGlite: 0105 refuses with the stop released; forward then rollback leaves 0103/0098 definitions, ACLs and the stop exactly as before', async () => {
  const { db, applyPending } = await createSupabaseLite({ stopBefore: '0105' });
  const fns = async () => (await db.query(`select proname, md5(prosrc) body, proacl::text acl from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('begin_postonce_tiktok_send', 'claim_due_postonce_tiktok_jobs',
      'claim_authorized_postonce_tiktok_send', 'grant_postonce_tiktok_send_authorization') order by proname`)).rows;
  const stop = async () => (await db.query('select engaged, reason from postonce_tiktok_emergency_stop')).rows;
  try {
    const before = await fns(), stopped = await stop();
    assert.equal(stopped[0].engaged, true);
    await db.exec("select set_postonce_tiktok_emergency_stop(false, 'test_release')");
    await assert.rejects(db.exec(M0105), /postonce_0105_requires_engaged_stop/);
    await db.exec("select set_postonce_tiktok_emergency_stop(true, 'installed_engaged')");
    await applyPending();
    const after = await fns();
    assert.notEqual(after.find((f) => f.proname === 'begin_postonce_tiktok_send').body, '621fefce95c4135b1ee62d6e4cd76681');
    assert.deepEqual(after.map((f) => [f.proname, f.acl]), before.map((f) => [f.proname, f.acl]), 'ACLs unchanged');
    const priv = (await db.query(`select
      has_table_privilege('authenticated', 'public.postonce_tiktok_business_releases', 'SELECT') browser_read,
      has_table_privilege('service_role', 'public.postonce_tiktok_business_releases', 'SELECT') service_read,
      has_table_privilege('service_role', 'public.postonce_tiktok_business_releases', 'INSERT,UPDATE,DELETE,TRUNCATE') service_write,
      has_function_privilege('authenticated', 'public.release_postonce_tiktok_business(uuid,integer,text)', 'EXECUTE') browser_release,
      has_function_privilege('service_role', 'public.release_postonce_tiktok_business(uuid,integer,text)', 'EXECUTE') service_release,
      has_function_privilege('service_role', 'public.claim_released_postonce_tiktok_jobs(integer,timestamptz,integer,interval)', 'EXECUTE') service_inner_claim,
      (select relrowsecurity from pg_class where oid = 'public.postonce_tiktok_business_releases'::regclass) rls`)).rows[0];
    assert.deepEqual(priv, { browser_read: false, service_read: true, service_write: false, browser_release: false,
      service_release: true, service_inner_claim: false, rls: true });
    await assert.rejects(db.exec(M0105), /postonce_0105_unexpected_definition|postonce_0105_already_applied/);
    await db.exec(ROLLBACK);
    assert.deepEqual(await fns(), before);
    assert.deepEqual(await stop(), stopped);
    assert.equal((await db.query("select to_regclass('public.postonce_tiktok_business_releases') t")).rows[0].t, null);
  } finally { await db.close(); }
});

// ================================================================= BEHAVIOUR (all migrations)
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
let sp = 0;
async function rejects(sql, args, re) {
  const name = `sp_${++sp}`;
  await db.exec(`savepoint ${name}`);
  try { await db.query(sql, args); } catch (error) {
    await db.exec(`rollback to savepoint ${name}`);
    assert.match(String(error.message), re);
    return;
  }
  await db.exec(`rollback to savepoint ${name}`);
  assert.fail(`expected ${re}`);
}

function postOnceHttp() {
  const h = { requests: [], n: 0 };
  h.fetchImpl = async (url, init = {}) => {
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ error: { code: 'not_found', message: 'm' } }), { status: 404 });
    h.requests.push({ url, key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: { id: `5f0c1a2b-0000-4000-8000-${String(++h.n).padStart(12, '0')}`, status: 'processing' } }), { status: 201 });
  };
  return h;
}
const adapter = {
  async verifyTikTokOwnership({ accountId }) {
    if (![ACCT, ACCT_OTHER].includes(accountId)) throw new PostOnceAdapterError('account_not_owned');
    return { accountId, username: 'synthetic' };
  },
  async getTikTokCreatorCapabilities({ accountId }) {
    return { accountId, privacyOptions: ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'], commentDisabled: false, duetDisabled: false, stitchDisabled: false };
  },
};
function bridge() {
  const admin = nativeVideoDb(db);
  const rpc = admin.rpc.bind(admin);
  admin.rpc = (name, args) => rpc(name === 'claim_due_postonce_tiktok_jobs' ? 'test_claim_due_postonce_json' : name, args);
  return admin;
}
/** The general worker with a PLAIN sender (no application gates): only the database decides. */
const runAll = (http, now = RUN, limit = 5) => W.runPostOnceTikTokPublishWorker({ db: bridge(), now, limit,
  sender: S.createPostOnceTikTokSender({ client: createPostOnceClient({ apiKey: KEY, fetchImpl: http.fetchImpl, timeoutMs: 50 }),
    adapter, externalIdSecret: SECRET, tiktokOptionsContract: S.POSTONCE_TIKTOK_OPTIONS_CONTRACT }),
  signMedia: testMediaSigner(), mediaOrigin: SYNTHETIC_MEDIA_ORIGIN });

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
/** One approved, consented, queued PUBLIC row with Duet ON and Stitch OFF (a mixed choice 0105 may send). */
async function queuedRow(owner = OWNER) {
  const account = owner === OWNER ? ACCT : ACCT_OTHER;
  const business = await ensureOwner(owner, account);
  const conv = await one('insert into mara_conversations(owner_user_id) values($1) returning id', [owner]);
  const d = await one(`insert into mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,content_meta)
    values($1,$2,'tiktok_video','tiktok','tiktok','video','t','Synthetic test #voom',$3,'{}') returning id`, [owner, conv.id, AT]);
  const path = `${owner}/post-assets/aaaaaaaaaaaaaaaa-${d.id}.mp4`;
  await rows(`insert into post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'v.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [owner, d.id, path]);
  const p = { privacyLevel: 'PUBLIC_TO_EVERYONE', disableComment: true, disableDuet: false, disableStitch: true,
    brandContentToggle: false, brandOrganicToggle: false, isAigc: false };
  const creatorOpenId = 'postonce:' + account;
  const fingerprint = tiktokConsentFingerprint({ draftId: d.id, creatorOpenId, title: 'Synthetic test #voom', ...p,
    assetStoragePath: path, assetByteSize: 100, videoDurationSec: 6 });
  const consent = { version: 1, creatorOpenId, creatorNickname: null, declaration: 'music', consentedAt: '2026-12-01T08:00:00Z', videoDurationSec: 6,
    fingerprint, settings: { privacy: p.privacyLevel, allowComment: false, allowDuet: true, allowStitch: false,
      commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false } };
  await rows(`update mara_drafts set status='approved', approval_origin='user', content_meta = jsonb_build_object('tiktokPost',$2::jsonb) where id=$1`, [d.id, JSON.stringify(consent)]);
  const dv = await one('select * from mara_drafts where id=$1', [d.id]);
  await rows('select sync_approved_postonce_tiktok_draft($1,$2,$3,$4,$5,$6,$7)', [owner, d.id, dv.content_version, AT, dv.content,
    JSON.stringify({ consent, ...p }), 'voom-post-' + String(++keyN).padStart(32, '0')]);
  return { business, draft: dv, fingerprint, account, row: await one('select * from postonce_tiktok_publish_queue where draft_id=$1', [d.id]) };
}
const releaseStop = () => rows("select set_postonce_tiktok_emergency_stop(false, 'test_release')");
const engageStop = () => rows("select set_postonce_tiktok_emergency_stop(true, 'test_engage')");
const releaseBiz = (business, limit = 3) => rows("select release_postonce_tiktok_business($1, $2, 'test_operator')", [business, limit]);
const status = async (q) => (await one('select status, failure_code, send_count from postonce_tiktok_publish_queue where id=$1', [q.row.id]));

test('RELEASE: validated, owner bound, re-releasable; revoke is idempotent; customers cannot touch it', async (t) => {
  await tx(t);
  const q = await queuedRow();
  for (const [args, re] of [[[q.business, 0, 'op'], /postonce_release_invalid/], [[q.business, 11, 'op'], /postonce_release_invalid/],
    [[q.business, 3, 'Bad Name'], /postonce_release_invalid/], [['33333333-3333-4333-8333-333333333333', 3, 'op'], /postonce_release_business_missing/]]) {
    await rejects('select release_postonce_tiktok_business($1,$2,$3)', args, re);
  }
  await releaseBiz(q.business, 2);
  assert.deepEqual(await one('select owner_user_id, daily_send_limit, revoked_at from postonce_tiktok_business_releases where business_id=$1', [q.business]),
    { owner_user_id: OWNER, daily_send_limit: 2, revoked_at: null });
  assert.equal((await one("select revoke_postonce_tiktok_business_release($1, 'test_close') r", [q.business])).r, true);
  assert.equal((await one("select revoke_postonce_tiktok_business_release($1, 'test_close') r", [q.business])).r, false);
  await releaseBiz(q.business, 1);
  assert.equal((await one('select revoked_at from postonce_tiktok_business_releases where business_id=$1', [q.business])).revoked_at, null);
  await db.exec('savepoint as_customer; set local role authenticated');
  await rejects('select * from postonce_tiktok_business_releases', [], /permission denied/);
  await rejects("select release_postonce_tiktok_business($1, 10, 'self')", [q.business], /permission denied/);
  await db.exec('rollback to savepoint as_customer');
});

test('ROUTINE: with the stop released and NO grant, only RELEASED businesses send; a mixed Duet/Stitch consent is sent exactly', async (t) => {
  await tx(t);
  const mine = await queuedRow(OWNER);
  const theirs = await queuedRow(OTHER);
  await releaseStop();
  const http = postOnceHttp();
  assert.equal((await runAll(http)).claimed, 0, 'nobody released: nothing claimed');
  await releaseBiz(mine.business);
  const r = await runAll(http, later(1));
  assert.deepEqual(r.outcomes, { [mine.row.id]: 'accepted' }, JSON.stringify(await status(mine)));
  assert.equal(http.requests.length, 1);
  assert.equal(http.requests[0].key, mine.row.idempotency_key);
  assert.deepEqual(http.requests[0].body.targets[0].platform_options, { privacy: 'public', comments: false, duet: true, stitch: false,
    ai_generated: false, commercialContent: false, yourBrand: false, brandedContent: false, publish_mode: 'direct' });
  assert.deepEqual(await status(theirs), { status: 'scheduled', failure_code: null, send_count: 0 }, 'the unreleased business is untouched');
  assert.equal((await one('select count(*)::int n from postonce_tiktok_send_authorizations')).n, 0);
});

test('STOP + REVOKE: an engaged stop or a revoked release claims nothing; the gate refuses a revoked release', async (t) => {
  await tx(t);
  const q = await queuedRow();
  await releaseBiz(q.business);
  const http = postOnceHttp();
  assert.equal((await runAll(http)).claimed, 0, 'stop installed engaged');
  await releaseStop();
  await rows("select revoke_postonce_tiktok_business_release($1, 'test_close')", [q.business]);
  assert.equal((await runAll(http, later(1))).claimed, 0);
  // A row claimed while released, then revoked before the gate: the gate refuses and hands it back unsent.
  await releaseBiz(q.business);
  const claimed = (await one('select test_claim_due_postonce_json(5, $1::timestamptz, 5, interval \'15 minutes\') j', [later(2).toISOString()])).j;
  assert.equal(claimed.length, 1);
  await rows("select revoke_postonce_tiktok_business_release($1, 'test_close')", [q.business]);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [q.row.id, OWNER, claimed[0].claim_token], /postonce_tiktok_send_not_authorized/);
  await engageStop();
  await releaseBiz(q.business);
  await rejects('select * from begin_postonce_tiktok_send($1,$2,$3)', [q.row.id, OWNER, claimed[0].claim_token], /postonce_tiktok_emergency_stop/);
  assert.equal(http.requests.length, 0);
});

test('DAILY LIMIT: the claim skips a business at its rolling limit and the gate re-checks it under the release lock', async (t) => {
  await tx(t);
  const a = await queuedRow();
  const b = await queuedRow();
  await releaseStop();
  await releaseBiz(a.business, 1);
  const http = postOnceHttp();
  // Both rows are due and claimed together; the first sends, the second is refused by the DATABASE gate.
  const r = await runAll(http);
  assert.deepEqual(Object.values(r.outcomes).sort(), ['accepted', 'returned']);
  assert.equal(http.requests.length, 1);
  const held = [await status(a), await status(b)].find((x) => x.status === 'scheduled');
  assert.deepEqual(held, { status: 'scheduled', failure_code: 'daily_send_limit', send_count: 0 });
  assert.equal((await runAll(http, later(10))).claimed, 0, 'at the limit: not claimed again');
  await releaseBiz(a.business, 2);
  assert.deepEqual(Object.values((await runAll(http, later(20))).outcomes), ['accepted'], 'a higher ceiling lets the next one go');
  assert.equal(http.requests.length, 2);
});

test('ONE-SHOT PRECEDENCE: while an operator grant is live, ONLY its row is claimed; released rows wait', async (t) => {
  await tx(t);
  const granted = await queuedRow(OTHER);
  const routine = await queuedRow(OWNER);
  await releaseBiz(routine.business);
  await releaseStop();
  await one('select grant_postonce_tiktok_send_authorization($1,$2,$3,$4,$5,$6,$7) id', [OTHER, granted.draft.id, granted.draft.content_version,
    granted.fingerprint, granted.account, new Date(Date.now() + 3600 * 1000).toISOString(), 'owner.test']);
  const http = postOnceHttp();
  const r = await runAll(http);
  assert.deepEqual(r.outcomes, { [granted.row.id]: 'accepted' });
  assert.deepEqual(await status(routine), { status: 'scheduled', failure_code: null, send_count: 0 });
  await rows("select revoke_postonce_tiktok_send_authorization(id, 'test_done') from postonce_tiktok_send_authorizations where revoked_at is null");
  assert.deepEqual(Object.values((await runAll(http, later(5))).outcomes), ['accepted'], 'released rows resume once no grant is live');
});
