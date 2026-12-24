import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import { importApp } from "./helpers/rendered-surface.mjs";

const setup = await importApp("lib/voom/setup.ts"), data = await importApp("lib/voom/onboardingData.ts"), failure = await importApp("lib/voom/failure-text.ts");
const OWNER = "77777777-7777-4777-8777-777777777777";
const code = ts.transpileModule(readFileSync(new URL("../components/voom/onboarding/ThreeScreenOnboarding.tsx", import.meta.url), "utf8"), { fileName: "x.tsx", compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

/** Runs the real component with hooks that behave like React's: effects re-run when their dependencies change, after cleaning up. */
function mount(save) {
  const slots = [], effects = [], listeners = {}, timers = new Map(); let cursor = 0, nth = 0, queued = [], id = 0, tree;
  const router = { replace() {} }, exports = {}, state = (first) => { const i = cursor++; if (!(i in slots)) slots[i] = first; return [slots[i], (v) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }]; };
  const window = {
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: (key) => timers.delete(key), location: { assign() {} },
    addEventListener: (type, fn) => (listeners[type] ??= new Set()).add(fn), removeEventListener: (type, fn) => listeners[type]?.delete(fn),
  };
  runInNewContext(code, { exports, Date, Promise, window, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, require(name) {
    if (name === "react/jsx-runtime") return jsx;
    if (name === "react") return { useState: state, useRef: (value) => state({ current: value })[0], useEffect: (fn, deps) => { const i = nth++; const old = effects[i]; if (!old || deps.some((d, k) => d !== old.deps[k])) queued.push(() => { old?.stop?.(); effects[i] = { deps, stop: fn() }; }); } };
    if (name === "next/navigation") return { useRouter: () => router };
    if (name.endsWith("/setup")) return setup; if (name.endsWith("/failure-text")) return failure; if (name.endsWith("/onboardingData")) return data;
    if (name.endsWith("/setup-actions")) return { saveSetupProgress: save };
    return { FORM: { field: "", area: "" }, VoomLogo: () => null, BrandAssetsEditor: () => null };
  } });
  const initial = { ...setup.emptySetupDraft("Alex"), updatedAt: 100 };
  const render = () => { for (let i = 0; i < 6; i++) { cursor = 0; nth = 0; queued = []; tree = exports.ThreeScreenOnboarding({ ownerId: OWNER, completed: false, initial }); if (!queued.length) break; queued.forEach((run) => run()); } };
  const all = (n) => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n, ...all(n.props.children)] : [];
  const settle = async () => { await new Promise(setImmediate); render(); };
  return {
    render, settle, timers, listeners,
    async fire(ms) { const due = [...timers].filter(([, t]) => t.ms === ms); assert.equal(due.length, 1, `one timer of ${ms} ms, have ${[...timers.values()].map((t) => t.ms)}`); timers.delete(due[0][0]); due[0][1].fn(); await settle(); },
    type(value) { all(tree).find((n) => n.type === "textarea").props.onChange({ target: { value } }); render(); },
  };
}
const start = async (save) => { const app = mount(save); app.render(); await app.fire(0); return app; };

test("setup answers that didn't save are sent again without the person typing anything", async () => {
  const sent = []; let down = true;
  const app = await start(async (owner, draft) => { sent.push(draft.description); if (down) throw new TypeError("offline"); return { ok: true }; });
  app.type("We roast coffee in Deira"); await app.fire(750);
  assert.deepEqual(sent, ["We roast coffee in Deira"]);
  await app.fire(5000); await app.fire(10000); assert.equal(sent.length, 3, "each wait is longer than the last");
  down = false; await app.fire(20000); assert.equal(sent.length, 4); assert.equal(app.timers.size, 0, "nothing more is sent once it is saved");
});

test("a refused save is retried too, and coming back online tries at once", async () => {
  let calls = 0; const app = await start(async () => ({ ok: ++calls > 1, error: "Progress could not be saved." }));
  app.type("We roast coffee in Deira"); await app.fire(750); assert.equal(calls, 1);
  const [online] = app.listeners.online; online(); await app.settle();
  assert.equal(calls, 2); assert.equal(app.timers.size, 0); assert.equal(app.listeners.online.size, 0);
});

test("a retry sends the newest answers, never an older copy over them", async () => {
  const sent = []; let down = true; const realNow = Date.now; let now = 1000; Date.now = () => (now += 10);
  try {
    const app = await start(async (owner, draft) => { sent.push(draft.description); if (down) throw new TypeError("offline"); return { ok: true }; });
    app.type("First answer here"); await app.fire(750); app.type("Second, better answer"); down = false; await app.fire(5000);
    assert.deepEqual(sent, ["First answer here", "Second, better answer"]);
    await app.fire(750); assert.equal(sent.length, 2, "the ordinary save sees it is already stored");
  } finally { Date.now = realNow; }
});
