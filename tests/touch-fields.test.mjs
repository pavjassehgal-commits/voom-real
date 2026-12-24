import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("text fields on touch screens are 16px, so an iPhone doesn't zoom the page when one is tapped", () => {
  const rule = css.match(/@media \(pointer: coarse\) \{\s*:is\(input:not\(([^)]*)\), textarea, select\) \{ font-size: 16px; \}\s*\}/);
  assert.ok(rule, "the rule covers inputs, text areas and menus, and stays off desktop");
  for (const type of ["checkbox", "radio", "range"]) assert.ok(rule[1].includes(`[type="${type}"]`));
  // Tailwind's own sizes live in a layer; a rule outside every layer always wins over them.
  const before = css.slice(0, rule.index).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.equal(before.split("{").length, before.split("}").length, "the rule isn't nested in a layer");
});

test("zooming in by hand is never blocked", () => {
  const layout = readFileSync(new URL("../app/layout.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(layout, /maximumScale|userScalable|maximum-scale|user-scalable/);
});
