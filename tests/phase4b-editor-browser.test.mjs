/**
 * Phase 4B (B0 + B1) — rendered desktop + mobile experience checks.
 *
 * Real headless Chromium over the repository's CDP harness with synthetic
 * fixtures only: every relevant editor state, the sticky primary action bar,
 * keyboard focus containment, inline schedule validation with focus, the
 * milestone celebration with the animated check, and the shed redundant CTAs.
 * Screenshots land in `artifacts/phase4b/` for the review record.
 *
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
mkdirSync("artifacts/phase4b-corrective", { recursive: true });
mkdirSync("artifacts/phase4c-after", { recursive: true });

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
    t.skip("no Chromium available for rendered Phase 4B browser checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered Phase 4B browser checks");
      return null;
    }
    throw error;
  }
}

function assertClean(result, label, { allowConsoleError = false, checkOverflow = true } = {}) {
  assert.equal(
    result.evaluateError,
    null,
    `${label}: evaluateError = ${JSON.stringify(result.evaluateError)} | console=${JSON.stringify(result.consoleMessages.slice(-4))} | body=${JSON.stringify((result.bodyText ?? "").slice(0, 200))}`,
  );
  const bad = result.consoleMessages.filter(
    (message) => message.level === "exception" || (!allowConsoleError && message.level === "error"),
  );
  assert.deepEqual(bad, [], `${label}: unexpected console/page errors: ${JSON.stringify(bad)}`);
  if (checkOverflow) {
    assert.ok(
      result.documentScrollWidth <= result.innerWidth + 1 && result.bodyScrollWidth <= result.innerWidth + 1,
      `${label} (${result.innerWidth}px): overflow doc=${result.documentScrollWidth} body=${result.bodyScrollWidth} offenders=${JSON.stringify(result.overflowing?.slice(0, 5))}`,
    );
  }
}

// Same strict fetch prelude as phase4-browser-acceptance: loopback only,
// every request must be answered by the fixture's __mockFetch. Installed via
// onDocumentStart so it runs before any bundle script.
const STRICT_FETCH_PRELUDE = `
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
    if (typeof init.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    window.__fetchLog.push({ method, path: key, body });
    if (typeof window.__mockFetch === "function") {
      const res = await window.__mockFetch({ method, pathname: url.pathname, search: url.search, path: key, body, headers: init.headers });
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
  window.__setInput = (el, value) => {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
`;

// Launcher entry — same shape as phase4-browser-acceptance's POST_EDITOR_ENTRY.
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

const POST_ON_START = `
  ${STRICT_FETCH_PRELUDE}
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
      // Slow write so the in-flight disabled state is observable to the test.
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
`;

const STUDIO_ON_START = `
  ${STRICT_FETCH_PRELUDE}
  window.__draft = {
    id: "d1", contentVersion: 7, timeZone: "Asia/Dubai", editor: "post",
    kind: "instagram_post", channel: "instagram", typeLabel: "Instagram Post",
    title: "Synthetic Studio post", caption: "Saved caption", description: null,
    hashtags: [], format: "1:1", previewUrl: null, mimeType: "image/png",
    mediaName: "synthetic.png", mediaReady: true, status: "draft", scheduledAt: null,
    privacy: null, madeForKids: null, tiktokPrivacy: null, tiktokConsent: false,
  };
  window.__mockFetch = async ({ method, pathname, body }) => {
    if (method === "PATCH" && pathname.startsWith("/api/posts/")) {
      if (body.action === "approve") return { body: { scheduled: true, post: { ...window.__draft, status: "approved" } } };
      window.__draft.scheduledAt = body.scheduledAt ?? window.__draft.scheduledAt;
      window.__draft.contentVersion = window.__draft.contentVersion + 1;
      return { body: { post: window.__draft } };
    }
    return null;
  };
`;

const PREVIEW_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { ModalProvider } from "@/lib/voom/modal";
  import { CreatePreview } from "@/components/voom/create/CreatePreview";
  import { readinessChecks } from "@/lib/voom/create-readiness";
  createRoot(document.getElementById("root")).render(
    <ModalProvider>
      <CreatePreview draft={window.__draft} connected={true} checks={readinessChecks(window.__draft)}
        onBack={() => {}} onContinue={() => {}} onEdit={() => {}} />
    </ModalProvider>,
  );
`;

const SCHEDULE_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { ModalProvider } from "@/lib/voom/modal";
  import { CreateSchedule } from "@/components/voom/create/CreateSchedule";
  import { readinessChecks } from "@/lib/voom/create-readiness";
  createRoot(document.getElementById("root")).render(
    <ModalProvider>
      <CreateSchedule draft={window.__draft} connected={true} checks={readinessChecks(window.__draft)}
        back={() => {}} open={() => {}} onChanged={() => {}} />
    </ModalProvider>,
  );
`;

const OPEN_POST = `
  document.getElementById("open-btn").click();
  await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Morning espresso"), 6000, "editor never opened");
`;

test("Phase 4B rendered editors — desktop and mobile states", async (t) => {
  const results = await runScenarios(t, async () => {
    const postPage = await mountPage("post", POST_ENTRY);
    const previewPage = await mountPage("preview", PREVIEW_ENTRY);
    const schedulePage = await mountPage("schedule", SCHEDULE_ENTRY);
    return [
      {
        name: "post-editor-desktop",
        html: postPage,
        width: 1440,
        height: 900,
        onDocumentStart: POST_ON_START,
        screenshot: "artifacts/phase4b/post-editor-desktop.png",
        evaluate: `(async () => {
          ${OPEN_POST}
          const dialog = document.querySelector('[role="dialog"]');
          const ladder = dialog.querySelector('[aria-label="Publishing progress"]');
          const state = {
            ladder: Boolean(ladder),
            currentSteps: ladder ? ladder.querySelectorAll('[aria-current="step"]').length : 0,
            banner: (dialog.innerText.match(/Ready to approve[^\\n]*/) || [""])[0].slice(0, 70),
            hasSave: [...dialog.querySelectorAll("button")].some((b) => b.textContent.trim() === "Save Draft"),
            hasApprove: [...dialog.querySelectorAll("button")].some((b) => b.textContent.trim() === "Approve"),
          };

          // The status tag lives in the modal head title.
          state.savedTag = dialog.innerText.includes("Saved");

          // Edit flips the guidance to unsaved.
          const caption = [...dialog.querySelectorAll("textarea")].find((el) => el.value === "Original caption");
          __setInput(caption, "Edited caption in browser");
          await __waitFor(() => dialog.innerText.includes("unsaved changes"), 1500, "dirty banner");
          state.dirtyBanner = dialog.innerText.includes("unsaved changes");
          state.dirtyTag = dialog.innerText.includes("Unsaved changes");

          // Sticky chrome: scroll the dialog body and re-measure.
          const shell = dialog.firstElementChild;
          shell.scrollTop = shell.scrollHeight;
          await __sleep(80);
          const head = dialog.querySelector("div.sticky.top-0");
          const foot = dialog.querySelector("div.sticky.bottom-0");
          const headRect = head && head.getBoundingClientRect();
          const footRect = foot && foot.getBoundingClientRect();
          const shellRect = shell.getBoundingClientRect();
          state.scrolled = shell.scrollTop > 40;
          state.headSticky = Boolean(headRect && Math.abs(headRect.top - shellRect.top) < 4 && headRect.height > 0);
          state.footSticky = Boolean(footRect && footRect.height > 0 && footRect.top < window.innerHeight && footRect.bottom <= window.innerHeight + 1);
          state.footHasSave = Boolean(foot && foot.innerText.includes("Save Draft"));
          const footerButtons = [...foot.querySelectorAll("button")];
          state.footerCloseButtons = footerButtons.filter((button) => button.textContent.trim() === "Close").length;
          state.desktopDeleteVisible = footerButtons.some((button) => button.textContent.trim() === "Delete post" && button.getClientRects().length > 0);
          const more = foot.querySelector('[data-secondary-actions-trigger]');
          state.mobileMoreHidden = Boolean(more && more.getClientRects().length === 0);
          const desktopSave = footerButtons.find((button) => button.textContent.trim() === "Save Draft");
          const desktopApprove = footerButtons.find((button) => /^(Approve|Save and approve)$/.test(button.textContent.trim()));
          const desktopSaveRect = desktopSave && desktopSave.getBoundingClientRect();
          const desktopApproveRect = desktopApprove && desktopApprove.getBoundingClientRect();
          state.desktopPrimarySideBySide = Boolean(desktopSaveRect && desktopApproveRect
            && Math.abs(desktopSaveRect.top - desktopApproveRect.top) <= 2
            && desktopSaveRect.right <= desktopApproveRect.left + 2);
          state.desktopPrimaryHeights = [desktopSaveRect?.height, desktopApproveRect?.height].map((height) => Math.round(height ?? 0));

          // Keyboard: focus stays inside the dialog through many synthetic Tabs.
          for (let i = 0; i < 15; i++) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
          state.focusInside = dialog.contains(document.activeElement) && document.activeElement !== document.body;

          // Escape does not close while dirty (escapeToClose=false pin).
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          await __sleep(60);
          state.stillOpenOnEscape = Boolean(document.querySelector('[role="dialog"]'));
          state.escapeOptOut = Boolean(document.querySelector("[data-escape-close='false']"));
          return state;
        })()`,
      },
      {
        name: "post-editor-mobile",
        html: postPage,
        width: 390,
        height: 844,
        onDocumentStart: POST_ON_START,
        screenshot: "artifacts/phase4b/post-editor-mobile.png",
        evaluate: `(async () => {
          ${OPEN_POST}
          const dialog = document.querySelector('[role="dialog"]');
          return {
            ladder: Boolean(dialog.querySelector('[aria-label="Publishing progress"]')),
            banner: dialog.innerText.includes("Ready to approve"),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            focused: document.activeElement !== document.body && dialog.contains(document.activeElement),
          };
        })()`,
      },
      {
        name: "post-editor-320",
        html: postPage,
        width: 320,
        height: 812,
        mobile: true,
        deviceScaleFactor: 3,
        trustedClicks: ["#open-btn"],
        touchSwipes: [{ startX: 160, startY: 760, endX: 160, endY: 275, steps: 14 }],
        onDocumentStart: POST_ON_START,
        screenshot: "artifacts/phase4c-after/editor-scroll-mobile-320.png",
        evaluate: `(async () => {
          await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Morning espresso"), 6000, "editor never opened");
          const dialog = document.querySelector('[role="dialog"]');
          const shell = dialog.querySelector(".voom-dialog-shell");
          const grid = [...dialog.querySelectorAll("div")].find((element) => element.className.includes("md:grid-cols-[minmax(0,300px)_minmax(0,1fr)]"));
          const foot = dialog.querySelector("div.sticky.bottom-0");
          const save = [...foot.querySelectorAll("button")].find((button) => button.textContent.trim() === "Save Draft");
          const approve = [...foot.querySelectorAll("button")].find((button) => button.textContent.trim() === "Approve");
          const saveRect = save && save.getBoundingClientRect();
          const approveRect = approve && approve.getBoundingClientRect();
          const primarySideBySide = Boolean(saveRect && approveRect
            && Math.max(saveRect.top, approveRect.top) < Math.min(saveRect.bottom, approveRect.bottom)
            && (saveRect.right <= approveRect.left + 2 || approveRect.right <= saveRect.left + 2));
          const more = foot.querySelector('[data-secondary-actions-trigger]');
          const directDelete = [...foot.querySelectorAll("button")].some((button) => button.textContent.trim() === "Delete post" && button.getClientRects().length > 0);
          const footRect = foot.getBoundingClientRect();
          const generate = [...dialog.querySelectorAll("button")].find((button) => button.textContent.includes("Generate image with MARA"));
          return {
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            modalOverflow: shell.scrollWidth > shell.clientWidth + 1,
            previewOverflow: Boolean(grid && grid.scrollWidth > grid.clientWidth + 1),
            focused: document.activeElement !== document.body && dialog.contains(document.activeElement),
            touchScrolled: shell.scrollTop > 0,
            touchScrollTop: Math.round(shell.scrollTop),
            stickyFooter: footRect.height > 0 && footRect.bottom <= window.innerHeight + 1,
            primarySideBySide,
            primaryTargets44: Boolean(saveRect && approveRect && saveRect.height >= 44 && approveRect.height >= 44),
            secondaryActions: Boolean(more),
            moreActionTarget44: Boolean(more && more.getBoundingClientRect().width >= 44 && more.getBoundingClientRect().height >= 44),
            directDeleteHidden: !directDelete,
            footHeight: Math.round(footRect.height),
            generateButtonWraps: Boolean(generate && getComputedStyle(generate).whiteSpace !== "nowrap"),
          };
        })()`,
      },
      {
        name: "post-editor-keyboard-size-emulation-320",
        html: postPage,
        width: 320,
        height: 812,
        mobile: true,
        deviceScaleFactor: 3,
        trustedClicks: ["#open-btn"],
        viewportChanges: [{ width: 320, height: 500, mobile: true }],
        onDocumentStart: POST_ON_START,
        screenshot: "artifacts/phase4c-after/editor-keyboard-size-emulation-320.png",
        evaluate: `(async () => {
          await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Morning espresso"), 6000, "editor never opened");
          const dialog = document.querySelector('[role="dialog"]');
          const shell = dialog.querySelector(".voom-dialog-shell");
          const field = [...shell.querySelectorAll("textarea")][0];
          field.focus();
          await __sleep(60);
          const foot = dialog.querySelector("div.sticky.bottom-0");
          const footRect = foot.getBoundingClientRect();
          return {
            innerHeight: window.innerHeight,
            visualViewportHeight: Math.round(window.visualViewport?.height ?? 0),
            overlayHeight: Math.round(dialog.getBoundingClientRect().height),
            shellBottom: Math.round(shell.getBoundingClientRect().bottom),
            stickyFooterBottom: Math.round(footRect.bottom),
            stickyFooterVisible: footRect.bottom <= window.innerHeight + 1,
            focusedField: document.activeElement === field,
            focusStaysInDialog: dialog.contains(document.activeElement),
          };
        })()`,
      },
      {
        name: "post-editor-scroll-lock-restores",
        html: postPage,
        width: 390,
        height: 844,
        onDocumentStart: POST_ON_START,
        evaluate: `(async () => {
          const open = document.getElementById("open-btn");
          const spacer = document.createElement("div");
          spacer.style.height = "2400px";
          document.body.appendChild(spacer);
          window.scrollTo(0, 420);
          await __sleep(60);
          const previous = {
            rootOverflow: document.documentElement.style.overflow,
            bodyOverflow: document.body.style.overflow,
            rootOverscroll: document.documentElement.style.overscrollBehavior,
            bodyOverscroll: document.body.style.overscrollBehavior,
            bodyPosition: document.body.style.position,
            bodyTop: document.body.style.top,
            scrollY: window.scrollY,
          };
          open.focus({ preventScroll: true });
          const scrollBeforeOpen = window.scrollY;
          ${OPEN_POST}
          const locked = {
            rootOverflow: document.documentElement.style.overflow === "hidden",
            bodyOverflow: document.body.style.overflow === "hidden",
            rootOverscroll: document.documentElement.style.overscrollBehavior === "none",
            bodyOverscroll: document.body.style.overscrollBehavior === "none",
            bodyFixed: document.body.style.position === "fixed",
            bodyTopPreservesScroll: Math.abs(parseFloat(document.body.style.top) + scrollBeforeOpen) <= 1, bodyTopActual: document.body.style.top, scrollBeforeOpen, savedScrollY: previous.scrollY,
          };
          const outsideTouch = new Event("touchmove", { bubbles: true, cancelable: true });
          document.body.dispatchEvent(outsideTouch);
          const backgroundTouchBlocked = outsideTouch.defaultPrevented;
          const modalTouch = new Event("touchmove", { bubbles: true, cancelable: true });
          document.querySelector('[role="dialog"] [data-page-scroll-lock-scrollable]').dispatchEvent(modalTouch);
          const modalTouchAllowed = !modalTouch.defaultPrevented;
          document.querySelector('[role="dialog"] [data-modal-close]').click();
          await __waitFor(() => !document.querySelector('[role="dialog"]'), 3000, "editor close did not release the page lock");
          return {
            ...locked,
            backgroundTouchBlocked,
            modalTouchAllowed,
            restored: document.documentElement.style.overflow === previous.rootOverflow
              && document.body.style.overflow === previous.bodyOverflow
              && document.documentElement.style.overscrollBehavior === previous.rootOverscroll
              && document.body.style.overscrollBehavior === previous.bodyOverscroll
              && document.body.style.position === previous.bodyPosition
              && document.body.style.top === previous.bodyTop,
            scrollRestored: Math.abs(window.scrollY - previous.scrollY) <= 1,
            focusReturned: document.activeElement === open,
          };
        })()`,
      },
      {
        name: "post-editor-inline-error",
        html: postPage,
        width: 1440,
        height: 900,
        onDocumentStart: POST_ON_START,
        screenshot: "artifacts/phase4b/post-editor-inline-error.png",
        evaluate: `(async () => {
          ${OPEN_POST}
          const dialog = document.querySelector('[role="dialog"]');
          const dateInput = dialog.querySelector('input[type="date"]');
          __setInput(dateInput, "2020-01-01");
          const save = [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Draft");
          save.click();
          await __waitFor(() => [...dialog.querySelectorAll('[role="alert"]')].some((el) => el.textContent.includes("already passed")), 4000, "inline error never appeared");
          const patchCount = window.__fetchLog.filter((f) => f.method === "PATCH").length;
          return {
            inlineError: [...dialog.querySelectorAll('[role="alert"]')].map((el) => el.textContent).join(" | ").slice(0, 140),
            focusedField: document.activeElement === dateInput,
            noWrite: patchCount === 0,
            stillOpen: Boolean(document.querySelector('[role="dialog"]')),
          };
        })()`,
      },
      {
        name: "post-editor-saved",
        html: postPage,
        width: 1440,
        height: 900,
        onDocumentStart: POST_ON_START,
        screenshot: "artifacts/phase4b/post-editor-saved.png",
        evaluate: `(async () => {
          ${OPEN_POST}
          const dialog = document.querySelector('[role="dialog"]');
          __setInput(dialog.querySelector('input[type="date"]'), "2035-06-10");
          __setInput(dialog.querySelector('input[type="time"]'), "10:00");
          await __sleep(60);
          const save = [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Draft");
          save.click();
          await __sleep(40); // the button disables while the write is in flight
          const disabledDuringSave = save.disabled;
          save.click(); // must land on the disabled button — no second write
          await __waitFor(() => document.body.innerText.includes("Saved as a draft."), 5000, "celebration never appeared");
          await __sleep(120);
          const patches = window.__fetchLog.filter((f) => f.method === "PATCH");
          return {
            celebration: document.body.innerText.includes("Saved as a draft."),
            animatedCheck: Boolean(dialog.querySelector("svg.voom-success-check")),
            patchCount: patches.length,
            disabledDuringSave,
            patches: patches.map((p) => ({ path: p.path, action: p.body && p.body.action })),
            scheduledAt: patches[0] && patches[0].body && patches[0].body.scheduledAt,
          };
        })()`,
      },
      {
        name: "schedule-editor-error",
        html: schedulePage,
        width: 1440,
        height: 900,
        onDocumentStart: STUDIO_ON_START,
        screenshot: "artifacts/phase4b/schedule-editor-error.png",
        evaluate: `(async () => {
          await __waitFor(() => document.querySelector('input[type="datetime-local"]'), 4000, "schedule editor never rendered");
          const dialog = document.querySelector('[role="dialog"]') || document.body;
          const input = document.querySelector('input[type="datetime-local"]');
          __setInput(input, "2020-01-01T09:00");
          await __sleep(60);
          const go = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Schedule post");
          const wasEnabled = go && !go.disabled;
          go.click();
          await __waitFor(() => [...document.querySelectorAll('[role="alert"]')].some((el) => el.textContent.includes("already passed")), 4000, "schedule refusal never appeared");
          const patches = window.__fetchLog.filter((f) => f.method === "PATCH");
          return {
            wasEnabled,
            refusal: [...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent).join(" | ").slice(0, 140),
            focusedField: document.activeElement === input,
            noWrite: patches.length === 0,
            dialogUsed: Boolean(dialog),
          };
        })()`,
      },
      {
        name: "schedule-editor-success",
        html: schedulePage,
        width: 1440,
        height: 900,
        onDocumentStart: STUDIO_ON_START,
        screenshot: "artifacts/phase4b/schedule-editor-success.png",
        evaluate: `(async () => {
          await __waitFor(() => document.querySelector('input[type="datetime-local"]'), 4000, "schedule editor never rendered");
          const input = document.querySelector('input[type="datetime-local"]');
          __setInput(input, "2035-06-10T10:00");
          await __sleep(60);
          const go = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Schedule post");
          go.click();
          await __waitFor(() => document.body.innerText.includes("Scheduled for"), 6000, "confirmation never appeared");
          const patches = window.__fetchLog.filter((f) => f.method === "PATCH");
          return {
            confirmed: document.body.innerText.includes("Scheduled for"),
            animatedCheck: Boolean(document.querySelector("svg.voom-success-check")),
            handshake: patches.length === 2 && patches[1].body.action === "approve",
          };
        })()`,
      },
      {
        name: "preview-desktop",
        html: previewPage,
        width: 1440,
        height: 900,
        onDocumentStart: STUDIO_ON_START,
        screenshot: "artifacts/phase4b/preview-desktop.png",
        evaluate: `(async () => {
          await __waitFor(() => document.body.innerText.includes("Continue to schedule"), 4000, "preview never rendered");
          await __sleep(120);
          const buttons = [...document.querySelectorAll("button, a")].map((b) => b.textContent.trim());
          return {
            viewSavedPost: buttons.includes("View saved post"),
            continueToSchedule: buttons.includes("Continue to schedule"),
            noSaveDraftCta: !buttons.includes("Save draft") && !buttons.includes("Save Draft"),
            editCaption: buttons.includes("Edit caption and media"),
          };
        })()`,
      },
      {
        name: "preview-mobile",
        html: previewPage,
        width: 390,
        height: 844,
        onDocumentStart: STUDIO_ON_START,
        screenshot: "artifacts/phase4b/preview-mobile.png",
        evaluate: `(async () => {
          await __waitFor(() => document.body.innerText.includes("Continue to schedule"), 4000, "preview never rendered");
          await __sleep(120);
          const buttons = [...document.querySelectorAll("button, a")].map((b) => b.textContent.trim());
          return {
            viewSavedPost: buttons.includes("View saved post"),
            continueToSchedule: buttons.includes("Continue to schedule"),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        })()`,
      },
    ];
  });
  if (!results) return;

  const [desktop, mobile, mobile320, keyboardEmulation, scrollLock, inlineError, saved, scheduleError, scheduleSuccess, previewDesktop, previewMobile] = results;

  assertClean(desktop, "post-editor-desktop");
  assert.deepEqual(
    { ladder: desktop.evaluate.ladder, currentSteps: desktop.evaluate.currentSteps, hasSave: desktop.evaluate.hasSave, hasApprove: desktop.evaluate.hasApprove, scrolled: desktop.evaluate.scrolled, headSticky: desktop.evaluate.headSticky, footSticky: desktop.evaluate.footSticky, footHasSave: desktop.evaluate.footHasSave, footerCloseButtons: desktop.evaluate.footerCloseButtons, desktopDeleteVisible: desktop.evaluate.desktopDeleteVisible, mobileMoreHidden: desktop.evaluate.mobileMoreHidden, desktopPrimarySideBySide: desktop.evaluate.desktopPrimarySideBySide, desktopPrimaryHeights: desktop.evaluate.desktopPrimaryHeights, focusInside: desktop.evaluate.focusInside, stillOpenOnEscape: desktop.evaluate.stillOpenOnEscape, escapeOptOut: desktop.evaluate.escapeOptOut },
    { ladder: true, currentSteps: 1, hasSave: true, hasApprove: true, scrolled: true, headSticky: true, footSticky: true, footHasSave: true, footerCloseButtons: 0, desktopDeleteVisible: true, mobileMoreHidden: true, desktopPrimarySideBySide: true, desktopPrimaryHeights: [40, 40], focusInside: true, stillOpenOnEscape: true, escapeOptOut: true },
    `desktop state: ${JSON.stringify(desktop.evaluate)}`,
  );
  assert.match(desktop.evaluate.banner, /Ready to approve/);
  assert.equal(desktop.evaluate.savedTag, true, "status tag reads Saved on load");
  assert.equal(desktop.evaluate.dirtyBanner, true, "editing flips the banner to unsaved guidance");
  assert.equal(desktop.evaluate.dirtyTag, true, "status tag flips to Unsaved changes");

  assertClean(mobile, "post-editor-mobile");
  assert.deepEqual(
    { ladder: mobile.evaluate.ladder, banner: mobile.evaluate.banner, overflow: mobile.evaluate.overflow, focused: mobile.evaluate.focused },
    { ladder: true, banner: true, overflow: false, focused: true },
    `mobile state: ${JSON.stringify(mobile.evaluate)}`,
  );

  assertClean(mobile320, "post-editor-320");
  assert.deepEqual(
    { overflow: mobile320.evaluate.overflow, modalOverflow: mobile320.evaluate.modalOverflow, previewOverflow: mobile320.evaluate.previewOverflow, focused: mobile320.evaluate.focused, touchScrolled: mobile320.evaluate.touchScrolled, stickyFooter: mobile320.evaluate.stickyFooter, primarySideBySide: mobile320.evaluate.primarySideBySide, primaryTargets44: mobile320.evaluate.primaryTargets44, secondaryActions: mobile320.evaluate.secondaryActions, moreActionTarget44: mobile320.evaluate.moreActionTarget44, directDeleteHidden: mobile320.evaluate.directDeleteHidden, generateButtonWraps: mobile320.evaluate.generateButtonWraps },
    { overflow: false, modalOverflow: false, previewOverflow: false, focused: true, touchScrolled: true, stickyFooter: true, primarySideBySide: true, primaryTargets44: true, secondaryActions: true, moreActionTarget44: true, directDeleteHidden: true, generateButtonWraps: true },
    `320px real touch-emulated editor: ${JSON.stringify(mobile320.evaluate)}`,
  );

  assertClean(keyboardEmulation, "post-editor-keyboard-size-emulation-320");
  assert.deepEqual(
    { innerHeight: keyboardEmulation.evaluate.innerHeight, visualViewportHeight: keyboardEmulation.evaluate.visualViewportHeight, overlayHeight: keyboardEmulation.evaluate.overlayHeight, stickyFooterVisible: keyboardEmulation.evaluate.stickyFooterVisible, focusedField: keyboardEmulation.evaluate.focusedField, focusStaysInDialog: keyboardEmulation.evaluate.focusStaysInDialog },
    { innerHeight: 500, visualViewportHeight: 500, overlayHeight: 500, stickyFooterVisible: true, focusedField: true, focusStaysInDialog: true },
    `500px keyboard-size emulation (not a physical device keyboard): ${JSON.stringify(keyboardEmulation.evaluate)}`,
  );

  assertClean(scrollLock, "post-editor-scroll-lock-restores");
  assert.deepEqual(
    { rootOverflow: scrollLock.evaluate.rootOverflow, bodyOverflow: scrollLock.evaluate.bodyOverflow, rootOverscroll: scrollLock.evaluate.rootOverscroll, bodyOverscroll: scrollLock.evaluate.bodyOverscroll, bodyFixed: scrollLock.evaluate.bodyFixed, bodyTopPreservesScroll: scrollLock.evaluate.bodyTopPreservesScroll, backgroundTouchBlocked: scrollLock.evaluate.backgroundTouchBlocked, modalTouchAllowed: scrollLock.evaluate.modalTouchAllowed, restored: scrollLock.evaluate.restored, scrollRestored: scrollLock.evaluate.scrollRestored, focusReturned: scrollLock.evaluate.focusReturned },
    { rootOverflow: true, bodyOverflow: true, rootOverscroll: true, bodyOverscroll: true, bodyFixed: true, bodyTopPreservesScroll: true, backgroundTouchBlocked: true, modalTouchAllowed: true, restored: true, scrollRestored: true, focusReturned: true },
    `global editor scroll lock: ${JSON.stringify(scrollLock.evaluate)}`,
  );

  assertClean(inlineError, "post-editor-inline-error");
  assert.equal(inlineError.evaluate.noWrite, true, "invalid schedule writes nothing");
  assert.equal(inlineError.evaluate.focusedField, true, "the invalid field takes focus");
  assert.equal(inlineError.evaluate.stillOpen, true, "the editor stays open with its work");
  assert.match(inlineError.evaluate.inlineError, /already passed/);

  assertClean(saved, "post-editor-saved");
  assert.equal(saved.evaluate.celebration, true, "milestone celebration shown");
  assert.equal(saved.evaluate.animatedCheck, true, "animated check rendered");
  assert.equal(saved.evaluate.patchCount, 1, `double click produced exactly one write (disabledDuringSave=${saved.evaluate.disabledDuringSave}): ${JSON.stringify(saved.evaluate.patches)}`);
  assert.equal(saved.evaluate.disabledDuringSave, true, "primary save disables while in flight");
  assert.equal(saved.evaluate.scheduledAt, "2035-06-10T06:00:00.000Z", "business timezone instant saved");

  assertClean(scheduleError, "schedule-editor-error");
  assert.equal(scheduleError.evaluate.wasEnabled, true, "primary action reachable");
  assert.equal(scheduleError.evaluate.noWrite, true, "invalid schedule writes nothing");
  assert.equal(scheduleError.evaluate.focusedField, true, "the invalid field takes focus");
  assert.match(scheduleError.evaluate.refusal, /already passed/);

  assertClean(scheduleSuccess, "schedule-editor-success");
  assert.deepEqual(
    { confirmed: scheduleSuccess.evaluate.confirmed, animatedCheck: scheduleSuccess.evaluate.animatedCheck, handshake: scheduleSuccess.evaluate.handshake },
    { confirmed: true, animatedCheck: true, handshake: true },
    `schedule success: ${JSON.stringify(scheduleSuccess.evaluate)}`,
  );

  assertClean(previewDesktop, "preview-desktop");
  assert.deepEqual(
    { viewSavedPost: previewDesktop.evaluate.viewSavedPost, continueToSchedule: previewDesktop.evaluate.continueToSchedule, noSaveDraftCta: previewDesktop.evaluate.noSaveDraftCta, editCaption: previewDesktop.evaluate.editCaption },
    { viewSavedPost: true, continueToSchedule: true, noSaveDraftCta: true, editCaption: true },
    `preview desktop: ${JSON.stringify(previewDesktop.evaluate)}`,
  );

  assertClean(previewMobile, "preview-mobile");
  assert.deepEqual(
    { viewSavedPost: previewMobile.evaluate.viewSavedPost, continueToSchedule: previewMobile.evaluate.continueToSchedule, overflow: previewMobile.evaluate.overflow },
    { viewSavedPost: true, continueToSchedule: true, overflow: false },
    `preview mobile: ${JSON.stringify(previewMobile.evaluate)}`,
  );
});
