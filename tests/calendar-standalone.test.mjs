// Phase 1B-2: standalone dated content in the Calendar (read-only projection).
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';

const view = await import('../lib/voom/calendar-standalone-view.ts');
const { calendarByDate, calendarSummary, calendarNeedsApproval } = await import('../lib/voom/calendar-events.ts');
const { loadStandaloneCalendarItems, CALENDAR_STANDALONE_MAX_ROWS } = await import('../lib/voom/calendar-standalone.ts');

const NOW = new Date('2035-03-10T08:00:00.000Z');
const TZ = 'Asia/Dubai';
const OWNER = 'aaaaaaaa-0000-4000-8000-0000000001b2';
const draft = (over = {}) => ({ id: 'd-1', kind: 'instagram_post', title: 'Spring post', status: 'draft', proposed_publish_at: '2035-03-12T10:00:00.000Z', ...over });
const item = (over = {}, queue = null, asset = null) => view.standaloneItemView(draft(over), queue, asset, OWNER, TZ, NOW);

// ── Truthful states ───────────────────────────────────────────────────────

test('every standalone state gets a truthful label; none claims Scheduled or Published on its own', () => {
  const cases = [
    [{}, null, 'draft', 'Draft · not scheduled'],
    [{ status: 'approved' }, null, 'approved_unscheduled', 'Approved · not scheduled'],
    [{ status: 'approved' }, { status: 'scheduled' }, 'queued_unconfirmed', 'Held · not eligible to publish'],
    [{ status: 'approved' }, { status: 'waiting_for_media' }, 'held_media', 'Held · waiting for media'],
    [{ status: 'approved' }, { status: 'permission_required' }, 'held_permission', 'Held · reconnect Instagram'],
    [{ status: 'approved' }, { status: 'publishing' }, 'publishing', 'Publishing'],
    [{ status: 'approved' }, { status: 'failed', failure_message: 'Meta refused the image' }, 'failed', 'Failed · nothing published'],
    [{ status: 'approved' }, { status: 'cancelled' }, 'cancelled', 'Cancelled · will not publish'],
    [{ status: 'approved' }, { status: 'published', instagram_media_id: '1789' }, 'published', 'Published · Meta-confirmed'],
    [{ status: 'approved' }, { status: 'published', instagram_media_id: null }, 'published_unconfirmed', 'Publish result unconfirmed'],
  ];
  for (const [over, queue, state, label] of cases) {
    const result = item(over, queue);
    assert.equal(result.state, state, label);
    assert.equal(result.statusLabel, label);
    if (state !== 'published') assert.doesNotMatch(result.statusLabel, /^Published/);
    assert.doesNotMatch(result.statusLabel, /^Scheduled/);
  }
  assert.equal(item({ status: 'approved' }, { status: 'failed', failure_message: 'Meta refused the image' }).failureMessage, 'Meta refused the image');
  assert.equal(item({ status: 'rejected' }), null, 'rejected drafts are not shown');
  assert.equal(item({ kind: 'caption' }), null, 'only Instagram Post, Reel and Story kinds');
});

test('labels, local time and media facts come from stored rows only', () => {
  const reel = item({ kind: 'reel', status: 'approved' }, { status: 'waiting_for_media', scheduled_at: '2035-03-13T19:30:00.000Z' },
    { status: 'uploaded', storage_path: `${OWNER}/clip.mp4`, display_name: 'clip.mp4', mime_type: 'video/mp4' });
  assert.equal(reel.contentTypeLabel, 'Reel');
  assert.equal(reel.publishAt, '2035-03-13T19:30:00.000Z', 'a queue row execution time wins');
  assert.equal(reel.localDate, '2035-03-13');
  assert.equal(reel.localTime, '11:30 PM');
  assert.equal(reel.hasMedia, true);
  const foreign = item({}, null, { status: 'uploaded', storage_path: 'someone-else/x.png', display_name: 'x.png', mime_type: 'image/png' });
  assert.equal(foreign.hasMedia, false, 'a path outside the owner folder is never treated as this owner\'s media');
  assert.equal(foreign.mediaDisplayName, null);
  const midnight = item({ proposed_publish_at: '2035-03-12T20:30:00.000Z' });
  assert.equal(midnight.localDate, '2035-03-13', 'business-timezone midnight boundary');
});

test('saved calendar entries are never labelled Scheduled, even when their own status says scheduled', () => {
  for (const status of ['proposed', 'draft', 'approved', 'scheduled']) {
    const entry = view.savedCalendarEntryView({ id: 'c-1', title: 'Launch note', channel: 'Instagram', status, publish_at: '2035-03-12T10:00:00Z' }, TZ, NOW);
    assert.equal(entry.draftId, 'calendar:c-1');
    assert.doesNotMatch(entry.statusLabel, /^Scheduled|^Published/);
  }
  const email = view.savedCalendarEntryView({ id: 'c-2', title: 'Email', channel: 'Email', status: 'scheduled', publish_at: '2035-03-12T10:00:00Z' }, TZ, NOW);
  assert.equal(email.channel, 'email');
  assert.equal(email.statusLabel, 'Planned in Voom · not publishing');
});

