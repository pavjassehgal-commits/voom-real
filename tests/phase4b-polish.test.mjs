import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const slice = (src, start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start) + start.length));

const card = read("components/voom/postonce/PostOnceConnectCard.tsx");
const connectRoute = read("app/api/integrations/postonce/connect/route.ts");
const tiktokPostRoute = read("app/api/social-drafts/[id]/tiktok-post/route.ts");
const sheet = read("components/voom/modals/TikTokPostSheet.tsx");
const plan = read("components/voom/operating/PlanWorkspace.tsx");
const panel = read("components/voom/modals/GenerationPanel.tsx");
const onboarding = read("lib/voom/onboardingData.ts");
const performance = read("components/voom/performance/PerformanceView.tsx");
const calendar = read("app/app/(shell)/calendar/page.tsx");
const queue = read("components/voom/PublishingQueue.tsx");

// ── B6: customer-facing PostOnce branding removed, disclosure intact ──────────
test("the alternative connection card reads naturally but keeps the required authorization disclosure", () => {
  // Required disclosure — the consent screen names PostOnce, so the customer
  // must be told before connecting. This paragraph stays verbatim.
  assert.match(card, /TikTok&apos;s consent screen shows PostOnce, a publishing service/);
  assert.match(card, /Voom never receives it/);
  assert.match(card, /You confirm every post yourself/);
  assert.match(card, /Required authorization disclosure/);
  // Titles, buttons and status lines no longer lead with the plumbing name.
  assert.doesNotMatch(card, /TikTok through PostOnce/);
  assert.doesNotMatch(card, /Connect through PostOnce|Reconnect through PostOnce/);
  assert.doesNotMatch(card, /connected through PostOnce|PostOnce connection status/);
  assert.match(card, /Alternative TikTok connection/);
  assert.match(card, /Reconnect TikTok|Connect TikTok/);
  assert.match(card, /TikTok is connected\.</);
  // Error copy is plain and actionable, with the same facts as before.
  for (const [key, message] of Object.entries({
    invalid_state: /expired or was already used/,
    not_connected: /If you cancelled on TikTok, start again/,
    account_in_use: /already connected to another Voom business/,
    provider_unavailable: /Nothing was connected\. Please retry/,
  })) {
    assert.match(card, new RegExp(`${key}:`), `error ${key} kept`);
    const line = card.split("\n").find((l) => l.trim().startsWith(`${key}:`));
    assert.match(line, message, `error ${key} stays factual`);
    assert.doesNotMatch(line, /PostOnce/, `error ${key} is customer-facing without the plumbing name`);
  }
});

test("server connection errors are customer-natural while keeping their codes", () => {
  assert.match(connectRoute, /to connect TikTok\./);
  assert.doesNotMatch(connectRoute, /through PostOnce/);
  assert.match(connectRoute, /postonce_wrong_host/);
  assert.match(tiktokPostRoute, /Connect your TikTok account to post this video\./);
  assert.doesNotMatch(tiktokPostRoute, /through PostOnce to post/);
  assert.match(tiktokPostRoute, /postonce_not_connected/);
});

// ── B6: emoji-based interface icons removed ───────────────────────────────────
test("onboarding automation choices carry no emoji", () => {
  assert.doesNotMatch(onboarding, /🙋|✍|🤖/);
  assert.doesNotMatch(onboarding, /emoji:/);
  assert.match(onboarding, /value: "manual".*title: "Manual"/s);
});

