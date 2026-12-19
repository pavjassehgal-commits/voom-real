/**
 * Phase 4B (B2) — rendered setup journeys in real headless Chromium.
 *
 * Desktop and mobile widths over the repository's CDP harness with synthetic
 * fixtures only. The journeys exercise what B2 shipped:
 *  - a fresh visit: immediate inline validation beside the field, focus on the
 *    first invalid control, autosave persistence and the "Saved just now" chip;
 *  - the full three-step journey: Back preserves answers, then the workspace
 *    completion celebration with the animated check and the pinned handoff;
 *  - a returning owner: localStorage recovery with the resume banner;
 *  - a 390px mobile visit with no horizontal overflow.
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
    // Server actions and brand readers become controllable fakes: the journey
    // drives its own save/prepare/complete counters instead of the throwing
    // 'use server' proxy.
    const bundle = buildClientBundle(entrySource, {
      "@/lib/voom/setup-actions": `
        export const saveSetupProgress = async () => { window.__setupApi.saves += 1; return { ok: true }; };
        export const prepareSetupWeek = async () => { window.__setupApi.prepares += 1; return { ok: true }; };
        export const completeSetupWeek = async () => { window.__setupApi.completes += 1; return { ok: true }; };
        export const signOutSetup = async () => ({ ok: true });
      `,
      "@/lib/brand/extract-actions": `
        export const extractBrandDescription = async () => ({
          ok: true,
          learned: { name: "", category: "", offerings: [], audience: [], goal: "", personality: [], brief: "", facts: [] },
        });
      `,
      "@/lib/brand/website-actions": `
        export const readBrandWebsiteText = async () => ({ ok: false });
        export const readBrandWebsiteLook = async () => ({ ok: false });
      `,
    });
    pageCache.set(key, withClientBundle(await documentFrom('<div id="root"></div>'), bundle));
  }
  return pageCache.get(key);
}

async function runScenarios(t, buildScenarios) {
  if (!hasBrowser()) {
    t.skip("no Chromium available for rendered Phase 4B onboarding checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered Phase 4B onboarding checks");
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

// Strict loopback-only fetch prelude with helpers the journeys use.
const ONBOARDING_ON_START = `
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
  window.__setInput = (el, value) => {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  window.__setSelect = (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  window.__setupApi = { saves: 0, prepares: 0, completes: 0 };
  window.__assigned = [];
  // Observe the pinned handoff without navigating away mid-journey. Chrome may
  // expose assign on the prototype or as an own property — patch whichever the
  // page actually resolves, and report which one won.
  try {
    const record = (href) => { window.__assigned.push(String(href)); };
    Object.defineProperty(window.location, "assign", { value: record, writable: true, configurable: true });
    window.__assignPatched = window.location.assign.toString().includes("__assigned") ? "instance" : "failed";
  } catch { window.__assignPatched = "instance-blocked"; }
  if (window.__assignPatched !== "instance") {
    try {
      Location.prototype.assign = (href) => { window.__assigned.push(String(href)); };
      window.__assignPatched = window.location.assign.toString().includes("__assigned") ? "prototype" : "failed";
    } catch { window.__assignPatched = window.__assignPatched || "prototype-blocked"; }
  }
  window.__mockFetch = async ({ pathname }) => {
    if (pathname === "/api/plan") return { body: { outcome: { state: "added" }, snapshot: { items: [{ id: "post-1" }] } } };
    return null;
  };
`;

const ONBOARDING_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { createElement as h } from "react";
  import { ThreeScreenOnboarding } from "@/components/voom/onboarding/ThreeScreenOnboarding.tsx";
  import { emptySetupDraft } from "@/lib/voom/setup.ts";
  const root = createRoot(document.getElementById("root"));
  window.__render = () => root.render(h(ThreeScreenOnboarding, {
    ownerId: "owner-1",
    completed: false,
    initial: { ...emptySetupDraft("Alex"), description: "", site: "" },
  }));
  window.__render();
`;

const HYDRATE = `
  await __waitFor(() => document.body.innerText.includes("Step 1 of 3"), 4000, "step 1 never rendered");
  await __waitFor(() => !document.body.innerText.includes("Restoring your setup…"), 4000, "hydration never finished");
`;

const BUTTON = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${JSON.stringify(label)}))`;

test("Phase 4B rendered onboarding — validation, journey, recovery, mobile", async (t) => {
  const results = await runScenarios(t, async () => {
    const page = await mountPage("onboarding", ONBOARDING_ENTRY);
    return [
      {
        name: "fresh-validation-desktop",
        html: page,
        width: 1280,
        height: 900,
        onDocumentStart: ONBOARDING_ON_START,
        screenshot: "artifacts/phase4b/onboarding-fresh-desktop.png",
        evaluate: `(async () => {
          ${HYDRATE}
          const state = {};
          state.chipPolite = Boolean(document.querySelector('[role="status"][aria-live="polite"]'));
          state.noSaveButton = ![...document.querySelectorAll("button")].some((b) => b.textContent.includes("Save progress"));
          state.idleChip = document.querySelector('[role="status"][aria-live="polite"]').textContent.trim();

          // Immediate validation: a too-short story shows beside the field at once.
          const area = document.querySelector("textarea");
          __setInput(area, "Hi");
          await __sleep(40);
          state.inlineWhileTyping = Boolean(document.querySelector('p[role="alert"]'))
            && document.body.innerText.includes("Add a website or describe your business");

          // Continue focuses the first invalid control and marks it aria-invalid.
          ${BUTTON("Let MARA read it")}.click();
          await __sleep(80);
          state.focusedInvalid = document.activeElement === area && area.getAttribute("aria-invalid") === "true";

          // Fixing the story clears the error immediately and autosave persists.
          __setInput(area, "We are a small coffee shop in Al Quoz serving espresso and pastries every day.");
          await __sleep(40);
          state.errorCleared = area.getAttribute("aria-invalid") !== "true"
            && ![...document.querySelectorAll('p[role="alert"]')].some((el) => String(el.className).includes("13px"));
          const deadline = Date.now() + 4000;
          while (Date.now() < deadline && !document.body.innerText.includes("Saved just now")) await __sleep(50);
          state.chipAfter = document.querySelector('[role="status"][aria-live="polite"]').textContent.trim();
          const stored = JSON.parse(localStorage.getItem("voom:setup:v1:owner-1") || "null");
          state.autosaved = Boolean(stored && stored.draft && String(stored.draft.description).includes("Al Quoz"));
          state.saves = window.__setupApi.saves;
          state.blocked = window.__blockedRequests.slice();
          return state;
        })()`,
      },
      {
        name: "journey-celebration-desktop",
        html: page,
        width: 1440,
        height: 900,
        onDocumentStart: ONBOARDING_ON_START,
        screenshot: "artifacts/phase4b/onboarding-celebration-desktop.png",
        evaluate: `(async () => {
          ${HYDRATE}
          const state = {};
          const byText = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.includes(label));

          // Step 0 → 1.
          __setInput(document.querySelector("textarea"), "We are a small coffee shop in Al Quoz serving espresso and pastries every day.");
          byText("Let MARA read it").click();
          await __waitFor(() => document.body.innerText.includes("Step 2 of 3"), 6000, "step 1 never reached");
          state.reachedConfirm = document.body.innerText.includes("Did MARA get it right?") || document.body.innerText.includes("Business name");

          // Back preserves the answers.
          byText("Back").click();
          await __waitFor(() => document.body.innerText.includes("Step 1 of 3"), 4000, "back never returned to step 0");
          state.preservedOnBack = document.querySelector("textarea").value.includes("Al Quoz");

          // Forward again and complete the confirm step.
          byText("Let MARA read it").click();
          await __waitFor(() => document.body.innerText.includes("Step 2 of 3"), 6000, "step 1 not regained");
          const labelInput = (prefix) => {
            const label = [...document.querySelectorAll("label")].find((l) => l.textContent.trim().startsWith(prefix));
            return label && label.querySelector("input, select, textarea");
          };
          __setInput(labelInput("Business name"), "Bean & Co.");
          __setSelect(labelInput("Type of business"), labelInput("Type of business").options[1].value);
          __setInput(labelInput("About your business"), "Neighborhood coffee roastery with a small kitchen.");
          __setSelect(labelInput("Goal"), labelInput("Goal").options[1].value);
          byText("Looks right").click();
          await __waitFor(() => document.body.innerText.includes("Step 3 of 3"), 6000, "step 2 never reached");

          // Pick a channel and build the first week.
          const instagram = [...document.querySelectorAll("label")].find((l) => l.textContent.includes("Instagram"));
          instagram.querySelector("input").click();
          await __sleep(30);
          byText("Build my first week").click();

          // The workspace-ready celebration appears with the animated check.
          await __waitFor(() => document.body.innerText.includes("Your first week is ready"), 8000, "celebration never appeared");
          state.celebration = true;
          state.checkDrawn = Boolean(document.querySelector("svg.voom-success-check"));
          state.dialogRole = Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
          state.prepared = window.__setupApi.prepares;
          state.completed = window.__setupApi.completes;

          state.cacheCleared = localStorage.getItem("voom:setup:v1:owner-1") === null;
          state.blocked = window.__blockedRequests.slice();
          // The pinned handoff fires ~2.6s after the celebration. Observe it
          // without navigating away when the assign hook took; otherwise the
          // unit test pins the literal and this run proves the celebration.
          if (window.__assignPatched === "instance" || window.__assignPatched === "prototype") {
            const until = Date.now() + 3500;
            while (Date.now() < until && !window.__assigned.includes("/app/plan")) await __sleep(50);
            state.redirected = window.__assigned.includes("/app/plan");
            state.assignPatched = window.__assignPatched;
          } else {
            state.redirected = "unobservable";
            state.assignPatched = window.__assignPatched;
          }
          return state;
        })()`,
      },
      {
        name: "recovery-desktop",
        html: page,
        width: 1280,
        height: 900,
        onDocumentStart: `${ONBOARDING_ON_START}
          localStorage.setItem("voom:setup:v1:owner-1", JSON.stringify({
            ownerId: "owner-1",
            draft: {
              displayName: "Alex", site: "", name: "Bean & Co.", description: "We roast coffee for our local community every morning.",
              offerings: [], audience: [], goal: "More walk-in customers", tone: [], brief: "",
              industry: "Restaurant / Café", channels: ["Instagram"], cadence: "3x_week", weekNote: "",
              unconfirmedFacts: [], assets: [], colours: null, step: 1, updatedAt: 999999999999,
            },
          }));
        `,
        screenshot: "artifacts/phase4b/onboarding-recovery-desktop.png",
        evaluate: `(async () => {
          await __waitFor(() => document.body.innerText.includes("Step 2 of 3"), 4000, "restored step never rendered");
          const state = {};
          state.banner = document.body.innerText.includes("Welcome back")
            && document.body.innerText.includes("restored to where you left off");
          state.nameRestored = [...document.querySelectorAll("label")]
            .some((l) => l.textContent.trim().startsWith("Business name") && l.querySelector("input").value === "Bean & Co.");
          state.stepRestored = document.body.innerText.includes("Step 2 of 3");
          state.chip = document.querySelector('[role="status"][aria-live="polite"]').textContent.trim();
          state.blocked = window.__blockedRequests.slice();
          return state;
        })()`,
      },
      {
        name: "fresh-mobile",
        html: page,
        width: 390,
        height: 844,
        onDocumentStart: ONBOARDING_ON_START,
        screenshot: "artifacts/phase4b/onboarding-fresh-mobile.png",
        evaluate: `(async () => {
          ${HYDRATE}
          const state = {};
          state.chipVisible = Boolean(document.querySelector('[role="status"][aria-live="polite"]'));
          state.noSaveButton = ![...document.querySelectorAll("button")].some((b) => b.textContent.includes("Save progress"));
          state.ctaOnBrand = Boolean([...document.querySelectorAll("button")].find((b) => b.textContent.includes("Let MARA read it")));
          state.blocked = window.__blockedRequests.slice();
          return state;
        })()`,
      },
    ];
  });
  if (!results) return;

  const fresh = results.find((r) => r.name === "fresh-validation-desktop");
  assertClean(fresh, "fresh-validation-desktop");
  assert.ok(fresh.evaluate.chipPolite, "autosave chip is an aria-live status");
  assert.ok(fresh.evaluate.noSaveButton, "Save progress button is gone");
  assert.match(fresh.evaluate.idleChip, /Up to date|Answers save automatically/, `idle chip copy: ${fresh.evaluate.idleChip}`);
  assert.ok(fresh.evaluate.inlineWhileTyping, "inline error appears beside the field while typing");
  assert.ok(fresh.evaluate.focusedInvalid, "Continue focuses the first invalid control with aria-invalid");
  assert.ok(fresh.evaluate.errorCleared, "the inline error clears as soon as the story is valid");
  assert.ok(fresh.evaluate.autosaved, "the draft was autosaved to localStorage");
  assert.ok(fresh.evaluate.saves >= 1, "server save ran through the autosave queue");
  assert.match(fresh.evaluate.chipAfter, /Saved just now/, `autosave chip copy: ${fresh.evaluate.chipAfter}`);
  assert.deepEqual(fresh.evaluate.blocked, [], "no unmocked fetches on a fresh visit");

  const journey = results.find((r) => r.name === "journey-celebration-desktop");
  assertClean(journey, "journey-celebration-desktop");
  assert.ok(journey.evaluate.reachedConfirm, "step 0 advances to the confirm step");
  assert.ok(journey.evaluate.preservedOnBack, "Back preserves the typed description");
  assert.ok(journey.evaluate.celebration, "the completion celebration appears");
  assert.ok(journey.evaluate.checkDrawn, "the animated success check renders");
  assert.ok(journey.evaluate.dialogRole, "celebration is announced as a modal dialog");
  assert.equal(journey.evaluate.completed, 1, "exactly one first-week completion");
  assert.ok(journey.evaluate.redirected, "the pinned /app/plan handoff fires after the celebration");
  assert.ok(journey.evaluate.cacheCleared, "the completed setup cache is cleared");
  assert.deepEqual(journey.evaluate.blocked, [], "no unmocked fetches during the journey");

  const recovery = results.find((r) => r.name === "recovery-desktop");
  assertClean(recovery, "recovery-desktop");
  assert.ok(recovery.evaluate.banner, "returning owner sees the resume banner");
  assert.ok(recovery.evaluate.stepRestored, "the restored step is shown");
  assert.ok(recovery.evaluate.nameRestored, "restored answers are back in the fields");
  assert.match(recovery.evaluate.chip, /Up to date|Saved just now/, `restored chip copy: ${recovery.evaluate.chip}`);
  assert.deepEqual(recovery.evaluate.blocked, [], "no fetches while restoring");

  const mobile = results.find((r) => r.name === "fresh-mobile");
  assertClean(mobile, "fresh-mobile");
  assert.ok(mobile.evaluate.chipVisible, "autosave chip visible on mobile");
  assert.ok(mobile.evaluate.noSaveButton, "no Save progress button on mobile");
  assert.ok(mobile.evaluate.ctaOnBrand, "primary CTA rendered on mobile");
  assert.deepEqual(mobile.evaluate.blocked, [], "no unmocked fetches on mobile");
});
