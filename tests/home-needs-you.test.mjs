// Track A: Home's single "Needs you" list over the one shared attention model,
// including first-week ideas waiting for their words review.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';
import { RenderedSurfaceUnavailable, documentFrom, importApp, measureRenderedPages, react, renderToStaticMarkup } from './helpers/rendered-surface.mjs';

const { buildAttention, limitAttention } = await import('../lib/voom/attention.ts');
const { attentionPlanFacts, loadAttention } = await import('../lib/voom/attention-server.ts');
const { homeNeedsYou } = await import('../lib/voom/home-attention.ts');
const { createWorkflowCountStore } = await import('../lib/voom/workflow-counts.ts');
const { wordsFingerprint, wordsReviewed } = await import('../lib/voom/workflow/words-receipt.ts');
const { buildTodayView } = await import('../lib/voom/today-view.ts');
const { buildTodayMetrics } = await import('../lib/voom/today-metrics.ts');
const { MOBILE_NAV, PRIMARY_NAV } = await import('../components/voom/shell/nav.ts');
const { createElement: h } = react;

const NOW = new Date('2035-03-10T08:00:00.000Z');
const FUTURE = (day) => `2035-03-${String(day).padStart(2, '0')}T10:00:00.000Z`;
const PAST = '2035-03-09T10:00:00.000Z';
const idea = (id, over = {}) => ({ draftId: id, channel: 'instagram', status: 'planned', statusLabel: 'Planned', concept: `Idea ${id}`,
  publishAt: FUTURE(12), dayLabel: 'Tue', localTime: '2:00 PM', queueStatus: null, approvalGranted: false, approvalActionId: null,
  failedStage: null, wordsReviewPending: true, ...over });
const model = (items, decisions = []) => buildAttention({ planItems: items, decisions, now: NOW });

test("a new owner's first week waiting for word review is what Home says needs them", () => {
  const week = [idea('w1'), idea('w2', { publishAt: FUTURE(13) }), idea('w3', { channel: 'tiktok', publishAt: FUTURE(14) })];
  const summary = model(week);
  assert.equal(summary.counts.approvals, 3);
  assert.equal(summary.counts.needsYou, 3);
  const home = homeNeedsYou(summary);
  assert.equal(home.count, 3);
  for (const entry of home.entries) {
    assert.equal(entry.href, '/app/plan');
    assert.equal(entry.reviewWords, true);
    assert.equal(entry.statusLabel, 'Words to review');
    assert.match(entry.reason, /no credits are spent/);
  }
});

test('a partially reviewed week counts only the ideas still waiting', () => {
  const summary = model([idea('w1', { wordsReviewPending: false }), idea('w2'), idea('w3', { wordsReviewPending: false })]);
  assert.deepEqual(summary.approvals.map((entry) => entry.draftId), ['w2']);
  assert.equal(homeNeedsYou(summary).count, 1);
});

test('a completed review clears the count and Home says caught up only then', () => {
  const summary = model([idea('w1', { wordsReviewPending: false }), idea('w2', { wordsReviewPending: false })]);
  assert.equal(summary.counts.needsYou, 0);
  assert.deepEqual(homeNeedsYou(summary), { count: 0, entries: [], mediaWaits: 0 });
});

test('existing categories keep precedence; rejected, past, approved and in-flight ideas are not word reviews', () => {
  const summary = model([
    idea('rejected', { status: 'failed', failedStage: 'rejected' }),
    idea('past', { publishAt: PAST }),
    idea('approved', { approvalGranted: true }),
    idea('queued', { queueStatus: 'scheduled' }),
    idea('carded', { status: 'needs_content', approvalActionId: 'card-1' }),
    idea('with-media', { status: 'ready_for_review' }),
    idea('missed', { status: 'missed', publishAt: PAST }),
    idea('linkedin', { channel: 'linkedin' }),
    idea('generating', { status: 'generating' }),
  ], [{ id: 'card-1', status: 'pending', toolName: 'approve_draft', draftId: 'carded', title: 'Approve the carded idea', createdAt: '2035-03-09T00:00:00Z' }]);
  const where = (id) => ['approvals', 'mediaWaits', 'problems'].filter((c) => summary[c].some((e) => e.draftId === id));
  assert.deepEqual(where('rejected'), []);
  assert.deepEqual(where('past'), []);
  assert.deepEqual(where('approved'), []);
  assert.deepEqual(where('queued'), []);
  assert.deepEqual(where('carded'), ['approvals']);
  assert.deepEqual(where('with-media'), ['approvals']);
  assert.deepEqual(where('missed'), ['problems']);
  assert.deepEqual(where('linkedin'), ['approvals']);
  assert.deepEqual(where('generating'), ['mediaWaits']);
  const entry = (id) => [...summary.approvals, ...summary.problems].find((e) => e.draftId === id);
  assert.equal(entry('carded').href, '/app/approvals');
  assert.equal(entry('carded').reviewWords, undefined);
  assert.equal(entry('with-media').href, '/app/content/with-media');
  assert.match(entry('linkedin').href, /^\/app\/linkedin\?draft=linkedin$/);
  assert.equal(entry('missed').href, '/app/library?view=calendar');
  // Home lists problems first ("Fix") and never counts media still being prepared.
  const home = homeNeedsYou(summary);
  assert.equal(home.count, 4);
  assert.equal(home.entries[0].category, 'problems');
  assert.equal(home.mediaWaits, 1);
});

