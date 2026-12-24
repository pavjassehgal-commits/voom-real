import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { importApp } from "./helpers/rendered-surface.mjs";
import { editor } from "./helpers/editor-harness.mjs";
import * as genDoubles from "./helpers/generate-route-doubles.mjs";

const read = (rel) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

// ---------------------------------------------------------------------------
// 1. PostOnce failure copy, daily limits, labels & safe URL allow-list (I/H/G)
// ---------------------------------------------------------------------------
const failureCopy = await importApp("lib/postonce/failure-copy.ts");

test("Phase 4 (I/H): safeTikTokPostUrl strictly allow-lists HTTPS official TikTok hosts", () => {
  assert.equal(
    failureCopy.safeTikTokPostUrl("https://www.tiktok.com/@voom/video/123456789"),
    "https://www.tiktok.com/@voom/video/123456789",
  );
  assert.equal(
    failureCopy.safeTikTokPostUrl("https://vm.tiktok.com/ZM8abc123/"),
    "https://vm.tiktok.com/ZM8abc123/",
  );
  assert.equal(failureCopy.safeTikTokPostUrl("http://www.tiktok.com/@voom/video/1"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("javascript:alert(1)"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://evil-tiktok.com/@voom/video/1"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://tiktok.com.evil.example/video/1"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://user:pass@www.tiktok.com/@voom/video/1"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://www.tiktok.com:8443/@voom/video/1"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://www.tiktok.com/link/v2?aid=1&target=https://evil.example"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://www.tiktok.com/link"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://www.tiktok.com//evil.example"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://www.tiktok.com/@voom\\evil"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://www.tiktok.com/@voom\n/video/1"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("https://www.tiktok.com/"), null);
  assert.equal(failureCopy.safeTikTokPostUrl("not a url"), null);
  assert.equal(failureCopy.safeTikTokPostUrl(null), null);

  assert.equal(
    failureCopy.safeTikTokAuthUrl("https://www.tiktok.com/v2/auth/authorize/?client_key=abc"),
    "https://www.tiktok.com/v2/auth/authorize/?client_key=abc",
  );
  assert.equal(failureCopy.safeTikTokAuthUrl("https://open.tiktok.com/authorize"), "https://open.tiktok.com/authorize");
  assert.equal(failureCopy.safeTikTokAuthUrl("http://www.tiktok.com/v2/auth/authorize/"), null);
  assert.equal(failureCopy.safeTikTokAuthUrl("https://evil.example/authorize"), null);
  assert.equal(failureCopy.safeTikTokAuthUrl("https://www.tiktok.com:8443/authorize"), null);
  assert.equal(failureCopy.safeTikTokAuthUrl("https://a:b@www.tiktok.com/authorize"), null);
});

test("Phase 4 (I): postOnceFailureMessage explains plan daily limits, uncertain sends, and raw-code suppression", () => {
  const limit = failureCopy.postOnceFailureMessage("daily_send_limit_reached");
  assert.match(limit, /Free:\s*1/i);
  assert.match(limit, /Pro:\s*3/i);
  assert.match(limit, /Max:\s*10/i);

  const uncertain = failureCopy.postOnceFailureMessage(null, "send_uncertain");
  assert.match(uncertain, /not.*post.*twice|posted twice|check your TikTok/i);

  const unknown = failureCopy.postOnceFailureMessage("INTERNAL_STACK_SECRET_999");
  assert.doesNotMatch(unknown, /INTERNAL_STACK_SECRET_999/);
  assert.ok(unknown.length > 10);

  assert.equal(failureCopy.tiktokPrivacyLabel("SELF_ONLY"), "Only me (private)");
  assert.equal(failureCopy.tiktokPrivacyLabel("PUBLIC_TO_EVERYONE"), "Public");
  assert.equal(failureCopy.postOnceFailureMessage("provider_failed", "published"), null);
});

// ---------------------------------------------------------------------------
// 2. Today metrics DST safety & greeting normalization (B/J)
// ---------------------------------------------------------------------------
const todayMetrics = await importApp("lib/voom/today-metrics.ts");

test("Phase 4 (B/J): buildTodayMetrics produces 7 distinct consecutive local dates across DST transitions", () => {
  // America/New_York springs forward on 2026-03-08 (23-hour day).
  const now = new Date("2026-03-10T04:30:00Z"); // 00:30 EDT on 2026-03-10
  const result = todayMetrics.buildTodayMetrics(
    [
      { draftId: "d1", publishedAt: "2026-03-08T15:00:00Z", interactions: 12, metrics: { reach: 100 } },
      { draftId: "d2", publishedAt: "2026-03-09T15:00:00Z", interactions: 8, metrics: { reach: 50 } },
    ],
    now,
    "America/New_York",
  );
  assert.equal(result.daily.length, 7);
  assert.equal(new Set(result.daily.map((d) => d.date)).size, 7);
  assert.deepEqual(
    result.daily.map((d) => d.date),
    ["2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10"],
  );
  assert.equal(result.daily.find((d) => d.date === "2026-03-08").value, 12);
  assert.equal(result.measuredPosts, 2);

  // America/New_York falls back on 2026-11-01 (25-hour day).
  const fall = todayMetrics.buildTodayMetrics([], new Date("2026-11-03T05:30:00Z"), "America/New_York");
  assert.equal(new Set(fall.daily.map((d) => d.date)).size, 7);
  assert.equal(fall.engagement, null);
});

test("Phase 4 (B): greetingFor normalizes ICU hour 24 to 0 (morning)", () => {
  const src = read("app/app/(shell)/today/page.tsx");
  assert.match(src, /\(\(raw % 24\) \+ 24\) % 24/);
});

// ---------------------------------------------------------------------------
// 3. Content Library numeric sorting & cancelled queue accuracy (F/G)
// ---------------------------------------------------------------------------
const libraryCore = await importApp("lib/voom/content-library-core.ts");

test("Phase 4 (G): filterContent sorts ISO timestamps numerically across timezone offsets", () => {
  const base = {
    kind: "instagram_post",
    channel: "instagram",
    typeLabel: "Post",
    excerpt: "",
    hashtags: [],
    scheduledAt: null,
    createdAt: "2026-05-01T00:00:00Z",
    updatedAt: "2026-05-01T00:00:00Z",
    state: "scheduled",
    stateLabel: "Scheduled",
    bucket: "scheduled",
    origin: null,
    previewUrl: null,
    mediaName: null,
    mediaReady: true,
    failureMessage: null,
    metrics: null,
    editor: "post",
  };
  // 10:00+04:00 is 06:00Z (EARLIER than 09:00Z), though lexicographically "10" > "09".
  const earlierUtc = { ...base, id: "a", title: "Earlier", sortAt: "2026-05-01T10:00:00+04:00" };
  const laterUtc = { ...base, id: "b", title: "Later", sortAt: "2026-05-01T09:00:00Z" };
  const newest = libraryCore.filterContent([earlierUtc, laterUtc], {
    tab: "all",
    channel: "all",
    period: "all",
    query: "",
    sort: "newest",
    now: new Date("2026-05-01T00:00:00Z"),
    timeZone: "UTC",
  });
  assert.deepEqual(newest.map((i) => i.id), ["b", "a"]);
});

test("Phase 4 (G): cancelled Instagram queue row is never bucketed as scheduled", () => {
  const src = read("lib/voom/content-library.ts");
  assert.match(src, /queue\?\.status === "cancelled"[\s\S]{0,120}state = "approved"/);
});

// ---------------------------------------------------------------------------
// 4. Draft editing: dirty-close guard, clean close & Modal backdrop (E/K)
// ---------------------------------------------------------------------------
test("Phase 4 (E): LinkedInEditorModal closes cleanly without prompt, prompts before discarding unsaved text", async () => {
  const draft = { id: "li-1", content: "Original text", status: "draft", content_version: 1, proposed_publish_at: null };
  const connection = { configured: true, connected: true, id: "c1", memberSub: "sub", displayName: "Alex", status: "connected" };
  const fetch = async (url) => {
    if (String(url).includes("/status")) return jsonRes({ connection });
    if (String(url).includes("drafts?draft=li-1")) return jsonRes({ drafts: [draft], queue: [] });
    return jsonRes({ items: [] });
  };
  const ui = editor("components/voom/editor/LinkedInEditorModal.tsx", { draftId: "li-1" }, fetch);
  await ui.settle();
  await ui.settle();
  ui.change("Post text", "Unsaved edit");
  ui.close();
  assert.equal(ui.closes, 0, "dirty close must pause for confirmation");
  assert.match(ui.text(), /unsaved changes/i);
  await ui.click("Keep editing");
  assert.equal(ui.closes, 0);
  ui.close();
  await ui.click("Discard changes");
  assert.equal(ui.closes, 1);
  ui.unmount();
});

test("Phase 4 (E): SocialEditorModal prompts before discarding unsaved edits and shows Saved/Unsaved badge", async () => {
  const draft = {
    id: "soc-1",
    contentVersion: 2,
    kind: "tiktok_video",
    typeLabel: "TikTok video",
    channel: "tiktok",
    format: "video",
    title: "Hook",
    caption: "Saved caption",
    description: null,
    concept: null,
    script: [],
    status: "draft",
    scheduledAt: null,
    publishState: "draft",
    publishStateLabel: "Draft",
    madeForKids: null,
    privacy: null,
    tiktokPrivacy: null,
    tiktokPost: null,
    queueStatus: null,
    queueFailureMessage: null,
    asset: null,
  };
  const ui = editor("components/voom/modals/SocialEditorModal.tsx", { draftId: "soc-1" }, async () => jsonRes({ draft }));
  await ui.settle();
  assert.match(ui.text(), /Saved/);
  ui.close();
  assert.equal(ui.closes, 1, "clean close closes immediately");
  ui.unmount();

  const ui2 = editor("components/voom/modals/SocialEditorModal.tsx", { draftId: "soc-1" }, async () => jsonRes({ draft }));
  await ui2.settle();
  ui2.change("Caption", "Edited caption");
  assert.match(ui2.text(), /Unsaved changes/);
  ui2.close();
  assert.equal(ui2.closes, 0, "dirty close prompts");
  await ui2.click("Discard changes");
  assert.equal(ui2.closes, 1);
  ui2.unmount();
});

test("Phase 4 (D): PostEditorModal reuses idempotency key on retry and backend deduplicates image generation", () => {
  const src = read("components/voom/modals/PostEditorModal.tsx");
  assert.match(src, /imageIdemRef/);
  assert.match(src, /videoIdemRef/);
  assert.match(src, /genInFlightRef/);
  assert.match(src, /response\.status !== 408 && response\.status !== 409/);
  assert.match(src, /body\.idempotencyReset/);
  assert.match(src, /videoJob\?\.preparing/);
  assert.match(src, /applyPost\(body\.post, true\)/);
  assert.match(src, /disabled=\{busy !== null \|\| videoJobActive\}/);

  const route = read("app/api/posts/[id]/generate/route.ts");
  assert.match(route, /post-studio-img:\$\{id\}:\$\{digest\}/);
  assert.match(route, /code === "23505"/);
  assert.match(route, /idempotencyReset: true/);
});

// ---------------------------------------------------------------------------
// 5. Auth, Onboarding, Brand Kit & Prompts (A/C/D)
// ---------------------------------------------------------------------------
test("Phase 4 (A/C/D): Auth controlled email, onboarding progressbar/inFlightRef/logo replacement, BrandHub dirty guard, prompts", () => {
  assert.match(read("app/login/LoginForm.tsx"), /value=\{email\}/);
  assert.match(read("app/signup/SignupForm.tsx"), /confirmMismatch/);

  const ob = read("components/voom/onboarding/ThreeScreenOnboarding.tsx");
  assert.match(ob, /role="progressbar"/);
  assert.match(ob, /inFlightRef/);
  assert.match(ob, /setDraft\(current => \(\{\.\.\.current, assets: withoutAsset\(current\.assets, path\)/);
  assert.match(ob, /offeringsText/);
  assert.match(ob, /beforeunload/);

  const mut = read("lib/voom/mutations.ts");
  assert.match(mut, /hasIncomingLogo/);
  assert.match(mut, /if \(hasIncomingLogo && asset\.kind === "logo"\) continue;/);

  const bh = read("components/voom/brand/BrandHub.tsx");
  assert.match(bh, /beforeunload/);
  assert.match(bh, /confirmDiscard/);
  assert.match(bh, /voom:data-changed/);

  assert.match(read("lib/post/prompt.ts"), /generic marketing clichés/i);
  assert.match(read("lib/voom/workflow/prompt.ts"), /already-planned concepts/i);
});

// ---------------------------------------------------------------------------
// 6. Workspace isolation, migration 0106 integrity & error boundaries (A/H/I/K/L)
// ---------------------------------------------------------------------------
test("Phase 4 (L/A): Sidebar & TodayClient caches are owner-scoped and Settings uses signOutAcrossTabs + 0106 restart warning", () => {
  const sidebar = read("components/voom/shell/Sidebar.tsx");
  assert.match(sidebar, /let channelOwner: string \| null = null/);
  assert.match(sidebar, /readPostOnceConnected/);
  assert.match(sidebar, /voom:data-changed/);
  assert.doesNotMatch(sidebar, /#f6f7fb|#e4e6ec|#cfc4ff/);

  assert.match(read("components/voom/today/TodayClient.tsx"), /voom:today-notice:\$\{ownerId \|\| "anon"\}:/);

  const settings = read("app/app/(shell)/settings/page.tsx");
  assert.match(settings, /signOutAcrossTabs/);
  assert.match(settings, /confirmRestart/);
  assert.match(settings, /PostOnce/i);
  assert.match(settings, /permanently revokes/i);
});

test("Phase 4 (I): migration 0106 and vercel.json opt-out are untouched", () => {
  const m0106 = readFileSync(new URL("../supabase/migrations/0106_postonce_automatic_customer_activation.sql", import.meta.url));
  const sha = createHash("sha256").update(m0106).digest("hex");
  // Repo anonymized 0106 file at ac07195ecd7fb9a13bcb57258cda95b61e8b384c (pre-anonymized Prod SQL is 971b700e...).
  assert.equal(sha, "10369c8e7b288fec6423f9bd660e89c292a97fbd86c0142e04f589174081b0c2");
  const vercel = JSON.parse(read("vercel.json"));
  assert.equal(vercel.git?.deploymentEnabled?.["development/phase-4-customer-experience"], false);
});

test("Phase 4 (H/J/K): Connections short-circuits PostOnce, Results links to content, Modal locks scroll, skip link & error boundaries exist", () => {
  const conn = read("app/app/(shell)/connections/page.tsx");
  assert.match(conn, /isPostOnceTikTokAvailable/);
  assert.match(conn, /hasPostOnceTikTokRelease\(admin, user\.id, postOnceAvailable, data\.business\.id\)/);
  assert.match(conn, /readPostOnceTikTokSummary\(admin, user\.id, postOnceAvailable, data\.business\.id\)/);
  assert.doesNotMatch(conn, /lib\/postonce\/pilot/);
  assert.match(conn, /tikTokPostOnceConnected \? \{ tone: "green", status: "Connected" \}/);
  assert.doesNotMatch(conn, /Connected via PostOnce/);

  const perf = read("components/voom/performance/PerformanceView.tsx");
  assert.match(perf, /\/app\/content\/\$\{item\.draftId\}/);
  assert.match(perf, /href="\/app\/library"/);

  const modal = read("components/voom/ui/Modal.tsx");
  // Every dialog shares one boundary: it locks the page behind it and honours "Escape must not discard".
  // (Behaviour: phase4b-scroll-lock and phase4c-dialog-boundary-browser.)
  assert.match(modal, /<DialogBoundary\b/);
  assert.match(modal, /data-escape-close=\{escapeToClose \? undefined : "false"\}/);
  const boundary = read("lib/voom/dialog-boundary.tsx");
  assert.match(boundary, /lockScroll \? acquirePageScrollLock\(doc\) : \(\) => \{\}/);
  assert.match(boundary, /lockScroll = true/, "locking is the default");
  assert.match(boundary, /if \(config\.escapeToClose === false \|\| root\.querySelector\("\[data-escape-close='false'\]"\)\) return;/);
  const lock = read("lib/voom/scroll-lock.ts");
  assert.match(lock, /body\.style\.overflow = "hidden"/);
  assert.match(lock, /target\.documentElement\.style\.overflow = "hidden"/);

  assert.match(read("components/voom/shell/AppShell.tsx"), /href="#main-content"/);
  assert.match(read("components/voom/shell/AppShell.tsx"), /id="main-content"/);
  assert.match(read("app/app/error.tsx"), /Try again/);
  assert.match(read("app/app/(shell)/error.tsx"), /Try again/);
  assert.match(read("app/not-found.tsx"), /Page not found/);
});

test("Phase 4 (F/H/L): Business timezone replaces hardcoded Asia/Dubai in queue, Instagram, and search", () => {
  assert.doesNotMatch(read("components/voom/PublishingQueue.tsx"), /Asia\/Dubai/);
  assert.doesNotMatch(read("app/app/(shell)/instagram/page.tsx"), /Asia\/Dubai/);
  assert.doesNotMatch(read("app/api/search/route.ts"), /Asia\/Dubai/);
  assert.match(read("app/api/search/route.ts"), /contentDetailHref/);
  assert.match(read("app/app/(shell)/calendar/page.tsx"), /replaceAll\("_", " "\)/);
  assert.match(read("app/app/(shell)/calendar/page.tsx"), /showAllMobile/);
  assert.match(read("app/app/(shell)/calendar/page.tsx"), /disabled=\{!snapshot\}/);
});

test("Phase 4 (H): TikTok & YouTube pages clean up event listeners and PostOnce queue merges without secrets", () => {
  const tt = read("app/app/(shell)/tiktok/page.tsx");
  assert.match(tt, /removeEventListener\("voom:data-changed", onChanged\)/);
  assert.doesNotMatch(tt, /Asia\/Dubai/);
  const yt = read("app/app/(shell)/youtube/page.tsx");
  assert.match(yt, /removeEventListener\("voom:data-changed", onChanged\)/);
  const queue = read("app/api/integrations/tiktok/queue/route.ts");
  assert.match(queue, /direct:/);
  assert.match(queue, /postonce:/);
  assert.match(queue, /hasPostOnceTikTokRelease/);
  assert.doesNotMatch(queue, /postonce_account_id|idempotency_key|claim_token|refresh_token/);
});

// ---------------------------------------------------------------------------
// 7. PostOnce business-scoped release & revocation enforcement (H/I)
// ---------------------------------------------------------------------------
const inFlight = await importApp("lib/postonce/in-flight.ts");

function makePostOnceDb(rowsByTable) {
  let queries = 0;
  const from = (table) => {
    queries += 1;
    const filters = [];
    const q = {
      select() { return q; },
      eq(col, val) { filters.push((r) => r[col] === val); return q; },
      is(col, val) { filters.push((r) => (val === null ? r[col] === null : r[col] === val)); return q; },
      limit() { return q; },
      async maybeSingle() {
        const rows = (rowsByTable[table] ?? []).filter((r) => filters.every((fn) => fn(r)));
        if (rows.length > 1) return { data: null, error: { code: "PGRST116", message: "multiple rows" } };
        return { data: rows[0] ?? null, error: null };
      },
    };
    return q;
  };
  return { from, get queries() { return queries; } };
}

test("Phase 4 (I): readPostOnceTikTokSummary & hasPostOnceTikTokRelease scope to business_id and fail closed on revocation", async () => {
  const emptyDb = makePostOnceDb({});
  assert.deepEqual(await inFlight.readPostOnceTikTokSummary(emptyDb, "u1", false, "b1"), { state: "unavailable" });
  assert.equal(await inFlight.hasPostOnceTikTokRelease(emptyDb, "u1", false, "b1"), false);
  assert.equal(emptyDb.queries, 0, "disabled PostOnce must not hit the DB");

  const activeDb = makePostOnceDb({
    businesses: [{ id: "b1", owner_user_id: "u1" }],
    postonce_tiktok_connections: [{ owner_user_id: "u1", business_id: "b1", status: "connected", username: "@acme" }],
    postonce_tiktok_business_releases: [{ business_id: "b1", owner_user_id: "u1", daily_send_limit: 3, revoked_at: null }],
  });
  assert.deepEqual(await inFlight.readPostOnceTikTokSummary(activeDb, "u1", true, "b1"), {
    state: "connected",
    username: "acme",
    businessId: "b1",
  });
  assert.equal(await inFlight.hasPostOnceTikTokRelease(activeDb, "u1", true, "b1"), true);
  // Different business_id on same owner must not inherit b1's connection or release.
  assert.deepEqual(await inFlight.readPostOnceTikTokSummary(activeDb, "u1", true, "b2"), { state: "not_connected" });
  assert.equal(await inFlight.hasPostOnceTikTokRelease(activeDb, "u1", true, "b2"), false);

  // Revoked release must downgrade a connected row to inactive (never connected).
  const revokedDb = makePostOnceDb({
    businesses: [{ id: "b1", owner_user_id: "u1" }],
    postonce_tiktok_connections: [{ owner_user_id: "u1", business_id: "b1", status: "connected", username: "acme" }],
    postonce_tiktok_business_releases: [{ business_id: "b1", owner_user_id: "u1", daily_send_limit: 3, revoked_at: "2026-12-01T00:00:00Z" }],
  });
  assert.deepEqual(await inFlight.readPostOnceTikTokSummary(revokedDb, "u1", true, "b1"), {
    state: "inactive",
    username: "acme",
    businessId: "b1",
  });
  assert.equal(await inFlight.hasPostOnceTikTokRelease(revokedDb, "u1", true, "b1"), false);

  // Out-of-range daily_send_limit fails closed.
  const badLimitDb = makePostOnceDb({
    postonce_tiktok_business_releases: [{ business_id: "b1", owner_user_id: "u1", daily_send_limit: 99, revoked_at: null }],
  });
  assert.equal(await inFlight.hasPostOnceTikTokRelease(badLimitDb, "u1", true, "b1"), false);
});

test("Phase 4 (E/K/L): Modal backdrop never bypasses disabled close button; Sidebar avoids double-fetch/clobber; editors lock uncertain states", () => {
  assert.match(read("components/voom/ui/Modal.tsx"), /<DialogBoundary\b/);
  // A protected editor only ever closes through its own enabled Close button; a disabled one means nothing happens.
  assert.match(read("lib/voom/dialog-boundary.tsx"), /if \(root\.querySelector\("\[data-escape-close='false'\]"\)\) \{\s*root\.querySelector<HTMLButtonElement>\("\[data-modal-close\]:not\(\[disabled\]\)"\)\?\.click\(\);\s*return;\s*\}\s*onRequestClose\?\.\(\);/);

  const sidebar = read("components/voom/shell/Sidebar.tsx");
  assert.match(sidebar, /if \(channelInFlight \|\| !channelOwner\) return;/);
  assert.match(sidebar, /if \(channelInFlight === run\) channelInFlight = null;/);
  assert.match(sidebar, /if \(channelOwner && !channelStatuses\) refreshChannels\(\);/);

  const social = read("components/voom/modals/SocialEditorModal.tsx");
  assert.match(social, /effectiveState === "send_uncertain"/);
  assert.match(social, /effectiveState === "unresolved"/);

  assert.match(read("components/voom/content/ContentLibrary.tsx"), /safeTikTokPostUrl\(item\.platformPostUrl\)/);
  assert.match(read("components/voom/postonce/PostOnceConnectCard.tsx"), /safeTikTokAuthUrl\(value\.authorizationUrl\)/);
  assert.match(read("app/app/(shell)/plan/page.tsx"), /postOnce\.businessId === data\.business\.id/);
});

test("Phase 4 (K): POST /api/posts/[id]/generate deduplicates completed/processing image retries before credit reservation", async () => {
  const doublesUrl = new URL("./helpers/generate-route-doubles.mjs", import.meta.url).href;
  const io = new Set(["@/lib/ai", "@/lib/media", "@/lib/media/media-inspect", "@/lib/media/image-overlay", "@/lib/voom/server-data", "@/lib/post/server-data", "@/lib/mara/video-service", "@/lib/mara/media-spend", "@/lib/rate-limit", "@/utils/supabase/admin"]);
  registerHooks({
    resolve(name, ctx, next) {
      if (io.has(name) && decodeURIComponent(ctx.parentURL ?? "").endsWith("/app/api/posts/[id]/generate/route.ts")) {
        return { url: doublesUrl, shortCircuit: true };
      }
      return next(name, ctx);
    },
  });
  const route = await importApp("app/api/posts/[id]/generate/route.ts");
  const admin = genDoubles.createAdminClient();
  const origFrom = admin.from;
  let existingRow = null;
  let existingLedger = null;
  let seenKey = null;
  const clientKey = "idem-test-key-12345678";
  const expectedKey = `post-studio-img:${genDoubles.POST_ID}:${createHash("sha256").update(clientKey).digest("hex")}`;
  assert.ok(expectedKey.length >= 16 && expectedKey.length <= 200, "matches 0008 idempotency_key length constraint");
  admin.from = (table) => {
    const q = origFrom(table);
    if (table === "mara_media_generations") {
      const origEq = q.eq.bind(q);
      q.eq = (col, val) => { if (col === "idempotency_key") seenKey = val; return origEq(col, val); };
      q.maybeSingle = async () => ({ data: existingRow, error: null });
    }
    if (table === "voom_credit_ledger") {
      q.maybeSingle = async () => ({ data: existingLedger, error: null });
    }
    return q;
  };
  try {
    const call = () => route.POST(
      new Request(`http://voom.test/api/posts/${genDoubles.POST_ID}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preserveCopy: true, idempotencyKey: clientKey }),
      }),
      { params: Promise.resolve({ id: genDoubles.POST_ID }) },
    );

    genDoubles.reset({ plan: "pro", postOverrides: { visual: {} } });
    existingRow = { id: "g1", status: "completed" };
    existingLedger = { status: "settled" };
    const done = await call();
    assert.equal(done.status, 200);
    assert.equal(seenKey, expectedKey);
    assert.deepEqual(genDoubles.state.rpcCalls, [], "completed+settled retry must not call credit RPCs again");
    assert.equal(genDoubles.state.imageCalls, 0);

    genDoubles.reset({ plan: "pro", postOverrides: { visual: {} } });
    existingRow = { id: "g2", status: "processing" };
    existingLedger = { status: "reserved" };
    const inflight = await call();
    assert.equal(inflight.status, 409);
    assert.deepEqual(genDoubles.state.rpcCalls, [], "in-flight retry must not reserve credits again");
    assert.equal(genDoubles.state.imageCalls, 0);

    genDoubles.reset({ plan: "free", postOverrides: { visual: {} } });
    existingRow = { id: "g3", status: "failed" };
    existingLedger = { status: "refunded" };
    const retryAfterFail = await call();
    const retryBody = await retryAfterFail.json();
    assert.equal(retryAfterFail.status, 409, "replaying the same failed key must not mint a fresh key or reserve credits");
    assert.equal(retryBody.idempotencyReset, true, "server instructs caller to rotate key once refund is confirmed");
    assert.deepEqual(genDoubles.state.rpcCalls, []);
    assert.equal(genDoubles.state.imageCalls, 0);

    // Failed row whose ledger is not confirmed refunded must NOT authorize a fresh key.
    genDoubles.reset({ plan: "pro", postOverrides: { visual: {} } });
    existingRow = { id: "g4", status: "failed" };
    existingLedger = null;
    const unresolved = await call();
    const unresolvedBody = await unresolved.json();
    assert.equal(unresolved.status, 503);
    assert.equal(unresolvedBody.idempotencyReset, false);

    // A fresh client key (after reset) proceeds to entitlement guard.
    genDoubles.reset({ plan: "free", postOverrides: { visual: {} } });
    existingRow = null;
    existingLedger = null;
    const freshAfterFail = await route.POST(
      new Request(`http://voom.test/api/posts/${genDoubles.POST_ID}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preserveCopy: true, idempotencyKey: "idem-test-key-fresh-02" }),
      }),
      { params: Promise.resolve({ id: genDoubles.POST_ID }) },
    );
    assert.equal(freshAfterFail.status, 402);
  } finally {
    admin.from = origFrom;
  }
});
