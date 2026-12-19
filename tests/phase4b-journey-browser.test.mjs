/**
 * Phase 4B (B6) — comprehensive UX polish in real headless Chromium.
 *
 * Three rendered surfaces, desktop + mobile, light + dark:
 *  1. The Plan screen with its single primary build/replenish action and the
 *     uncovered-dates note that explains without a second competing button.
 *  2. The alternative TikTok connection card with naturalized copy — the
 *     required authorization disclosure is still there, verbatim.
 *  3. The MARA video panel stating the real credit cost while it works.
 *
 * Screenshots land in `artifacts/phase4b/` for the review record.
 * Skips cleanly when no Chromium binary is available.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync } from "node:fs";
import {
  RenderedSurfaceUnavailable,
  documentFrom,
  findBrowser,
  measureRenderedPages,
  withClientBundle,
} from "./helpers/rendered-surface.mjs";
import { buildClientBundle } from "./helpers/client-bundle.mjs";

mkdirSync("artifacts/phase4b", { recursive: true });

let browserChecked = false;
let browserAvailable = false;

function hasBrowser() {
  if (!browserChecked) {
    browserChecked = true;
    browserAvailable = Boolean(findBrowser());
  }
  return browserAvailable;
}

const pageCache = new Map();

async function mountPage(key, entrySource) {
  if (!pageCache.has(key)) {
    const bundle = buildClientBundle(entrySource);
    pageCache.set(key, withClientBundle(await documentFrom('<div id="root"></div>'), bundle));
  }
  return pageCache.get(key);
}

async function runScenarios(t, buildScenarios) {
  if (!hasBrowser()) {
    t.skip("no Chromium available for rendered Phase 4B journey checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered Phase 4B journey checks");
      return null;
    }
    throw error;
  }
}

function assertClean(result, label) {
  assert.equal(result.evaluateError, null,
    `${label}: evaluateError = ${JSON.stringify(result.evaluateError)} | console=${JSON.stringify(result.consoleMessages.slice(-4))} | body=${JSON.stringify((result.bodyText ?? "").slice(0, 240))}`);
  const bad = result.consoleMessages.filter((message) => message.level === "exception" || message.level === "error");
  assert.deepEqual(bad, [], `${label}: unexpected console/page errors: ${JSON.stringify(bad)}`);
  assert.ok(
    result.documentScrollWidth <= result.innerWidth + 1 && result.bodyScrollWidth <= result.innerWidth + 1,
    `${label} (${result.innerWidth}px): overflow doc=${result.documentScrollWidth} body=${result.bodyScrollWidth} offenders=${JSON.stringify(result.overflowing?.slice(0, 5))}`,
  );
}

const THEME_BODY = `
  document.documentElement.classList.add("voom-shell");
  document.body.classList.add("voom-shell");
  if (${JSON.stringify("THEME_DARK")}) {
    document.documentElement.setAttribute("data-theme", "dark");
    document.documentElement.classList.add("dark");
    document.body.classList.add("dark");
  }
`;

/** Strict loopback-only fetch prelude with the Plan + panel fixtures. */
function onStart(options = {}) {
  const generation = JSON.stringify(options.generation ?? null);
  return `
  window.__blockedRequests = [];
  window.__fetchLog = [];
  window.fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : (input && input.url) || String(input);
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) {
      window.__blockedRequests.push(url.href);
      throw new Error("Blocked external fetch: " + url.href);
    }
    const method = (init.method || "GET").toUpperCase();
    const key = url.pathname + url.search;
    window.__fetchLog.push({ method, path: key });
    if (typeof window.__mockFetch === "function") {
      const res = await window.__mockFetch({ method, pathname: url.pathname, search: url.search, path: key });
      if (res) {
        if (res instanceof Response) return res;
        return new Response(typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? {}), {
          status: res.status ?? 200,
          headers: { "Content-Type": "application/json", ...(res.headers || {}) },
        });
      }
    }
    window.__blockedRequests.push(method + " " + key);
    throw new Error("Unmocked local fetch: " + method + " " + key);
  };
  window.__sleep = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
  window.__waitFor = async (fn, ms = 4000, msg = "timed out") => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(typeof msg === "function" ? msg() : msg);
  };
  window.__generation = ${generation};
  window.__mockFetch = async ({ pathname, search }) => {
    if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
    if (pathname === "/api/integrations/tiktok/status") return { body: { connection: { connected: false, configured: true } } };
    if (pathname === "/api/integrations/postonce/status") {
      return { body: { available: true, connected: true, status: "connected", username: "ada_shop" } };
    }
    if (pathname.startsWith("/api/plan/items/") && pathname.endsWith("/words")) {
      return { body: { ownerId: "owner-a", words: { version: 1, title: "Plan item", caption: "Caption", mediaBrief: "Brief" } } };
    }
    if (pathname === "/api/plan/weekly") {
      return { body: { ownerId: "owner-a", today: "2035-03-11", until: "2035-03-17", timeZone: "Asia/Dubai", rows: [] } };
    }
    if (pathname === "/api/plan/weekly-note") {
      return { body: { ownerId: "owner-a", week: "2035-03-10", until: "2035-03-16", note: "" } };
    }
    if (pathname === "/api/plan/one-off") {
      return { body: { ownerId: "owner-a", items: [], limited: false } };
    }
    if (pathname === "/api/posts/p1/generation") {
      return { body: { generation: window.__generation } };
    }
    return null;
  };
`;
}

