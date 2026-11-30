// Phase 1B-3: one owner-scoped attention model for every surface.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createSupabaseLite } from './helpers/pglite-supabase.mjs';
import { nativeVideoDb } from './helpers/native-video-db.mjs';

const { buildAttention, toAttentionDecision, approvalsSummary, limitAttention } = await import('../lib/voom/attention.ts');
const { attentionFromReads, attentionDecisions, attentionPlanFacts, loadAttention } = await import('../lib/voom/attention-server.ts');
const { buildTodayView } = await import('../lib/voom/today-view.ts');

const NOW = new Date('2035-03-10T08:00:00.000Z');
const FUTURE = '2035-03-12T10:00:00.000Z';
const PAST = '2035-03-09T10:00:00.000Z';
const plan = (over = {}) => ({ draftId: 'p-1', channel: 'instagram', status: 'planned', statusLabel: 'Planned', concept: 'Plan item',
  publishAt: FUTURE, dayLabel: 'Tue', localTime: '2:00 PM', queueStatus: null, approvalGranted: false, approvalActionId: null, failedStage: null, ...over });
const decision = (over = {}) => ({ id: 'a-1', status: 'pending', toolName: 'approve_draft', draftId: null, title: 'Decide', createdAt: '2035-03-09T00:00:00Z', ...over });
const model = (planItems, decisions = [], extra = {}) => buildAttention({ planItems, decisions, now: NOW, ...extra });
const where = (summary, key) => ['approvals', 'mediaWaits', 'problems'].filter((c) => summary[c].some((e) => e.key === key));

// ── Category assignment ───────────────────────────────────────────────────

test('every workflow status maps to exactly one category or none', () => {
  const expected = {
    needs_approval: 'approvals', ready_for_review: 'approvals',
    generating: 'mediaWaits', waiting_for_media: 'mediaWaits', media_delayed: 'mediaWaits',
    failed: 'problems', missed: 'problems', media_timed_out: 'problems',
    planned: null, needs_content: null, approved: null, needs_connection: null, ready_to_schedule: null,
    scheduled: null, publishing: null, published: null,
  };
  for (const [status, category] of Object.entries(expected)) {
    const summary = model([plan({ draftId: status, status })]);
    assert.deepEqual(where(summary, `draft:${status}`), category ? [category] : [], status);
  }
});

test('a post the owner rejected is a completed decision, not a problem', () => {
  const summary = model([plan({ status: 'failed', failedStage: 'rejected' })]);
  assert.equal(summary.counts.problems, 0);
});

test('media waits are never counted as something the owner must do', () => {
  const summary = model([plan({ draftId: 'm', status: 'waiting_for_media' }), plan({ draftId: 'd', status: 'media_delayed' }), plan({ draftId: 'x', status: 'needs_approval' })]);
  assert.equal(summary.counts.mediaWaits, 2);
  assert.equal(summary.counts.needsYou, 1);
  assert.equal(summary.counts.scheduledNext7, null, 'scheduled is only ever passed through from the eligible job read');
  assert.equal(model([], [], { scheduledNext7: 4 }).counts.scheduledNext7, 4);
});

// ── LinkedIn ──────────────────────────────────────────────────────────────

test('a planned LinkedIn post awaiting explicit approval is an approval that opens the LinkedIn editor', () => {
  const summary = model([plan({ draftId: 'li', channel: 'linkedin', statusLabel: 'Draft — explicit LinkedIn approval required' })]);
  assert.equal(summary.counts.approvals, 1);
  assert.equal(summary.approvals[0].href, '/app/linkedin?draft=li');
  assert.equal(summary.approvals[0].actionId, null);
});

