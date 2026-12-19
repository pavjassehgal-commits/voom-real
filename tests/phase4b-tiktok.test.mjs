/**
 * B4 — One seamless TikTok publishing experience.
 *
 * Customer surfaces must read as ONE flow: no PostOnce-versus-direct picker,
 * no provider names or operational jargon in ordinary copy, one obvious next
 * action in every state — while the safety contract is untouched: consent and
 * disclosure steps verbatim, the account always named, no automatic provider
 * switch, provider routing still carried on the request for operators, and
 * the plan limits intact.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");

const SHEET = "components/voom/modals/TikTokPostSheet.tsx";
const CONNECTIONS = "app/app/(shell)/connections/page.tsx";
const TIKTOK_PAGE = "app/app/(shell)/tiktok/page.tsx";
const TODAY = "app/app/(shell)/today/page.tsx";
const SOCIAL_EDITOR = "components/voom/modals/SocialEditorModal.tsx";
const NOTICE_LIB = "lib/postonce/connection-notice.ts";
const ROUTE = "app/api/social-drafts/[id]/tiktok-post/route.ts";

test("B4: the TikTok sheet has no provider picker and one neutral account banner", () => {
  const sheet = read(SHEET);
  // The radio choice is gone — from source and from rendered markup.
  assert.doesNotMatch(sheet, /Post this video through/, "no picker legend");
  assert.doesNotMatch(sheet, /name="tiktok-provider"/, "no radio group");
  assert.doesNotMatch(sheet, /Your TikTok connection/, "no adapter-labelled option");
  assert.doesNotMatch(sheet, /Posting to TikTok through PostOnce as/, "neutral banner");
  assert.match(sheet, /Posting to TikTok as/, "the account banner stays");
  // Routing still chosen from real state, never from a customer toggle.
  assert.match(sheet, /directConnected === false && alternativeReady \? "postonce" : "direct"/);
  assert.match(sheet, /setRouteReady\(true\)/, "load waits for the route choice");
  // The explicit alternate action — the only way off the default path.
  assert.match(sheet, /Continue with \{postOnceAccount\}/, "obvious next action on failure");
  assert.doesNotMatch(sheet, /Voom won't switch automatically|won&apos;t switch automatically/, "old hint replaced by the action");
});

test("B4: consent, disclosures, pilot guards and operator routing are untouched", () => {
  const sheet = read(SHEET);
  assert.match(sheet, /consent: true/, "explicit consent still sent");
  assert.match(sheet, /isTikTokVideoPreviewReady/, "preview gate intact");
  assert.match(sheet, /tiktokPrivacyChoices/, "privacy choices still from TikTok");
  assert.match(sheet, /TIKTOK_UNAUDITED_PRIVATE_ONLY/, "unaudited disclosure verbatim");
  assert.match(sheet, /TIKTOK_REUSE_SETTING_NOTE/, "reuse note verbatim");
  assert.match(
    sheet,
    /provider !== "postonce" \|\| \(!settings.allowDuet && !settings.allowStitch\)/,
    "pilot interaction guard intact",
  );
  assert.match(sheet, /provider === "postonce" \? \{ provider: "postonce" \} : \{\}/, "routing rides the request for operators");
  // The server keeps reading the provider field exactly as before.
  const route = read(ROUTE);
  assert.match(route, /searchParams\.get\("provider"\) === "postonce"/, "server routing unchanged");
  assert.match(route, /input\.provider \?\? "direct"/);
});

test("B4: Connections, TikTok, Today and the editor drop provider jargon but keep the facts", () => {
  const conn = read(CONNECTIONS);
  assert.doesNotMatch(conn, /Connected via PostOnce|Connected through PostOnce|Available through PostOnce/);
  assert.doesNotMatch(conn, /direct TikTok not connected|direct TikTok not configured/);
  assert.match(conn, /status: "Connected"/, "the PostOnce branch reports plain Connected");
  assert.match(conn, /Your TikTok account is connected and ready to publish/);
  assert.match(conn, /up to 1\/day Free, 3\/day Pro, 10\/day Max/, "plan limits preserved");
  assert.match(conn, /Scheduled videos will not be sent until it is\./, "the not-active promise preserved");
  assert.match(conn, /Reconnect to keep scheduled videos publishing\./, "reconnect action preserved");

  const tiktok = read(TIKTOK_PAGE);
  assert.doesNotMatch(tiktok, /Via PostOnce/, "no provider tag in the queue");
  assert.doesNotMatch(tiktok, /durable queue|checked every 5 minutes/, "no operational jargon");
  assert.doesNotMatch(tiktok, /direct TikTok connection isn't configured/, "neutral not-configured error");
  assert.match(tiktok, /SELF_ONLY/, "unaudited privacy disclosure kept");
  assert.match(tiktok, /Published appears only after TikTok confirms/, "honest published semantics kept");
  assert.match(tiktok, /never restart or duplicate/, "no-double-post promise kept");

  const today = read(TODAY);
  assert.doesNotMatch(today, /detail: "via PostOnce"|detail: "PostOnce"/, "one TikTok row either way");

  const editor = read(SOCIAL_EDITOR);
  assert.doesNotMatch(editor, /PostOnce/, "no provider name in the editor explainer");
  assert.doesNotMatch(editor, /posting path you select/);
  assert.match(editor, /restricted to private Only me viewership/, "the unaudited restriction stays");
  assert.match(editor, /approval is never publication/, "the safety sentence stays");
});

test("B4: the notice copy customers read never names plumbing; the kinds keep it for operators", () => {
  const lib = read(NOTICE_LIB);
  // Display copy: account identity + next action only.
  assert.match(lib, /your TikTok account is ready to publish/);
  assert.match(lib, /scheduled videos won’t be sent until it is/);
  assert.match(lib, /Connect your TikTok account to publish/);
  assert.doesNotMatch(lib, /Connected through PostOnce|through PostOnce|direct TikTok connection is/, "no plumbing sentences left");
  // Operator truth stays in the notice structure.
  assert.match(lib, /kind: "postonce"/, "notice kinds unchanged");
  assert.match(lib, /directConfigured/, "operator field survives for routing decisions");
  assert.match(lib, /canConnectTikTok/, "connectability decision unchanged");

  // Create and the content detail page render the neutral text functions.
  for (const surface of ["components/voom/create/CreatePreview.tsx", "app/app/(shell)/content/[id]/page.tsx"]) {
    const src = read(surface);
    assert.doesNotMatch(src, /postOnceTikTokNoticeText\([^)]+,\s*[^)]+\)/, "no directConfigured arg leaks into call sites");
    assert.match(src, /postOnceTikTokNoticeText\(viaPostOnce\.username\)/);
  }
});
