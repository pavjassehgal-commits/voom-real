import assert from "node:assert/strict";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const { acquirePageScrollLock } = await importApp("lib/voom/scroll-lock.ts");

test("global modal scroll locks nest and restore the page's exact overflow styles", () => {
  const document = {
    documentElement: { style: { overflow: "clip", overscrollBehavior: "contain" } },
    body: { style: { overflow: "auto", overscrollBehavior: "auto" } },
  };
  const outer = acquirePageScrollLock(document);
  assert.equal(document.documentElement.style.overflow, "hidden");
  assert.equal(document.body.style.overflow, "hidden");
  assert.equal(document.documentElement.style.overscrollBehavior, "none");
  assert.equal(document.body.style.overscrollBehavior, "none");

  const inner = acquirePageScrollLock(document);
  inner();
  assert.equal(document.documentElement.style.overflow, "hidden", "closing a nested editor does not unlock its parent");
  assert.equal(document.body.style.overflow, "hidden");

  outer();
  assert.equal(document.documentElement.style.overflow, "clip");
  assert.equal(document.body.style.overflow, "auto");
  assert.equal(document.documentElement.style.overscrollBehavior, "contain");
  assert.equal(document.body.style.overscrollBehavior, "auto");

  outer();
  assert.equal(document.body.style.overflow, "auto", "release is idempotent");
});
