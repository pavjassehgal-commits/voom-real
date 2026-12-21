/**
 * Focused mobile-editor before/after record. Captures the real Phase 4C editor
 * at 320, 390 and 430 CSS pixels with draft, approved and cancelled states.
 * The `before` capture mode is for the accepted-baseline review only; normal
 * test runs assert the compact layout and write screenshots under `after/`.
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

const capture = process.env.VOOM_MOBILE_EDITOR_CAPTURE === "before" ? "before" : "after";
mkdirSync(`artifacts/phase4c-${capture}`, { recursive: true });

let browserChecked = false;
let browserAvailable = false;
function hasBrowser() {
  if (!browserChecked) {
    browserChecked = true;
    browserAvailable = Boolean(findBrowser());
  }
  return browserAvailable;
}

let pagePromise;
async function mountPage() {
  if (!pagePromise) {
    const entry = `
      import { createRoot } from "react-dom/client";
      import { Providers } from "@/app/app/Providers";
      import { businessRecord } from "@/tests/helpers/shell-surface";
      import { useModal } from "@/lib/voom/modal";
      import { PostEditorModal } from "@/components/voom/modals/PostEditorModal";
      function Launcher() {
        const { open } = useModal();
        return <button type="button" id="open-btn" onClick={() => open(<PostEditorModal postId="p-mobile" />)}>Open editor</button>;
      }
      createRoot(document.getElementById("root")).render(
        <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
          <Launcher />
        </Providers>,
      );
    `;
    pagePromise = withClientBundle(await documentFrom('<div id="root"></div>'), buildClientBundle(entry));
  }
  return pagePromise;
}

function postFixture(state) {
  const approved = state === "approved";
  const cancelled = state === "cancelled";
  const initialConcept = state === "long-draft" ? "A considered summer menu for our neighbourhood cafe" : "Morning espresso";
  const post = {
    id: "p-mobile", contentVersion: 3, timeZone: "Asia/Dubai", kind: "instagram_post",
    typeLabel: "Instagram Post", concept: initialConcept, caption: "Original caption",
    cta: "Visit us", hashtags: ["coffee"], format: "1:1", origin: "mara", originLabel: "MARA",
    status: cancelled ? "rejected" : approved ? "approved" : "draft",
    internalState: cancelled ? "draft" : approved ? "approved" : "draft",
    internalStateLabel: cancelled ? "Draft" : approved ? "Approved" : "Draft",
    scheduledAt: approved ? "2035-06-10T06:00:00.000Z" : null,
    visual: null, visualReady: false, mediaBrief: "Warm latte art on oak table",
  };
  return `
    window.__post = ${JSON.stringify(post)};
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
      window.__fetchLog.push({ method, path: url.pathname + url.search });
      if (url.pathname === "/api/integrations/instagram/status") return new Response(JSON.stringify({ connected: false }), { headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/posts/p-mobile" && method === "GET") return new Response(JSON.stringify({ post: window.__post }), { headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/posts/p-mobile/versions" && method === "GET") return new Response(JSON.stringify({ versions: [] }), { headers: { "Content-Type": "application/json" } });
      if (url.pathname === "/api/posts/p-mobile" && method === "PATCH") {
        const body = JSON.parse(init.body || "{}");
        window.__post = { ...window.__post, ...body, contentVersion: window.__post.contentVersion + 1 };
        return new Response(JSON.stringify({ post: window.__post, message: "Fixture saved." }), { headers: { "Content-Type": "application/json" } });
      }
      window.__blockedRequests.push(method + " " + url.pathname + url.search);
      throw new Error("Unmocked local fetch: " + method + " " + url.pathname + url.search);
    };
    window.__sleep = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
    window.__waitFor = async (fn, ms = 5000, message = "timed out") => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const value = fn();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(message);
    };
    window.__setInput = (element, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    };
  `;
}

function scenario({ name, width, height, state, longTitle = false, screenshot }) {
  return {
    name,
    html: null,
    width,
    height,
    mobile: true,
    deviceScaleFactor: 3,
    onDocumentStart: postFixture(state),
    ...(screenshot ? { screenshot: `artifacts/phase4c-${capture}/${screenshot}` } : {}),
    evaluate: `(async () => {
      document.getElementById("open-btn").click();
      const initialTitle = ${JSON.stringify(state === "long-draft" ? "A considered summer menu for our neighbourhood cafe" : "Morning espresso")};
      await __waitFor(() => {
        const editor = document.querySelector('[role="dialog"]');
        return editor && [...editor.querySelectorAll("input")].some((input) => input.value === initialTitle);
      }, 6000, "editor never opened");
      const dialog = document.querySelector('[role="dialog"]');
      const shell = dialog.querySelector(".voom-dialog-shell");
      if (${JSON.stringify(longTitle)}) {
        const concept = [...dialog.querySelectorAll("input")].find((input) => input.value === "A considered summer menu for our neighbourhood cafe");
        __setInput(concept, "A thoughtfully curated seasonal menu and community brunch experience for the independent neighbourhood cafe, opening this summer across Dubai");
        await __waitFor(() => dialog.innerText.includes("Unsaved changes"), 1500, "long-title edit did not become dirty");
      }
      await __sleep(120);
      const head = dialog.querySelector("div.sticky.top-0");
      const foot = dialog.querySelector("div.sticky.bottom-0");
      const body = dialog.querySelector("div.min-w-0.px-4.py-4") || dialog.querySelector("[data-editor-body]");
      const headRect = head.getBoundingClientRect();
      const footRect = foot.getBoundingClientRect();
      const shellRect = shell.getBoundingClientRect();
      const save = [...foot.querySelectorAll("button")].find((button) => ["Save Draft", "Save changes"].includes(button.textContent.trim()));
      const approve = [...foot.querySelectorAll("button")].find((button) => /^(Approve|Save and approve)$/.test(button.textContent.trim()));
      const primaryRects = [save, approve].filter(Boolean).map((button) => button.getBoundingClientRect());
      const visibleText = dialog.innerText;
      let menuBehavior = null;
      if (window.innerWidth === 430 && window.__post.status === "approved") {
        const more = dialog.querySelector('[data-secondary-actions-trigger]');
        more.focus();
        more.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        await __waitFor(() => document.querySelector('[role="menu"]') && document.activeElement?.getAttribute("role") === "menuitem", 1500, "secondary menu did not take keyboard focus");
        const firstMenuItem = document.activeElement.textContent.trim();
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
        const secondMenuItem = document.activeElement.textContent.trim();
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await __waitFor(() => !document.querySelector('[role="menu"]') && document.activeElement === more, 1500, "Escape did not close the menu and restore trigger focus");
        const escapeRestoresTrigger = document.activeElement === more;
        more.click();
        await __waitFor(() => document.querySelector('[role="menu"]'), 1500, "secondary menu did not reopen");
        [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.trim() === "Delete post").click();
        const confirmation = await __waitFor(() => dialog.querySelector('[role="alert"][aria-label="Confirm permanent post deletion"]'), 1500, "delete confirmation did not appear");
        const keep = [...dialog.querySelectorAll("button")].find((button) => button.textContent.trim() === "Keep it");
        const confirmationFocused = document.activeElement === keep;
        keep.click();
        await __waitFor(() => !dialog.querySelector('[aria-label="Confirm permanent post deletion"]') && document.activeElement === more, 1500, "canceling deletion did not return focus to More actions");
        menuBehavior = {
          firstMenuItem,
          secondMenuItem,
          escapeRestoresTrigger,
          confirmationText: confirmation.querySelector("p").textContent.trim(),
          confirmationFocused,
          noDeleteRequest: !window.__fetchLog.some((request) => request.method === "DELETE"),
          noWrite: !window.__fetchLog.some((request) => request.method === "PATCH"),
        };
        more.blur();
      }
      const metrics = {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        shellWidth: Math.round(shellRect.width),
        shellHeight: Math.round(shellRect.height),
        headerHeight: Math.round(headRect.height),
        footerHeight: Math.round(footRect.height),
        usableScrollViewportPx: Math.max(0, Math.round(shell.clientHeight - headRect.height - footRect.height)),
        contentScrollHeight: shell.scrollHeight,
        hasHeaderClose: Boolean(dialog.querySelector('[data-modal-close]')),
        headerTags: [...head.querySelectorAll("span.rounded-full")].map((tag) => tag.textContent.trim()),
        visibleHeaderTags: [...head.querySelectorAll("span.rounded-full")]
          .filter((tag) => { const style = getComputedStyle(tag); return style.display !== "none" && style.position !== "absolute" && tag.getBoundingClientRect().width > 2; })
          .map((tag) => tag.textContent.trim()),
        footerCloseButtons: [...foot.querySelectorAll("button")].filter((button) => button.textContent.trim() === "Close").length,
        saveAndApproveShareRow: primaryRects.length === 2
          && Math.max(primaryRects[0].top, primaryRects[1].top) < Math.min(primaryRects[0].bottom, primaryRects[1].bottom)
          && (primaryRects[0].right <= primaryRects[1].left + 2 || primaryRects[1].right <= primaryRects[0].left + 2),
        primaryButtonHeights: primaryRects.map((rect) => Math.round(rect.height)),
        primaryButtonWidths: primaryRects.map((rect) => Math.round(rect.width)),
        moreActionTarget: (() => { const button = dialog.querySelector('[data-secondary-actions-trigger]'); const rect = button.getBoundingClientRect(); return { width: Math.round(rect.width), height: Math.round(rect.height) }; })(),
        directDeleteButtonVisible: [...foot.querySelectorAll("button")].some((button) => button.textContent.trim() === "Delete post" && button.getClientRects().length > 0),
        menuBehavior,
        stateText: ["Draft", "Approved", "Approval cancelled", "Unsaved changes"].filter((label) => visibleText.includes(label)),
        consentDisclosurePresent: visibleText.includes("Approving never publishes immediately") && visibleText.includes("only after you approve"),
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1 || shell.scrollWidth > shell.clientWidth + 1,
        dialogTextLength: visibleText.length,
        hasSecondaryActions: Boolean([...foot.querySelectorAll("button")].find((button) => button.getAttribute("aria-label") === "More actions")),
      };
      window.__mobileEditorMetrics = metrics;
      return metrics;
    })()`,
  };
}

test("Phase 4C mobile editor compactness — before/after viewport record", async (t) => {
  if (!hasBrowser()) {
    t.skip("no Chromium available for rendered mobile editor checks");
    return;
  }
  let results;
  try {
    const page = await mountPage();
    const scenarios = [
      scenario({ name: "320px-long-draft", width: 320, height: 812, state: "long-draft", longTitle: true, screenshot: "editor-320-long-draft.png" }),
      scenario({ name: "390px-draft", width: 390, height: 844, state: "draft", screenshot: "editor-390-draft.png" }),
      scenario({ name: "430px-approved", width: 430, height: 932, state: "approved", screenshot: "editor-430-approved.png" }),
      scenario({ name: "430px-draft-actions", width: 430, height: 932, state: "draft" }),
      scenario({ name: "390px-cancelled", width: 390, height: 844, state: "cancelled", screenshot: "editor-390-cancelled.png" }),
    ].map((item) => ({ ...item, html: page }));
    results = await measureRenderedPages(scenarios);
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      t.skip("no Chromium available for rendered mobile editor checks");
      return;
    }
    throw error;
  }

  const summary = results.map(({ name, evaluate, evaluateError }) => ({ name, evaluate, evaluateError }));
  console.log(`PHASE4C_MOBILE_EDITOR_${capture.toUpperCase()}=${JSON.stringify(summary)}`);
  for (const result of results) {
    assert.equal(result.evaluateError, null, `${result.name}: ${result.evaluateError}`);
    assert.deepEqual(result.consoleMessages.filter((message) => message.level === "exception" || message.level === "error"), [], `${result.name}: console errors`);
    assert.equal(result.evaluate.horizontalOverflow, false, `${result.name}: horizontal overflow`);
  }

  if (capture === "after") {
    const [longDraft, draft, approved, draft430, cancelled] = results.map((result) => result.evaluate);
    for (const measurement of [longDraft, draft, approved, draft430, cancelled]) {
      assert.equal(measurement.hasHeaderClose, true, "header retains the safe close action");
      assert.equal(measurement.footerCloseButtons, 0, "the duplicate footer Close action is removed");
      assert.equal(measurement.hasSecondaryActions, true, "mobile secondary actions stay available");
      assert.equal(measurement.directDeleteButtonVisible, false, "Delete is not left as a direct mobile footer action");
      assert.ok(measurement.headerTags.includes("MARA"), "origin status remains in the accessible heading");
      assert.equal(measurement.visibleHeaderTags.includes("MARA"), false, "redundant origin chip is visually compact on mobile");
      assert.equal(measurement.visibleHeaderTags.includes("Saved"), false, "the redundant Saved chip is visually compact on mobile");
      assert.deepEqual(measurement.moreActionTarget, { width: 44, height: 44 }, "More actions keeps a 44px touch target");
      assert.equal(measurement.consentDisclosurePresent, true, "approval consent wording remains present");
    }
    assert.equal(longDraft.saveAndApproveShareRow, true, "320px dirty draft keeps Save Draft and Save and approve side-by-side");
    assert.equal(draft.saveAndApproveShareRow, true, "390px draft keeps Save Draft and Approve side-by-side");
    assert.equal(draft430.saveAndApproveShareRow, true, "430px draft keeps Save Draft and Approve side-by-side");
    assert.ok(longDraft.usableScrollViewportPx > 450 && draft.usableScrollViewportPx > 600 && approved.usableScrollViewportPx > 700 && draft430.usableScrollViewportPx > 700);
    assert.ok(longDraft.primaryButtonHeights.every((height) => height >= 44), "mobile primary actions retain 44px touch targets");
    assert.ok(draft.primaryButtonHeights.every((height) => height >= 44), "mobile primary actions retain 44px touch targets");
    assert.ok(draft430.primaryButtonHeights.every((height) => height >= 44), "430px primary actions retain 44px touch targets");
    assert.ok(longDraft.visibleHeaderTags.includes("Unsaved changes"), "unsaved status remains visible when changes need attention");
    assert.ok(draft.visibleHeaderTags.includes("Draft"), "draft status remains visible in the header");
    assert.ok(approved.visibleHeaderTags.includes("Approved"), "approved status remains visible in the header");
    assert.ok(cancelled.visibleHeaderTags.includes("Approval cancelled"), "cancelled-approval status remains visible in the header");
    assert.deepEqual(approved.menuBehavior, {
      firstMenuItem: "Cancel approval",
      secondMenuItem: "Delete post",
      escapeRestoresTrigger: true,
      confirmationText: "Delete this post for good? Its caption, schedule and stored visual are removed. This cannot be undone.",
      confirmationFocused: true,
      noDeleteRequest: true,
      noWrite: true,
    }, "secondary actions preserve keyboard navigation and the explicit delete confirmation");
  }
});
