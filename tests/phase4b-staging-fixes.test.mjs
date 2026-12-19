import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const globals = read("app/globals.css");
const modal = read("components/voom/ui/Modal.tsx");
const library = read("components/voom/content/ContentLibrary.tsx");

const slice = (src, start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start) + start.length));

// ── Defect 1: shared design-token inheritance for portals ────────────────────
test("the shared token block serves portals, not only the shell", () => {
  const block = slice(globals, ".voom-shell,\n.voom-public,", ":root[data-theme=\"dark\"] .voom-shell,");
  assert.ok(block.length > 500, "token block located");
  // The portal scope is part of the SAME declaration list, so every token
  // (--create, --surface*, --brand*, --line, --text…) resolves identically.
  assert.match(block, /\.voom-portal \{/);
  assert.match(block, /--create: linear-gradient/);
  assert.match(block, /--surface-solid: #fdfcfd;/);
  assert.match(block, /--surface-2-solid: #f7f7fa;/);
  // Opaque siblings only — sticky chrome must never be translucent.
  assert.doesNotMatch(block.slice(block.indexOf("--surface-solid")), /--surface-solid: rgba/);
});

test("dark mode reaches portals through the same shared override", () => {
  assert.match(globals, /:root\[data-theme="dark"\] \.voom-shell,\n:root\[data-theme="dark"\] \.voom-portal \{/);
  const dark = slice(globals, ':root[data-theme="dark"] .voom-shell,', "/* The redesign workspace");
  assert.match(dark, /--surface-solid: #15161f;/);
  assert.match(dark, /--surface-2-solid: #1b1c27;/);
});

test("legacy root tokens carry opaque siblings for any non-shell context", () => {
  const legacy = slice(globals, ":root {\n  --bg: #f7f8fb;", "\n  --line:");
  assert.match(legacy, /--surface-solid: #ffffff;/);
  assert.match(legacy, /--surface-2-solid: #f7f8fc;/);
  const legacyDark = slice(globals, ':root[data-theme="dark"] {\n  --bg: #070912;', "\n  --line:");
  assert.match(legacyDark, /--surface-solid: #121624;/);
});

test("component rules that consume the tokens adopt the portal scope too", () => {
  // cards, tiles, press and hover treatments all referenced shell-only before.
  assert.match(globals, /\.voom-shell \.voom-card,\n\.voom-public \.voom-card,\n\.voom-portal \.voom-card \{/);
  assert.match(globals, /\.voom-shell \.voom-tile,\n\.voom-public \.voom-tile,\n\.voom-portal \.voom-tile \{/);
  assert.match(globals, /:is\(\.voom-shell, \.voom-public, \.voom-motion, \.voom-portal\) :is\(button/);
  assert.match(globals, /:is\(\.voom-shell, \.voom-public, \.voom-portal\) :is\(a, button\)\.voom-create-btn/);
});

test("every out-of-shell surface in the UI adopts the portal scope", () => {
  // ModalHost renders as a sibling of .voom-shell (inside Providers).
  assert.match(modal, /className="voom-portal voom-m-backdrop/);
  // The content-library dropdown is a true body-level portal.
  assert.match(library, /className="voom-portal z-\[55\]/);
});

// ── Defect 2: opaque, theme-aware sticky modal chrome ───────────────────────
test("the modal sticky head and foot use opaque theme-aware tokens", () => {
  const head = slice(modal, "export function ModalHead", "export function ModalBody");
  const foot = slice(modal, "export function ModalFoot", "\nasync function checkStoryFile");
  // No hardcoded light surfaces remain.
  assert.doesNotMatch(head, /bg-white|bg-\[#/);
  assert.doesNotMatch(foot, /bg-white|bg-\[#/);
  assert.match(head, /bg-\[var\(--surface-solid\)\]/);
  assert.match(foot, /bg-\[var\(--surface-2-solid\)\]/);
  // Sticky positioning and stacking are preserved.
  assert.match(head, /sticky top-0 z-10/);
  assert.match(foot, /sticky bottom-0 z-10/);
  // Borders, close control and text tokens are shared-scope (visible in both themes).
  assert.match(head, /border-line/);
  // The subtitle is small body copy: text-text-2 keeps ≥4.5:1 on the light
  // shell (text-text-3 measured 3.12:1 — Phase 4B acceptance, defect 3).
  assert.match(head, /text-text-2/);
  assert.doesNotMatch(head, /text-text-3/);
  assert.match(modal, /shadow-\[0_-8px_20px_-18px_rgba\(32,42,68,0\.45\)\]/, "foot keeps its separation shadow");
});

test("the audit found no other hardcoded light overlay surfaces", () => {
  // Remaining matches are intentional: the email preview canvas (white by
  // design) and the YouTube brand chip (provider red).
  const hits = [];
  for (const file of ["components/voom/ui/Modal.tsx", "components/voom/modals/EmailPreview.tsx", "components/voom/modals/YouTubeConnectModal.tsx"]) {
    const src = read(file);
    for (const line of src.split("\n")) {
      if (/bg-white|bg-\[#f[0-9a-f]{5}\]/i.test(line)) hits.push(`${file}: ${line.trim().slice(0, 90)}`);
    }
  }
  assert.deepEqual(hits, [
    "components/voom/modals/EmailPreview.tsx: className={`h-[400px] ${deviceClass} rounded-lg border border-line bg-white`}",
    "components/voom/modals/YouTubeConnectModal.tsx: <div className=\"grid h-9 w-9 place-items-center rounded-[11px] bg-[#ff0000] text-white\">",
  ], "only the email canvas and the YouTube brand chip keep literal colors — both intentional");
});
