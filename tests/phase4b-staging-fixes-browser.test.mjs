/**
 * Phase 4B staging fixes — portaled modal surfaces in real headless Chromium.
 *
 * Reproduces the hosted-acceptance defects outside the application shell
 * (ModalHost is a sibling of .voom-shell in the real app):
 *  1. primary buttons must resolve the --create gradient (computed
 *     background-image, not class names) with a clearly visible foreground;
 *  2. the sticky modal head/foot must be opaque and theme-aware in light and
 *     dark, at desktop and mobile widths;
 *  3. the editor lifecycle Save draft → Approve → Schedule keeps its correct
 *     subsequent actions and confirmation feedback.
 *
 * Screenshots land in `artifacts/phase4b/`. Skips without Chromium.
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
    t.skip("no Chromium available for rendered staging-fix checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered staging-fix checks");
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

/** Strict loopback-only fetch + the real PostEditorModal fixtures. */
function onStart(dark) {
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
    let body = null;
    if (typeof init.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    window.__fetchLog.push({ method, path: key, body });
    if (typeof window.__mockFetch === "function") {
      const res = await window.__mockFetch({ method, pathname: url.pathname, path: key, body });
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
  window.__setInput = (el, value) => {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  window.__post = {
    id: "p-1", contentVersion: 1, timeZone: "Asia/Dubai", kind: "instagram_post",
    typeLabel: "Instagram Post", concept: "Morning espresso", caption: "Original caption",
    cta: "Visit us", hashtags: ["coffee"], format: "1:1", origin: "mara", originLabel: "MARA",
    status: "draft", internalState: "draft", internalStateLabel: "Draft", scheduledAt: null,
    visual: null, visualReady: false, mediaBrief: "Warm latte art on oak table",
  };
  window.__mockFetch = async ({ method, pathname, body }) => {
    if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
    if (pathname === "/api/posts/p-1" && method === "PATCH") {
      await new Promise((resolve) => setTimeout(resolve, 250));
      window.__post = {
        ...window.__post,
        contentVersion: window.__post.contentVersion + 1,
        caption: body.caption ?? window.__post.caption,
        scheduledAt: body.scheduledAt !== undefined ? body.scheduledAt : window.__post.scheduledAt,
        ...(body.action === "approve" ? { status: "approved", internalState: "approved", internalStateLabel: "Approved" } : {}),
      };
      return { body: { post: window.__post, message: body.action === "approve" ? "Approved inside Voom." : undefined } };
    }
    if (pathname === "/api/posts/p-1" && method === "GET") return { body: { post: window.__post } };
    if (pathname === "/api/posts/p-1/generation") return { body: { generation: null } };
    if (pathname === "/api/posts/p-1/versions") return { body: { versions: [] } };
    return null;
  };
  if (document.documentElement) document.documentElement.setAttribute("data-theme", ${JSON.stringify(dark ? "dark" : "light")});
`;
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

const OPEN_POST = `
  document.getElementById("open-btn").click();
  await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Morning espresso"), 6000, "editor never opened");
`;

/**
 * Computed-style probe: proves token resolution through real getComputedStyle,
 * not class names — gradient background, opaque sticky chrome, WCAG contrast.
 */
const SURFACE_PROBE = `
  const dialog = document.querySelector('[role="dialog"]');
  const foot = dialog.querySelector("div.sticky.bottom-0");
  const head = dialog.querySelector("div.sticky.top-0");
  const shell = dialog.firstElementChild;
  const primary = [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Approve");
  const cs = (el) => getComputedStyle(el);
  const parseRgb = (value) => (value.match(/[0-9.]+/g) || []).slice(0, 3).map(Number);
  const luminance = ([r, g, b]) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const contrast = (a, b) => {
    const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const bgImage = cs(primary).backgroundImage;
  const stops = [...String(bgImage).matchAll(/rgb\\(([0-9]+), ([0-9]+), ([0-9]+)\\)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  const white = [255, 255, 255];
  const minContrast = stops.length ? Math.min(...stops.map((stop) => contrast(stop, white))) : 0;
  const title = head.querySelector("h2");
  let ringRule = false;
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of rules) {
      if (rule.selectorText && rule.selectorText.includes(":focus-visible") && rule.style && rule.style.boxShadow) ringRule = true;
    }
  }
  const portal = document.querySelector(".voom-portal");
  return {
    outsideShell: Boolean(portal) && !portal.closest(".voom-shell"),
    primaryGradient: String(bgImage).startsWith("linear-gradient("),
    primaryColor: cs(primary).color,
    primaryVisible: minContrast >= 3,
    headBg: cs(head).backgroundColor,
    headOpaque: !cs(head).backgroundColor.startsWith("rgba") || cs(head).backgroundColor.endsWith(", 1)"),
    footBg: cs(foot).backgroundColor,
    footOpaque: !cs(foot).backgroundColor.startsWith("rgba") || cs(foot).backgroundColor.endsWith(", 1)"),
    shellBg: cs(shell).backgroundColor,
    titleColor: cs(title).color,
    titleReadable: contrast(parseRgb(cs(title).color), parseRgb(cs(head).backgroundColor)) >= 4.5,
    ringRule,
    blocked: window.__blockedRequests.slice(),
  };
`;

test("Phase 4B staging fixes — portaled modal surfaces, light and dark, desktop and mobile", async (t) => {
  const results = await runScenarios(t, async () => {
    const page = await mountPage("staging-post-editor", POST_ENTRY);
    const scenario = (name, dark, width, height, shot) => ({
      name,
      html: page,
      width,
      height,
      onDocumentStart: onStart(dark),
      screenshot: shot ? `artifacts/phase4b/${shot}.png` : undefined,
      evaluate: `(async () => {
        document.documentElement.setAttribute("data-theme", ${JSON.stringify(dark ? "dark" : "light")});
        ${OPEN_POST}
        await __sleep(80);
        ${SURFACE_PROBE}
      })()`,
    });
    return [
      scenario("portal-modal-light-desktop", false, 1440, 900, "portal-modal-light-desktop"),
      scenario("portal-modal-dark-desktop", true, 1440, 900, "portal-modal-dark-desktop"),
      scenario("portal-modal-light-mobile", false, 390, 844, "portal-modal-light-mobile"),
      scenario("portal-modal-dark-mobile", true, 390, 844, "portal-modal-dark-mobile"),
      // ── lifecycle: Save draft → Approve → Schedule ────────────────────────
      {
        name: "lifecycle-saved",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: onStart(false),
        screenshot: "artifacts/phase4b/lifecycle-saved.png",
        evaluate: `(async () => {
          ${OPEN_POST}
          const dialog = document.querySelector('[role="dialog"]');
          const save = [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Draft");
          save.click();
          await __waitFor(() => document.body.innerText.includes("Saved as a draft."), 5000, "save feedback missing");
          await __sleep(150);
          const buttons = [...dialog.querySelectorAll("button")].map((b) => b.textContent.trim());
          return {
            feedback: document.body.innerText.includes("Saved as a draft."),
            check: Boolean(dialog.querySelector("svg.voom-success-check")),
            saveIdle: buttons.includes("Save Draft"),
            nextAction: buttons.includes("Approve"),
            patches: window.__fetchLog.filter((f) => f.method === "PATCH").length,
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
      {
        name: "lifecycle-approved",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: onStart(false),
        screenshot: "artifacts/phase4b/lifecycle-approved.png",
        evaluate: `(async () => {
          ${OPEN_POST}
          const dialog = document.querySelector('[role="dialog"]');
          [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Draft").click();
          await __waitFor(() => document.body.innerText.includes("Saved as a draft."), 5000, "save feedback missing");
          [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Approve").click();
          await __waitFor(() => document.body.innerText.includes("Approved inside Voom."), 6000, "approve feedback missing");
          await __sleep(150);
          const buttons = [...dialog.querySelectorAll("button")].map((b) => b.textContent.trim());
          const patches = window.__fetchLog.filter((f) => f.method === "PATCH");
          return {
            feedback: document.body.innerText.includes("Approved inside Voom."),
            check: Boolean(dialog.querySelector("svg.voom-success-check")),
            nextAction: buttons.includes("Cancel approval"),
            // Approved and unchanged: the redundant Save Draft and Approve
            // buttons are gone (Phase 4B acceptance, defect 6).
            saveHidden: !buttons.includes("Save Draft"),
            approveHidden: !buttons.includes("Approve"),
            patches: patches.map((p) => p.body && p.body.action),
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
      {
        name: "lifecycle-rescheduled",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: onStart(false),
        screenshot: "artifacts/phase4b/lifecycle-rescheduled.png",
        evaluate: `(async () => {
          ${OPEN_POST}
          const dialog = document.querySelector('[role="dialog"]');
          [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Draft").click();
          await __waitFor(() => document.body.innerText.includes("Saved as a draft."), 5000, "save feedback missing");
          [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Approve").click();
          await __waitFor(() => document.body.innerText.includes("Approved inside Voom."), 6000, "approve feedback missing");
          __setInput(dialog.querySelector('input[type="date"]'), "2035-06-10");
          __setInput(dialog.querySelector('input[type="time"]'), "10:00");
          await __sleep(60);
          const approve = [...dialog.querySelectorAll("button")].find((b) => b.textContent.includes("approve") || b.textContent.includes("Approve"));
          const label = approve.textContent.trim();
          approve.click();
          await __waitFor(() => document.body.innerText.includes("Rescheduled. Your approval still covers this post."), 6000, "reschedule feedback missing");
          await __sleep(150);
          const patches = window.__fetchLog.filter((f) => f.method === "PATCH");
          return {
            subsequentLabel: label,
            feedback: document.body.innerText.includes("Rescheduled. Your approval still covers this post."),
            check: Boolean(dialog.querySelector("svg.voom-success-check")),
            patches: patches.map((p) => p.body && p.body.action),
            blocked: window.__blockedRequests.slice(),
          };
        })()`,
      },
    ];
  });
  if (!results) return;

  const [lightDesktop, darkDesktop, lightMobile, darkMobile, saved, approved, rescheduled] = results;

  const lightExpected = {
    outsideShell: true,
    primaryGradient: true,
    primaryColor: "rgb(255, 255, 255)",
    primaryVisible: true,
    headBg: "rgb(253, 252, 253)",
    headOpaque: true,
    footBg: "rgb(247, 247, 250)",
    footOpaque: true,
    shellBg: "rgb(253, 252, 253)",
    titleColor: "rgb(26, 31, 48)",
    titleReadable: true,
    ringRule: true,
    blocked: [],
  };
  const darkExpected = {
    ...lightExpected,
    headBg: "rgb(21, 22, 31)",
    footBg: "rgb(27, 28, 39)",
    shellBg: "rgb(21, 22, 31)",
    titleColor: "rgb(242, 242, 247)",
  };

  for (const [result, expected] of [[lightDesktop, lightExpected], [darkDesktop, darkExpected], [lightMobile, lightExpected], [darkMobile, darkExpected]]) {
    assertClean(result, result.name);
    assert.deepEqual(result.evaluate, expected, result.name);
  }

  assertClean(saved, saved.name);
  assert.deepEqual(saved.evaluate, {
    feedback: true,
    check: true,
    saveIdle: true,
    nextAction: true,
    patches: 1,
    blocked: [],
  }, saved.name);

  assertClean(approved, approved.name);
  assert.deepEqual(approved.evaluate, {
    feedback: true,
    check: true,
    nextAction: true,
    saveHidden: true,
    approveHidden: true,
    patches: ["save", "approve"],
    blocked: [],
  }, approved.name);

  assertClean(rescheduled, rescheduled.name);
  assert.deepEqual(rescheduled.evaluate, {
    subsequentLabel: "Save and approve",
    feedback: true,
    check: true,
    patches: ["save", "approve", "save"],
    blocked: [],
  }, rescheduled.name);
});