const PLAN_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { PlanWorkspace } from "@/components/voom/operating/PlanWorkspace";
  import { EMPTY_SNAPSHOT } from "@/lib/voom/workflow/read";
  const plan = (over = {}) => ({
    draftId: "p-" + Math.random().toString(36).slice(2, 7),
    channel: "instagram", status: "planned", statusLabel: "Planned", concept: "Plan item",
    publishAt: "2035-03-11T10:00:00.000Z", dayLabel: "Tue", localTime: "2:00 PM",
    queueStatus: null, approvalGranted: false, approvalActionId: null, failedStage: null,
    description: "", format: "Post", hasMedia: false, mediaStatus: null, mediaPreviewUrl: null,
    caption: "", ...over,
  });
  const snapshot = {
    ...EMPTY_SNAPSHOT,
    today: "2035-03-11",
    planId: "plan-1",
    planValidFrom: "2035-03-10",
    planValidUntil: "2035-03-17",
    mode: "assisted",
    selectedChannels: ["instagram", "tiktok"],
    planDraftIds: ["a", "b"],
    items: [plan({ draftId: "a" }), plan({ draftId: "b", publishAt: "2035-03-12T09:00:00.000Z", dayLabel: "Wed" })],
  };
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <div className="min-h-screen bg-bg text-text">
        <PlanWorkspace initial={snapshot} ownerId="owner-a" uncoveredDates={["2035-03-13"]} />
      </div>
    </Providers>,
  );
`;

const CARD_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { PostOnceConnectCard } from "@/components/voom/postonce/PostOnceConnectCard";
  createRoot(document.getElementById("root")).render(
    <main className="min-h-screen bg-bg text-text p-4"><PostOnceConnectCard /></main>,
  );
`;

const PANEL_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { GenerationPanel } from "@/components/voom/modals/GenerationPanel";
  const initial = {
    id: "g-1", status: "queued", phase: "preparing", mediaType: "video",
    generationMode: "provider", durationSeconds: 8,
    createdAt: "2035-03-11T10:00:00.000Z", startedAt: null,
    completedAt: null, safeError: null, previewUrl: null,
  };
  createRoot(document.getElementById("root")).render(
    <div className="min-h-screen bg-bg text-text p-6">
      <GenerationPanel postId="p1" kind="reel" initial={initial} preparing={false} onSettled={() => {}} />
    </div>,
  );
