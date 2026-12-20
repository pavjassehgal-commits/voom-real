/**
 * Phase 4C follow-up: real PostEditorModal + mocked video job + nested VOOM Flight.
 * These focused browser regressions cover topmost focus ownership, toast live
 * regions, Flight controls, auto-settlement, and nested page-scroll locking.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  RenderedSurfaceUnavailable,
  documentFrom,
  findBrowser,
  measureRenderedPages,
  withClientBundle,
} from "./helpers/rendered-surface.mjs";
import { buildClientBundle } from "./helpers/client-bundle.mjs";

const ENTRY = `
  import { createRoot } from "react-dom/client";
  import { useEffect } from "react";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { useModal } from "@/lib/voom/modal";
  import { useVoomActions } from "@/lib/voom/store";
  import { PostEditorModal } from "@/components/voom/modals/PostEditorModal";
  function Harness() {
    const { open } = useModal();
    const { toast } = useVoomActions();
    useEffect(() => { window.__emitToast = (message, kind = "info") => toast(message, kind); }, [toast]);
    return <button id="open-editor" type="button" onClick={() => open(<PostEditorModal postId="flight-1" />)}>Open editor</button>;
  }
  const business = businessRecord({ owner_user_id: "owner-a", timezone: "Asia/Dubai" });
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={business}>
      <Harness />
    </Providers>,
  );
`;

const POST = {
  id: "flight-1", contentVersion: 1, timeZone: "Asia/Dubai", kind: "reel",
  typeLabel: "Instagram Reel", concept: "Morning espresso", caption: "A fresh cup.",
  cta: "Visit us", hashtags: ["coffee"], format: "4:5", origin: "mara",
  originLabel: "MARA", status: "draft", internalState: "draft",
  internalStateLabel: "Draft", scheduledAt: null, visual: null, visualReady: false,
  mediaBrief: "Warm latte art on an oak table",
};

const START = `
  window.__browserErrors = [];
  window.addEventListener("error", (event) => window.__browserErrors.push(String(event.error || event.message)));
  window.addEventListener("unhandledrejection", (event) => window.__browserErrors.push(String(event.reason)));
  window.__generation = {
    id: "g-flight", status: "generating", phase: "generating", mediaType: "video",
    generationMode: "provider", durationSeconds: 8, createdAt: "2035-03-11T10:00:00.000Z",
    startedAt: "2035-03-11T10:00:01.000Z", completedAt: null, safeError: null, previewUrl: null,
  };
  window.__fetchLog = [];
  const nativeSetInterval = window.setInterval.bind(window);
  window.setInterval = (callback, delay, ...args) => nativeSetInterval(callback, delay === 6000 ? 250 : delay, ...args);
  window.fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : input.url;
    const url = new URL(raw, location.origin);
    const method = (init.method || "GET").toUpperCase();
    const path = url.pathname + url.search;
    window.__fetchLog.push({ method, path });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.pathname === "/api/posts/flight-1" && method === "GET") return json({ post: ${JSON.stringify(POST)} });
    if (url.pathname === "/api/posts/flight-1/generation" && method === "GET") return json({ generation: window.__generation });
    if (url.pathname === "/api/posts/flight-1/versions") return json({ versions: [] });
    if (url.pathname === "/api/integrations/instagram/status") return json({ connected: false });
    return json({});
  };
  window.__sleep = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
  window.__waitFor = async (fn, ms = 5000, label = "condition") => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for " + label);
  };
`;

const bundle = buildClientBundle(ENTRY);
const html = withClientBundle(await documentFrom('<div id="root"></div>'), bundle);
const OPEN_FLIGHT = ["#open-editor", {
  selector: "[data-voom-flight-launcher]",
  waitFor: true,
  scrollIntoView: true,
  waitForAfter: '[role="dialog"][aria-label="VOOM Flight"]',
}];

function assertClean(result, label) {
  assert.equal(result.evaluateError, null,
    `${label}: ${JSON.stringify(result.evaluateError)} | console=${JSON.stringify(result.consoleMessages.slice(-5))}`);
  const errors = result.consoleMessages.filter((message) => message.level === "exception" || message.level === "error");
  assert.deepEqual(errors, [], `${label}: ${JSON.stringify(errors)}`);
  assert.deepEqual(result.evaluate.browserErrors, [], `${label}: page errors`);
  assert.ok(result.documentScrollWidth <= result.innerWidth + 1,
    `${label}: overflow ${result.documentScrollWidth}px > ${result.innerWidth}px`);
}

async function run(t, scenarios) {
  if (!findBrowser()) {
    t.skip("no Chromium available for focused dialog-boundary regressions");
    return null;
  }
  try {
    return await measureRenderedPages(scenarios);
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      t.skip(String(error));
      return null;
    }
    throw error;
  }
}

test("Flight owns focus above the editor, leaves toast announcements exposed, and restores the editor lock", { timeout: 90000 }, async (t) => {
  const results = await run(t, [
    {
      name: "nested-flight-toast-escape",
      html,
      width: 390,
      height: 844,
      onDocumentStart: START,
      trustedClicks: OPEN_FLIGHT,
      keyPresses: ["Tab"],
      evaluate: `(async () => {
        const wait = window.__waitFor;
        const flight = await wait(() => document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 5000, "Flight overlay");
        const editor = [...document.querySelectorAll('[role="dialog"]')].find((dialog) => dialog !== flight);
        const minimize = flight.querySelector('button[aria-label^="Minimize VOOM Flight"]');
        const focusAfterTab = document.activeElement === minimize;
        const flightRect = flight.getBoundingClientRect();
        const flightWasFullscreen = flight.style.position === "fixed"
          && Math.abs(flightRect.left) <= 1
          && Math.abs(flightRect.top) <= 1
          && Math.abs(flightRect.width-window.innerWidth) <= 1
          && Math.abs(flightRect.height-window.innerHeight) <= 1;
        const pageLockWhileNested = document.body.style.position === "fixed" && document.body.style.overflow === "hidden" && document.documentElement.style.overflow === "hidden";
        const editorClose = editor?.querySelector("[data-modal-close]");
        editorClose?.focus();
        await window.__sleep(25);
        const backgroundFocusBlocked = flight.contains(document.activeElement);
        const editorStillOpen = Boolean(editor?.isConnected);

        window.__emitToast("A mocked update arrived during video generation", "info");
        const status = await wait(() => document.querySelector('.voom-toast-host [role="status"]'), 3000, "toast announcement");
        const liveHost = document.querySelector(".voom-toast-host");
        const hostExposed = liveHost?.dataset.dialogLiveRegion !== undefined
          && liveHost.getAttribute("aria-live") === "polite"
          && !liveHost.inert && !liveHost.closest("[inert]")
          && !liveHost.hasAttribute("aria-hidden") && !liveHost.closest('[aria-hidden="true"]');
        const messageAnnounced = status.textContent.includes("A mocked update arrived during video generation");
        const dismiss = liveHost.querySelector('button[aria-label="Dismiss notification"]');
        dismiss.focus();
        await window.__sleep(25);
        const toastFocusContained = flight.contains(document.activeElement);
        dismiss.click();
        await wait(() => !document.querySelector('.voom-toast-host [role="status"]'), 1500, "toast dismiss interaction");

        const canvas = flight.querySelector("canvas");
        const canvasRect = canvas.getBoundingClientRect();
        const startY = window.__voomFlight?.y;
        canvas.dispatchEvent(new PointerEvent("pointerdown", {
          clientY: canvasRect.top + canvasRect.height * 0.2,
          bubbles: true,
        }));
        await window.__sleep(150);
        const afterPointer = window.__voomFlight?.y;
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
        await window.__sleep(150);
        const afterArrow = window.__voomFlight?.y;
        window.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowDown" }));

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await wait(() => !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 3000, "Escape minimize");
        await window.__sleep(30);
        return {
          flightWasFullscreen,
          focusAfterTab,
          backgroundFocusBlocked,
          editorStillOpen,
          hostExposed,
          messageAnnounced,
          toastFocusContained,
          toastDismissed: !document.querySelector('.voom-toast-host [role="status"]'),
          pointerSteered: startY !== undefined && afterPointer !== undefined && afterPointer < startY - 0.03,
          keyboardSteered: afterPointer !== undefined && afterArrow !== undefined && afterArrow > afterPointer + 0.03,
          minimizedOnEscape: !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'),
          focusRestoredToLauncher: document.activeElement === document.querySelector("[data-voom-flight-launcher]"),
          pageLockWhileNested,
          parentLockRetained: document.body.style.position === "fixed" && document.body.style.overflow === "hidden" && document.documentElement.style.overflow === "hidden",
          noGenerationWrites: window.__fetchLog.filter((request) => request.method === "POST").length === 0,
          generationStillRunning: window.__generation.phase === "generating",
          browserErrors: window.__browserErrors,
        };
      })()`,
    },
    {
      name: "flight-escape-minimizes-and-restores-focus",
      html,
      width: 390,
      height: 844,
      onDocumentStart: START,
      trustedClicks: OPEN_FLIGHT,
      keyPresses: ["Escape"],
      evaluate: `(async () => {
        const editor = await window.__waitFor(() => [...document.querySelectorAll('[role="dialog"]')].find((dialog) => dialog.getAttribute("aria-label") !== "VOOM Flight"), 5000, "real editor dialog");
        await window.__waitFor(() => !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 3000, "Escape minimizes Flight");
        await window.__sleep(30);
        return {
          editorStillOpen: editor.isConnected,
          focusRestoredToLauncher: document.activeElement === document.querySelector("[data-voom-flight-launcher]"),
          parentLockRetained: document.body.style.position === "fixed" && document.body.style.overflow === "hidden" && document.documentElement.style.overflow === "hidden",
          noGenerationWrites: window.__fetchLog.filter((request) => request.method === "POST").length === 0,
          browserErrors: window.__browserErrors,
        };
      })()`,
    },
    {
      name: "flight-enter-activates-minimize-not-editor-close",
      html,
      width: 390,
      height: 844,
      onDocumentStart: START,
      trustedClicks: OPEN_FLIGHT,
      keyPresses: ["Tab", { key: "Enter", code: "Enter", keyCode: 13 }],
      evaluate: `(async () => {
        const editor = await window.__waitFor(() => [...document.querySelectorAll('[role="dialog"]')].find((dialog) => dialog.getAttribute("aria-label") !== "VOOM Flight"), 5000, "real editor dialog");
        await window.__waitFor(() => !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 3000, "Enter minimizes Flight");
        await window.__sleep(30);
        return {
          editorStillOpen: editor.isConnected,
          focusRestoredToLauncher: document.activeElement === document.querySelector("[data-voom-flight-launcher]"),
          parentLockRetained: document.body.style.position === "fixed" && document.body.style.overflow === "hidden" && document.documentElement.style.overflow === "hidden",
          noGenerationWrites: window.__fetchLog.filter((request) => request.method === "POST").length === 0,
          browserErrors: window.__browserErrors,
        };
      })()`,
    },
    {
      name: "flight-space-activates-minimize-not-editor-close",
      html,
      width: 390,
      height: 844,
      onDocumentStart: START,
      trustedClicks: OPEN_FLIGHT,
      keyPresses: ["Tab", { key: " ", code: "Space", keyCode: 32 }],
      evaluate: `(async () => {
        const editor = await window.__waitFor(() => [...document.querySelectorAll('[role="dialog"]')].find((dialog) => dialog.getAttribute("aria-label") !== "VOOM Flight"), 5000, "real editor dialog");
        await window.__waitFor(() => !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 3000, "Space minimizes Flight");
        await window.__sleep(30);
        return {
          editorStillOpen: editor.isConnected,
          focusRestoredToLauncher: document.activeElement === document.querySelector("[data-voom-flight-launcher]"),
          parentLockRetained: document.body.style.position === "fixed" && document.body.style.overflow === "hidden" && document.documentElement.style.overflow === "hidden",
          noGenerationWrites: window.__fetchLog.filter((request) => request.method === "POST").length === 0,
          browserErrors: window.__browserErrors,
        };
      })()`,
    },
    {
      name: "flight-closes-when-mocked-generation-settles",
      html,
      width: 390,
      height: 844,
      onDocumentStart: START,
      trustedClicks: OPEN_FLIGHT,
      evaluate: `(async () => {
        await window.__waitFor(() => document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 5000, "Flight before settle");
        window.__generation = { ...window.__generation, status: "ready", phase: "ready", completedAt: "2035-03-11T10:01:00.000Z" };
        await window.__waitFor(() => !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'), 4000, "automatic close on settled job");
        const editor = [...document.querySelectorAll('[role="dialog"]')].find((dialog) => dialog.getAttribute("aria-label") !== "VOOM Flight");
        await window.__sleep(50);
        return {
          autoClosed: !document.querySelector('[role="dialog"][aria-label="VOOM Flight"]'),
          editorStillOpen: Boolean(editor?.isConnected),
          focusReturnedToEditor: Boolean(editor && editor.contains(document.activeElement)),
          parentLockRetained: document.body.style.position === "fixed" && document.body.style.overflow === "hidden" && document.documentElement.style.overflow === "hidden",
          settledState: window.__generation.phase,
          browserErrors: window.__browserErrors,
        };
      })()`,
    },
  ]);
  if (!results) return;
  for (const result of results) assertClean(result, result.name);

  const [nested, escape, enter, space, settled] = results;
  assert.deepEqual(nested.evaluate, {
    flightWasFullscreen: true,
    focusAfterTab: true,
    backgroundFocusBlocked: true,
    editorStillOpen: true,
    hostExposed: true,
    messageAnnounced: true,
    toastFocusContained: true,
    toastDismissed: true,
    pointerSteered: true,
    keyboardSteered: true,
    minimizedOnEscape: true,
    focusRestoredToLauncher: true,
    pageLockWhileNested: true,
    parentLockRetained: true,
    noGenerationWrites: true,
    generationStillRunning: true,
    browserErrors: [],
  });
  assert.deepEqual(escape.evaluate, {
    editorStillOpen: true,
    focusRestoredToLauncher: true,
    parentLockRetained: true,
    noGenerationWrites: true,
    browserErrors: [],
  }, "Escape should minimize Flight and restore launcher focus without releasing the editor lock");
  for (const [result, name] of [[enter, "Enter"], [space, "Space"]]) {
    assert.deepEqual(result.evaluate, {
      editorStillOpen: true,
      focusRestoredToLauncher: true,
      parentLockRetained: true,
      noGenerationWrites: true,
      browserErrors: [],
    }, `${name} should activate Flight's Minimize, never the editor's Close`);
  }
  assert.deepEqual(settled.evaluate, {
    autoClosed: true,
    editorStillOpen: true,
    focusReturnedToEditor: true,
    parentLockRetained: true,
    settledState: "ready",
    browserErrors: [],
  });
});
