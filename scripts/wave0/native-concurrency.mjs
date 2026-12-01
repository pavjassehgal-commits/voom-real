/** Explicitly invoked native SQL runner. Never included in npm test. */
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { settings, connect, verifyServer, verifyEmptyDatabase, git, CANDIDATE, BASELINE } from './native-target.mjs';

globalThis.fetch = async () => { throw Error('External HTTP/provider traffic is forbidden'); };
const AT = '2099-01-01T12:00:00.000Z';
const CLAIM_AT = '2099-01-01T12:01:00.000Z';
const CAPTION = 'Synthetic Wave 0 caption';
const bootstrap = `
create schema auth;
create table auth.users(id uuid primary key default gen_random_uuid(),email text,created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean not null default false,file_size_limit bigint,allowed_mime_types text[]);
do $$ begin
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
 if exists(select 1 from pg_roles where rolname in ('anon','authenticated','service_role') and (rolsuper or rolcanlogin))
 then raise exception 'Unsafe API role configuration'; end if;
end $$;
grant usage on schema public,auth,storage to anon,authenticated,service_role;
grant select on auth.users to service_role;
alter default privileges in schema public revoke execute on functions from public;
`;
const fields = consent => ({ privacyLevel: consent.settings.privacy,
  disableComment: !consent.settings.allowComment, disableDuet: !consent.settings.allowDuet,
  disableStitch: !consent.settings.allowStitch,
  brandContentToggle: consent.settings.commercial && consent.settings.brandedContent,
  brandOrganicToggle: consent.settings.commercial && consent.settings.yourBrand,
  isAigc: consent.settings.aiGenerated });

function confirmation(f, allowComment, consentedAt) {
  const token = { version: 1, creatorOpenId: 'synthetic-only', creatorNickname: null,
    declaration: 'music', consentedAt, videoDurationSec: 6,
    settings: { privacy: 'SELF_ONLY', allowComment, allowDuet: false, allowStitch: false,
      commercial: false, yourBrand: false, brandedContent: false, aiGenerated: false } };
  const v = fields(token);
  // Same canonical fixture fingerprint as lib/tiktok/post-consent.ts. This
  // runner tests real SQL/locks, not the already-tested worker/HTTP boundary.
  token.fingerprint = createHash('sha256').update(JSON.stringify([1, f.id, token.creatorOpenId,
    CAPTION, v.privacyLevel, v.disableComment, v.disableDuet, v.disableStitch,
    v.brandContentToggle, v.brandOrganicToggle, v.isAigc, f.originalPath, 100, 6])).digest('hex');
  return token;
}

