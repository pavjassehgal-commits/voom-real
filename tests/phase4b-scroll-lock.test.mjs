import assert from "node:assert/strict";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const { acquirePageScrollLock } = await importApp("lib/voom/scroll-lock.ts");

test("global modal scroll locks nest, block background touch moves, and restore exact styles and scroll", () => {
  const listeners = new Map();
  let addCount = 0;
  let removeCount = 0;
  let restoredScroll = null;
  const view = {
    innerWidth: 400,
    scrollX: 12,
    scrollY: 240,
    getComputedStyle: () => ({ paddingRight: "10px" }),
    scrollTo: (x, y) => { restoredScroll = [x, y]; },
  };
  const body = { style: {
    overflow: "auto", overscrollBehavior: "auto", position: "relative", top: "2px",
    left: "3px", right: "4px", width: "88%", paddingRight: "6px",
  } };
  const document = {
    documentElement: { clientWidth: 380, style: { overflow: "clip", overscrollBehavior: "contain" } },
    body,
    defaultView: view,
    addEventListener: (type, listener, options) => { addCount++; listeners.set(type, { listener, options }); },
    removeEventListener: (type, listener, options) => {
      removeCount++;
      const registered = listeners.get(type);
      assert.equal(registered.listener, listener);
      assert.equal(options, true, "capture handler is removed with the same capture setting");
      listeners.delete(type);
    },
  };

  const outer = acquirePageScrollLock(document);
  assert.equal(document.documentElement.style.overflow, "hidden");
  assert.equal(body.style.overflow, "hidden");
  assert.equal(document.documentElement.style.overscrollBehavior, "none");
  assert.equal(body.style.overscrollBehavior, "none");
  assert.equal(body.style.position, "fixed", "fixed body prevents iOS-style viewport scrolling");
  assert.equal(body.style.top, "-240px", "fixed body preserves the current vertical position");
  assert.equal(body.style.left, "0");
  assert.equal(body.style.right, "0");
  assert.equal(body.style.width, "100%");
  assert.equal(body.style.paddingRight, "30px", "desktop scrollbar removal does not collapse the page width");

  const touchMove = listeners.get("touchmove");
  assert.ok(touchMove);
  assert.equal(touchMove.options.passive, false, "touchmove listener must be able to prevent scrolling");
  assert.equal(touchMove.options.capture, true);
  const dispatchTouchMove = (insideModal) => {
    const event = {
      target: { closest: (selector) => selector === "[data-page-scroll-lock-scrollable]" && insideModal ? {} : null },
      cancelable: true,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    touchMove.listener(event);
    return event.defaultPrevented;
  };
  assert.equal(dispatchTouchMove(false), true, "touch gestures on the backdrop cannot scroll the page");
  assert.equal(dispatchTouchMove(true), false, "the marked modal scroll area remains touch-scrollable");

  const inner = acquirePageScrollLock(document);
  assert.equal(addCount, 1, "nested modal shares one touch guard");
  inner();
  assert.equal(document.documentElement.style.overflow, "hidden", "closing a nested editor does not unlock its parent");
  assert.equal(body.style.position, "fixed");

  outer();
  assert.equal(document.documentElement.style.overflow, "clip");
  assert.equal(body.style.overflow, "auto");
  assert.equal(document.documentElement.style.overscrollBehavior, "contain");
  assert.equal(body.style.overscrollBehavior, "auto");
  assert.equal(body.style.position, "relative");
  assert.equal(body.style.top, "2px");
  assert.equal(body.style.left, "3px");
  assert.equal(body.style.right, "4px");
  assert.equal(body.style.width, "88%");
  assert.equal(body.style.paddingRight, "6px");
  assert.deepEqual(restoredScroll, [12, 240]);
  assert.equal(removeCount, 1);
  assert.equal(listeners.size, 0);

  outer();
  assert.equal(body.style.overflow, "auto", "release is idempotent");
});