// ── Join, dedupe and counts ───────────────────────────────────────────────

const job = (draftId, publishAt = '2035-03-12T14:00:00.000Z') => ({ draftId, channel: 'instagram', channelLabel: 'Instagram', status: 'scheduled', statusLabel: 'Scheduled',
  publishingJobKey: `instagram:job-${draftId}`, publishAt, slotDate: '2035-03-12', localDate: '2035-03-12', localTime: '6:00 pm', dayLabel: 'Tue',
  contentTypeLabel: 'Instagram Post', concept: 'Job', caption: '' });
const flat = (byDate) => [...byDate.values()].flat();

test('only the eligible scheduled-job read can make a standalone item Scheduled', () => {
  const queued = item({ id: 'q-1', status: 'approved' }, { status: 'scheduled' });
  const held = flat(calendarByDate([], [], [], 'All', [queued], []));
  assert.equal(held.length, 1);
  assert.equal(held[0].item.statusLabel, 'Held · not eligible to publish');
  assert.equal(calendarSummary(held).scheduled, 0);

  const eligible = flat(calendarByDate([], [], [job('q-1')], 'All', [queued], []));
  assert.equal(eligible.length, 1, 'the job overlays the standalone item; it never renders twice');
  assert.equal(eligible[0].type, 'standalone');
  assert.equal(eligible[0].item.statusLabel, 'Scheduled');
  assert.equal(eligible[0].item.publishAt, '2035-03-12T14:00:00.000Z', 'the job time wins');
  assert.equal(calendarSummary(eligible).scheduled, 1);

  const failed = item({ id: 'f-1', status: 'approved' }, { status: 'failed' });
  const stale = flat(calendarByDate([], [], [job('f-1')], 'All', [failed], []));
  assert.equal(stale[0].item.statusLabel, 'Failed · nothing published', 'a job never upgrades a non-queued state');
});

test('plan items and social drafts win over a standalone item with the same id; saved entries never collide', () => {
  const standalone = item({ id: 'shared' });
  const workflow = { draftId: 'shared', status: 'needs_approval', statusLabel: 'Needs approval', localDate: '2035-03-12', publishAt: '2035-03-12T10:00:00Z', contentTypeLabel: 'Instagram Post', channel: 'instagram' };
  const social = { draftId: 'shared', queueStatus: null, statusLabel: 'Approved', localDate: '2035-03-12', scheduledAt: '2035-03-12T10:00:00Z', contentTypeLabel: 'TikTok Video', channel: 'tiktok' };
  assert.deepEqual(flat(calendarByDate([workflow], [], [], 'All', [standalone], [])).map((e) => e.type), ['workflow']);
  assert.deepEqual(flat(calendarByDate([], [social], [], 'All', [standalone], [])).map((e) => e.type), ['social']);
  const saved = view.savedCalendarEntryView({ id: 'shared', title: 'Note', channel: 'Instagram', status: 'draft', publish_at: '2035-03-12T10:00:00Z' }, TZ, NOW);
  const both = flat(calendarByDate([], [], [], 'All', [standalone], [saved]));
  assert.deepEqual(both.map((e) => e.type).sort(), ['saved', 'standalone']);
});

test('standalone drafts and saved entries never count as awaiting approval', () => {
  const events = flat(calendarByDate([], [], [], 'All',
    [item({ id: 'a' }), item({ id: 'b', status: 'approved' })],
    [view.savedCalendarEntryView({ id: 'c', title: 'Note', channel: 'Feed', status: 'proposed', publish_at: '2035-03-12T10:00:00Z' }, TZ, NOW)]));
  assert.equal(events.length, 3);
  assert.equal(events.filter(calendarNeedsApproval).length, 0);
  assert.equal(calendarSummary(events).approval, 0);
});

test('the format filter applies to standalone items', () => {
  const events = calendarByDate([], [], [], 'Reel', [item({ id: 'p' }), item({ id: 'r', kind: 'reel' })], []);
  assert.deepEqual(flat(events).map((e) => e.item.draftId), ['r']);
});

// ── Window validation ─────────────────────────────────────────────────────