async function sync(c, f, token = f.a) {
  return (await c.query('select public.sync_approved_tiktok_draft($1,$2,$3,$4,$5,$6) ok',
    [f.owner, f.id, f.version, AT, CAPTION, { ...fields(token), consent: token }])).rows[0].ok;
}
async function attach(c, f) {
  return (await c.query('select public.attach_tiktok_uploaded_video($1,$2,$3,$4,$5,$6) ok',
    [f.owner, f.id, f.version, f.replacementPath, 'replacement.mp4', 120])).rows[0].ok;
}
const claim = async c => (await c.query('select * from public.claim_due_tiktok_post_jobs(5,$1,5)', [CLAIM_AT])).rows;
async function saveConsent(c, f, token) {
  const saved = await c.query(`update public.mara_drafts set content_meta=jsonb_set(content_meta,'{tiktokPost}',$4::jsonb)
    where id=$1 and owner_user_id=$2 and content_version=$3 and status='approved' returning content_version`,
    [f.id, f.owner, f.version, token]);
  assert.equal(saved.rowCount, 1); assert.equal(Number(saved.rows[0].content_version), f.version, 'Consent-only edit unexpectedly changed content version');
}
async function state(c, f) {
  const draft = (await c.query('select * from public.mara_drafts where id=$1 and owner_user_id=$2', [f.id, f.owner])).rows[0];
  const queue = (await c.query('select * from public.tiktok_publish_queue where draft_id=$1 and owner_user_id=$2', [f.id, f.owner])).rows;
  const calendar = (await c.query('select * from public.content_calendar_items where source_draft_id=$1 and owner_user_id=$2', [f.id, f.owner])).rows;
  const asset = (await c.query('select * from public.post_draft_assets where draft_id=$1 and owner_user_id=$2', [f.id, f.owner])).rows[0];
  return { draft, queue, calendar, asset };
}
function withdrawn(s, f, queueExists) {
  assert.equal(s.draft.status, 'draft'); assert.equal(s.draft.approved_content_version, null);
  assert.ok(Number(s.draft.content_version) > f.version);
  assert.equal(s.draft.content_meta.tiktokPost, undefined); assert.equal(s.draft.content, CAPTION);
  assert.deepEqual(s.draft.content_meta.script, ['Preserve this script']);
  assert.equal(s.asset.storage_path, f.replacementPath); assert.equal(s.calendar.length, 0);
  assert.equal(s.queue.length, queueExists ? 1 : 0);
  if (queueExists) { assert.equal(s.queue[0].status, 'cancelled'); assert.equal(s.queue[0].calendar_item_id, null); assert.equal(s.queue[0].claimed_at, null); }
}
function scheduled(s, f, token, status = 'scheduled') {
  assert.equal(s.draft.status, 'approved'); assert.equal(Number(s.draft.content_version), f.version);
  assert.equal(Number(s.draft.approved_content_version), f.version);
  assert.deepEqual(s.draft.content_meta.tiktokPost, token);
  assert.equal(s.queue.length, 1); assert.equal(s.calendar.length, 1);
  const q = s.queue[0], v = fields(token);
  assert.equal(q.status, status); assert.equal(q.calendar_item_id, s.calendar[0].id);
  assert.equal(s.calendar[0].status, 'scheduled'); assert.equal(s.calendar[0].content, CAPTION);
  assert.equal(s.calendar[0].publish_at.toISOString(), AT); assert.equal(q.scheduled_at.toISOString(), AT);
  for (const [key, value] of Object.entries({ privacy_level: v.privacyLevel, disable_comment: v.disableComment,
    disable_duet: v.disableDuet, disable_stitch: v.disableStitch, brand_content_toggle: v.brandContentToggle,
    brand_organic_toggle: v.brandOrganicToggle, is_aigc: v.isAigc })) assert.equal(q[key], value, key);
  assert.equal(q.tiktok_publish_id, null); assert.equal(q.published_at, null);
  assert.equal(s.asset.storage_path, f.originalPath);
}
async function begin(c) { await c.query('begin'); await c.query('set local role service_role'); }
const outcome = promise => promise.then(value => ({ value }), error => ({ error }));
async function blocked(observer, waiter, holder) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const { rows: [r] } = await observer.query(`select $2::int=any(pg_blocking_pids($1)) as blocked,
      exists(select 1 from pg_locks where pid=$1 and not granted) as waiting`, [waiter, holder]);
    if (r.blocked && r.waiting) { console.log(`BARRIER waiter=${waiter} blocker=${holder}`); return; }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw Error(`Required lock barrier not observed: waiter=${waiter}, blocker=${holder}`);
}
async function idleTransaction(observer, pid) {
  assert.equal((await observer.query("select state from pg_stat_activity where pid=$1", [pid])).rows[0].state, 'idle in transaction');
}

