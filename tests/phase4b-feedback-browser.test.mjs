/**
 * Phase 4B (B3) — rendered waiting feedback in real headless Chromium.
 *
 * Desktop + mobile over the repository's CDP harness with synthetic fixtures:
 * opens the post editor, triggers MARA image generation against a slow mocked
 * endpoint, and verifies the busy experience the customer actually sees —
 * the disabled "MARA is working…" button, the blur veil over the preview, and
 * the rotating honest waiting line (no percentages, no completion times).
 *
 * Screenshots land in `artifacts/phase4b/` for the review record.
 * Skips cleanly when no Chromium binary is available.
 */
import { HOLD_JS } from './helpers/hold.mjs';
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
    t.skip("no Chromium available for rendered Phase 4B feedback checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered Phase 4B feedback checks");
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

const POST_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { useModal } from "@/lib/voom/modal";
  import { PostEditorModal } from "@/components/voom/modals/PostEditorModal";
  function Launcher() {
    const { open } = useModal();
    return <button type="button" id="open-btn" onClick={() => open(<PostEditorModal postId="p-1" />)}>Open editor</button>;
  }
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <Launcher />
    </Providers>,
  );
`;

// Strict loopback-only fetch prelude + synthetic post. The generate endpoint is
// deliberately slow (8s) so the busy state is observable for the screenshot;
// the response never arrives inside the scenario.
const ON_START = `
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
  window.__post = {
    id: "p-1", contentVersion: 3, timeZone: "Asia/Dubai", kind: "instagram_post",
    typeLabel: "Instagram Post", concept: "Morning espresso", caption: "Original caption",
    cta: "Visit us", hashtags: ["coffee"], format: "1:1", origin: "mara", originLabel: "MARA",
    status: "draft", internalState: "draft", internalStateLabel: "Draft", scheduledAt: null,
    visual: null, visualReady: false, mediaBrief: "Warm latte art on oak table",
  };
  window.__mockFetch = async ({ method, pathname }) => {
    if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
    if (pathname === "/api/posts/p-1" && method === "GET") return { body: { post: window.__post } };
    if (pathname === "/api/posts/p-1/generation") return { body: { generation: null } };
    if (pathname === "/api/posts/p-1/versions") return { body: { versions: [] } };
    if (pathname === "/api/posts/p-1/generate" && method === "POST") {
      await new Promise((resolve) => setTimeout(resolve, 8000));
      return { status: 402, body: { error: "Not enough credits." } };
    }
    return null;
  };
`;

const OPEN_AND_TRIGGER = `
  document.getElementById("open-btn").click();
  await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Morning espresso"), 6000, "editor never opened");
  const dialog = document.querySelector('[role="dialog"]');
  const generate = [...dialog.querySelectorAll("button")].find((b) => b.textContent.includes("Generate image with MARA"));
  if (!generate) throw new Error("generate button not found");
  ${HOLD_JS}
  await __hold(generate);
  await __waitFor(() => dialog.innerText.includes("MARA is working…"), 3000, "busy label never appeared");
  await __waitFor(() => dialog.querySelector('[aria-busy="true"]'), 3000, "veil never appeared");
  await __waitFor(() => dialog.innerText.includes("MARA is painting your picture"), 3000, "waiting line never appeared");
