/**
 * Phase 4B (B5) — visual consistency in real headless Chromium.
 *
 * Opens the post editor (the surface whose approve action used to be black)
 * at desktop/light and mobile/dark and verifies what the customer sees
 * (the harness root carries .voom-shell so the design tokens resolve, the
 * same way the real app shell does):
 * the primary action renders the VOOM purple create gradient, the secondary
 * stays neutral, no opaque near-black button remains, and the brand focus
 * ring token is on the action classes. Screenshots land in
 * `artifacts/phase4b/` for the review record.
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
    t.skip("no Chromium available for rendered Phase 4B visual checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered Phase 4B visual checks");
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
      return { status: 402, body: { error: "Not enough credits." } };
    }
    return null;
  };
`;

const OPEN_EDITOR = `
  document.getElementById("open-btn").click();
  await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Morning espresso"), 6000, "editor never opened");
  await __sleep(80);
`;

function styleProbe() {
  return `(() => {
    const dialog = document.querySelector('[role="dialog"]');
    const buttons = [...dialog.querySelectorAll("button")];
    // The graphite CTA was literally the bg-text class: a fill equal to
    // the theme's text token. Compare against that token, not a raw
    // darkness guess (dark surfaces are legitimately near-black).
    const tokenProbe = document.createElement("div");
    tokenProbe.style.color = getComputedStyle(document.documentElement).getPropertyValue("--text").trim() || "#000000";
    document.body.appendChild(tokenProbe);
    const textRgb = getComputedStyle(tokenProbe).color;
    tokenProbe.remove();
    const isOpaque = (bg) => bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)" && !bg.endsWith(", 0)");
    const isGraphiteFill = (bg) => isOpaque(bg) && bg === textRgb;
    const primary = buttons.find((b) => b.className.includes("voom-create-btn"));
    const save = buttons.find((b) => b.textContent.includes("Save Draft"));
    const blackButtons = buttons
      .filter((b) => { const bg = getComputedStyle(b).backgroundColor; return isGraphiteFill(bg); })
      .map((b) => b.textContent.trim().slice(0, 30));
    const focusToken = (b) => Boolean(b) && b.className.includes("focus-visible:ring-brand");
    return {
      theme: document.documentElement.dataset.theme || "light",
      primaryGradient: primary ? getComputedStyle(primary).backgroundImage.includes("linear-gradient") : false,
      primaryWhiteText: primary ? getComputedStyle(primary).color === "rgb(255, 255, 255)" : false,
      primaryHasBrandRing: focusToken(primary),
      saveNeutral: save ? !isGraphiteFill(getComputedStyle(save).backgroundColor) : null,
      blackButtons: blackButtons,
      blocked: window.__blockedRequests.slice(),
    };
  })()`;
}

test("Phase 4B rendered visual consistency — purple primary, neutral secondary, light desktop + dark mobile", async (t) => {
  const results = await runScenarios(t, async () => {
    const page = await mountPage("visual-editor", POST_ENTRY);
    return [
      {
        name: "visual-editor-desktop-light",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: ON_START,
        screenshot: "artifacts/phase4b/visual-primary-desktop-light.png",
        evaluate: `(async () => {
          document.documentElement.classList.add("voom-shell");
          document.body.classList.add("voom-shell");
          ${OPEN_EDITOR}
          return ${styleProbe()};
        })()`,
      },
      {
        name: "visual-editor-mobile-dark",
        html: page,
        width: 390,
        height: 844,
        onDocumentStart: ON_START,
        screenshot: "artifacts/phase4b/visual-primary-mobile-dark.png",
        evaluate: `(async () => {
          document.documentElement.classList.add("voom-shell");
          document.body.classList.add("voom-shell");
          document.documentElement.dataset.theme = "dark";
          ${OPEN_EDITOR}
          document.documentElement.dataset.theme = "dark";
          return ${styleProbe()};
        })()`,
      },
    ];
  });
  if (!results) return;

  for (const result of results) {
    assertClean(result, result.name);
    assert.equal(result.evaluate.primaryGradient, true, `${result.name}: primary renders the purple gradient`);
    assert.equal(result.evaluate.primaryWhiteText, true, `${result.name}: primary text is white`);
    assert.equal(result.evaluate.primaryHasBrandRing, true, `${result.name}: primary carries the brand focus ring class`);
    assert.equal(result.evaluate.saveNeutral, true, `${result.name}: secondary action stays neutral`);
    assert.deepEqual(result.evaluate.blackButtons, [], `${result.name}: no opaque near-black buttons`);
    assert.deepEqual(result.evaluate.blocked, [], `${result.name}: every fetch mocked`);
  }
  assert.equal(results[0].evaluate.theme, "light", "desktop scenario stays on the light theme");
  assert.equal(results[1].evaluate.theme, "dark", "mobile scenario renders the dark theme");
});
