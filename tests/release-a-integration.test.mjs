// Release A only: real Calendar and attention route integration. No refresh controller.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';

// ── Real workflow route with doubled loaders (attention + window logic stay real) ──

const state = { user: { id: 'owner-a' }, snapshot: null, actions: [], calls: [], failStandalone: false };
globalThis.__p1b = state;
const doubles = {
  'lib/campaign/review-counts.ts': 'export async function countCampaignItemsToReview(){throw new Error()}',
  'lib/voom/server-data.ts': 'export async function getCurrentUser(){return globalThis.__p1b.user}',
  'utils/supabase/admin.ts': 'export function createAdminClient(){return {admin:true}}',
  'lib/voom/workflow/read.ts': `export async function loadWorkflowSnapshot(admin,owner){globalThis.__p1b.calls.push(['snapshot',owner]);return globalThis.__p1b.snapshot}
    export function filterApprovalActionsForCurrentWorkflow(actions){return actions}`,
  'lib/social/server-drafts.ts': `export async function listSocialCalendarItems(admin,owner){globalThis.__p1b.calls.push(['social',owner]);return []}`,
  'lib/voom/today-schedule.ts': `export async function loadScheduledPosts(admin,owner,tz,now,window){globalThis.__p1b.calls.push(['scheduled',owner,window]);return []}
    export async function loadTodayScheduledItems(){return []}`,
  'lib/voom/approval-feed.ts': `export async function loadApprovalFeed(db,owner,pendingOnly){globalThis.__p1b.calls.push(['feed',owner,pendingOnly??false]);return globalThis.__p1b.actions}`,
  'lib/voom/calendar-standalone.ts': `export async function loadStandaloneCalendarItems(admin,owner,tz,window){globalThis.__p1b.calls.push(['standalone',owner,window]);
    if(globalThis.__p1b.failStandalone) throw new Error('calendar_standalone_read_failed');return {standaloneItems:[],savedEntries:[],truncated:false}}`,
};
registerHooks({ resolve(specifier, context, next) {
  const result = next(specifier, context);
  const hit = Object.keys(doubles).find((path) => result.url.endsWith('/' + path));
  return hit ? { url: 'data:text/javascript,' + encodeURIComponent(doubles[hit]), shortCircuit: true } : result;
} });
const { GET } = await import('../app/api/voom/workflow/route.ts');

const item = (over) => ({ draftId: 'x', channel: 'instagram', status: 'planned', statusLabel: 'Planned', concept: 'Item', publishAt: '2035-03-12T10:00:00Z',
  dayLabel: 'Tue', localTime: '2:00 PM', queueStatus: null, approvalGranted: false, approvalActionId: null, failedStage: null, ...over });
function reset() {
  state.user = { id: 'owner-a' };
  state.calls = [];
  state.failStandalone = false;
  state.snapshot = { today: '2035-03-10', timeZone: 'Asia/Dubai', planDraftIds: [], items: [
    item({ draftId: 'ig', status: 'needs_approval', approvalActionId: 'card' }),
    item({ draftId: 'li', channel: 'linkedin' }),
    item({ draftId: 'wait', status: 'waiting_for_media' }),
    item({ draftId: 'bad', status: 'failed' }),
  ] };
  state.actions = [
    { id: 'card', tool_name: 'propose_calendar_item', status: 'pending', summary: 'IG', created_at: '2035-03-09T00:00:00Z', new_value: { sourceDraftId: 'ig' } },
    { id: 'retry', tool_name: 'update_calendar_item', status: 'failed', summary: 'Retry', created_at: '2035-03-09T00:00:00Z', new_value: {} },
  ];
}
const call = (query) => GET(new Request(`http://local.test/api/voom/workflow${query}`));
const kinds = () => state.calls.map(([kind]) => kind);

test('badges: one attention model; compatibility count equals deduplicated approvals; no Calendar reads', async () => {
  reset();
  const response = await call('?view=badges');
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(body.attention.counts, { approvals: 2, mediaWaits: 1, problems: 2, needsYou: 4, scheduledNext7: null });
  assert.equal(body.pendingApprovalCount, body.attention.counts.approvals);
  assert.equal('updates' in body, false, 'the badge every page loads never waits for the bell\'s news');
  assert.ok(!kinds().includes('scheduled') && !kinds().includes('standalone') && !kinds().includes('social'));
  assert.deepEqual(state.calls.find(([kind]) => kind === 'feed'), ['feed', 'owner-a', false], 'pending and failed cards, signed-in owner only');
  assert.ok(state.calls.every(([, owner]) => owner === 'owner-a'));
  state.calls.length = 0;
  const news = await call('?view=updates');
  assert.equal(news.status, 200);
  assert.deepEqual(await news.json(), { ownerId: 'owner-a', updates: null, campaignReviews: null }, 'unreadable news is reported as missing, never as empty');
  assert.deepEqual(state.calls, [], 'and it reads none of the plan again');
});

