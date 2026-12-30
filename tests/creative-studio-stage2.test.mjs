// Two faults found by the first real films of Stage 2 (30 December 2026).
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const { mustShow, LOOK_PROMPT } = await importApp("lib/creative/studio/makers.ts"), { unpackOnce } = await importApp("lib/brand/website-screenshot.ts");
const clip = (id = "sink", seen = true) => ({ kind: "clip", clip: id, seen }), text = { kind: "text", text: "Fat" }, box = { kind: "shape", shape: "box" }, scene = (job, ...layers) => ({ job, layers });

test("a clip is only asked for what it has to show by itself", () => {
  const plan = { scenes: [
    scene("Name the symptom.", clip(), box, text), scene("Four sinks, four causes.", clip(), clip(), clip(), clip(), { kind: "drawing" }), scene("The product beside it.", clip(), { kind: "picture", asset: "product" }),
    scene("Two people in turn.", clip(), clip("other")), scene("The water hardly moves.", clip(), box), scene("Her voice over the title.", clip("sink", false), text), scene("Only the voice.", clip("sink", false)), scene("The other clip.", clip("other"))] };
  assert.deepEqual(mustShow({ id: "sink" }, plan), ["The water hardly moves."]); assert.deepEqual(mustShow({ id: "other" }, plan), ["The other clip."]);
  assert.match(LOOK_PROMPT, /raw footage: titles, drawings and music are added later/);
});

test("requests that arrive together wait for the same unpacked browser, and a failed unpacking is tried again", async () => {
  const shared = {}; let runs = 0, ready = false; const unpack = async () => { runs += 1; await new Promise((done) => setTimeout(done, 20)); if (runs === 1) throw new Error("disk"); ready = true; return "/tmp/chromium"; };
  const first = await Promise.allSettled([1, 2, 3].map(() => unpackOnce(unpack, shared))); assert.equal(runs, 1); assert.ok(first.every((one) => one.status === "rejected"));
  assert.deepEqual(await Promise.all([1, 2, 3].map(async () => { const path = await unpackOnce(unpack, shared); assert.ok(ready, "nobody gets the path early"); return path; })), Array(3).fill("/tmp/chromium")); assert.equal(runs, 2);
});
