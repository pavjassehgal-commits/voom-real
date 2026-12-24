// Production QA 2026-12-13 fixes (F1–F6): wording, dialog accessibility,
// greeting name, channel count, YouTube notice and billing/Instagram copy.
import './helpers/server-only-shim.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { RenderedSurfaceUnavailable, documentFrom, importApp, measureRenderedPages, react, renderToStaticMarkup, withClientBundle } from './helpers/rendered-surface.mjs';
import { buildClientBundle } from './helpers/client-bundle.mjs';

const { createElement: h } = react;
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

async function renderInShell(node) {
  const { Providers } = await importApp('app/app/Providers.tsx');
  const { businessRecord } = await importApp('tests/helpers/shell-surface.tsx');
  return renderToStaticMarkup(h(Providers, { initialDisplayName: 'Priya', initialEmail: 'priya@example.com', initialBusiness: businessRecord() }, node));
}

// ── F1 · MARA attention summary ─────────────────────────────────────────────
async function renderMara(overrides = {}) {
  const { MaraOverview } = await importApp('components/voom/mara/MaraOverview.tsx');
  const days = Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${String(13 + i).padStart(2, '0')}`, gap: i === 0, items: [] }));
  return renderInShell(h(MaraOverview, {
    mode: 'manual', planId: 'free', timeZone: 'Asia/Dubai', modeConfirmed: true, modeStatus: 'Manual', effectiveMode: 'manual',
    pending: [], mediaActiveCount: 0, credits: { remaining: 0, total: 0 }, gapDates: ['2026-12-13', '2026-12-15', '2026-12-18'],
    disconnected: [], insights: [], days, knows: [], allowAutomaticPaidMedia: false, monthlyMediaBudgetUsd: 0, activity: [], ...overrides,
  }));
}

test('F1: the decision summary says "to review", never "waiting", and Waiting on you stays approvals-only', async () => {
  const html = await renderMara();
  assert.match(html, />1 to review</);
  assert.doesNotMatch(html, /\d+ waiting</);
  assert.match(html, />0<\/[^>]+>[\s\S]{0,400}Waiting on you/, 'the stat card still counts approvals only');
  const withApproval = await renderMara({ pending: [{ id: 'a1', summary: 'Approve the Monday post', reason: null }] });
  assert.match(withApproval, />2 to review</, 'one approval plus the open-dates card');
  const empty = await renderMara({ gapDates: [] });
  assert.match(empty, />0 to review</);
  assert.match(empty, /Nothing needs you right now/);
});

// ── F3 · Saved-name greeting and phone wrapping ─────────────────────────────
test('F3: Home greets with the saved name, else a clean email prefix, else "there"', async () => {
  const { greetingName } = await import('../lib/voom/greeting-name.ts');
  assert.equal(greetingName('Tester', 'alexmorgan+qa@example.com'), 'Tester');
  assert.equal(greetingName('  Priya Shah  ', 'x@y.com'), 'Priya', 'first word of the saved name');
  assert.equal(greetingName('', 'alexmorgan+qa@example.com'), 'Alexmorgan', 'the +alias never reaches the greeting');
  assert.equal(greetingName(null, 'jane.doe@example.com'), 'Jane');
  assert.equal(greetingName(null, '_x@example.com'), 'X', 'leading separators are skipped');
  assert.equal(greetingName('   ', null), 'there');
  assert.equal(greetingName(null, null), 'there');
  const page = source('app/app/(shell)/today/page.tsx');
  assert.match(page, /greetingName\(profile\?\.display_name, data\.user\.email\)/);
  assert.match(page, /getProfileRecord\(\)\.catch\(\(\) => null\)/, 'a profile read failure never breaks Home');
  assert.doesNotMatch(page, /readDisplayName/);
});

test('F3: the greeting heading wraps long names on phones', () => {
  const dashboard = source('components/voom/today/TodayDashboard.tsx');
  assert.match(dashboard, /<h1 className="break-words [^"]*\[overflow-wrap:anywhere\]">\s*\{greeting\}, \{firstName\}/);
});

// ── F4 · Connected-channel count matches the Channels screen ───────────────
test('F4: the sidebar counts the same four channels as the Channels screen', async () => {
  const sidebar = source('components/voom/shell/Sidebar.tsx');
  const routes = [...sidebar.matchAll(/readStatus\("\/api\/integrations\/([a-z]+)\/status"/g)].map((m) => m[1]);
  const readiness = source('lib/social/readiness.ts');
  const order = JSON.parse(readiness.match(/SOCIAL_CHANNEL_READINESS_ORDER[^=]*=\s*(\[[^\]]+\])/)[1].replace(/'/g, '"'));
  assert.deepEqual(routes, order, 'one status read per Channels-screen channel, in the same order');
  // Track A integration: the total follows the Channels screen's YouTube rule (shared helper).
  assert.match(sidebar, /sidebarChannelCount\(statuses, youTubeSelected\)/);
  assert.match(source('components/voom/shell/channel-count.ts'), /\[statuses\.instagram, statuses\.tiktok, \.\.\.\(showYouTube \? \[statuses\.youtube\] : \[\]\), statuses\.linkedin\]/);
  assert.match(sidebar, /readStatus\("\/api\/integrations\/tiktok\/status", "video\.publish"\)/, 'TikTok publish-scope rule unchanged');
  assert.match(sidebar, /readStatus\("\/api\/integrations\/youtube\/status", "https:\/\/www\.googleapis\.com\/auth\/youtube\.upload"\)/, 'YouTube upload-scope rule unchanged');
  assert.doesNotMatch(sidebar, /from "@\/lib\/social\/readiness"/, 'the client sidebar never imports the server readiness module');
  const linkedin = source('app/api/integrations/linkedin/status/route.ts');
  assert.match(linkedin, /json\(\{connection:await getLinkedInConnection\(/, 'LinkedIn status returns { connection }');
  assert.match(source('lib/linkedin/data.ts'), /connected: data\.status === "connected" && valid && data\.scopes\.includes\("w_member_social"\)/);
});

// ── F6 · Billing date format and Instagram wording ──────────────────────────
test('F6: the billing period uses the app-wide day-first format on UTC month boundaries', () => {
  const settings = source('app/app/(shell)/settings/page.tsx');
  assert.doesNotMatch(settings, /toLocaleDateString\(\)/, 'no server-locale dates');
  assert.doesNotMatch(settings, /toLocaleDateString\("en-US"/);
  const fmt = (iso, opts) => new Date(iso).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
  assert.equal(fmt('2026-12-01T00:00:00.000Z', { day: 'numeric', month: 'short', year: 'numeric' }), '1 Dec 2026');
  assert.equal(fmt('2027-01-01T00:00:00.000Z', { day: 'numeric', month: 'long' }), '1 January');
  assert.match(settings, /period from \{new Date\(creditSummary\.periodStart\)\.toLocaleDateString\("en-GB", \{ timeZone: "UTC", day: "numeric", month: "short", year: "numeric" \}\)\}/);
});

test('F6: Instagram page wording only — the connect flow is untouched', () => {
  const page = source('app/app/(shell)/instagram/page.tsx');
  assert.doesNotMatch(page, /What she never does|future publishing/);
  assert.match(page, />What MARA never does</);
  assert.match(page, /to publish posts, Reels and Stories and read their insights\./);
});

// ── F2 · Dialog, mobile drawer and account menu keyboard accessibility ──────
test('F2: focus-trap helpers wrap at both ends and honour only plain Escape', async () => {
  const { nextFocusIndex, isPlainEscape } = await import('../lib/voom/focus-trap.ts');
  assert.equal(nextFocusIndex(2, 3, false), 0, 'Tab on the last control wraps to the first');
  assert.equal(nextFocusIndex(0, 3, true), 2, 'Shift+Tab on the first control wraps to the last');
  assert.equal(nextFocusIndex(-1, 3, false), 0);
  assert.equal(nextFocusIndex(-1, 3, true), 2);
  assert.equal(nextFocusIndex(0, 0, false), -1);
  assert.equal(isPlainEscape({ key: 'Escape', defaultPrevented: false, isComposing: false }), true);
  assert.equal(isPlainEscape({ key: 'Escape', defaultPrevented: true, isComposing: false }), false, 'a nested control already handled it');
  assert.equal(isPlainEscape({ key: 'Escape', defaultPrevented: false, isComposing: true }), false, 'IME composition is never interrupted');
  assert.equal(isPlainEscape({ key: 'Enter', defaultPrevented: false, isComposing: false }), false);
});

test('F2: the shared header names the close button and the shell exposes the editor opt-out', async () => {
  const { ModalHead, ModalShell } = await importApp('components/voom/ui/Modal.tsx');
  const head = renderToStaticMarkup(h(ModalHead, { title: 'Add contact', onClose() {} }));
  assert.match(head, /<button[^>]*aria-label="Close"[^>]*data-modal-close=""/);
  assert.match(renderToStaticMarkup(h(ModalShell, { escapeToClose: false }, 'x')), /data-escape-close="false"/);
  assert.doesNotMatch(renderToStaticMarkup(h(ModalShell, {}, 'x')), /data-escape-close/, 'ordinary dialogs close on Escape by default');
});

test('F2: exactly the five content editors opt out of Escape; ordinary dialogs do not', () => {
  const editors = ['components/voom/editor/UnifiedEditor.tsx', 'components/voom/modals/PostEditorModal.tsx', 'components/voom/modals/SocialEditorModal.tsx', 'components/voom/modals/CampaignEditorModal.tsx', 'components/voom/editor/LinkedInEditorModal.tsx'];
  for (const file of editors) {
    const text = source(file);
    const shells = text.match(/<ModalShell\b[^>]*>/g) ?? [];
    assert.ok(shells.length > 0, file);
    for (const shell of shells) assert.match(shell, /escapeToClose=\{false\}/, `${file}: ${shell}`);
  }
  for (const file of ['components/voom/contacts/Modals.tsx', 'components/voom/modals/NotificationsModal.tsx', 'components/voom/modals/DisconnectInstagramModal.tsx', 'components/voom/modals/DisconnectTikTokModal.tsx', 'components/voom/modals/DisconnectYouTubeModal.tsx', 'components/voom/modals/InstagramConnectModal.tsx']) {
    assert.doesNotMatch(source(file), /escapeToClose/, `${file} keeps Escape`);
  }
  // Forms: Escape closes them until something is typed, then only an explicit answer does.
  for (const [file, rule] of [['BuildCampaignModal', '!unsaved'], ['EmailFlowModal', '!unsaved'], ['AutomatedCampaignModal', '!unsaved.length']]) {
    assert.deepEqual(source(`components/voom/modals/${file}.tsx`).match(/escapeToClose=\{[^}]*\}/g), [`escapeToClose={${rule}}`], file);
  }
});

test('F2: the phone drawer and account menu use the shared boundary and close on Escape', () => {
  const sidebar = source('components/voom/shell/Sidebar.tsx');
  assert.match(sidebar, /useDialogBoundary\(asideRef,[\s\S]{0,240}active: sideOpen && !desktop/, 'the mobile drawer shares focus, background and scroll behavior');
  assert.match(sidebar, /initialFocus: \(root\) => root\.querySelector<HTMLElement>\('\[aria-label="Close navigation"\]'\)/, 'focus moves into the drawer');
  assert.match(sidebar, /data-dialog-dismiss-area/, 'the scrim remains clickable while other background content is inert');
  assert.match(sidebar, /data-page-scroll-lock-scrollable/, 'the drawer navigation retains its own touch scrolling');
  assert.match(sidebar, /inert=\{!desktop && !sideOpen \? true : undefined\}/, 'hidden phone drawer is not tabbable');
  assert.match(sidebar, /useSyncExternalStore\(subscribeDesktop, \(\) => window\.matchMedia\(DESKTOP_QUERY\)\.matches, \(\) => true\)/, 'the desktop sidebar is never inert, including before hydration');
  assert.match(sidebar, /const DESKTOP_QUERY = "\(min-width: 768px\)"/, 'matches the md breakpoint the drawer uses');
  const topbar = source('components/voom/shell/Topbar.tsx');
  assert.match(topbar, /if \(!menuOpen\) return;[\s\S]{0,200}isPlainEscape\(event\)[\s\S]{0,80}closeMenu\(\);[\s\S]{0,120}\[aria-label="Account menu"\]'\)\?\.focus/);
  assert.match(topbar, /aria-expanded=\{menuOpen\}/, 'expanded state still follows the menu');
});

const modalBundle = buildClientBundle(`
  import { createRoot } from 'react-dom/client';
  import { createElement as h } from 'react';
  import { ModalProvider, useModal } from './lib/voom/modal.tsx';
  import { ModalHost, ModalShell, ModalHead, ModalBody, ModalFoot } from './components/voom/ui/Modal.tsx';
  function Ordinary() { const { close } = useModal();
    return h(ModalShell, null, h(ModalHead, { title: 'Add contact', onClose: close }), h(ModalBody, null, h('label', null, 'First', h('input', { id: 'first' })), h('label', null, 'Email', h('input', { id: 'email' }))), h(ModalFoot, null, h('button', { id: 'cancel', onClick: close }, 'Cancel'), h('button', { id: 'save' }, 'Add contact'))); }
  function Editor() { const { close } = useModal();
    return h(ModalShell, { escapeToClose: false }, h(ModalHead, { title: 'Edit post', onClose: close }), h(ModalBody, null, h('textarea', { id: 'caption', defaultValue: 'unsaved words' }))); }
  function Openers() { const { open } = useModal();
    return h('div', null, h('button', { id: 'open-ordinary', onClick: () => open(h(Ordinary)) }, 'Open ordinary'), h('button', { id: 'open-editor', onClick: () => open(h(Editor)) }, 'Open editor'), h('a', { href: '#behind', id: 'behind' }, 'Behind the dialog')); }
  createRoot(document.getElementById('root')).render(h(ModalProvider, null, h(Openers), h(ModalHost)));
`);

test('F2: a real dialog is announced, traps Tab, closes on Escape and returns focus; editors ignore Escape', async (t) => {
  const html = withClientBundle(await documentFrom('<div id="root"></div>'), modalBundle);
  let result;
  try {
    [result] = await measureRenderedPages([{ name: 'dialog-a11y', html, width: 1000, height: 800, evaluate: `(async () => {
      const wait = async (fn) => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); } throw Error('UI did not settle'); };
      const key = (k, shift = false) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true, cancelable: true }));
      const dialog = () => document.querySelector('[role=dialog]');
      const out = {};
      const opener = document.getElementById('open-ordinary'); opener.focus(); opener.click();
      await wait(() => dialog() && document.activeElement.matches('[data-modal-close]'));
      out.aria = { modal: dialog().getAttribute('aria-modal'), label: document.getElementById(dialog().getAttribute('aria-labelledby'))?.innerText, close: dialog().querySelector('[data-modal-close]')?.getAttribute('aria-label') };
      out.initialFocus = document.activeElement.getAttribute('aria-label');
      document.getElementById('save').focus(); key('Tab'); out.tabFromLast = document.activeElement.getAttribute('aria-label') || document.activeElement.id;
      key('Tab', true); out.shiftTabFromFirst = document.activeElement.id;
      key('Escape'); await wait(() => !dialog());
      out.focusAfterEscape = document.activeElement.id;
      const editorOpener = document.getElementById('open-editor'); editorOpener.focus(); editorOpener.click();
      await wait(() => dialog() && document.activeElement.matches('[data-modal-close]'));
      out.editorOpensWithoutKeyboardFocus = document.activeElement.id !== 'caption';
      key('Escape'); await new Promise((r) => setTimeout(r, 150));
      out.editorStillOpen = Boolean(dialog()); out.editorText = document.getElementById('caption')?.value;
      dialog().querySelector('[data-modal-close]').click(); await wait(() => !dialog());
      out.focusAfterEditorClose = document.activeElement.id;
      return out; })()` }]);
  } catch (e) { if (e instanceof RenderedSurfaceUnavailable || /listen EPERM/.test(String(e))) { t.skip(String(e)); return; } throw e; }
  assert.equal(result.evaluateError, null, JSON.stringify(result.evaluateError));
  const v = result.evaluate;
  assert.deepEqual(v.aria, { modal: 'true', label: 'Add contact', close: 'Close' });
  assert.equal(v.initialFocus, 'Close', 'focus starts on the close control so a phone editor does not open its keyboard on launch');
  assert.equal(v.tabFromLast, 'Close', 'Tab from the last control wraps inside the dialog');
  assert.equal(v.shiftTabFromFirst, 'save', 'Shift+Tab from the first control wraps to the last');
  assert.equal(v.focusAfterEscape, 'open-ordinary', 'Escape closes and focus returns to the opener');
  assert.equal(v.editorStillOpen, true, 'Escape never closes a content editor');
  assert.equal(v.editorOpensWithoutKeyboardFocus, true);
  assert.equal(v.editorText, 'unsaved words');
  assert.equal(v.focusAfterEditorClose, 'open-editor');
});

// ── F5 · Explain the YouTube fallback in Create ─────────────────────────────
test('F5: a YouTube request without a connection is explained, never silently switched', async () => {
  const oneOff = await import('../lib/voom/create/one-off.ts');
  const off = { youtube: false }, on = { youtube: true };
  for (const kind of ['youtube_short', 'youtube_video']) {
    assert.equal(oneOff.unavailableOneOffChannel(kind, off), 'youtube');
    assert.equal(oneOff.unavailableOneOffChannel(kind, on), null, 'offered once YouTube is connected');
    assert.equal(oneOff.initialOneOffKind(kind, off), 'instagram_post', 'the accepted fallback itself is unchanged');
    assert.equal(oneOff.initialOneOffKind(kind, on), kind);
  }
  for (const kind of ['instagram_post', 'reel', 'story', 'tiktok_video', 'linkedin_text', 'bogus', undefined, ['reel']]) {
    assert.equal(oneOff.unavailableOneOffChannel(kind, off), null, String(kind));
  }
  assert.deepEqual(oneOff.oneOffChannels(off).map((entry) => entry.channel), ['instagram', 'linkedin', 'tiktok'], 'YouTube stays hidden without a connection');
  const page = source('app/app/(shell)/studio/page.tsx');
  assert.match(page, /unavailable=\{unavailableOneOffChannel\(kind, \{ youtube \}\)\}/);
  assert.match(page, /from\("youtube_connections"\)\.select\("owner_user_id"\)/, 'still the only server read');
});

test('F5: Create renders the notice with a Connect YouTube link only when needed', async () => {
  const { MakeOnePost } = await importApp('components/voom/create/MakeOnePost.tsx');
  const notice = await renderInShell(h(MakeOnePost, { youtube: false, initialKind: 'instagram_post', unavailable: 'youtube' }));
  assert.match(notice, /role="status"[^>]*>[\s\S]*YouTube appears here once a YouTube channel is connected/);
  assert.match(notice, /href="\/app\/youtube"[^>]*>Connect YouTube</);
  assert.doesNotMatch(notice, /value="youtube"/, 'YouTube is still not offered');
  const plain = await renderInShell(h(MakeOnePost, { youtube: false }));
  assert.doesNotMatch(plain, /YouTube appears here/);
  assert.doesNotMatch(await renderInShell(h(MakeOnePost, { youtube: true, initialKind: 'youtube_short' })), /YouTube appears here/);
});