`;

const GENERATION = {
  id: "g-1", status: "queued", phase: "preparing", mediaType: "video",
  generationMode: "provider", durationSeconds: 8,
  createdAt: "2035-03-11T10:00:00.000Z", startedAt: null,
  completedAt: null, safeError: null, previewUrl: null,
};

test("Phase 4B rendered journey — plan CTA, naturalized connection card, honest video panel", async (t) => {
  const results = await runScenarios(t, async () => {
    const plan = await mountPage("plan-workspace", PLAN_ENTRY);
    const card = await mountPage("postonce-card", CARD_ENTRY);
    const panel = await mountPage("generation-panel", PANEL_ENTRY);
    return [
      {
        name: "journey-plan-desktop-light",
        html: plan,
        width: 1440,
        height: 900,
        onDocumentStart: onStart({}),
        screenshot: "artifacts/phase4b/journey-plan-desktop-light.png",
        evaluate: `(async () => {
          ${THEME_BODY.replace('"THEME_DARK"', "false")}
          await __waitFor(() => document.body.innerText.includes("Build plan") || document.body.innerText.includes("Replenish plan"), 5000, "plan never rendered");
          await __sleep(80);
          const buildButtons = [...document.querySelectorAll("button")]
            .filter((b) => /^(Replenish plan|Build plan|Building|Plan up to date)/.test(b.textContent.trim())).length;
          const note = (document.body.innerText.match(/uncovered date/g) || []).length;
          const noteHasButton = (() => {
            const el = [...document.querySelectorAll("p")].find((p) => p.textContent.includes("uncovered date"));
            const box = el && el.parentElement && el.parentElement.parentElement;
            return box ? box.querySelectorAll("button").length : -1;
          })();
          return { buildButtons, note, noteHasButton, blocked: window.__blockedRequests.slice() };
        })()`,
      },
      {
        name: "journey-card-mobile-dark",
        html: card,
        width: 390,
        height: 844,
        onDocumentStart: onStart({ dark: true }),
        screenshot: "artifacts/phase4b/journey-card-mobile-dark.png",
        evaluate: `(async () => {
          ${THEME_BODY.replace('"THEME_DARK"', "true")}
          await __waitFor(() => document.body.innerText.includes("Alternative TikTok connection"), 5000, "card never rendered");
          await __sleep(80);
          const buttons = [...document.querySelectorAll("button")].map((b) => b.textContent.trim());
          const text = document.body.innerText;
          return {
            title: text.includes("Alternative TikTok connection"),
            disclosure: text.includes("consent screen shows PostOnce"),
            limits: /1.*3.*10|Free.*1.*Pro.*3.*Max.*10/s.test(text),
            reconnect: buttons.some((b) => b.includes("Reconnect TikTok")),
            noPlumbingButtons: buttons.every((b) => !/through PostOnce/.test(b)),
            noOldTitle: !text.includes("TikTok through PostOnce"),
            dark: document.documentElement.getAttribute("data-theme") === "dark",
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
      {
        name: "journey-panel-desktop-dark",
        html: panel,
        width: 1440,
        height: 900,
        onDocumentStart: onStart({ dark: true, generation: GENERATION }),
        screenshot: "artifacts/phase4b/journey-panel-desktop-dark.png",
        evaluate: `(async () => {
          ${THEME_BODY.replace('"THEME_DARK"', "true")}
          await __waitFor(() => document.body.innerText.includes("credits per video"), 5000, "credit line never rendered");
          await __sleep(80);
          const text = document.body.innerText;
          return {
            cost: text.includes("40 credits per video"),
            steps: ["PREPARING", "GENERATING", "PROCESSING", "READY"].every((s) => text.includes(s)),
            honestWait: text.includes("MARA is reading your brand and plan"),
            noPercent: !/\\d{1,3}%/.test(text),
            noEta: !/\\b\\d+\\s*(minute|second|min|sec)s?\\b\\s*(left|remaining)/i.test(text),
            cancelPlain: [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Cancel"),
            dark: document.documentElement.getAttribute("data-theme") === "dark",
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
    ];
  });
  if (!results) return;

  const [plan, card, panel] = results;

  assertClean(plan, plan.name);
  assert.deepEqual(plan.evaluate, {
    buildButtons: 1,
    note: 1,
    noteHasButton: 0,
    blocked: [],
  }, plan.name);

  assertClean(card, card.name);
  assert.deepEqual(card.evaluate, {
    title: true,
    disclosure: true,
    limits: true,
    reconnect: true,
    noPlumbingButtons: true,
    noOldTitle: true,
    dark: true,
    blocked: [],
  }, card.name);

  assertClean(panel, panel.name);
  assert.deepEqual(panel.evaluate, {
    cost: true,
    steps: true,
    honestWait: true,
    noPercent: true,
    noEta: true,
    cancelPlain: true,
    dark: true,
    blocked: [],
  }, panel.name);
});