let admin, first, second, cfg;
const ownedUsers = new Set();
let passed = 0;
async function fixture(existing) {
  const f = { owner: randomUUID(), id: randomUUID() };
  ownedUsers.add(f.owner);
  f.originalPath = `${f.owner}/post-assets/aaaaaaaaaaaaaaaa-${f.id}.mp4`;
  f.replacementPath = `${f.owner}/post-assets/bbbbbbbbbbbbbbbb-${f.id}.mp4`;
  f.a = confirmation(f, true, '2026-12-01T08:00:00Z');
  f.b = confirmation(f, false, '2026-12-01T08:01:00Z');
  await admin.query('insert into auth.users(id,email) values($1,$2)', [f.owner, `wave0-${f.owner}@example.invalid`]);
  await admin.query("insert into public.businesses(owner_user_id,timezone) values($1,'Asia/Dubai')", [f.owner]);
  const conv = (await admin.query('insert into public.mara_conversations(owner_user_id) values($1) returning id', [f.owner])).rows[0].id;
  await admin.query(`insert into public.mara_drafts(id,owner_user_id,conversation_id,kind,channel,social_channel,social_format,
    title,content,proposed_publish_at,content_meta) values($1,$2,$3,'tiktok_video','tiktok','tiktok','video','Synthetic title',$4,$5,
    '{"tiktokPrivacy":"SELF_ONLY","script":["Preserve this script"]}')`, [f.id, f.owner, conv, CAPTION, AT]);
  await admin.query(`insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values($1,$2,$3,'original.mp4','video/mp4',100,'uploaded_existing','uploaded')`, [f.owner, f.id, f.originalPath]);
  const d = (await admin.query(`update public.mara_drafts set status='approved',content_meta=content_meta||jsonb_build_object('tiktokPost',$3::jsonb)
    where id=$1 and owner_user_id=$2 returning content_version`, [f.id, f.owner, f.a])).rows[0];
  f.version = Number(d.content_version);
  if (existing) assert.equal(await sync(admin, f), true);
  return f;
}
async function cleanupUser(owner) {
  // Only this run's freshly generated UUIDs are eligible. Never TRUNCATE,
  // delete by a broad prefix, terminate other backends, or drop a database.
  assert.ok(ownedUsers.has(owner));
  await admin.query('delete from auth.users where id=$1', [owner]);
  assert.equal((await admin.query('select 1 from public.mara_drafts where owner_user_id=$1', [owner])).rowCount, 0);
  ownedUsers.delete(owner);
}
async function run(name, existing, execute) {
  let f;
  try {
    f = await fixture(existing);
    await execute(f);
    passed++; console.log(`PASS ${name}; initial_queue=${existing ? 'present' : 'absent'}`);
  } finally {
    // Release the holder before draining any blocked follower, on failure too.
    await Promise.allSettled([first.query('rollback'), second.query('rollback')]);
    if (f) await cleanupUser(f.owner);
  }
}

