/**
 * Phase 4B (B7) — VOOM Flight in real headless Chromium.
 *
 * The optional mini-game mounts over an ACTIVE MARA video job, shows the
 * real phase status, steers with keyboard and pointer, scores locally, and
 * minimizes without touching the generation (zero POSTs from the game).
 * Screenshots land in `artifacts/phase4b/`.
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
    t.skip("no Chromium available for rendered VOOM Flight checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered VOOM Flight checks");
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

function onStart() {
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
      const res = await window.__mockFetch({ method, pathname: url.pathname, path: key });
      if (res) {
        return new Response(typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? {}), {
          status: res.status ?? 200,
          headers: { "Content-Type": "application/json" },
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
  window.__mockFetch = async ({ pathname }) => {
    if (pathname === "/api/posts/p1/generation") return { body: { generation: null } };
    return null;
  };
`;
}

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

test("Phase 4B VOOM Flight — open, steer, minimize without touching the job, desktop and mobile", async (t) => {
  const results = await runScenarios(t, async () => {
    const page = await mountPage("generation-panel-flight", PANEL_ENTRY);
    return [
      {
        name: "flight-desktop-light",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: onStart(),
        screenshot: "artifacts/phase4b/flight-desktop-light.png",
        evaluate: `(async () => {
          document.documentElement.classList.add("voom-shell");
          await __waitFor(() => document.body.innerText.includes("Play VOOM Flight while MARA works"), 5000, "launcher missing");
          const launcher = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Play VOOM Flight"));
          launcher.click();
          await __waitFor(() => document.querySelector("canvas") && document.querySelector('[aria-label="VOOM Flight play area"]'), 5000, "game never opened");
          await __sleep(250);
          const before = window.__voomFlight ? window.__voomFlight.y : null;
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
          await __sleep(300);
          window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowUp" }));
          const after = window.__voomFlight ? window.__voomFlight.y : null;
          const text = document.body.innerText;
          return {
            open: Boolean(document.querySelector('[role="dialog"][aria-label="VOOM Flight"]')),
            status: text.includes("MARA is preparing your video"),
            scoreLocal: text.includes("local to this visit"),
            hint: text.includes("Steer with") && text.includes("generation continues while you fly"),
            moved: before !== null && after !== null && after < before,
            noPercent: !/\\d{1,3}%/.test(text),
            posts: window.__fetchLog.filter((f) => f.method === "POST").length,
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
      {
        name: "flight-mobile-dark",
        html: page,
        width: 390,
        height: 844,
        onDocumentStart: onStart(),
        screenshot: "artifacts/phase4b/flight-mobile-dark.png",
        evaluate: `(async () => {
          document.documentElement.classList.add("voom-shell");
          document.documentElement.setAttribute("data-theme", "dark");
          await __waitFor(() => document.body.innerText.includes("Play VOOM Flight while MARA works"), 5000, "launcher missing");
          [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Play VOOM Flight")).click();
          await __waitFor(() => document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 5000, "game never opened");
          await __sleep(250);
          return {
            opened: Boolean(document.querySelector("canvas")),
            dark: document.documentElement.getAttribute("data-theme") === "dark",
            status: document.body.innerText.includes("MARA is preparing your video"),
            posts: window.__fetchLog.filter((f) => f.method === "POST").length,
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
      {
        name: "flight-mobile-minimized",
        html: page,
        width: 390,
        height: 844,
        onDocumentStart: onStart(),
        evaluate: `(async () => {
          document.documentElement.classList.add("voom-shell");
          document.documentElement.setAttribute("data-theme", "dark");
          await __waitFor(() => document.body.innerText.includes("Play VOOM Flight while MARA works"), 5000, "launcher missing");
          [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Play VOOM Flight")).click();
          await __waitFor(() => document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 5000, "game never opened");
          [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Minimize")).click();
          await __waitFor(() => !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 5000, "game never minimized");
          const panelStillActive = document.body.innerText.includes("Play VOOM Flight while MARA works")
            && [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Cancel");
          return {
            minimized: true,
            panelStillActive,
            posts: window.__fetchLog.filter((f) => f.method === "POST").length,
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
    ];
  });
  if (!results) return;

  const [desktop, mobile, minimized] = results;

  assertClean(desktop, desktop.name);
  assert.deepEqual(desktop.evaluate, {
    open: true,
    status: true,
    scoreLocal: true,
    hint: true,
    moved: true,
    noPercent: true,
    posts: 0,
    blocked: [],
  }, desktop.name);

  assertClean(mobile, mobile.name);
  assert.deepEqual(mobile.evaluate, {
    opened: true,
    dark: true,
    status: true,
    posts: 0,
    blocked: [],
  }, mobile.name);

  assertClean(minimized, minimized.name);
  assert.deepEqual(minimized.evaluate, {
    minimized: true,
    panelStillActive: true,
    posts: 0,
    blocked: [],
  }, minimized.name);
});