test('calendar windows default to the month grid and reject invalid or oversized ranges', () => {
  assert.deepEqual(view.calendarWindow(null, null, '2035-03-10'), { ok: true, from: '2035-02-22', until: '2035-04-19' });
  assert.deepEqual(view.calendarWindow('2035-03-01', '2035-04-01', '2035-03-10'), { ok: true, from: '2035-03-01', until: '2035-04-01' });
  for (const [from, until] of [['2035-03-01', null], ['2035-02-30', '2035-03-05'], ['2035-03-05', '2035-03-05'], ['2035-03-10', '2035-03-01'], ['2035-01-01', '2035-03-05'], ['03/01/2035', '2035-03-05']]) {
    assert.equal(view.calendarWindow(from, until, '2035-03-10').ok, false, `${from}..${until}`);
  }
});

// ── Loader against the real migrated schema (local PGlite) ────────────────

let db, admin;
const OTHER = 'bbbbbbbb-0000-4000-8000-0000000001b2';
test.before(async () => {
  ({ db } = await createSupabaseLite());
  for (const id of [OWNER, OTHER]) {
    await db.query('insert into auth.users(id) values($1)', [id]);
    await db.query("insert into public.businesses(owner_user_id,timezone) values($1,'Asia/Dubai')", [id]);
  }
  admin = nativeVideoDb(db, { standalone: true });
});
test.after(async () => { await db?.close(); });