test('LinkedIn label: a FUTURE planned post keeps its own label; only a passed one says "Suggested time passed"', () => {
  const draftLabel = 'Draft — explicit LinkedIn approval required';
  const future = model([plan({ draftId: 'li', channel: 'linkedin', statusLabel: draftLabel, publishAt: '2035-03-10T08:01:00.000Z' })]);
  assert.equal(future.approvals[0].statusLabel, draftLabel, 'one minute ahead: still an approval with truthful wording');
  assert.doesNotMatch(future.approvals[0].statusLabel + future.approvals[0].reason, /passed/);
  const past = model([plan({ draftId: 'li', channel: 'linkedin', statusLabel: draftLabel, publishAt: '2035-03-10T07:59:00.000Z' })]);
  assert.equal(past.problems[0].statusLabel, 'Suggested time passed');
  assert.match(past.problems[0].reason, /suggested time passed without approval/);
  assert.equal(past.problems[0].href, '/app/linkedin?draft=li');
  const exactlyNow = model([plan({ draftId: 'li', channel: 'linkedin', statusLabel: draftLabel, publishAt: NOW.toISOString() })]);
  assert.equal(exactlyNow.problems[0]?.statusLabel, 'Suggested time passed', 'the boundary instant counts as passed (same rule as the category)');
});

test('LinkedIn label: business-timezone midnight does not decide "passed" — the instant does', () => {
  // 2035-03-10T20:00Z is 00:00 on 11 March in Asia/Dubai (UTC+4): a different
  // local day from the UTC date, so a date-only comparison would disagree.
  const atMidnightDubai = '2035-03-10T20:00:00.000Z';
  const before = buildAttention({ planItems: [plan({ draftId: 'li', channel: 'linkedin', statusLabel: 'Draft', publishAt: atMidnightDubai, dayLabel: 'Tomorrow', localTime: '12:00 AM' })],
    decisions: [], now: new Date('2035-03-10T19:59:59.000Z') });
  assert.equal(before.counts.approvals, 1);
  assert.equal(before.approvals[0].statusLabel, 'Draft');
  assert.equal(before.approvals[0].dayLabel, 'Tomorrow', 'business-timezone display facts pass through unchanged');
  const after = buildAttention({ planItems: [plan({ draftId: 'li', channel: 'linkedin', statusLabel: 'Draft', publishAt: atMidnightDubai })],
    decisions: [], now: new Date('2035-03-10T20:00:01.000Z') });
  assert.equal(after.counts.problems, 1);
  assert.equal(after.problems[0].statusLabel, 'Suggested time passed');
});

test('LinkedIn label fix leaves counts, categories and deduplication unchanged', () => {
  const items = [plan({ draftId: 'li-future', channel: 'linkedin', publishAt: FUTURE }), plan({ draftId: 'li-past', channel: 'linkedin', publishAt: PAST })];
  const summary = model(items, [decision({ id: 'card', draftId: 'li-future' })]);
  assert.deepEqual({ a: summary.counts.approvals, p: summary.counts.problems, n: summary.counts.needsYou }, { a: 1, p: 1, n: 2 });
  assert.equal(summary.approvals[0].key, 'draft:li-future');
  assert.equal(summary.approvals[0].actionId, 'card', 'the decision card still merges into the post');
  assert.equal(summary.problems[0].key, 'draft:li-past');
});

test('LinkedIn: approved, queued or past-due posts are not pending approvals', () => {
  assert.equal(model([plan({ channel: 'linkedin', approvalGranted: true })]).counts.approvals, 0);
  assert.equal(model([plan({ channel: 'linkedin', status: 'scheduled', queueStatus: 'scheduled' })]).counts.approvals, 0);
  assert.equal(model([plan({ channel: 'linkedin', queueStatus: 'cancelled' })]).counts.approvals, 0);
  const past = model([plan({ channel: 'linkedin', publishAt: PAST })]);
  assert.equal(past.counts.approvals, 0);
  assert.equal(past.counts.problems, 1, 'a suggested time that passed without approval is a missed slot');
  const reconnect = model([plan({ channel: 'linkedin', status: 'failed', queueStatus: 'permission_required' })]);
  assert.equal(reconnect.counts.problems, 1);
});

test('a MARA card about a LinkedIn post and the post itself count once', () => {
  const summary = model([plan({ draftId: 'li', channel: 'linkedin' })], [decision({ draftId: 'li' })]);
  assert.equal(summary.counts.approvals, 1);
  assert.equal(summary.approvals[0].actionId, 'a-1');
});