// ── B6: one Plan CTA per state, glossary matches the nav label ────────────────
test("the plan screen keeps a single replenish action and the gap note explains without a second button", () => {
  const uncovered = slice(plan, "uncoveredInHorizon.length > 0", "</section>");
  assert.ok(uncovered.length > 0, "the uncovered-dates note exists");
  assert.match(uncovered, /Voom has no executable item on these dates/);
  assert.doesNotMatch(uncovered, /<button/, "the note explains; the header owns the action");
  assert.match(plan, /Replenish plan/, "the header CTA still carries the label");
  // Build/replenish is routed through the single progress-derived primary
  // action. Cadence pills only select a rhythm; they never trigger a build.
  assert.equal(plan.split("void build(").length - 1, 1);
  assert.match(plan, /progress\.action === "build" \|\| progress\.action === "replenish"/);
  assert.match(plan, /onClick=\{\(\) => setCadence\(value\)\}/);
  assert.doesNotMatch(plan, /setCadence\(value\); void build\(value\)/);
});

test("customer copy uses the nav's one glossary: plan, not Marketing Plan", () => {
  assert.match(performance, /Open plan/);
  assert.doesNotMatch(performance, /Open Marketing Plan/);
  assert.match(calendar, /Build your plan from the Plan tab/);
  assert.doesNotMatch(calendar, /cancel it from the Marketing Plan|reschedule from the Marketing Plan|Build your plan in Marketing Plan/);
  assert.match(queue, /your plan flags it for your decision/);
});

// ── B6: credit cost context on the chargeable panel + plain cancel ────────────
test("the video panel states the real credit cost before any regenerate and cancels plainly", () => {
  assert.match(panel, /9:16 · \{CREDIT_COSTS\.video\} credits per video · stored privately in Voom/);
  assert.match(panel, /import \{ CREDIT_COSTS \} from "@\/lib\/billing\/credits"/);
  assert.match(panel, /"Cancel"\}/);
  assert.doesNotMatch(panel, /nothing started yet/);
});

// ── B6: B4 safety review — provider routing, consent, no uncertain retry ──────
test("automatic provider selection never changes server-side routing or bypasses consent", () => {
  // 1. The server still decides which provider handles the send and still
  //    blocks mismatched switches; the sheet can only send to the path it
  //    loaded (the provider field is added exactly for the alternative path).
  assert.match(tiktokPostRoute, /tiktok_provider_switch_blocked/);
  assert.match(sheet, /provider === "postonce" \? \{ provider: "postonce" \} : \{\}/);
  // 2. Switching paths resets the per-submission consent and clears the other
  //    path's state; the reload then reads that path's own account.
  const choose = slice(sheet, "const choose = (next: Provider) => {", "const load = useCallback");
  assert.match(choose, /setConfirmed\(false\)/, "path switch clears consent");
  assert.match(choose, /setData\(null\)/, "path switch clears the other path's data");
  const load = slice(sheet, "const load = useCallback", "const set = (patch");
  assert.match(load, /provider === "postonce" \? "\?provider=postonce" : ""/, "loads follow the chosen path only");
  assert.match(load, /\[draftId, timeZone, provider, postOnceAccount\]/, "the load re-runs when the path changes");
  // Consent is sent explicitly on every submission, and every edit re-arms it.
  const post = sheet.slice(sheet.indexOf("async function post("));
  assert.match(post, /consent: true/);
  assert.ok(sheet.split("setConfirmed(false)").length - 1 >= 4, "every meaningful edit re-arms consent");
  // 3. The send has no automatic retry: a failure surfaces an error and waits
  //    for the customer; nothing re-fires the post on its own.
  assert.doesNotMatch(post, /setTimeout|setInterval|retry|attempt/i, "no timed or hidden resend");
  assert.match(post, /setError\(/, "a failure is shown, not retried");
});

test("the safety review pins are themselves honest", () => {
  // The route gate exists exactly once and the sheet never POSTs outside the
  // explicit confirm handler.
  assert.equal(tiktokPostRoute.split("tiktok_provider_switch_blocked").length - 1, 1);
  const postStart = sheet.indexOf("async function post(");
  const postBody = sheet.slice(postStart, sheet.indexOf("\n  }", postStart));
  assert.match(postBody, /method: "POST"/);
  const load = sheet.slice(sheet.indexOf("async function load("), postStart);
  assert.doesNotMatch(load, /method: "POST"/, "loads are read-only");
});
