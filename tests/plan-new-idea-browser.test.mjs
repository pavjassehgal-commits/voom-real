/** "New idea from MARA" on the real Plan page: one hold, one request, the same slot, and the truth when an answer is lost. */
import assert from "node:assert/strict";
import test from "node:test";
import { measureRenderedPages, RenderedSurfaceUnavailable } from "./helpers/rendered-surface.mjs";
import { planMobileDocument, planMobileStart } from "./helpers/plan-mobile-fixture.mjs";
import { HOLD_JS } from "./helpers/hold.mjs";

const html = await planMobileDocument(), shots = process.env.PLAN_SHOTS;
/** What the server does with the request: "ok" saves and answers, "lost" saves but the answer never arrives, "fail" saves nothing. */
const start = (outcome = "ok") => `${planMobileStart({ patch: { "p-idea": { script: ["Old first scene"] } } })}${HOLD_JS}
  { const next = window.fetch; window.fetch = async (input, init = {}) => {
    if (!String(input).endsWith("/new-idea")) return next(input, init);
    window.__calls.push({ method: "POST", path: String(input), body: JSON.parse(init.body), owner: init.headers["X-VOOM-Owner"] });
    await new Promise((done) => setTimeout(done, 150));
    if (${JSON.stringify(outcome)} === "fail") return new Response(JSON.stringify({ error: "MARA is busy right now. Your post has not changed. Try again in a few minutes." }), { status: 429 });
    window.__snapshot = { ...window.__snapshot, items: window.__snapshot.items.map((item) => item.draftId === "p-idea" ? { ...item, contentVersion: item.contentVersion + 1, concept: "Nine cats, one sofa", caption: "Our cats have opinions.", script: ["A sofa, empty"], wordsFingerprint: "b".repeat(64) } : item) };
    if (${JSON.stringify(outcome)} === "lost") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({ ownerId: "owner-a", version: 3, message: "Here is MARA's new idea. The earlier one is in your Library. Nothing is approved or published." }), { status: 200 });
  }; }`;
const open = `const box = await __openPost("weekend playlist"); const section = await __wait(() => box.querySelector("[data-plan-new-idea]"), "no new idea section"); const button = section.querySelector("button"); await __wait(() => !button.disabled, "stayed disabled");`;
const facts = `({ writes: window.__calls.filter((call) => call.method !== "GET").map((call) => [call.path, call.body, call.owner]), blocked: window.__blocked, text: __dialog().innerText, title: __dialog().querySelector("input").value, caption: __dialog().querySelector("textarea").value,
  box: (() => { const b = __dialog().querySelector("[data-plan-new-idea] button").getBoundingClientRect(); return { height: b.height, inside: b.left >= 0 && b.right <= innerWidth }; })(), alerts: [...__dialog().querySelectorAll("[role=alert]")].map((x) => x.innerText).join(" ") })`;
const press = (settled) => `(async () => { ${open} button.scrollIntoView({ block: "center" }); __hold(button); await __wait(() => button.disabled, "did not start"); button.click(); button.click(); await __wait(() => ${settled}, "did not settle"); await new Promise((done) => setTimeout(done, 200)); return ${facts}; })()`;

test("one hold asks once and shows the new idea; failures and lost answers tell the truth", async (t) => {
  let results;
  try {
    results = await measureRenderedPages([
      { name: "rest", evaluate: `(async () => { ${open} button.scrollIntoView({ block: "center" }); button.click(); await new Promise((done) => setTimeout(done, 100)); return ${facts}; })()`, ...(shots ? { screenshot: `${shots}/new-idea-phone.png` } : {}) },
      { name: "ok", evaluate: press(`/new idea\\. The earlier/.test(__dialog().innerText)`) },
      { name: "lost", outcome: "lost", evaluate: press(`/new idea\\. The earlier/.test(__dialog().innerText)`) },
      { name: "fail", outcome: "fail", evaluate: press(`/busy right now/.test(__dialog().innerText)`) },
      { name: "desktop", width: 1280, height: 900, mobile: false, evaluate: press(`/new idea\\. The earlier/.test(__dialog().innerText)`), ...(shots ? { screenshot: `${shots}/new-idea-desktop.png` } : {}) },
      { name: "unsaved", evaluate: `(async () => { ${open} const field = box.querySelector("input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "Typing"); field.dispatchEvent(new Event("input", { bubbles: true })); await __wait(() => button.disabled, "stayed open"); return ${facts}; })()` },
      { name: "with media", evaluate: `(async () => { const box = await __openPost("Cardamom buns"); await __wait(() => box.querySelector("[data-plan-words]")); return { section: Boolean(box.querySelector("[data-plan-new-idea]")) }; })()` },
      { name: "scheduled", evaluate: `(async () => { const box = await __openPost("slow Saturday"); await new Promise((done) => setTimeout(done, 300)); return { section: Boolean(box.querySelector("[data-plan-new-idea]")) }; })()` },
    ].map(({ outcome, ...scenario }) => ({ html, width: 390, height: 844, mobile: true, onDocumentStart: start(outcome), ...scenario })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return t.skip(error.message);
    throw error;
  }
  for (const r of results) { assert.equal(r.evaluateError, null, `${r.name}: ${r.evaluateError}`); assert.ok(r.documentScrollWidth <= r.innerWidth, r.name); }
  const by = Object.fromEntries(results.map((r) => [r.name, r.evaluate]));
  assert.deepEqual(by.rest.writes, [], "a tap alone asks for nothing"); assert.match(by.rest.text, /same day, time and channel/); assert.match(by.rest.text, /No credits/);
  assert.ok(by.rest.box.height >= 44 && by.rest.box.inside);
  for (const name of ["ok", "lost", "desktop"]) {
    assert.deepEqual(by[name].writes, [["/api/plan/items/p-idea/new-idea", { version: 2 }, "owner-a"]], `${name}: exactly one request`);
    assert.equal(by[name].title, "Nine cats, one sofa"); assert.equal(by[name].caption, "Our cats have opinions."); assert.match(by[name].text, /A sofa, empty/); assert.doesNotMatch(by[name].text, /Old first scene/); assert.equal(by[name].alerts, "", name);
  }
  assert.equal(by.fail.writes.length, 1); assert.match(by.fail.alerts, /has not changed/); assert.equal(by.fail.title, "Your weekend playlist, picked by our baristas");
  assert.deepEqual(by.unsaved.writes, []); assert.match(by.unsaved.text, /Save your edits/);
  assert.equal(by["with media"].section, false); assert.equal(by.scheduled.section, false);
});