// ── Identity and deduplication ────────────────────────────────────────────

test('a plan item and its approval card count once and keep the card id', () => {
  const summary = model([plan({ status: 'needs_approval', approvalActionId: 'card-1' })],
    [decision({ id: 'card-1', toolName: 'propose_calendar_item', draftId: 'p-1' })]);
  assert.equal(summary.counts.approvals, 1);
  assert.equal(summary.approvals[0].key, 'draft:p-1');
  assert.equal(summary.approvals[0].actionId, 'card-1');
  assert.equal(summary.approvals[0].title, 'Plan item', 'plan facts are kept');
});

test('several decisions about one post count once; decisions without a post keep their own identity', () => {
  const summary = model([], [decision({ id: 'a', draftId: 'x' }), decision({ id: 'b', draftId: 'x', toolName: 'choose_reel_production' }), decision({ id: 'c' }), decision({ id: 'd' })]);
  assert.deepEqual(summary.approvals.map((e) => e.key).sort(), ['decision:c', 'decision:d', 'draft:x']);
});

test('when one post qualifies twice the more urgent category wins, counted once', () => {
  const summary = model([plan({ status: 'failed' })], [decision({ draftId: 'p-1' })]);
  assert.deepEqual(where(summary, 'draft:p-1'), ['problems']);
  assert.equal(summary.counts.needsYou, 1);
  const waiting = model([plan({ status: 'waiting_for_media' })], [decision({ draftId: 'p-1', toolName: 'choose_reel_production' })]);
  assert.deepEqual(where(waiting, 'draft:p-1'), ['approvals'], 'a real decision outranks a media wait');
});

test('a fresher plan item supersedes a stale plan approval card, but not other decisions', () => {
  const stale = model([plan({ status: 'approved', approvalActionId: null })], [decision({ id: 'card-1', toolName: 'propose_calendar_item', draftId: 'p-1' })]);
  assert.equal(stale.counts.approvals, 0);
  const reel = model([plan({ status: 'approved' })], [decision({ toolName: 'choose_reel_production', draftId: 'p-1' })]);
  assert.equal(reel.counts.approvals, 1);
});

test('decision status: pending is an approval, failed is a problem, history is ignored', () => {
  const summary = model([], [decision({ id: 'p' }), decision({ id: 'f', status: 'failed' }), decision({ id: 'e', status: 'confirmed' }), decision({ id: 'r', status: 'cancelled' }), decision({ id: 'x', status: 'executing' })]);
  assert.equal(summary.counts.approvals, 1);
  assert.equal(summary.counts.problems, 1);
  assert.equal(summary.problems[0].statusLabel, 'Retry needed');
});

// ── Standalone drafts ─────────────────────────────────────────────────────

test('ordinary standalone drafts never count; an explicit pending decision about one counts once', () => {
  // Standalone drafts are not an input: with no plan item and no card, nothing counts.
  assert.equal(model([], []).counts.needsYou, 0);
  const decided = model([], [decision({ id: 'card', draftId: 'standalone-1' }), decision({ id: 'card2', draftId: 'standalone-1' })]);
  assert.equal(decided.counts.approvals, 1);
});

test('decision rows are reduced to ids and a short title; arguments and content never leave the server', () => {
  const reduced = toAttentionDecision({ id: 7, status: 'pending', tool_name: 'approve_draft', summary: 'Approve post', created_at: '2035-03-09T00:00:00Z',
    new_value: { draftId: 'd-9', content: 'SECRET CAPTION', token: 'x' }, sanitized_arguments: { content: 'SECRET' } });
  assert.deepEqual(reduced, { id: '7', status: 'pending', toolName: 'approve_draft', draftId: 'd-9', title: 'Approve post', createdAt: '2035-03-09T00:00:00Z' });
  assert.doesNotMatch(JSON.stringify(reduced), /SECRET|token/);
});

// ── Same numbers on every surface ─────────────────────────────────────────

