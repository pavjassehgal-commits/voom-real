/** The date doubt on the real Plan page: seen beside the words, on phone and desktop, and it blocks nothing. */
import assert from "node:assert/strict";
import test from "node:test";
import { measureRenderedPages, RenderedSurfaceUnavailable } from "./helpers/rendered-surface.mjs";
import { planMobileDocument, planMobileStart } from "./helpers/plan-mobile-fixture.mjs";

test("a moved post shows what no longer fits, and an ordinary one shows nothing", async (t) => {
  const html = await planMobileDocument(), shots = process.env.PLAN_SHOTS, notes = { timingNotes: ["Boxing Day is over by 2035-03-15."] };
  const start = planMobileStart({ patch: { "p-idea": notes, "p-reel": notes } });
  const look = (title) => `(async () => { const box = await __openPost(${JSON.stringify(title)}); await new Promise((done) => setTimeout(done, 400)); const note = box.querySelector("[data-timing-note]"), b = note?.getBoundingClientRect();
    return { text: note?.innerText ?? null, fits: b ? b.left >= 0 && b.right <= innerWidth : null, enabled: [...box.querySelectorAll("button")].filter((x) => !x.disabled).length, writes: window.__calls.filter((c) => c.method !== "GET").length }; })()`;
  let results;
  try {
    results = await measureRenderedPages([
      { name: "phone", title: "weekend playlist", ...(shots ? { screenshot: `${shots}/timing-phone.png` } : {}) }, { name: "desktop", title: "weekend playlist", width: 1280, height: 900, mobile: false }, { name: "scheduled", title: "slow Saturday" }, { name: "ordinary", title: "Cardamom buns" },
    ].map(({ title, ...scenario }) => ({ html, width: 390, height: 844, mobile: true, onDocumentStart: start, evaluate: look(title), ...scenario })));
  } catch (error) { if (error instanceof RenderedSurfaceUnavailable) return t.skip(error.message); throw error; }
  for (const { name, evaluateError, evaluate, documentScrollWidth, innerWidth } of results) {
    assert.equal(evaluateError, null, `${name}: ${evaluateError}`); assert.ok(documentScrollWidth <= innerWidth, name); assert.equal(evaluate.writes, 0);
    if (name === "ordinary") assert.equal(evaluate.text, null); else { assert.match(evaluate.text, /Check the words against the date[\s\S]*Boxing Day is over/, name); assert.equal(evaluate.fits, true, name); assert.ok(evaluate.enabled > 1, name); }
  }
});
