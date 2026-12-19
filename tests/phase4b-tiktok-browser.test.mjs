/**
 * Phase 4B (B4) — one seamless TikTok flow in real headless Chromium.
 *
 * Desktop + mobile over the repository's CDP harness with synthetic
 * fixtures: the sheet picks a path from real connection state with no
 * provider picker, shows the account that will receive the post, and — when
 * the default path can't serve — offers the connected account as one
 * explicit action instead of switching on its own. No provider name appears
 * in any customer-visible text.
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
    t.skip("no Chromium available for rendered Phase 4B TikTok flow checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered Phase 4B TikTok flow checks");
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

const SHEET_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { ModalShell } from "@/components/voom/ui/Modal";
  import { TikTokPostSheet } from "@/components/voom/modals/TikTokPostSheet";
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <div className="p-4"><ModalShell wide><TikTokPostSheet draftId="d-1" onCancel={() => {}} onPosted={() => {}} /></ModalShell></div>
    </Providers>,
  );
`;

/** Strict loopback-only fetch prelude; `directMode` drives the default path. */
function onStart(directMode) {
  return `
  window.__blockedRequests = [];
  window.__fetchLog = [];
  window.__directMode = ${JSON.stringify(directMode)};
  window.fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : (input && input.url) || String(input);
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) {
      window.__blockedRequests.push(url.href);
      throw new Error("Blocked external fetch: " + url.href);
    }
    const method = (init.method || "GET").toUpperCase();
    const key = url.pathname + url.search;
    let body = null;
    if (typeof init.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    window.__fetchLog.push({ method, path: key, body });
    if (typeof window.__mockFetch === "function") {
      const res = await window.__mockFetch({ method, pathname: url.pathname, search: url.search, path: key, body });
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
  window.__mockFetch = async ({ pathname, search }) => {
    if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
    if (pathname === "/api/integrations/tiktok/status") {
      return { body: { connection: { connected: window.__directMode !== "missing", configured: true } } };
    }
    if (pathname === "/api/integrations/postonce/status") {
      return { body: { available: true, connected: true, status: "connected", username: "ada_tt" } };
    }
    if (pathname === "/api/social-drafts/d-1/tiktok-post") {
      if (search.includes("provider=postonce")) {
        return { body: {
          provider: "postonce",
          creator: { nickname: "AltAda", username: "ada_tt", avatarUrl: null, privacyOptions: ["SELF_ONLY"], commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoPostDurationSec: 60 },
          appAudited: true, caption: "Connected caption", scheduledAt: null, settings: null, contentVersion: 1,
          video: { previewUrl: null, mimeType: "video/mp4", displayName: "clip.mp4", publishable: true },
        } };
      }
      if (window.__directMode === "expired") {
        return { status: 409, body: { error: "Connect your TikTok account to post this video.", code: "tiktok_not_connected" } };
      }
      return { body: {
        creator: { nickname: "DirectAda", username: "direct_ada", avatarUrl: null, privacyOptions: ["SELF_ONLY"], commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoPostDurationSec: 60 },
        appAudited: true, caption: "Direct caption", scheduledAt: null, settings: null, contentVersion: 1,
        video: { previewUrl: null, mimeType: "video/mp4", displayName: "clip.mp4", publishable: true },
      } };
    }
    return null;
  };
`;
}

/** Shared post-evaluate probes for every scenario. */
function probe() {
  return `{
    radios: document.querySelectorAll('input[type="radio"][name="tiktok-provider"]').length,
    noProviderWords: !/PostOnce/i.test(document.body.innerText),
    bannerPresent: /Posting to TikTok as/.test(document.body.innerText),
    account: (document.body.innerText.match(/DirectAda|AltAda/) || [""])[0],
    blocked: window.__blockedRequests.slice(),
    sheetGets: window.__fetchLog.filter((f) => f.method === "GET" && f.path.startsWith("/api/social-drafts/")).map((f) => f.path),
  }`;
}

test("Phase 4B rendered TikTok flow — default account, explicit alternate action, desktop and mobile", async (t) => {
  const results = await runScenarios(t, async () => {
    const page = await mountPage("tiktok-sheet", SHEET_ENTRY);
    return [
      {
        name: "tiktok-sheet-default-desktop",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: onStart("connected"),
        screenshot: "artifacts/phase4b/tiktok-sheet-default-desktop.png",
        evaluate: `(async () => {
          await __waitFor(() => document.body.innerText.includes("DirectAda"), 4000, "direct sheet never loaded");
          await __sleep(60);
          return ${probe()};
        })()`,
      },
      {
        name: "tiktok-sheet-offer-mobile",
        html: page,
        width: 390,
        height: 844,
        onDocumentStart: onStart("expired"),
        screenshot: "artifacts/phase4b/tiktok-sheet-offer-mobile.png",
        evaluate: `(async () => {
          await __waitFor(() => document.body.innerText.includes("Connect your TikTok account to post this video"), 4000, "error never rendered");
          const offer = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Continue with @ada_tt"));
          if (!offer) throw new Error("explicit alternate action missing");
          const switchedOnItsOwn = window.__fetchLog.some((f) => f.path.includes("provider=postonce"));
          const state = ${probe()};
          return { ...state, offerVisible: true, switchedOnItsOwn };
        })()`,
      },
      {
        name: "tiktok-sheet-connected-mobile",
        html: page,
        width: 390,
        height: 844,
        onDocumentStart: onStart("expired"),
        screenshot: "artifacts/phase4b/tiktok-sheet-connected-mobile.png",
        evaluate: `(async () => {
          await __waitFor(() => document.body.innerText.includes("Connect your TikTok account to post this video"), 4000, "error never rendered");
          [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Continue with @ada_tt")).click();
          await __waitFor(() => document.body.innerText.includes("AltAda"), 4000, "connected account never loaded");
          await __sleep(60);
          return ${probe()};
        })()`,
      },
    ];
  });
  if (!results) return;

  const [desktop, offer, connected] = results;
  assertClean(desktop, desktop.name);
  assert.deepEqual(desktop.evaluate, {
    radios: 0,
    noProviderWords: true,
    bannerPresent: true,
    account: "DirectAda",
    blocked: [],
    sheetGets: ["/api/social-drafts/d-1/tiktok-post"],
  });

  assertClean(offer, offer.name);
  assert.deepEqual(offer.evaluate, {
    radios: 0,
    noProviderWords: true,
    bannerPresent: false,
    account: "",
    blocked: [],
    sheetGets: ["/api/social-drafts/d-1/tiktok-post"],
    offerVisible: true,
    switchedOnItsOwn: false,
  });

  assertClean(connected, connected.name);
  assert.deepEqual(connected.evaluate, {
    radios: 0,
    noProviderWords: true,
    bannerPresent: true,
    account: "AltAda",
    blocked: [],
    sheetGets: [
      "/api/social-drafts/d-1/tiktok-post",
      "/api/social-drafts/d-1/tiktok-post?provider=postonce",
    ],
  });
});