const snapshot = {
  today: '2035-03-10', timeZone: 'Asia/Dubai', planDraftIds: ['ig-card', 'ig-review', 'li', 'media', 'failed', 'far'],
  items: [
    plan({ draftId: 'ig-card', status: 'needs_approval', approvalActionId: 'card-ig', publishAt: '2035-03-11T10:00:00Z' }),
    plan({ draftId: 'ig-review', status: 'ready_for_review', publishAt: '2035-03-11T12:00:00Z' }),
    plan({ draftId: 'li', channel: 'linkedin', publishAt: '2035-03-12T09:00:00Z' }),
    plan({ draftId: 'media', status: 'waiting_for_media', publishAt: '2035-03-13T10:00:00Z' }),
    plan({ draftId: 'failed', status: 'failed', publishAt: '2035-03-13T12:00:00Z' }),
    plan({ draftId: 'far', status: 'missed', publishAt: '2035-03-30T12:00:00Z', localDate: '2035-03-30' }),
  ],
};
const actions = [
  { id: 'card-ig', tool_name: 'propose_calendar_item', status: 'pending', summary: 'Approve IG', created_at: '2035-03-09T00:00:00Z', new_value: { sourceDraftId: 'ig-card' } },
  { id: 'card-li', tool_name: 'approve_draft', status: 'pending', summary: 'LinkedIn card', created_at: '2035-03-09T00:00:00Z', new_value: { draftId: 'li' } },
  { id: 'reel', tool_name: 'choose_reel_production', status: 'pending', summary: 'Reel choice', created_at: '2035-03-09T01:00:00Z', new_value: { draftId: 'reel-x' } },
  { id: 'broken', tool_name: 'update_calendar_item', status: 'failed', summary: 'Retry', created_at: '2035-03-09T02:00:00Z', new_value: {} },
  { id: 'done', tool_name: 'approve_draft', status: 'confirmed', summary: 'Old', created_at: '2035-03-01T00:00:00Z', new_value: { draftId: 'ig-review' } },
];

test('badge, bell, Home, Marketing Plan and Approvals show the same numbers for one owner state', () => {
  const server = attentionFromReads(snapshot, actions, null, NOW);
  // approvals: ig-card(+card), ig-review, li(+card), reel-x  → 4; problems: failed, far, broken → 3; media: 1
  assert.deepEqual(server.counts, { approvals: 4, mediaWaits: 1, problems: 3, needsYou: 7, scheduledNext7: null });

  // Badge / bell (workflow route): pendingApprovalCount and counts come from the same object.
  const limited = limitAttention(server);
  assert.equal(limited.counts.approvals, server.approvals.length);
  assert.equal(limited.counts.needsYou, limited.approvals.length + limited.problems.length);

  // Home: the Today attention card reads the same counts.
  const summary = { needsApproval: [], waitingForMedia: [], failed: [], missed: [], needsPreparation: [], next: null,
    pendingDecisionCount: server.counts.approvals, problemCount: server.counts.problems, mediaWaitCount: server.counts.mediaWaits };
  const home = buildTodayView({ ...snapshot, items: [] }, summary, null, []);
  assert.equal(home.attention.detail, '3 items stopped safely and can be reviewed.');
  const homeApprovals = buildTodayView({ ...snapshot, items: [] }, { ...summary, problemCount: 0, mediaWaitCount: 0 }, null, []);
  assert.equal(homeApprovals.attention.title, '4 items need your approval');

  // Marketing Plan: a 7-day view plus the out-of-horizon facts recomputes the same counts.
  const inView = snapshot.items.filter((item) => item.draftId !== 'far');
  const outside = snapshot.items.filter((item) => item.draftId === 'far').map(attentionPlanFacts);
  const planCounts = buildAttention({ planItems: [...outside, ...inView], decisions: attentionDecisions(actions, snapshot), now: NOW }).counts;
  assert.deepEqual(planCounts, server.counts);

  // Approvals: the live cards and the plan facts through the same model = the same approvals count;
  // "Retry needed" is the model's problem that came from a failed card.
  const approvals = approvalsSummary({ cards: actions, planItems: snapshot.items.map(attentionPlanFacts), now: NOW });
  assert.equal(approvals.waiting, server.counts.approvals);
  assert.equal(approvals.retry, 1, 'the failed "broken" card; failed and missed posts without a card are not card retries');
  assert.deepEqual(approvals.elsewhere.map((entry) => entry.key), ['draft:ig-review']);
});

