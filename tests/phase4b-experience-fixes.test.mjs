/**
 * Phase 4B final customer-experience corrections (hosted acceptance, six defects).
 *
 * Source + computed pins, no browser:
 *  1. VOOM Flight renders through a portal to document.body with voom-portal
 *     tokens, owns focus/Escape/Tab, and the panel restores launcher focus;
 *  2. the editor never claims auto-publish for an unconfirmed channel and the
 *     "Ready to publish" chip becomes "Connect to publish" while disconnected;
 *  3. the --create gradient keeps white button text at ≥4.5:1 across the whole
 *     gradient (sampled), and the light editor subtitle uses text-text-2;
 *  4. generation step chips fit their labels on mobile and desktop;
 *  5. onboarding: empty website stays valid, a typed address must be a real
 *     public web address (inline error, never silently accepted);
 *  6. an approved, unchanged post shows neither Save Draft nor Approve.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { importApp } from "./helpers/rendered-surface.mjs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

const globals = read("app/globals.css");
const modal = read("components/voom/ui/Modal.tsx");
const game = read("components/voom/game/VOOMFlight.tsx");
const panel = read("components/voom/modals/GenerationPanel.tsx");
const boundary = read("lib/voom/dialog-boundary.tsx");
const editor = read("components/voom/modals/PostEditorModal.tsx");
const setup = read("lib/voom/setup.ts");
const threeScreen = read("components/voom/onboarding/ThreeScreenOnboarding.tsx");
const setupModule = await importApp("lib/voom/setup.ts");
const { setupBlocker, setupFieldErrors, emptySetupDraft } = setupModule;

// ── Defect 3: purple→pink create gradient, white text ≥4.5:1 everywhere ─────
function parseHex(hex) {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
}
function luminance([r, g, b]) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}
function lerpHex(a, b, t) {
  const A = parseHex(a);
  const B = parseHex(b);
  return [0, 1, 2].map((i) => Math.round(A[i] + (B[i] - A[i]) * t));
}

test("the --create gradient keeps white text at ≥4.5:1 at every sampled point", () => {
  const line = globals.split("\n").find((row) => row.includes("--create:"));
  assert.ok(line, "--create token exists");
  const stops = [...line.matchAll(/#[0-9a-f]{6}/gi)].map((m) => m[0].toLowerCase());
  assert.equal(stops.length, 3, "three gradient stops");
  assert.equal(stops[0], "#8645fa", "the passing purple start keeps its identity");
  // Sample every segment the way CSS interpolates (sRGB) — worst point wins.
  let worst = Infinity;
  let worstAt = "";
  for (let segment = 0; segment < stops.length - 1; segment += 1) {
    for (let i = 0; i <= 100; i += 1) {
      const color = lerpHex(stops[segment], stops[segment + 1], i / 100);
      const ratio = contrast(color, [255, 255, 255]);
      if (ratio < worst) {
        worst = ratio;
        worstAt = color.join(",");
      }
    }
  }
  assert.ok(worst >= 4.5, `worst sampled white contrast ${worst.toFixed(3)} (at rgb(${worstAt})) must be ≥4.5`);
  // The old failing stops are gone from every app surface (decorative copies
  // of the same gradient were updated too, so the family stays one colour).
  for (const file of [
    "app/globals.css",
    "app/app/(shell)/settings/page.tsx",
    "components/voom/onboarding/SetupComplete.tsx",
    "components/voom/onboarding/OnboardingWizard.tsx",
  ]) {
    const src = read(file);
    assert.doesNotMatch(src, /#a944f3|#cc40ea|#b14cf0/, `${file} no longer carries the failing pink stops`);
  }
  // Primary buttons still ride the token (no black fallback anywhere).
  const primitives = read("components/voom/ui/primitives.tsx");
  assert.match(primitives, /voom-create-btn text-white/);
  assert.doesNotMatch(primitives, /primary: "bg-black|primary: "bg-\[#0/);
});

test("the light editor subtitle uses the readable text token", () => {
  const head = modal.slice(modal.indexOf("export function ModalHead"), modal.indexOf("export function ModalBody"));
  assert.match(head, /text-\[13px\] leading-relaxed text-text-2/);
  assert.doesNotMatch(head, /text-text-3/);
});

// ── Defect 2: honest scheduling copy + chip ──────────────────────────────────
test("the editor only claims auto-publish for a confirmed channel and renames the chip while disconnected", () => {
  // The next-step model is pinned in phase4b-editor-experience; here: wiring.
  assert.match(editor, /channelConnected: igConnected/);
  assert.match(editor, /useIgConnectedOptional\(\)/);
  assert.match(editor, /"Connect to publish"/);
  assert.match(editor, /post\.internalState === "scheduled_internal" \|\| post\.internalState === "ready_to_publish"/);
  // The disconnected chip wears amber (action needed), never the green
  // "all good" tone the scheduled states otherwise carry.
  assert.match(editor, /stateChipNeedsConnect \? "t-amber"/);
  assert.match(editor, /Boolean\(\s*post && !approvalCancelled && !igConnected/);
  // Outside the confirmed-connected branch the auto-publish words are unreachable.
  const stateView = read("lib/voom/editor/state-view.ts");
  assert.match(stateView, /input\.channelConnected === true/);
  assert.match(stateView, /Connect Instagram in Settings → Channels/);
});

// ── Defect 6: one meaningful primary per editor state ────────────────────────
test("Save Draft and Approve disappear for an approved, unchanged post only", () => {
  assert.match(editor, /post\.status !== "approved" \|\| isDirty/, "both action buttons share the state gate");
  // The gate wraps the Save Draft and the primary approve button together.
  const gateIndex = editor.indexOf('post.status !== "approved" || isDirty');
  const saveIndex = editor.indexOf("onClick={submitSave}", gateIndex);
  const approveIndex = editor.indexOf("approveReviewedPost()", gateIndex);
  assert.ok(gateIndex > 0 && saveIndex > gateIndex && approveIndex > gateIndex && approveIndex > saveIndex,
    "the gate sits above both buttons in the footer");
  // Approval safety is untouched: reviewed-version checks and cancel stay.
  assert.match(editor, /contentVersion/);
  assert.match(editor, /Cancel approval/);
  assert.match(editor, /action: "cancel"/);
});

// ── Defect 1: flight portal, tokens, focus and keyboard boundary ─────────────
test("VOOM Flight portals to document.body with voom-portal tokens and owns Escape/Tab/focus", () => {
  assert.match(game, /import \{ createPortal \} from "react-dom"/);
  assert.match(game, /createPortal\(/);
  assert.match(game, /document\.body/);
  assert.match(game, /voom-portal fixed inset-0 z-\[120\]/);
  assert.match(game, /aria-modal="true"/);
  // Flight joins the shared dialog boundary as the topmost surface, which
  // focuses the play area on open, traps Tab and turns Escape into Minimize.
  assert.match(game, /import \{ isDialogBoundaryTopmost, useDialogBoundary \} from "@\/lib\/voom\/dialog-boundary"/);
  assert.match(game, /useDialogBoundary\(rootRef, \{\s*active: true,\s*onRequestClose: onMinimize,\s*initialFocus: \(\) => wrapRef\.current,\s*\}\)/);
  assert.match(game, /tabIndex=\{0\}/);
  // None of the boundary safety defaults may be switched off for Flight.
  assert.doesNotMatch(game, /trapFocus:\s*false|escapeToClose:\s*false|lockScroll:\s*false|restoreFocus:\s*false/);
  // Steering keys yield the moment another dialog is layered above Flight.
  assert.match(game, /if \(!isDialogBoundaryTopmost\(rootRef\.current\)\) return;/);
  // The boundary itself: only the topmost surface handles keys, so Escape
  // minimizes Flight and never reaches the editor beneath; Tab stays inside.
  assert.match(boundary, /if \(topBoundary\(doc\) !== record\) return;/);
  assert.match(boundary, /event\.key === "Tab" && trapFocus/);
  assert.match(boundary, /config\.onRequestClose\?\.\(\)/);
  assert.match(boundary, /focusInside\(record\.lastFocused\)/);
  // The panel restores focus to the launcher when the flight closes.
  assert.match(panel, /launcherRef/);
  assert.match(panel, /flightWasOpen/);
  assert.match(panel, /launcherRef\.current\?\.focus/);
  // Generation independence and auto-close pins stay exactly as before.
  assert.match(panel, /onMinimize=\{\(\) => setFlightOpen\(false\)\}/);
  assert.match(panel, /if \(!jobInFlight\) setFlightOpen\(false\)/);
});

// ── Defect 4: generation step chips never clip or split their labels ─────────
test("generation step chips fit every phase word at mobile and desktop widths", () => {
  // Layout follows the PANEL's container width (the editor's media column can
  // be ~266px even on a wide viewport), not the browser viewport.
  assert.match(panel, /@container/, "the panel establishes its own container");
  assert.match(panel, /grid grid-cols-2 gap-1\.5 @md:grid-cols-4/,
    "two columns by default; four only when the container itself is wide");
  const chipLine = panel.split("\n").find((row) => row.includes("rounded-lg border px-1.5 py-1.5 text-center"));
  assert.ok(chipLine, "chip sizing class exists");
  assert.match(chipLine, /text-\[10px\]/);
  assert.match(chipLine, /tracking-tight/);
  // A phase word stays whole on one line — never "GENERATIN" + "G".
  assert.match(chipLine, /whitespace-nowrap/, "phase words never wrap");
  assert.doesNotMatch(chipLine, /break-words/, "no mid-word breaking");
  assert.match(chipLine, /sm:text-\[10\.5px\]/);
  assert.match(chipLine, /uppercase/, "the four-step uppercase style is preserved");
});

// ── Defect 5: onboarding website validation ──────────────────────────────────
test("setup validation: empty optional website is valid, a typed address must be public and complete", () => {
  // Wiring on the live onboarding screen (ThreeScreenOnboarding — the route
  // app/app/onboarding/page.tsx renders; OnboardingWizard is not the live one).
  assert.match(threeScreen, /aria-invalid=\{invalid\('site'\)\}/);
  assert.match(threeScreen, /\{inlineError\('site'\)\}/);
  assert.match(setup, /checkWebsiteUrl/);
  // Behaviour: empty stays valid…
  const empty = emptySetupDraft("Ada");
  assert.equal(setupBlocker({ ...empty, description: "We are a small coffee shop in Dubai serving pastries." }, 0), null);
  assert.deepEqual(setupFieldErrors({ ...empty, description: "We are a small coffee shop in Dubai serving pastries." }, 0), {});
  // …a description present never excuses an invalid typed address…
  const invalid = { ...empty, site: "http://localhost:3000", description: "We are a small coffee shop in Dubai serving pastries." };
  const blocker = setupBlocker(invalid, 0);
  assert.ok(blocker && /website address/i.test(blocker), `inline message expected, got ${JSON.stringify(blocker)}`);
  assert.equal(setupFieldErrors(invalid, 0).site, blocker, "blocker and inline error share the wording");
  // …a real public address passes…
  const valid = { ...empty, site: "https://example.com", description: "" };
  assert.equal(setupBlocker(valid, 0), null);
  assert.equal(setupFieldErrors(valid, 0).site, undefined);
  // …and with neither, the original guidance still applies.
  const nothing = setupBlocker(empty, 0);
  assert.ok(nothing && /Add a website or describe/.test(nothing));
});
