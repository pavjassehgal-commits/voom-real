/**
 * A realistic synthetic week for the REAL Plan page inside the REAL app shell:
 * a scheduled Reel, an image waiting for approval, a video still being made, a
 * failed video, an idea whose words need a look, a published post and a
 * LinkedIn text post. Every request is answered locally; anything else is
 * recorded in `window.__blocked` and refused.
 *
 * `synthetic-reel.mp4` is a generated 4-second H.264 clip (no customer media).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildClientBundle } from "./client-bundle.mjs";
import { documentFrom, withClientBundle } from "./rendered-surface.mjs";

export const REEL_FILE = fileURLToPath(new URL("./synthetic-reel.mp4", import.meta.url));
export const REEL_DATA_URL = `data:video/mp4;base64,${readFileSync(REEL_FILE).toString("base64")}`;
const picture = (from, to, label) => `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="600" height="600" fill="url(#g)"/><circle cx="300" cy="280" r="130" fill="#fff" opacity=".85"/><text x="300" y="510" font-family="sans-serif" font-size="44" font-weight="700" fill="#fff" text-anchor="middle">${label}</text></svg>`)}`;

const ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { AppShell } from "@/components/voom/shell/AppShell";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { PlanWorkspace } from "@/components/voom/operating/PlanWorkspace";
  createRoot(document.getElementById("root")).render(
    <Providers films={window.__films ?? false} initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord({ timezone: "Asia/Dubai" })}>
      <AppShell><PlanWorkspace initial={window.__snapshot} ownerId="owner-a" uncoveredDates={window.__uncovered} attentionDecisions={window.__decisions ?? []}
        channelReadiness={[{channel:"instagram",connected:true,configured:true},{channel:"tiktok",connected:true,configured:true},{channel:"linkedin",connected:true,configured:true}]} /></AppShell>
    </Providers>,
  );
`;

export async function planMobileDocument(extraStubs) {
  return withClientBundle(await documentFrom('<div id="root"></div>'), buildClientBundle(ENTRY, extraStubs));
}

/** Script installed before the page loads. `reelUrl` lets a real server stand in for the data URL. */
export function planMobileStart({ reelUrl = REEL_DATA_URL, only = null, patch = {} } = {}) {
  const items = PLAN_ITEMS(reelUrl).filter((item) => !only || only.includes(item.draftId))
    .map((item) => ({ ...item, ...(patch[item.draftId] ?? {}) }));
  return `
  window.__blocked = []; window.__calls = []; window.__reelUrl = ${JSON.stringify(reelUrl)};
  window.__uncovered = ["2035-03-13", "2035-03-16"];
  window.__snapshot = { timeZone: "Asia/Dubai", today: "2035-03-11", cadence: "daily", cadenceLabel: "Daily", mode: "assisted",
    selectedChannels: ["instagram", "tiktok", "linkedin"], planId: "plan-1", planGoal: "Bring in weekend visitors", planValidFrom: "2035-03-11", planValidUntil: "2035-03-17",
    planDraftIds: ${JSON.stringify(items.map((item) => item.draftId))}, items: ${JSON.stringify(items)} };
  window.__generation = { id: "g-1", status: "generating", phase: "generating", mediaType: "video", generationMode: "text_to_video", durationSeconds: 8,
    createdAt: "2035-03-11T06:00:00Z", startedAt: "2035-03-11T06:00:30Z", completedAt: null, safeError: null, previewUrl: null };
  const wordsFor = (item) => ({ id: item.draftId, version: item.contentVersion, fingerprint: item.wordsFingerprint ?? "a".repeat(64), title: item.concept, caption: item.caption,
    mediaBrief: "Warm morning light.", description: item.description ?? "", script: item.script, channel: item.channel, reviewed: !item.wordsReviewPending,
    hasMedia: item.hasMedia, imageSupported: item.format === "post", credits: 5, remaining: 240, entitled: true });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.origin), method = (init.method || "GET").toUpperCase();
    if (url.protocol === "data:") return realFetch(input, init);
    let body = null; try { body = init.body ? JSON.parse(init.body) : null; } catch { body = "form"; }
    window.__calls.push({ method, path: url.pathname + url.search, body });
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
    const items = window.__snapshot.items, parts = url.pathname.split("/");
    if (method === "GET") {
      if (url.pathname === "/api/plan/weekly-note") return json({ ownerId: "owner-a", week: "2035-03-05", until: "2035-03-11", note: "" });
      if (url.pathname === "/api/plan/weekly") return json({ ownerId: "owner-a", today: "2035-03-11", until: "2035-03-17", timeZone: "Asia/Dubai",
        rows: items.map((item) => ({ item, words: wordsFor(item), revoked: false })) });
      if (url.pathname === "/api/plan/one-off") return json({ ownerId: "owner-a", items: [], limited: false });
      if (url.pathname === "/api/plan") return json({ snapshot: window.__snapshot });
      if (url.pathname === "/api/voom/workflow") return json({ ownerId: "owner-a", snapshot: window.__snapshot, attention: { counts: window.__counts ?? { approvals: 3, problems: 1, mediaWaits: 1, needsYou: 4 } } });
      if (url.pathname.endsWith("/status")) return json({ connected: true });
      if (/^\\/api\\/plan\\/items\\/[^/]+\\/words$/.test(url.pathname)) { const item = items.find((entry) => entry.draftId === parts[4]); return json({ ownerId: "owner-a", words: wordsFor(item) }); }
      if (/\\/generation$/.test(url.pathname)) return json({ generation: parts[3] === "p-gen" || parts[3] === "p-tt" ? window.__generation : null });
      if (/^\\/api\\/posts\\/[^/]+$/.test(url.pathname)) { const item = items.find((entry) => entry.draftId === parts[3]);
        const kind = item.format === "reel" ? "reel" : item.format === "story" ? "story" : "instagram_post";
        return json({ post: { id: item.draftId, contentVersion: item.contentVersion, timeZone: "Asia/Dubai", kind, typeLabel: item.contentTypeLabel, concept: item.concept, caption: item.caption, cta: "", hashtags: [],
          format: kind === "instagram_post" ? "1:1" : "9:16", origin: "mara", originLabel: "MARA", status: item.approvalGranted ? "approved" : "draft", internalState: item.approvalGranted ? "scheduled_internal" : "draft",
          internalStateLabel: item.approvalGranted ? "Scheduled" : "Draft", scheduledAt: item.publishAt, visualReady: item.hasMedia, mediaBrief: "",
          visual: item.hasMedia ? { displayName: item.mediaDisplayName ?? "visual", mimeType: item.mediaMimeType, byteSize: 31207, format: "9:16", previewUrl: window.__renewedUrl ?? item.mediaPreviewUrl } : null } }); }
      if (/\\/versions$/.test(url.pathname)) return json({ versions: [] });
    }
    window.__blocked.push(method + " " + url.pathname);
    return json({ error: "Not available in this fixture." }, 503);
  };
  window.__wait = async (test, message = "timed out", ms = 6000) => { const end = Date.now() + ms;
    while (Date.now() < end) { const value = test(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 25)); }
    throw new Error(message); };
  window.__card = (text) => [...document.querySelectorAll("#plan-week button")].find((button) => button.textContent.includes(text));
  window.__dialog = () => document.querySelector('[role="dialog"][aria-modal="true"]');
  window.__openPost = async (text) => { const card = await __wait(() => __card(text), "no card for " + text); card.focus(); card.click(); return __wait(__dialog, "preview did not open"); };`;
}