// ── Approvals summary: shared identity and precedence (independent review fix) ──

const card = (over = {}) => ({ id: 'c-1', tool_name: 'approve_draft', status: 'pending', summary: 'Card', created_at: '2035-03-09T00:00:00Z', new_value: {}, ...over });

test('Approvals: two failed cards about the same post count as ONE problem (and one "Retry needed")', () => {
  const cards = [card({ id: 'f1', status: 'failed', new_value: { draftId: 'd-1' } }), card({ id: 'f2', status: 'failed', tool_name: 'update_calendar_item', new_value: { draftId: 'd-1' } })];
  const summary = approvalsSummary({ cards, planItems: [], now: NOW });
  assert.deepEqual({ waiting: summary.waiting, retry: summary.retry }, { waiting: 0, retry: 1 });
  const bell = buildAttention({ planItems: [], decisions: cards.map((c) => toAttentionDecision(c)), now: NOW });
  assert.equal(bell.counts.problems, summary.retry, 'same number as the bell and badge model');
});

test('Approvals: a failed and a pending card about the same post follow the shared precedence (the problem wins, counted once)', () => {
  const cards = [card({ id: 'p1', status: 'pending', new_value: { draftId: 'd-1' } }), card({ id: 'f1', status: 'failed', tool_name: 'update_calendar_item', new_value: { draftId: 'd-1' } })];
  const summary = approvalsSummary({ cards, planItems: [], now: NOW });
  assert.deepEqual({ waiting: summary.waiting, retry: summary.retry }, { waiting: 0, retry: 1 }, 'not "1 waiting + 1 retry" for one post');
  const shared = buildAttention({ planItems: [], decisions: cards.map((c) => toAttentionDecision(c)), now: NOW });
  assert.deepEqual({ approvals: shared.counts.approvals, problems: shared.counts.problems }, { approvals: summary.waiting, problems: summary.retry });
  // Order of the cards does not matter.
  const reversed = approvalsSummary({ cards: [...cards].reverse(), planItems: [], now: NOW });
  assert.deepEqual({ waiting: reversed.waiting, retry: reversed.retry }, { waiting: 0, retry: 1 });
});

test('Approvals: separate posts and post-less cards keep their own identity', () => {
  const cards = [
    card({ id: 'p1', new_value: { draftId: 'd-1' } }), card({ id: 'p2', new_value: { draftId: 'd-1' }, tool_name: 'choose_reel_production' }),
    card({ id: 'p3', new_value: { draftId: 'd-2' } }), card({ id: 'loose' }),
    card({ id: 'f1', status: 'failed', new_value: { draftId: 'd-3' } }), card({ id: 'f-loose', status: 'failed' }),
    card({ id: 'old', status: 'confirmed', new_value: { draftId: 'd-4' } }),
  ];
  const summary = approvalsSummary({ cards, planItems: [], now: NOW });
  assert.deepEqual({ waiting: summary.waiting, retry: summary.retry }, { waiting: 3, retry: 2 });
});

test('Approvals: a failed card about a post that is itself a problem is one retry; plan-only problems are not card retries', () => {
  const planItems = [plan({ draftId: 'd-1', status: 'failed' }), plan({ draftId: 'd-2', status: 'missed' })];
  const summary = approvalsSummary({ cards: [card({ id: 'f1', status: 'failed', new_value: { draftId: 'd-1' } })], planItems, now: NOW });
  assert.equal(summary.retry, 1);
  assert.equal(summary.waiting, 0);
});

test('Approvals summary is pure: it never changes the cards, their status or their order', () => {
  const cards = [card({ id: 'p1', new_value: { draftId: 'd-1' } }), card({ id: 'f1', status: 'failed', new_value: { draftId: 'd-1' } })];
  const before = JSON.stringify(cards);
  approvalsSummary({ cards, planItems: [plan({ draftId: 'd-1', status: 'needs_approval' })], now: NOW });
  assert.equal(JSON.stringify(cards), before);
});

