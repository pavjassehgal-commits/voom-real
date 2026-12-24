/**
 * Phase 4B final customer-experience corrections — real headless Chromium.
 *
 * Six hosted-acceptance defects, verified where they actually surface:
 *  1. VOOM Flight opened FROM INSIDE the real PostEditorModal: portaled to
 *     document.body (outside the dialog), voom-portal token resolution, game +
 *     status + Minimize inside the viewport, keyboard focus in/out, Escape
 *     minimizes instead of touching the editor, pointer + arrow steering, and
 *     generation completion still auto-closes the flight;
 *  2. honest scheduling: a disconnected channel never claims auto-publish —
 *     the banner names "Connect Instagram in Settings → Channels" and the chip
 *     says "Connect to publish"; flipping the channel back restores the
 *     connected wording;
 *  3. (contrast is pinned in phase4b-experience-fixes.test.mjs + the existing
 *     staging-fixes computed probe, which re-reads the new gradient);
 *  4. generation step chips show every phase word in full, mobile + desktop;
 *  5. onboarding website validation is pinned in the source test (live screen
 *     = ThreeScreenOnboarding; no browser harness exists for that route);
 *  6. action lifecycle: approved + unchanged shows neither Save Draft nor
 *     Approve; editing brings back "Save and approve"; a content save returns
 *     the post to Draft with "Approve".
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
    t.skip("no Chromium available for rendered experience-fix checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered experience-fix checks");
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

const REEL_POST = {
  id: "p-1", contentVersion: 1, timeZone: "Asia/Dubai", kind: "reel", typeLabel: "Reel",
  concept: "Espresso reel", caption: "Morning espresso, poured slow", cta: "Visit us",
  hashtags: ["coffee"], format: "9:16", origin: "mara", originLabel: "MARA",
  status: "draft", internalState: "draft", internalStateLabel: "Draft", scheduledAt: null,
  visual: null, visualReady: false, mediaBrief: "Slow motion espresso pour on oak",
};

const APPROVED_POST = {
  id: "p-1", contentVersion: 3, timeZone: "Asia/Dubai", kind: "instagram_post", typeLabel: "Instagram Post",
  concept: "Morning espresso", caption: "Original caption", cta: "Visit us",
  hashtags: ["coffee"], format: "1:1", origin: "mara", originLabel: "MARA",
  status: "approved", internalState: "ready_to_publish", internalStateLabel: "Ready to publish",
  scheduledAt: "2035-06-10T10:00:00.000Z", visual: null, visualReady: false,
  mediaBrief: "Warm latte art on oak table",
};

const ACTIVE_GENERATION = {
  id: "g-1", status: "running", phase: "generating", mediaType: "video",
  generationMode: "provider", durationSeconds: 8,
  createdAt: "2035-06-01T08:00:00.000Z", startedAt: "2035-06-01T08:00:05.000Z",
  completedAt: null, safeError: null, previewUrl: null,
};

/** Strict loopback-only fetch + fixtures driven by window state. */
function onStart(post, generation) {
  return `
  window.__blockedRequests = [];
  window.__fetchLog = [];
  window.__igConnected = false;
  window.__post = ${JSON.stringify(post)};
  window.__generation = ${JSON.stringify(generation)};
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
  window.__mockFetch = async ({ method, pathname, body }) => {
    if (pathname === "/api/integrations/instagram/status") {
      return { body: { connection: { connected: window.__igConnected } } };
    }
    if (pathname === "/api/posts/p-1" && method === "PATCH") {
      await new Promise((resolve) => setTimeout(resolve, 120));
      const before = window.__post;
      const contentEdited = body.caption !== undefined && body.caption !== before.caption;
      window.__post = {
        ...before,
        contentVersion: before.contentVersion + 1,
        caption: body.caption ?? before.caption,
        scheduledAt: body.scheduledAt !== undefined ? body.scheduledAt : before.scheduledAt,
        ...(body.action === "approve"
          ? { status: "approved", internalState: before.scheduledAt || body.scheduledAt ? "ready_to_publish" : "approved", internalStateLabel: before.scheduledAt || body.scheduledAt ? "Ready to publish" : "Approved" }
          : {}),
        // The real server withdraws approval when content changes; a schedule
        // change alone keeps it (migration 0059 semantics).
        ...(body.action !== "approve" && contentEdited
          ? { status: "draft", internalState: "draft", internalStateLabel: "Draft" }
          : {}),
      };
      const message = window.__post.status === "approved" && body.action !== "approve"
        ? "Rescheduled. Your approval still covers this post."
        : body.action === "approve" ? "Approved inside Voom." : undefined;
      return { body: { post: window.__post, message } };
    }
    if (pathname === "/api/posts/p-1" && method === "GET") return { body: { post: window.__post } };
    if (pathname === "/api/posts/p-1/generation") return { body: { generation: window.__generation } };
    if (pathname === "/api/posts/p-1/versions") return { body: { versions: [] } };
    return null;
  };
  if (document.documentElement) document.documentElement.setAttribute("data-theme", "light");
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

// The editor's promise is worded for the screen it is on: the full sentence from 640px, a shorter one on phones.
const OPEN_EDITOR = `
  document.getElementById("open-btn").click();
  await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes(window.innerWidth < 640 ? "Nothing publishes without your approval." : "Saved inside Voom only. Nothing is published to Instagram."), 6000, "editor never opened");