test('calendar: bounded window reads, standalone payload, no attention work', async () => {
  reset();
  const response = await call('?view=calendar&from=2035-03-01&until=2035-04-01');
  const body = await response.json();
  assert.equal(response.status, 200);
  const window = { from: '2035-03-01', until: '2035-04-01' };
  const range = (kind) => { const { from, until } = state.calls.find(([k]) => k === kind)[2]; return { from, until }; };
  assert.deepEqual(range('scheduled'), window);
  assert.deepEqual(range('standalone'), window);
  assert.deepEqual(body.window, window);
  assert.deepEqual(body.standaloneItems, []);
  assert.equal(body.attention, undefined);
  assert.equal(body.pendingApprovalCount, null);
  assert.ok(!kinds().includes('feed'), 'the Calendar never reads the approval feed');
});

test('calendar: invalid or oversized windows are rejected before any date-ranged read', async () => {
  for (const query of ['?view=calendar&from=2035-01-01&until=2035-04-01', '?view=calendar&from=2035-03-01', '?view=calendar&from=bad&until=2035-04-01']) {
    reset();
    const response = await call(query);
    assert.equal(response.status, 400, query);
    assert.ok(!kinds().includes('scheduled') && !kinds().includes('standalone'), query);
  }
});

test('calendar: a standalone read failure fails closed with a truthful 503; signed-out callers read nothing', async () => {
  reset();
  state.failStandalone = true;
  const failed = await call('?view=calendar');
  assert.equal(failed.status, 503);
  assert.match((await failed.json()).error, /Nothing is being assumed scheduled or published/);
  reset();
  state.user = null;
  assert.equal((await call('?view=badges')).status, 401);
  assert.equal((await call('?view=updates')).status, 401);
  assert.equal(state.calls.length, 0);
});


