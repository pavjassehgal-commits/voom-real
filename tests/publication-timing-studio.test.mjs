/** The Creative Studio may not offer a film whose words belong to another day: not as a plan, and not as a later cut. */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";
const director = await importApp("lib/creative/studio/director.ts"), { SAMPLES } = await importApp("lib/creative/studio/samples.ts"), { simulatedDirector } = await importApp("lib/creative/studio/simulate.ts");
const { studioBrief } = await importApp("lib/creative/studio/briefs.ts"), { RECORDED } = await importApp("lib/creative/studio/recorded.ts"), { productionSchema } = await importApp("lib/creative/studio/language.ts");

const post = (over = {}) => ({ kind: "reel", title: "The sink", concept: "A slow drain", caption: "Come and see.", script: "", callToAction: "", goesOut: "Wednesday 14 July 2027", publishAt: "2027-07-14T12:00:00.000Z", timeZone: "Asia/Dubai", campaign: null, ...over });
const wish = { register: "any", people: "any", note: "" }, sample = SAMPLES.sink_shake, base = studioBrief(sample.brief), brief = (over) => ({ ...base, post: post(over) });
/** The same film with one line of its own words changed. */
const saying = (film, line) => { const next = structuredClone(film); next.scenes.flatMap((scene) => scene.layers).find((layer) => layer.kind === "text").text = line; return next; };
const ai = (films) => { const usual = simulatedDirector(base, "any", []), asked = []; return { asked, structured: async (request) => { if (request.usage.operationType !== "studio_film" && request.usage.operationType !== "studio_edit") return usual.structured(request); asked.push(JSON.parse(request.messages[1].content)); return request.parse(structuredClone(films[Math.min(asked.length, films.length) - 1])); } }; };
const right = sample.production, wrong = saying(right, "Happy Halloween!"), dated = /2027-07-14 is not the time/;

test("a mistimed plan is sent back with the reason, and the corrected one is offered", async () => {
  const writer = ai([wrong, right]), made = await director.direct(writer, brief(), wish, []);
  assert.match(writer.asked[1].sentBackBecause.join(" "), dated); assert.doesNotMatch(JSON.stringify(made.production), /Halloween/);
  assert.ok(!("publishAt" in writer.asked[0].plannedPost) && !("timeZone" in writer.asked[0].plannedPost));
});
test("a plan that stays mistimed is refused, never offered", async () => {
  await assert.rejects(director.direct(ai([wrong]), brief(), wish, []), (error) => error.code === "film_unusable" && dated.test(error.problems.join(" ")));
});
test("the owner's own subject, the right day and a film without a date are all fine", async () => {
  for (const over of [{ title: "Our Halloween sink" }, { publishAt: "2027-10-31T12:00:00.000Z" }, { publishAt: undefined, timeZone: undefined, goesOut: null }]) assert.match(JSON.stringify((await director.direct(ai([wrong]), brief(over), wish, [])).production), /Halloween/, JSON.stringify(over));
});
test("a later cut may not add another day's words either", async () => {
  const reviews = Object.fromEntries(Object.entries(sample.files.clips).map(([id, file]) => [id, RECORDED[file]])), approved = productionSchema.parse(right), start = { rounds: 0, why: ["x"], lastVersion: null, problems: [], best: null, done: false };
  const run = async (cuts) => { const editor = ai(cuts); let state = start; for (let n = 0; n < 2 && !state.done; n += 1) state = await director.editStep(editor, brief(), wish, [], approved, reviews, state); return state; };
  const stuck = await run([saying(sample.recut, "Happy Halloween!")]); assert.equal(stuck.done, false); assert.match(stuck.problems.join(" "), dated); assert.ok(stuck.best.firm > 0);
  const mended = await run([saying(sample.recut, "Happy Halloween!"), sample.recut]); assert.equal(mended.done, true); assert.equal(mended.best.firm, 0); assert.doesNotMatch(JSON.stringify(mended.best.production), /Halloween/);
});