test('Home, the Plan badge, Plan and the bell read the same number', async () => {
  const items = [idea('w1'), idea('w2', { wordsReviewPending: false }), idea('m', { status: 'missed', publishAt: PAST })];
  const decisions = [{ id: 'd-x', status: 'pending', toolName: 'update_calendar_item', draftId: null, title: 'Decide', createdAt: '2035-03-09T00:00:00Z' }];
  const server = model(items, decisions);
  // Plan recomputes in the browser from the facts the server hands it.
  const plan = buildAttention({ planItems: items.map((item) => attentionPlanFacts(item)), decisions, now: NOW });
  assert.deepEqual(plan.counts, server.counts);
  // Badge and bell: the shell store reads /api/voom/workflow?view=badges (bounded entries, full counts).
  const owner = 'owner-a';
  const store = createWorkflowCountStore(async () => new Response(JSON.stringify({ ownerId: owner, attention: limitAttention(server, 1) })));
  store.setOwner(owner);
  await store.refresh();
  assert.equal(store.snapshot(owner).attention, server.counts.needsYou);
  assert.equal(homeNeedsYou(server).count, server.counts.needsYou);
  assert.equal(server.counts.needsYou, 3);
});

test('Home shows the full count while listing only the first few entries', () => {
  const summary = model(Array.from({ length: 8 }, (_, i) => idea(`w${i}`, { publishAt: FUTURE(11 + (i % 5)) })));
  const home = homeNeedsYou(summary, 5);
  assert.equal(home.count, 8);
  assert.equal(home.entries.length, 5);
});

test('the words receipt must match the CURRENT saved words', () => {
  const row = { title: 'Terrace', content: 'Come say hi', media_brief: 'Morning light', kind: 'instagram_post', content_version: 2, content_meta: {} };
  assert.equal(wordsReviewed(row), false);
  row.content_meta = { planWordsReview: { version: 2, fingerprint: wordsFingerprint(row) } };
  assert.equal(wordsReviewed(row), true);
  assert.equal(wordsReviewed({ ...row, content: 'Edited after review' }), false);
  assert.equal(wordsReviewed({ ...row, content_version: 1 }), false);
});