`;

const OPEN_FLIGHT = `
  let launcher = null;
  try {
    launcher = await __waitFor(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Play VOOM Flight")) || null, 8000, "flight launcher never appeared");
  } catch (e) {
    throw new Error("flight launcher missing: " + JSON.stringify({
      log: window.__fetchLog.map((f) => f.method + " " + f.path),
      panelRoot: Boolean(document.querySelector('[class*="border-brand/30"]')),
      chips: [...document.querySelectorAll("div")].filter((d) => ["preparing", "generating", "processing", "ready"].includes(d.textContent.trim().toLowerCase())).length,
      maraVideo: document.body.innerText.includes("MARA Reel video"),
      tail: [...document.querySelectorAll('[role="dialog"] div')].slice(-14).map((d) => String(d.className || "").slice(0, 60)),
    }));
  }
  launcher.scrollIntoView({ block: "center" });
  await __sleep(60);
  launcher.click();
  await __waitFor(() => document.querySelector('[aria-label="VOOM Flight"]'), 6000, "flight never opened");
`;

test("Phase 4B experience fixes — flight portal, honest channel states, actions, chips", async (t) => {
  const results = await runScenarios(t, async () => {
    const reelPage = await mountPage("expfix-reel", POST_ENTRY);
    const approvedPage = await mountPage("expfix-approved", POST_ENTRY);
    const shot = (name) => `artifacts/phase4b/${name}.png`;

    // ── Defect 1: flight opened from inside the real editor ─────────────────
    const flightScenario = (name, width, height, shotName) => ({
      name,
      html: reelPage,
      width,
      height,
      onDocumentStart: onStart(REEL_POST, ACTIVE_GENERATION),
      screenshot: shotName ? shot(shotName) : undefined,
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        ${OPEN_FLIGHT}
        await __sleep(120);
        const flight = document.querySelector('[aria-label="VOOM Flight"]');
        const dialog = document.querySelector('[role="dialog"]');
        const minimize = [...flight.querySelectorAll("button")].find((b) => b.textContent.includes("Minimize"));
        const canvas = flight.querySelector("canvas");
        const mrect = minimize.getBoundingClientRect();
        const crect = canvas.getBoundingClientRect();
        const portal = !dialog.contains(flight) && flight.parentElement === document.body;
        const viewportContained = mrect.top >= 0 && mrect.bottom <= window.innerHeight
          && crect.top >= 0 && crect.bottom <= window.innerHeight && crect.width > 120;
        const tokenColor = getComputedStyle(flight).color;
        const focusInside = flight.contains(document.activeElement);
        return {
          portal,
          viewportContained,
          tokenColor,
          focusInside,
          ariaModal: flight.getAttribute("aria-modal") === "true",
          blocked: window.__blockedRequests.slice(),
        };
      })()`,
    });

    const keyboardScenario = {
      name: "flight-keyboard-touch-minimize",
      html: reelPage,
      width: 1440,
      height: 900,
      onDocumentStart: onStart(REEL_POST, ACTIVE_GENERATION),
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        ${OPEN_FLIGHT}
        await __sleep(150);
        const flight = document.querySelector('[aria-label="VOOM Flight"]');
        const start = window.__voomFlight.y;
        // Pointer steering (touch goes through the same pointer events).
        const canvas = flight.querySelector("canvas");
        const rect = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new PointerEvent("pointerdown", { clientY: rect.top + rect.height * 0.2, bubbles: true }));
        await __sleep(180);
        const afterPointer = window.__voomFlight.y;
        // Keyboard steering reaches the game while the editor is beneath.
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        await __sleep(180);
        const afterArrow = window.__voomFlight.y;
        document.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowDown", bubbles: true }));
        // Tab stays inside the overlay.
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
        await __sleep(40);
        const tabInside = flight.contains(document.activeElement);
        // Escape minimizes the flight; the editor underneath stays open.
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await __waitFor(() => !document.querySelector('[aria-label="VOOM Flight"]'), 3000, "Escape did not minimize the flight");
        const editorStillOpen = Boolean(document.querySelector('[role="dialog"]'));
        const focusOnLauncher = await __waitFor(() => {
          const active = document.activeElement;
          return Boolean(active && active.textContent && active.textContent.includes("Play VOOM Flight"));
        }, 3000, "focus did not return to the launcher");
        return {
          pointerSteered: afterPointer < start - 0.01,
          arrowSteered: afterArrow > afterPointer + 0.01,
          tabInside,
          editorStillOpen,
          focusOnLauncher,
          blocked: window.__blockedRequests.slice(),
        };
      })()`,
    };

    const settleScenario = {
      name: "flight-settles-away",
      html: reelPage,
      width: 1440,
      height: 900,
      onDocumentStart: onStart(REEL_POST, ACTIVE_GENERATION),
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        ${OPEN_FLIGHT}
        await __sleep(100);
        // The real job finishes: the panel polls and the overlay closes itself.
        window.__generation = { ...window.__generation, phase: "ready", status: "succeeded", completedAt: "2035-06-01T08:04:00.000Z" };
        await __waitFor(() => !document.querySelector('[aria-label="VOOM Flight"]'), 10000, "flight did not auto-close on settle");
        const launcherGone = ![...document.querySelectorAll("button")].some((b) => b.textContent.includes("Play VOOM Flight"));
        const editorStillOpen = Boolean(document.querySelector('[role="dialog"]'));
        const resultVisible = document.body.innerText.includes("Espresso reel");
        return { autoClosed: true, launcherGone, editorStillOpen, resultVisible, blocked: window.__blockedRequests.slice() };
      })()`,
    };

    // ── Defect 4: chips show every phase word in full, one line each ────────
    const chipsScenario = (name, width, height, shotName) => ({
      name,
      html: reelPage,
      width,
      height,
      onDocumentStart: onStart(REEL_POST, ACTIVE_GENERATION),
      screenshot: shotName ? shot(shotName) : undefined,
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        const dialog = document.querySelector('[role="dialog"]');
        const words = ["Preparing", "Generating", "Processing", "Ready"];
        const chips = await __waitFor(() => {
          const found = [...dialog.querySelectorAll("div")].filter((d) => words.includes(d.textContent.trim()) && d.className.includes("rounded-lg border"));
          return found.length === 4 ? found : null;
        }, 8000, "step chips never rendered: " + document.body.innerText.slice(-300));
        chips[0].scrollIntoView({ block: "center" });
        await __sleep(80);
        const measurements = chips.map((chip) => {
          const range = document.createRange();
          range.selectNodeContents(chip);
          return {
            text: chip.textContent.trim(),
            fits: chip.scrollWidth <= chip.clientWidth + 1 && chip.scrollHeight <= chip.clientHeight + 1,
            lines: range.getClientRects().length,
            width: chip.clientWidth,
          };
        });
        const panelVisible = chips.every((chip) => { const r = chip.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; });
        return {
          measurements,
          panelVisible,
          // One row = the container query engaged four columns; two rows = the
          // default two columns for a narrow panel.
          oneRow: new Set(chips.map((c) => c.offsetTop)).size === 1,
          minBoxWidth: Math.min(...measurements.map((m) => m.width)),
          blocked: window.__blockedRequests.slice(),
        };
      })()`,
    });

    // ── Defect 2: honest scheduling for a disconnected channel ──────────────
    // The screenshot scenario ends while still disconnected (screenshots are
    // taken after evaluate), so the flip-to-connected lives in its own check.
    const bannerShotScenario = (name, width, height, shotName) => ({
      name,
      html: approvedPage,
      width,
      height,
      onDocumentStart: onStart(APPROVED_POST, null),
      screenshot: shot(shotName),
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        await __sleep(250);
        const text = document.body.innerText;
        const chip = [...document.querySelectorAll("span")].find((e) => e.textContent.trim() === "Connect to publish");
        return {
          connectStep: text.includes("Connect Instagram in Settings → Channels"),
          claimsAutoPublish: text.includes("publishes automatically"),
          chipConnect: text.includes("Connect to publish"),
          chipTone: chip ? (chip.className.includes("--amber") ? "amber" : chip.className.includes("--green") ? "green" : "other") : "missing",
          chipReady: text.includes("Ready to publish"),
          blocked: window.__blockedRequests.slice(),
        };
      })()`,
    });

    const bannerScenario = (name, width, height) => ({
      name,
      html: approvedPage,
      width,
      height,
      onDocumentStart: onStart(APPROVED_POST, null),
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        await __sleep(250);
        const chipTone = (label) => {
          const el = [...document.querySelectorAll("span")].find((e) => e.textContent.trim() === label);
          return el ? (el.className.includes("--amber") ? "amber" : el.className.includes("--green") ? "green" : "other") : "missing";
        };
        const readState = () => {
          const text = document.body.innerText;
          return {
            connectStep: text.includes("Connect Instagram in Settings → Channels"),
            claimsAutoPublish: text.includes("publishes automatically"),
            chipConnect: text.includes("Connect to publish"),
            chipTone: chipTone("Connect to publish"),
            chipReady: text.includes("Ready to publish"),
            chipReadyTone: chipTone("Ready to publish"),
          };
        };
        const disconnected = readState();
        // Channel connects while the editor is open: wording follows the truth.
        window.__igConnected = true;
        window.dispatchEvent(new Event("voom:instagram-changed"));
        await __waitFor(() => document.body.innerText.includes("publishes automatically"), 4000, "connected wording never appeared");
        const connected = readState();
        return { disconnected, connected, blocked: window.__blockedRequests.slice() };
      })()`,
    });

    // ── Defect 6: action lifecycle across states ────────────────────────────
    const actionsScenario = (name, width, height, shots) => ({
      name,
      html: approvedPage,
      width,
      height,
      onDocumentStart: onStart(APPROVED_POST, null),
      screenshot: shots && shots.initial ? shot(shots.initial) : undefined,
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        await __sleep(200);
        const dialog = document.querySelector('[role="dialog"]');
        const labels = () => [...dialog.querySelectorAll("button")].map((b) => b.textContent.trim());
        // Approved + unchanged: nothing to save, nothing to approve again.
        const initial = labels();
        const initialHidden = !initial.includes("Save Draft") && !initial.includes("Approve") && !initial.some((l) => l === "Save and approve");
        const hasCancel = initial.includes("Cancel approval");
        // Editing brings the actions back.
        const date = dialog.querySelector('input[type="date"]');
        if (!date) throw new Error("schedule date input missing");
        date.scrollIntoView({ block: "center" });
        __setInput(date, "2035-06-11");
        await __sleep(80);
        const edited = labels();
        const editShown = edited.includes("Save Draft") && edited.includes("Save and approve");
        // A schedule-only save keeps the approval and celebrates the reschedule.
        [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Draft").click();
        await __waitFor(() => document.body.innerText.includes("Rescheduled. Your approval still covers this post."), 5000, "reschedule feedback missing");
        await __sleep(120);
        const afterReschedule = labels();
        const rescheduleRestored = !afterReschedule.includes("Save Draft") && !afterReschedule.includes("Save and approve");
        // A content edit withdraws the approval (server truth) and the primary
        // becomes a plain Approve again.
        const caption = [...dialog.querySelectorAll("textarea")].find((el) => (el.closest("label")?.textContent || "").includes("Caption"));
        if (!caption) throw new Error("caption textarea missing");
        __setInput(caption, "Original caption — edited by the owner");
        await __sleep(80);
        const contentEdited = labels();
        const contentEditShown = contentEdited.includes("Save Draft") && contentEdited.includes("Save and approve");
        [...dialog.querySelectorAll("button")].find((b) => b.textContent.trim() === "Save Draft").click();
        await __waitFor(() => document.body.innerText.includes("Saved as a draft."), 5000, "content save feedback missing");
        await __sleep(150);
        const afterContentSave = labels();
        const backToDraftApprove = afterContentSave.includes("Save Draft") && afterContentSave.includes("Approve")
          && !afterContentSave.includes("Save and approve");
        return {
          initialHidden, hasCancel, editShown, rescheduleRestored, contentEditShown, backToDraftApprove,
          patches: window.__fetchLog.filter((f) => f.method === "PATCH").map((f) => f.body && f.body.action),
          blocked: window.__blockedRequests.slice(),
        };
      })()`,
    });

    const actionsShotScenario = (name, width, height, shotName, captionEdit) => ({
      name,
      html: approvedPage,
      width,
      height,
      onDocumentStart: onStart(APPROVED_POST, null),
      screenshot: shot(shotName),
      evaluate: `(async () => {
        ${OPEN_EDITOR}
        await __sleep(200);
        const dialog = document.querySelector('[role="dialog"]');
        if (${captionEdit ? "true" : "false"}) {
          const date = dialog.querySelector('input[type="date"]');
          date.scrollIntoView({ block: "center" });
          __setInput(date, "2035-06-11");
          await __sleep(80);
        }
        const labels = [...dialog.querySelectorAll("button")].map((b) => b.textContent.trim());
        return { labels: labels.filter((l) => ["Save Draft", "Save and approve", "Approve", "Cancel approval"].includes(l)), blocked: window.__blockedRequests.slice() };
      })()`,
    });

    return [
      flightScenario("flight-editor-desktop", 1440, 900, "flight-editor-desktop"),
      flightScenario("flight-editor-mobile", 390, 844, "flight-editor-mobile"),
      keyboardScenario,
      settleScenario,
      chipsScenario("generation-chips-desktop", 1440, 900, "generation-chips-desktop"),
      chipsScenario("generation-chips-mobile", 390, 844, "generation-chips-mobile"),
      chipsScenario("generation-chips-narrow", 320, 720, "generation-chips-narrow"),
      // Between 640 and 768 the media grid is single-column and the panel is
      // wide: the container query must actually engage four columns there.
      chipsScenario("generation-chips-wide-container", 700, 900),
      bannerShotScenario("banner-shot-desktop", 1440, 900, "banner-disconnected-desktop"),
      bannerShotScenario("banner-shot-mobile", 390, 844, "banner-disconnected-mobile"),
      bannerScenario("banner-disconnected-desktop", 1440, 900),
      bannerScenario("banner-disconnected-mobile", 390, 844),
      actionsScenario("action-transitions-desktop", 1440, 900),
      actionsShotScenario("actions-approved-desktop", 1440, 900, "actions-approved-desktop", false),
      actionsShotScenario("actions-edited-desktop", 1440, 900, "actions-edited-desktop", true),
      actionsShotScenario("actions-edited-mobile", 390, 844, "actions-edited-mobile", true),
    ];
  });
  if (!results) return;

  const byName = Object.fromEntries(results.map((result) => [result.name, result]));

  // ── Defect 1 ──────────────────────────────────────────────────────────────
  for (const name of ["flight-editor-desktop", "flight-editor-mobile"]) {
    const result = byName[name];
    assertClean(result, name);
    assert.deepEqual(result.evaluate, {
      portal: true,
      viewportContained: true,
      tokenColor: "rgb(26, 31, 48)",
      focusInside: true,
      ariaModal: true,
      blocked: [],
    }, name);
  }
  assertClean(byName["flight-keyboard-touch-minimize"], "flight-keyboard-touch-minimize");
  assert.deepEqual(byName["flight-keyboard-touch-minimize"].evaluate, {
    pointerSteered: true,
    arrowSteered: true,
    tabInside: true,
    editorStillOpen: true,
    focusOnLauncher: true,
    blocked: [],
  }, "flight-keyboard-touch-minimize");
  assertClean(byName["flight-settles-away"], "flight-settles-away");
  assert.deepEqual(byName["flight-settles-away"].evaluate, {
    autoClosed: true,
    launcherGone: true,
    editorStillOpen: true,
    resultVisible: true,
    blocked: [],
  }, "flight-settles-away");

  // ── Defect 4 ──────────────────────────────────────────────────────────────
  for (const name of ["generation-chips-desktop", "generation-chips-mobile", "generation-chips-narrow", "generation-chips-wide-container"]) {
    const result = byName[name];
    assertClean(result, name);
    assert.equal(result.evaluate.measurements.length, 4, name);
    for (const measurement of result.evaluate.measurements) {
      assert.ok(measurement.fits, `${name}: chip "${measurement.text}" must fit its box (width ${measurement.width})`);
      assert.equal(measurement.lines, 1, `${name}: chip "${measurement.text}" must stay on ONE line (no mid-word wrap)`);
      assert.ok(measurement.width >= 90, `${name}: chip "${measurement.text}" box ${measurement.width}px must not be the squeezed ~61px column`);
    }
    assert.ok(result.evaluate.minBoxWidth >= 90, `${name}: narrowest box ${result.evaluate.minBoxWidth}px`);
    assert.equal(result.evaluate.panelVisible, true, name);
    // The container query really switches columns: four across only when the
    // PANEL itself is wide (700px viewport, single-column media layout).
    const expectOneRow = name === "generation-chips-wide-container";
    assert.equal(result.evaluate.oneRow, expectOneRow,
      `${name}: expected ${expectOneRow ? "four columns (one row)" : "two columns (two rows)"}`);
    assert.deepEqual(result.evaluate.blocked, [], name);
  }

  // ── Defect 2 ──────────────────────────────────────────────────────────────
  for (const name of ["banner-shot-desktop", "banner-shot-mobile"]) {
    const result = byName[name];
    assertClean(result, name);
    assert.equal(result.evaluate.connectStep, true, name);
    assert.equal(result.evaluate.claimsAutoPublish, false, name);
    assert.equal(result.evaluate.chipConnect, true, name);
    assert.equal(result.evaluate.chipTone, "amber", `${name}: the connect chip wears amber, not green`);
    assert.equal(result.evaluate.chipReady, false, name);
    assert.deepEqual(result.evaluate.blocked, [], name);
  }
  for (const name of ["banner-disconnected-desktop", "banner-disconnected-mobile"]) {
    const result = byName[name];
    assertClean(result, name);
    const { disconnected, connected } = result.evaluate;
    assert.equal(disconnected.connectStep, true, `${name}: disconnected banner names the real next step`);
    assert.equal(disconnected.claimsAutoPublish, false, `${name}: no auto-publish claim while disconnected`);
    assert.equal(disconnected.chipConnect, true, `${name}: chip says Connect to publish`);
    assert.equal(disconnected.chipTone, "amber", `${name}: connect chip is amber while disconnected`);
    assert.equal(disconnected.chipReady, false, `${name}: never Ready to publish while disconnected`);
    assert.equal(connected.claimsAutoPublish, true, `${name}: connected wording restored`);
    assert.equal(connected.chipReady, true, `${name}: Ready to publish returns when connected`);
    assert.equal(connected.chipReadyTone, "green", `${name}: the ready chip is green once connected`);
    assert.equal(connected.connectStep, false, `${name}: no connect nudge once connected`);
    assert.deepEqual(result.evaluate.blocked, [], name);
  }

  // ── Defect 6 ──────────────────────────────────────────────────────────────
  assertClean(byName["action-transitions-desktop"], "action-transitions-desktop");
  assert.deepEqual(byName["action-transitions-desktop"].evaluate, {
    initialHidden: true,
    hasCancel: true,
    editShown: true,
    rescheduleRestored: true,
    contentEditShown: true,
    backToDraftApprove: true,
    patches: ["save", "save"],
    blocked: [],
  }, "action-transitions-desktop");
  assertClean(byName["actions-approved-desktop"], "actions-approved-desktop");
  assert.deepEqual(byName["actions-approved-desktop"].evaluate, {
    labels: ["Cancel approval"],
    blocked: [],
  }, "actions-approved-desktop");
  assertClean(byName["actions-edited-desktop"], "actions-edited-desktop");
  assert.deepEqual(byName["actions-edited-desktop"].evaluate, {
    labels: ["Cancel approval", "Save Draft", "Save and approve"],
    blocked: [],
  }, "actions-edited-desktop");
  assertClean(byName["actions-edited-mobile"], "actions-edited-mobile");
  assert.deepEqual(byName["actions-edited-mobile"].evaluate, {
    labels: ["Cancel approval", "Save Draft", "Save and approve"],
    blocked: [],
  }, "actions-edited-mobile");
});
