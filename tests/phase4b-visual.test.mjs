/**
 * B5 — Complete VOOM visual consistency.
 *
 * One primary action colour (the VOOM purple create gradient) across both
 * button systems, one pill geometry for actions and status chips, one brand
 * focus-ring token on every interactive primitive, and white inputs with the
 * brand focus border. Black/graphite CTAs are gone from the variant system;
 * neutral secondaries and the red danger variant keep the hierarchy.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");

/** Source of one exported function, from its declaration to the next export. */
function fnBody(src, name) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = src.indexOf("\nexport ", start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

const PRIMITIVES = "components/voom/ui/primitives.tsx";
const REDESIGN = "components/voom/redesign/ui.tsx";

test("B5: both button systems share the VOOM purple primary — no black/graphite CTA", () => {
  const primitives = read(PRIMITIVES);
  const variantBlock = primitives.match(/const VARIANT_CLASSES[\s\S]*?\n\};/)?.[0] ?? "";
  assert.ok(variantBlock, "variant table exists");
  assert.doesNotMatch(variantBlock, /bg-text/, "no graphite fill in any Btn variant");
  assert.match(variantBlock, /primary: "voom-create-btn/, "Btn.primary is the create gradient");
  assert.match(variantBlock, /dark: "voom-create-btn/, "the legacy dark variant aliases primary");

  const redesign = read(REDESIGN);
  const btnBlock = redesign.match(/export const BTN = \{[\s\S]*?\n\} as const;/)?.[0] ?? "";
  assert.ok(btnBlock, "BTN table exists");
  assert.match(btnBlock, /primary: "[^"]*voom-create-btn/, "BTN.primary is the create gradient");
  assert.doesNotMatch(btnBlock, /bg-text/, "no graphite fill in BTN either");

  // Hierarchy stays: neutral secondaries, red danger, purple primary.
  assert.match(variantBlock, /outline: "border border-line-2 bg-surface text-text/);
  assert.match(variantBlock, /ghost: "bg-surface-2 text-text border border-line/);
  assert.match(variantBlock, /danger: "bg-\[var\(--red-soft\)\] text-red/);
});

test("B5: one pill geometry for actions and status chips", () => {
  const primitives = read(PRIMITIVES);
  const sizes = primitives.match(/const SIZE_CLASSES[\s\S]*?\n\};/)?.[0] ?? "";
  assert.ok(sizes, "size table exists");
  assert.match(sizes, /sm: "[^"]*rounded-full/);
  assert.match(sizes, /md: "[^"]*rounded-full/);
  assert.match(sizes, /lg: "[^"]*rounded-full/);
  assert.doesNotMatch(sizes, /rounded-\[10px\]|rounded-\[11px\]|rounded-\[12px\]/, "old squircle radii gone");

  // Status Tag follows the StatusChip pill language.
  const tag = fnBody(primitives, "Tag");
  assert.match(tag, /rounded-full/, "Tag is a pill like StatusChip");
  assert.doesNotMatch(tag, /rounded-\[8px\]/);
});

test("B5: one brand focus-ring token on every interactive primitive", () => {
  const primitives = read(PRIMITIVES);
  const ring = "focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-bg";
  for (const name of ["Btn", "IconBtn", "Chip"]) {
    const body = fnBody(primitives, name);
    assert.ok(body.includes(ring), `${name} carries the brand ring token`);
  }
  assert.doesNotMatch(primitives, /focus-visible:ring-text/, "no stray graphite ring");

  const redesign = read(REDESIGN);
  const btnBlock = redesign.match(/export const BTN = \{[\s\S]*?\n\} as const;/)?.[0] ?? "";
  const rings = btnBlock.match(/focus-visible:ring-brand/g) ?? [];
  assert.equal(rings.length, 3, "BTN.primary/outline/quiet all carry the brand ring");
});

test("B5: inputs share the white-field + brand-focus language", () => {
  const primitives = read(PRIMITIVES);
  for (const name of ["Input", "Textarea"]) {
    const body = fnBody(primitives, name);
    assert.match(body, /focus:border-\[var\(--brand-line\)\]/, `${name} focuses to the brand border`);
    assert.match(body, /focus:shadow-\[0_0_0_4px_var\(--brand-soft\)\]/, `${name} keeps the soft purple ring`);
    assert.doesNotMatch(body, /focus:border-text/, `${name} no longer focuses to black`);
    assert.match(body, /bg-surface\b/, `${name} uses the white field surface`);
  }
});

test("B5: the purple primary is defined for light and dark (theme-independent gradient)", () => {
  const css = read("app/globals.css");
  assert.match(css, /--create: linear-gradient\(95deg, #8645fa/, "create gradient token exists at :root");
  const darkBlocks = css.match(/:root\[data-theme="dark"\] \{[\s\S]*?\n\}/g) ?? [];
  assert.ok(darkBlocks.length >= 1, "dark theme block exists");
  for (const block of darkBlocks) {
    assert.doesNotMatch(block, /--create:/, "dark theme inherits the same purple gradient");
  }
  // The class both systems use resolves to that token.
  assert.match(css, /\.voom-create-btn \{ background: var\(--create\); \}/);
});