// ── Owner isolation and read failures (local PGlite, real schema) ─────────

let db, admin;
const A = 'aaaaaaaa-0000-4000-8000-0000000001b3', B = 'bbbbbbbb-0000-4000-8000-0000000001b3';
test.before(async () => {
  ({ db } = await createSupabaseLite());
  for (const id of [A, B]) {
    await db.query('insert into auth.users(id) values($1)', [id]);
    await db.query("insert into public.businesses(owner_user_id,timezone) values($1,'Asia/Dubai')", [id]);
    const conv = (await db.query('insert into public.mara_conversations(owner_user_id) values($1) returning id', [id])).rows[0].id;
    for (const [tool, status] of [['approve_draft', 'pending'], ['update_calendar_item', 'failed'], ['approve_draft', 'confirmed']]) {
      await db.query(`insert into public.mara_pending_actions(owner_user_id,conversation_id,tool_name,sanitized_arguments,new_value,summary,status,idempotency_key)
        values($1,$2,$3,'{}'::jsonb,'{}'::jsonb,$4,$5,gen_random_uuid()::text)`, [id, conv, tool, `${id === A ? 'A' : 'B'} ${tool}`, status]);
    }
  }
  admin = nativeVideoDb(db, { standalone: true });
});
test.after(async () => { await db?.close(); });

test('loadAttention reads only the signed-in owner\'s rows', async () => {
  const { attention } = await loadAttention(admin, A, { now: NOW });
  assert.equal(attention.counts.approvals, 1);
  assert.equal(attention.counts.problems, 1);
  const titles = [...attention.approvals, ...attention.problems].map((entry) => entry.title);
  assert.ok(titles.every((title) => title.startsWith('A ')), titles.join(', '));
});

test('loadAttention fails closed when a read fails (no guessed counts)', async () => {
  const failing = { ...admin, from(name) {
    const chain = admin.from(name);
    if (name !== 'mara_pending_actions') return chain;
    const broken = new Proxy(chain, { get(target, key) {
      if (key === 'then') return (resolve) => resolve({ data: null, error: { message: 'read failed' } });
      const value = target[key];
      return typeof value === 'function' ? () => broken : value;
    } });
    return broken;
  } };
  await assert.rejects(loadAttention(failing, A, { now: NOW }));
});

// ── Wiring ────────────────────────────────────────────────────────────────

const source = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('every surface reads the one model; pendingApprovalCount stays as a compatibility field', () => {
  const route = source('app/api/voom/workflow/route.ts');
  assert.match(route, /attentionFromReads\(snapshot, actions\)/);
  assert.match(route, /pendingApprovalCount = attention \? attention\.counts\.approvals : null/);
  assert.match(route, /pendingApprovalCount, attention\b/);
  assert.match(source('lib/voom/operating-data.ts'), /const attention = attentionFromReads\(snapshot, actions\)/);
  assert.match(source('components/voom/shell/Topbar.tsx'), /workflowCountStore\.subscribe\(ownerId, listener\)/);
  assert.match(source('lib/voom/workflow-counts.ts'), /value = \{ attention: counts\.needsYou, approvals: counts\.approvals \}/);
  assert.match(source('components/voom/modals/NotificationsModal.tsx'), /fetch\("\/api\/voom\/workflow\?view=badges"/);
  assert.match(source('components/voom/operating/PlanWorkspace.tsx'), /buildAttention\(\{/);
  assert.match(source('components/voom/operating/ApprovalsWorkspace.tsx'), /approvalsSummary\(\{ cards: items, planItems: attentionPlanItems \}\)/);
});

test('the attention modules only read', () => {
  for (const file of ['lib/voom/attention.ts', 'lib/voom/attention-server.ts']) {
    assert.doesNotMatch(source(file), /\.(insert|update|upsert|delete|rpc)\(/, file);
  }
});