`;

function busyState() {
  return `{
    busyLabel: [...document.querySelector('[role="dialog"]').querySelectorAll("button")].some((b) => b.textContent.includes("MARA is working…")),
    veil: Boolean(document.querySelector('[role="dialog"] [aria-busy="true"]')),
    veilBlur: getComputedStyle(document.querySelector('[role="dialog"] [aria-busy="true"]')).backdropFilter !== "none",
    waitingLine: (document.querySelector('[role="dialog"]').innerText.match(/MARA is painting[^\\n]*/) || [""])[0],
    noPercent: !/%\\s|\\d+%/.test(document.querySelector('[role="dialog"]').innerText),
    generateDisabled: [...document.querySelector('[role="dialog"]').querySelectorAll("button")].find((b) => b.textContent.includes("MARA is working"))?.disabled === true,
    blocked: window.__blockedRequests.slice(),
  }`;
}

test("Phase 4B rendered waiting feedback — MARA image generation at desktop and mobile widths", async (t) => {
  const results = await runScenarios(t, async () => {
    const page = await mountPage("feedback-post", POST_ENTRY);
    return [
      {
        name: "image-busy-desktop",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: ON_START,
        screenshot: "artifacts/phase4b/feedback-image-busy-desktop.png",
        evaluate: `(async () => {
          ${OPEN_AND_TRIGGER}
          await __sleep(80);
          return ${busyState()};
        })()`,
      },
      {
        name: "image-busy-mobile",
        html: page,
        width: 390,
        height: 844,
        onDocumentStart: ON_START,
        screenshot: "artifacts/phase4b/feedback-image-busy-mobile.png",
        evaluate: `(async () => {
          ${OPEN_AND_TRIGGER}
          await __sleep(80);
          return ${busyState()};
        })()`,
      },
    ];
  });
  if (!results) return;

  for (const result of results) {
    assertClean(result, result.name);
    assert.ok(result.evaluate.busyLabel, `${result.name}: busy button label`);
    assert.ok(result.evaluate.generateDisabled, `${result.name}: generate button disabled while busy`);
    assert.ok(result.evaluate.veil, `${result.name}: blur veil over the preview`);
    assert.ok(result.evaluate.veilBlur, `${result.name}: veil actually blurs (backdrop-filter)`);
    assert.match(result.evaluate.waitingLine, /MARA is painting your picture/, `${result.name}: honest rotating line`);
    assert.ok(result.evaluate.noPercent, `${result.name}: no percentages in the dialog`);
    assert.deepEqual(result.evaluate.blocked, [], `${result.name}: no unmocked fetches`);
  }
});

test("A failed paid hold on a phone brings its message into view, once, with nothing left hidden above", async (t) => {
  const start = ON_START.replace("setTimeout(resolve, 8000)", "setTimeout(resolve, 60)");
  const evaluate = `(async () => {
    document.getElementById("open-btn").click();
    await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Morning espresso"), 6000, "editor never opened");
    const dialog = document.querySelector('[role="dialog"]');
    const generate = [...dialog.querySelectorAll("button")].find((b) => b.textContent.includes("Generate image with MARA"));
    generate.scrollIntoView({ block: "start" });
    await __sleep(60);
    const hiddenAbove = dialog.querySelector(".overflow-y-auto")?.scrollTop ?? -1;
    ${HOLD_JS}
    await __hold(generate);
    const alert = await __waitFor(() => [...dialog.querySelectorAll('[role="alert"]')].find((n) => n.innerText.includes("Not enough credits")), 3000, "no message");
    const inView = () => { const b = alert.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return b.top >= 0 && b.bottom <= innerHeight && alert.contains(hit); };
    await __waitFor(inView, 2500, "the message stayed out of sight");
    return { hiddenAbove, seen: inView(), sent: window.__fetchLog.filter((r) => r.path.endsWith("/generate")).length, blocked: window.__blockedRequests.slice() };
  })()`;
  const results = await runScenarios(t, async () => {
    const html = await mountPage("feedback-post", POST_ENTRY);
    const reduced = `${start};document.addEventListener("DOMContentLoaded",()=>{document.documentElement.dataset.motion="reduce"});`;
    return [
      { name: "message-iphone", html, width: 390, height: 844, mobile: true, onDocumentStart: start, evaluate },
      { name: "message-small-reduced", html, width: 320, height: 640, mobile: true, onDocumentStart: reduced, evaluate },
    ];
  });
  if (!results) return;
  for (const result of results) {
    assertClean(result, result.name);
    assert.ok(result.evaluate.hiddenAbove > 60, `${result.name}: the message starts out of sight (${result.evaluate.hiddenAbove})`);
    assert.equal(result.evaluate.seen, true, result.name);
    assert.equal(result.evaluate.sent, 1, result.name);
    assert.deepEqual(result.evaluate.blocked, [], result.name);
  }
});