// ── Real schema: owner isolation and the read fact ─────────────────────────
let db, admin;
const A = 'aaaaaaaa-0000-4000-8000-0000000002a1', B = 'bbbbbbbb-0000-4000-8000-0000000002b2';
async function seedOwner(owner, ideas) {
  await db.query('insert into auth.users(id) values($1)', [owner]);
  await db.query("insert into public.businesses(owner_user_id,timezone) values($1,'UTC')", [owner]);
  const conv = (await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id', [owner])).rows[0].id;
  const plan = (await db.query("insert into public.marketing_plans(owner_user_id,business_id,business_goal,weekly_strategy,content_frequency,status,valid_from,valid_until) select $1,id,'Grow','Weekly','3_per_week','active','2035-03-10','2035-03-16' from public.businesses where owner_user_id=$1 returning id", [owner])).rows[0].id;
  for (const [day, reviewed, title] of ideas) {
    const row = { title, content: `${title} caption`, media_brief: null, kind: 'instagram_post', content_version: 1, content_meta: {} };
    const meta = reviewed ? { planWordsReview: { version: 1, fingerprint: wordsFingerprint(row) } } : {};
    await db.query(`insert into public.mara_drafts(owner_user_id,conversation_id,kind,channel,social_channel,social_format,title,content,content_meta,proposed_publish_at,status,source_plan_id,source_plan_item_key)
      values($1,$2,'instagram_post','instagram','instagram','post',$3,$4,$5::jsonb,$6,'draft',$7,$8)`,
    [owner, conv, title, `${title} caption`, JSON.stringify(meta), FUTURE(day), plan, `2035-03-${day}|instagram_post`]);
  }
}
test.before(async () => {
  ({ db } = await createSupabaseLite());
  await seedOwner(A, [[12, false, 'A first idea'], [13, true, 'A reviewed idea'], [14, false, 'A third idea']]);
  await seedOwner(B, [[12, false, 'B idea one'], [13, false, 'B idea two'], [14, false, 'B idea three'], [15, false, 'B idea four']]);
  admin = nativeVideoDb(db, { standalone: true });
});
test.after(async () => { await db?.close(); });

test("the real read counts only the signed-in owner's unreviewed ideas", async () => {
  const { snapshot, attention } = await loadAttention(admin, A, { now: NOW });
  assert.deepEqual(snapshot.items.map((item) => [item.concept, item.wordsReviewPending]).sort(),
    [['A first idea', true], ['A reviewed idea', false], ['A third idea', true]]);
  assert.equal(attention.counts.needsYou, 2);
  assert.ok(attention.approvals.every((entry) => entry.title.startsWith('A ') && entry.href === '/app/plan'));
  const other = await loadAttention(admin, B, { now: NOW });
  assert.equal(other.attention.counts.needsYou, 4);
  assert.ok(other.attention.approvals.every((entry) => entry.title.startsWith('B ')));
});

test('saving a review receipt refreshes the count on the next read', async () => {
  const { rows } = await db.query("select id,title,content,media_brief,kind,content_version,content_meta from public.mara_drafts where owner_user_id=$1 and title='A first idea'", [A]);
  const receipt = { planWordsReview: { version: rows[0].content_version, fingerprint: wordsFingerprint(rows[0]) } };
  await db.query('update public.mara_drafts set content_meta=$2::jsonb where id=$1', [rows[0].id, JSON.stringify(receipt)]);
  assert.equal((await loadAttention(admin, A, { now: NOW })).attention.counts.needsYou, 1);
  assert.equal((await loadAttention(admin, B, { now: NOW })).attention.counts.needsYou, 4);
});

// ── Home surface and phone ─────────────────────────────────────────────────
const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('Home wires the list from the shared model and keeps it non-dismissible', () => {
  assert.match(source('app/app/(shell)/today/page.tsx'), /needsYou=\{homeNeedsYou\(data\.attention\)\}/);
  const dashboard = source('components/voom/today/TodayDashboard.tsx');
  assert.match(dashboard, /function NeedsYouList/);
  const list = dashboard.slice(dashboard.indexOf('function NeedsYouList'), dashboard.indexOf('function Notices'));
  assert.doesNotMatch(list, /DismissibleNotice/);
  assert.doesNotMatch(list, /fetch\(|method:/);
  assert.match(source('lib/voom/attention-server.ts'), /wordsReviewPending: item\.wordsReviewPending === true/);
});

test('phone navigation keeps the five blueprint tabs', () => {
  assert.deepEqual(MOBILE_NAV.map((item) => item.id), ['home', 'plan', 'studio', 'library', 'results']);
  assert.deepEqual(PRIMARY_NAV.map((item) => item.n), ['Home', 'Plan', 'Create', 'Library', 'Results', 'Brand']);
});

/** The page as a browser receives it, after every late part has arrived. */
async function streamHome(needsYou, campaignReviews) {
  const { renderToReadableStream } = await import('react-dom/server.edge');
  const stream = await renderToReadableStream(await renderHome(needsYou, campaignReviews, (element) => element)); await stream.allReady;
  return new Response(stream).text();
}

async function renderHome(needsYou, campaignReviews, render = renderToStaticMarkup) {
  const component = await importApp('components/voom/today/TodayDashboard.tsx');
  const { Providers } = await importApp('app/app/Providers.tsx');
  const { businessRecord } = await importApp('tests/helpers/shell-surface.tsx');
  const summary = { needsApproval: [], waitingForMedia: [], failed: [], missed: [], next: null, needsPreparation: [] };
  const props = {
    firstName: 'Priya', greeting: 'Good morning', dateLabel: 'Saturday, 10 Mar 2035', weekNumber: 10,
    view: buildTodayView({ today: '2035-03-10', planValidUntil: '2035-03-16', items: [] }, summary, { gaps: [], needs: [] }),
    needsYou, campaignReviews, performance: { headline: null, measuredItems: 0, trend: null },
    metrics: buildTodayMetrics([], NOW, 'UTC'),
    ideas: [], ideaCount: 0, channels: [], automationMode: 'assisted', recent: [],
  };
  return render(h(Providers, { initialDisplayName: 'Priya', initialEmail: 'priya@example.com', initialBusiness: businessRecord() },
    h('div', { className: 'voom-shell min-h-screen bg-bg p-3 text-text' }, h(component.TodayDashboard, props))));
}

test('Home renders actionable rows, a full count and caught-up only when nothing remains', async () => {
  const busy = homeNeedsYou(model([idea('w1', { concept: 'Terrace opening day' }), idea('m', { status: 'missed', publishAt: PAST, concept: 'Missed post' }),
    ...Array.from({ length: 6 }, (_, i) => idea(`x${i}`))]));
  const html = await renderHome(busy);
  assert.match(html, /aria-labelledby="home-needs-you"/);
  assert.match(html, />8</);
  assert.match(html, /8 things need you\./);
  assert.match(html, /href="\/app\/library\?view=calendar"[^>]*>Fix/);
  assert.match(html, /href="\/app\/plan"[^>]*>Review<span class="sr-only">: Terrace opening day/);
  assert.match(html, /3 more in Plan/);
  assert.doesNotMatch(html, /all caught up/);
  const calm = await renderHome(homeNeedsYou(model([idea('w1', { wordsReviewPending: false })])));
  assert.match(calm, /You’re all caught up/);
  // A campaign waiting for review is never "caught up", and an unread one is not guessed.
  const none = homeNeedsYou(model([]));
  const waiting = await renderHome(none, [{ id: 'c1', name: 'Winter menu', waiting: 4 }]);
  assert.match(waiting, /Winter menu/); assert.match(waiting, /4 items are waiting for your review/); assert.doesNotMatch(waiting, /all caught up/);
  assert.doesNotMatch(await renderHome(none, null), /all caught up/);
  // Home never waits for campaigns: until they are read it shows the plan's list and claims nothing about them.
  const early = await renderHome(none, new Promise(() => {}));
  assert.match(early, /Nothing in your plan needs your yes right now\./); assert.doesNotMatch(early, /all caught up|couldn’t check/);
  assert.match(await renderHome(busy, new Promise(() => {})), /Terrace opening day/);
  assert.match(await streamHome(none, Promise.resolve([{ id: 'c1', name: 'Winter menu', waiting: 4 }])), /Winter menu/);
  assert.match(await streamHome(none, Promise.resolve([])), /all caught up/);
  const page = source('app/app/(shell)/today/page.tsx');
  assert.match(page, /const campaignReviews = campaignsToReview\(\);/); assert.doesNotMatch(page, /await campaignsToReview|await campaignReviews/);
  assert.ok(page.indexOf('campaignReviews = campaignsToReview()') > page.indexOf('await Promise.all('), 'read only after Home has its own data');
  const unknown = await renderHome(undefined);
  assert.doesNotMatch(unknown, /all caught up|home-needs-you/);
});

test('Home needs-you list has no horizontal overflow on phones', async (t) => {
  const html = await documentFrom(await renderHome(homeNeedsYou(model([
    idea('w1', { concept: 'A very long first-week idea title that has to truncate cleanly inside a narrow phone screen without overflow' }),
    idea('m', { status: 'missed', publishAt: PAST, concept: 'Missed post with a long name to wrap' }),
  ]))));
  let results;
  try {
    results = await measureRenderedPages([320, 390, 430].map((width) => ({ name: `${width}px`, width, height: 900, html })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return t.skip('no Chromium available for rendered layout measurement');
    throw error;
  }
  for (const result of results) {
    assert.ok(result.documentScrollWidth <= result.innerWidth, `${result.name} document overflowed`);
    const overflow = result.overflowing.filter((entry) => !/today-(spectrum|aurora|insight-glow)/.test(entry.className));
    assert.deepEqual(overflow, [], `${result.name}: ${JSON.stringify(overflow)}`);
  }
});