const attention = await import("../lib/voom/attention.ts");
const source = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const transpile = (file) => ts.transpileModule(source(file), { fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function renderApprovals(props) {
  const slots = [];
  let cursor = 0;
  const hooks = { useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; } };
  const Board = function ApprovalsBoard() {};
  const Stat = function StatCard() {};
  const Header = function PageHeader() {};
  const exports = {};
  vm.runInNewContext(transpile('components/voom/operating/ApprovalsWorkspace.tsx'), { exports, Date, console, require(name) {
    if (name === 'react') return hooks;
    if (name === 'react/jsx-runtime') return jsx;
    if (name === 'next/link') return { __esModule: true, default: function Link() {} };
    if (name === 'next/navigation') return { useRouter: () => ({ refresh() {} }) };
    if (name.endsWith('/ApprovalsBoard')) return { ApprovalsBoard: Board };
    if (name.endsWith('/redesign/ui')) return { PageHeader: Header, StatCard: Stat };
    if (name.endsWith('/lib/voom/attention')) return attention;
    throw new Error('unexpected import ' + name);
  } });
  const tree = exports.ApprovalsWorkspace(props);
  const all = (node) => (Array.isArray(node) ? node.flatMap(all) : !node || typeof node !== 'object' || !node.props ? []
    : [node, ...Object.values(node.props).flatMap((v) => (v && typeof v === 'object' ? all(v) : []))]);
  const nodes = all(tree);
  const stat = (label) => nodes.find((n) => n.type === Stat && n.props.label === label)?.props.value;
  return { waiting: stat('Waiting on you'), retry: stat('Retry needed'), subtitle: nodes.find((n) => n.type === Header)?.props.subtitle, board: nodes.find((n) => n.type === Board) };
}
const card = (over) => ({ id: 'c', tool_name: 'approve_draft', summary: 'Card', old_value: null, new_value: {}, status: 'pending', result_summary: null, error_summary: null, created_at: '2035-03-09T00:00:00Z', ...over });

test('Approvals page: two failed cards about one post show "Retry needed 1"; the board still gets both cards and its handler', () => {
  const cards = [card({ id: 'f1', status: 'failed', new_value: { draftId: 'd-1' } }), card({ id: 'f2', status: 'failed', tool_name: 'update_calendar_item', new_value: { draftId: 'd-1' } })];
  const page = renderApprovals({ initial: cards });
  assert.deepEqual({ waiting: page.waiting, retry: page.retry }, { waiting: 0, retry: 1 });
  assert.match(page.subtitle, /^1 thing needs your decision/);
  assert.equal(page.board.props.items, cards, 'every individual card is still listed, unchanged');
  assert.equal(typeof page.board.props.onDecision, 'function', 'the existing decision handler is still wired');
  assert.equal(typeof page.board.props.setItems, 'function');
});

test('Approvals page: a failed and a pending card about one post count once, as the problem (same as the bell)', () => {
  const cards = [card({ id: 'p1', new_value: { draftId: 'd-1' } }), card({ id: 'f1', status: 'failed', new_value: { draftId: 'd-1' } }), card({ id: 'p2', new_value: { draftId: 'd-2' } })];
  const page = renderApprovals({ initial: cards });
  assert.deepEqual({ waiting: page.waiting, retry: page.retry }, { waiting: 1, retry: 1 });
  const bell = attention.buildAttention({ planItems: [], decisions: cards.map((c) => attention.toAttentionDecision(c)) });
  assert.deepEqual({ approvals: bell.counts.approvals, problems: bell.counts.problems }, { approvals: page.waiting, problems: page.retry });
  assert.equal(page.board.props.items.length, 3, 'all three cards remain individually available');
});

test('Approvals page: plan items reviewed in their own editor count once with their cards (badge = "Waiting on you")', () => {
  const planItems = [
    { draftId: 'p-1', channel: 'instagram', status: 'needs_approval', statusLabel: 'Needs approval', concept: 'P1', publishAt: '2099-01-01T10:00:00Z', approvalActionId: 'a1', queueStatus: null, approvalGranted: false, failedStage: null },
    { draftId: 'li', channel: 'linkedin', status: 'planned', statusLabel: 'Draft', concept: 'LI', publishAt: '2099-01-02T10:00:00Z', approvalActionId: null, queueStatus: null, approvalGranted: false, failedStage: null },
  ];
  const cards = [card({ id: 'a1', tool_name: 'propose_calendar_item', new_value: { sourceDraftId: 'p-1' } }), card({ id: 'a2', new_value: { draftId: 'p-1' } })];
  const page = renderApprovals({ initial: cards, attentionPlanItems: planItems });
  const shared = attention.buildAttention({ planItems, decisions: cards.map((c) => attention.toAttentionDecision(c)) });
  assert.equal(page.waiting, shared.counts.approvals);
  assert.equal(page.waiting, 2, 'P1 (two cards) once + the LinkedIn post');
});


test('Wave 0 retains Release A navigation and refresh boundaries without Release B infrastructure', async () => {
  // The shell has since been redesigned, so its boundaries are checked rather than its bytes.
  const nav = await import('../components/voom/shell/nav.ts');
  assert.deepEqual(nav.PRIMARY_NAV.map((item) => [item.id, item.n]), [['home', 'Home'], ['plan', 'Plan'], ['studio', 'Create'], ['library', 'Library'], ['results', 'Results'], ['brand', 'Brand']]);
  assert.deepEqual(nav.UTILITY_NAV.map((item) => [item.id, item.n]), [['connections', 'Channels'], ['settings', 'Settings']]);
  assert.deepEqual(nav.MOBILE_NAV.map((item) => item.id), ['home', 'plan', 'studio', 'library', 'results']);
  assert.match(source('components/voom/shell/BottomBar.tsx'), /MOBILE_NAV\.map\(/);
  assert.match(source('components/voom/shell/Sidebar.tsx'), /navFor\(/);
  const layout = source('app/app/(shell)/layout.tsx');
  assert.match(layout, /const business = await getBusinessRecord\(\);\s*if \(!business \|\| !business\.onboarding_completed\) \{\s*redirect\("\/app\/onboarding"\);\s*\}/);
  assert.match(layout, /return <AppShell discovery=\{discovery\}>\{children\}<\/AppShell>;/);
  for (const file of ['app/app/(shell)/layout.tsx', 'components/voom/shell/Sidebar.tsx', 'components/voom/shell/BottomBar.tsx', 'components/voom/shell/nav.ts'])
    assert.doesNotMatch(source(file), /router\.refresh|RefreshOnDataChanged|CrossTabSync|location\.reload/, `${file} starts no refresh of its own`);
  // Wave 0 intentionally changes editor/schedule handlers, Plan attention reads
  // and the auth boundary. Behavioral tests cover these changes; their
  // behavior is covered by customer-editor-safety and wave0-attention-account.
  // Router refresh remains owned by the original shell layout.
  assert.match(source('components/voom/operating/ApprovalsWorkspace.tsx'), /onDecision=\{\(\) => router\.refresh\(\)\}/);
  assert.match(source('app/app/(shell)/calendar/page.tsx'), /onChanged=\{\(\) => void load\(\)\}/);
  const { existsSync } = await import('node:fs');
  for (const file of ['lib/voom/data-changed.ts','lib/voom/plan-loader.ts','lib/voom/plan-workspace-data.ts','lib/voom/cross-tab.ts',
    'components/voom/shell/CrossTabSync.tsx','components/voom/shell/RefreshOnDataChanged.tsx']) assert.equal(existsSync(new URL('../'+file,import.meta.url)),false,file);
});