let seq = 0;
async function seed(owner, { kind = 'instagram_post', status = 'draft', at = '2035-03-12T10:00:00.000Z', plan = false, queue = null, published = false } = {}) {
  const conv = (await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id', [owner])).rows[0].id;
  let planId = null;
  if (plan) planId = (await db.query("insert into public.marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,status,valid_from,valid_until) select $1,id,'Grow','Weekly','3_per_week','active','2035-03-01','2035-03-31' from public.businesses where owner_user_id=$1 returning id", [owner])).rows[0].id;
  const id = (await db.query(`insert into public.mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,proposed_publish_at,status,source_plan_id)
    values($1,$2,$3,'instagram',$4,'Caption',$5,'draft',$6) returning id`, [owner, conv, kind, `Seed ${++seq}`, at, planId])).rows[0].id;
  if (queue || status === 'approved') {
    await db.query("insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size) values($1,$2,$3,'seed.png','image/png',10)", [owner, id, `${owner}/seed-${seq}.png`]);
  }
  if (status !== 'draft') await db.query('update public.mara_drafts set status=$2 where id=$1', [id, status]);
  if (queue) {
    await db.query(`insert into public.instagram_publish_queue(owner_user_id,draft_id,scheduled_at,status,idempotency_key,media_kind,instagram_media_id,published_at)
      values($1,$2,$3,$4,$5,'image',$6,case when $4='published' then now() else null end)`, [owner, id, at, queue, `seed-key-${seq}-${Date.now()}`, published ? `media-${seq}` : null]);
  }
  return id;
}
const MARCH = { from: '2035-03-01', until: '2035-04-01' };

test('loader: owner-isolated, window-bounded, excludes plan and rejected drafts, and reads saved entries', async () => {
  const shown = await seed(OWNER);
  const approved = await seed(OWNER, { status: 'approved' });
  const failed = await seed(OWNER, { status: 'approved', queue: 'failed' });
  const published = await seed(OWNER, { status: 'approved', queue: 'published', published: true });
  const rejected = await seed(OWNER, { status: 'rejected' });
  const outside = await seed(OWNER, { at: '2035-04-02T10:00:00.000Z' });
  const planned = await seed(OWNER, { plan: true });
  const foreign = await seed(OTHER);
  await db.query("insert into public.content_calendar_items(owner_user_id,title,channel,publish_at,status) values($1,'Saved note','Instagram','2035-03-15T09:00:00Z','scheduled'),($2,'Not mine','Instagram','2035-03-15T09:00:00Z','draft')", [OWNER, OTHER]);
  await db.query("insert into public.content_calendar_items(owner_user_id,title,channel,publish_at,status,source_draft_id) values($1,'Linked','Instagram','2035-03-15T09:00:00Z','draft',$2)", [OWNER, shown]);

  const read = await loadStandaloneCalendarItems(admin, OWNER, TZ, MARCH, NOW);
  const ids = read.standaloneItems.map((entry) => entry.draftId);
  assert.ok(ids.includes(shown) && ids.includes(approved) && ids.includes(failed) && ids.includes(published));
  for (const hidden of [rejected, outside, planned, foreign]) assert.ok(!ids.includes(hidden), hidden);
  const byId = new Map(read.standaloneItems.map((entry) => [entry.draftId, entry]));
  assert.equal(byId.get(approved).statusLabel, 'Approved · not scheduled');
  assert.equal(byId.get(failed).statusLabel, 'Failed · nothing published');
  assert.equal(byId.get(published).statusLabel, 'Published · Meta-confirmed');
  assert.deepEqual(read.savedEntries.map((entry) => entry.concept), ['Saved note'], 'only this owner\'s entries with no source draft');
  assert.equal(read.savedEntries[0].statusLabel, 'Planned in Voom · not publishing');
  assert.equal(read.truncated, false);
});

test('loader: paginates past one page and stops at the row ceiling with a truncation flag', async () => {
  const owner = 'cccccccc-0000-4000-8000-0000000001b2';
  await db.query('insert into auth.users(id) values($1)', [owner]);
  const conv = (await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id', [owner])).rows[0].id;
  await db.query(`insert into public.mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,proposed_publish_at,status)
    select $1,$2,'instagram_post','instagram','Bulk '||n,'Caption','2035-03-20T10:00:00Z'::timestamptz + (n||' seconds')::interval,'draft' from generate_series(1,260) n`, [owner, conv]);
  const read = await loadStandaloneCalendarItems(admin, owner, TZ, MARCH, NOW);
  assert.equal(read.standaloneItems.length, 260, 'second page was read');
  assert.equal(new Set(read.standaloneItems.map((entry) => entry.draftId)).size, 260, 'no duplicates across pages');
  assert.equal(read.truncated, false);

  await db.query(`insert into public.mara_drafts(owner_user_id,conversation_id,kind,channel,title,content,proposed_publish_at,status)
    select $1,$2,'reel','instagram','More '||n,'Caption','2035-03-21T10:00:00Z'::timestamptz + (n||' seconds')::interval,'draft' from generate_series(1,$3::int) n`,
    [owner, conv, CALENDAR_STANDALONE_MAX_ROWS]);
  const capped = await loadStandaloneCalendarItems(admin, owner, TZ, MARCH, NOW);
  assert.equal(capped.standaloneItems.length, CALENDAR_STANDALONE_MAX_ROWS, 'never more than the ceiling');
  assert.equal(capped.truncated, true, 'and the screen is told the range was cut short');
});

test('loader: any read failure fails closed instead of returning partial data', async () => {
  for (const table of ['mara_drafts', 'content_calendar_items', 'instagram_publish_queue', 'post_draft_assets']) {
    const failing = {
      ...admin,
      from(name) {
        const chain = admin.from(name);
        if (name !== table) return chain;
        const broken = new Proxy(chain, { get(target, key) {
          if (key === 'then') return (resolve) => resolve({ data: null, error: { message: 'read failed' } });
          const value = target[key];
          return typeof value === 'function' ? () => broken : value;
        } });
        return broken;
      },
    };
    await assert.rejects(loadStandaloneCalendarItems(failing, OWNER, TZ, MARCH, NOW), /calendar_standalone_read_failed/, table);
  }
});

test('loader writes nothing (pure read)', async () => {
  const counts = async () => (await db.query(`select (select count(*) from public.mara_drafts)::int d,(select count(*) from public.instagram_publish_queue)::int q,
    (select count(*) from public.content_calendar_items)::int c,(select max(updated_at) from public.mara_drafts) u`)).rows[0];
  const before = await counts();
  await loadStandaloneCalendarItems(admin, OWNER, TZ, MARCH, NOW);
  assert.deepEqual(await counts(), before);
});

// ── Route and page wiring ─────────────────────────────────────────────────

const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('the workflow route bounds Calendar reads to the validated window and fails closed', () => {
  const route = source('app/api/voom/workflow/route.ts');
  assert.match(route, /calendarWindow\(url\.searchParams\.get\("from"\), url\.searchParams\.get\("until"\), snapshot\.today\)/);
  assert.match(route, /if \(!window\.ok\) return Response\.json\(\{ error: window\.error \}, \{ status: 400 \}\)/);
  assert.match(route, /loadScheduledPosts\(admin, user\.id, snapshot\.timeZone, now, window\)/);
  assert.match(route, /code === "calendar_standalone_read_failed"[\s\S]*status: 503/);
});

test('standalone items open the Post editor; saved entries open the saved-entry detail', () => {
  const page = source('app/app/(shell)/calendar/page.tsx');
  assert.match(page, /if \(event\.type === "standalone"\) \{\s*open\(<UnifiedEditor draftId=\{event\.item\.draftId\} channel="instagram"/);
  assert.match(page, /if \(event\.type === "saved"\) \{\s*open\(<SavedCalendarDetailModal itemId=\{event\.item\.calendarItemId\} \/>\)/);
  assert.match(page, /from=\$\{range\.from\}&until=\$\{range\.until\}/);
});

test('the Calendar projection does not touch eligibility or publishing code', () => {
  const loader = source('lib/voom/calendar-standalone.ts');
  assert.doesNotMatch(loader, /\.(insert|update|upsert|delete|rpc)\(/);
  assert.doesNotMatch(loader, /createSignedUrl/);
});