const base = { calendarItemId: null, sourceLabel: "Marketing Plan", sourcePlanId: "plan-1", contentVersion: 2, description: null, script: [], failedStage: null, failureMessage: null,
  missedReason: null, approvalActionId: null, hasMedia: false, instagramMediaId: null, mediaStatus: null, mediaPreviewUrl: null, mediaMimeType: null, mediaFromMara: false,
  queueStatus: null, approvalGranted: false, wordsReviewPending: false, connectionReady: true, connectionIssue: null, mediaDisplayName: null, production: null };
const day = (date, dayLabel, time, utc) => ({ localDate: date, slotDate: date, dayLabel, localTime: time, publishAt: `${date}T${utc}:00.000Z` });
const LONG_CAPTION = "Saturday mornings are slower here. The ovens go on at five, the first espresso is pulled at seven, and by nine the terrace is full of regulars catching up.\n\nCome for the coffee, stay for the cardamom buns. We keep a table for anyone who wants to sit with a book.\n\n#SpecialtyCoffee #WeekendPlans #DubaiCafes";

export const PLAN_ITEMS = (reel) => [
  { ...base, draftId: "p-pub", sourcePlanItemKey: "2035-03-11|instagram_post", channel: "instagram", channelLabel: "Instagram", format: "post", contentType: "post", contentTypeLabel: "Instagram Post",
    concept: "Meet the baker behind the buns", caption: LONG_CAPTION, ...day("2035-03-11", "Today", "9:00 AM", "05:00"), status: "published", statusLabel: "Published", queueStatus: "published", instagramMediaId: "m-1",
    approvalGranted: true, hasMedia: true, mediaStatus: "completed", mediaMimeType: "image/png", mediaPreviewUrl: picture("#f4a261", "#9d4edd", "Baker"), mediaFromMara: true },
  { ...base, draftId: "p-reel", sourcePlanItemKey: "2035-03-11|instagram_reel", channel: "instagram", channelLabel: "Instagram", format: "reel", contentType: "reel", contentTypeLabel: "Instagram Reel",
    concept: "A slow Saturday on the terrace, from first pour to last table", caption: LONG_CAPTION, ...day("2035-03-11", "Today", "2:09 PM", "10:09"), status: "scheduled", statusLabel: "Scheduled",
    queueStatus: "scheduled", approvalGranted: true, hasMedia: true, mediaStatus: "completed", mediaMimeType: "video/mp4", mediaPreviewUrl: reel, mediaFromMara: true, mediaDisplayName: "terrace.mp4" },
  { ...base, draftId: "p-img", sourcePlanItemKey: "2035-03-12|instagram_post", channel: "instagram", channelLabel: "Instagram", format: "post", contentType: "post", contentTypeLabel: "Instagram Post",
    concept: "Cardamom buns are back this week", caption: "They sell out by ten. Reserve yours before Friday.\n\n#CardamomBuns", ...day("2035-03-12", "Tomorrow", "6:30 PM", "14:30"), status: "ready_for_review", statusLabel: "Ready for review",
    hasMedia: true, mediaStatus: "completed", mediaMimeType: "image/png", mediaPreviewUrl: picture("#2a9d8f", "#264653", "Buns"), mediaFromMara: true },
  { ...base, draftId: "p-gen", sourcePlanItemKey: "2035-03-12|instagram_reel", channel: "instagram", channelLabel: "Instagram", format: "reel", contentType: "reel", contentTypeLabel: "Instagram Reel",
    concept: "Three ways to order a flat white", caption: "Which one are you?", ...day("2035-03-12", "Tomorrow", "8:00 PM", "16:00"), status: "generating", statusLabel: "Generating", mediaStatus: "generating" },
  { ...base, draftId: "p-fail", sourcePlanItemKey: "2035-03-14|instagram_reel", channel: "instagram", channelLabel: "Instagram", format: "reel", contentType: "reel", contentTypeLabel: "Instagram Reel",
    concept: "Behind the counter at opening time", caption: "Five in the morning looks like this.", ...day("2035-03-14", "Wed", "12:00 PM", "08:00"), status: "failed", statusLabel: "Needs attention", failedStage: "media", mediaStatus: "failed" },
  { ...base, draftId: "p-idea", sourcePlanItemKey: "2035-03-15|instagram_post", channel: "instagram", channelLabel: "Instagram", format: "post", contentType: "post", contentTypeLabel: "Instagram Post",
    concept: "Your weekend playlist, picked by our baristas", caption: "What we play before the doors open.", ...day("2035-03-15", "Thu", "5:00 PM", "13:00"), status: "planned", statusLabel: "Planned", wordsReviewPending: true },
  { ...base, draftId: "p-li", sourcePlanItemKey: "2035-03-17|linkedin_text", channel: "linkedin", channelLabel: "LinkedIn", format: "text", contentType: "text", contentTypeLabel: "LinkedIn Text Post",
    concept: "What running a small café taught us about hiring", caption: "We hire for curiosity first. Everything else can be taught at the machine.", ...day("2035-03-17", "Sat", "10:00 AM", "06:00"), status: "planned", statusLabel: "Draft — explicit LinkedIn approval required" },
];