try {
  cfg = settings();
  admin = await connect(cfg);
  const server = await verifyServer(admin, cfg);
  assert.equal((await admin.query('select pg_try_advisory_lock(804833,55433) ok')).rows[0].ok, true, 'Another Wave 0 runner owns this database');
  await verifyEmptyDatabase(admin, cfg, server);
  console.log(`TARGET ${cfg.host}:55433/${cfg.database} system_id=${server.system_id}`);
  console.log(`CANDIDATE ${CANDIDATE} BASELINE ${BASELINE}`);
  // Replay only the pinned baseline's numbered schema history (intact, so
  // existing approval/claim dependencies are real), then exactly 0083/0084.
  // No E1 0081/0082, ops scripts, cron setup or working-copy SQL is loaded.
  const baseline = git('ls-tree', '-r', '--name-only', BASELINE, 'supabase/migrations').trim().split('\n')
    .filter(p => /^supabase\/migrations\/\d{4}_.+\.sql$/.test(p)).sort();
  assert.ok(baseline.length > 40); assert.ok(baseline.at(-1).endsWith('0080_approval_safety.sql'));
  const wave = ['0083_tiktok_manual_video_attachment.sql', '0084_tiktok_approval_sync.sql'].map(n => `supabase/migrations/${n}`);
  await admin.query(bootstrap);
  for (const [revision, files] of [[BASELINE, baseline], [CANDIDATE, wave]]) for (const file of files) {
    const sql = git('show', `${revision}:${file}`);
    await admin.query(sql);
    console.log(`SCHEMA ${file} sha256=${createHash('sha256').update(sql).digest('hex')}`);
  }
  first = await connect(cfg, cfg.database, 'voom-wave0-session-A');
  second = await connect(cfg, cfg.database, 'voom-wave0-session-B');
  const pidA = (await first.query('select pg_backend_pid() pid')).rows[0].pid;
  const pidB = (await second.query('select pg_backend_pid() pid')).rows[0].pid;
  assert.notEqual(pidA, pidB); console.log(`INDEPENDENT SESSIONS ${pidA}, ${pidB}`);

  for (const existing of [false, true]) {
    await run('attachment before claim (SKIP LOCKED)', existing, async f => {
      await begin(first); assert.equal(await attach(first, f), true);
      await idleTransaction(admin, pidA);
      // Claim deliberately skips the locked queue row rather than blocking.
      // Holder's completed RPC + open transaction is the barrier, not a sleep.
      if (existing) assert.equal((await state(admin, f)).queue[0].status, 'scheduled', 'Observer should still see the uncommitted predecessor');
      await begin(second); assert.equal((await claim(second)).length, 0); await second.query('commit');
      await first.query('commit'); withdrawn(await state(admin, f), f, existing);
    });
    await run('claim before attachment', existing, async f => {
      await begin(first); const jobs = await claim(first); assert.equal(jobs.length, existing ? 1 : 0);
      await begin(second);
      if (existing) {
        assert.equal(jobs[0].draft_id, f.id);
        const pending = outcome(attach(second, f)); await blocked(admin, pidB, pidA);
        await first.query('commit'); const result = await pending;
        assert.match(result.error?.message ?? '', /tiktok_upload_provider_owned/); await second.query('rollback');
        const s = await state(admin, f); scheduled(s, f, f.a, 'posting');
        assert.equal(s.queue[0].attempts, 1); assert.ok(s.queue[0].claimed_at);
      } else {
        // No row exists to claim or contend over: explicitly a no-work control.
        assert.equal(await attach(second, f), true); await second.query('commit'); await first.query('commit');
        withdrawn(await state(admin, f), f, false);
      }
    });
    await run('attachment before approval synchronization', existing, async f => {
      await begin(first); assert.equal(await attach(first, f), true);
      await begin(second); const pending = outcome(sync(second, f)); await blocked(admin, pidB, pidA);
      await first.query('commit'); const result = await pending; assert.ifError(result.error); assert.equal(result.value, false);
      await second.query('commit'); withdrawn(await state(admin, f), f, existing);
    });
    await run('approval synchronization before attachment', existing, async f => {
      await begin(first); assert.equal(await sync(first, f), true);
      await begin(second); const pending = outcome(attach(second, f)); await blocked(admin, pidB, pidA);
      await first.query('commit'); const result = await pending; assert.ifError(result.error); assert.equal(result.value, true);
      await second.query('commit'); withdrawn(await state(admin, f), f, true);
    });
    await run('confirmation A synchronizes before B saves and synchronizes', existing, async f => {
      await begin(first); assert.equal(await sync(first, f, f.a), true);
      await begin(second); const pending = outcome(saveConsent(second, f, f.b)); await blocked(admin, pidB, pidA);
      await first.query('commit'); const result = await pending; assert.ifError(result.error);
      assert.equal(await sync(second, f, f.b), true); await second.query('commit');
      scheduled(await state(admin, f), f, f.b);
    });
    await run('confirmation B wins before delayed A synchronization', existing, async f => {
      await begin(first); await saveConsent(first, f, f.b); assert.equal(await sync(first, f, f.b), true);
      await begin(second); const pending = outcome(sync(second, f, f.a)); await blocked(admin, pidB, pidA);
      await first.query('commit'); const before = await state(admin, f);
      const result = await pending; assert.ifError(result.error); assert.equal(result.value, false);
      await second.query('commit'); const after = await state(admin, f);
      assert.deepEqual(after, before, 'Delayed A must change neither mirror nor persisted consent'); scheduled(after, f, f.b);
    });
  }
  assert.equal(passed, 12); console.log('PASS 12/12 native SQL concurrency/control cases; no HTTP/provider traffic.');
} catch (error) {
  console.error(`FAIL/REFUSED after ${passed} completed cases: ${error.message}`); process.exitCode = 1;
} finally {
  await Promise.allSettled([first, second].filter(Boolean).map(c => c.query('rollback')));
  await Promise.allSettled([first, second].filter(Boolean).map(c => c.end()));
  if (admin) {
    for (const owner of ownedUsers) {
      try { await cleanupUser(owner); } catch (error) { console.error(`CLEANUP FAILED for own synthetic owner ${owner}: ${error.message}`); process.exitCode = 1; }
    }
    await admin.end();
  }
}
