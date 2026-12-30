// Plans that ran out of room, and crops that cut people off (30 December 2026). Free: nothing here reaches a provider.
// These prove what is kept, asked for and caught. Whether the live director then writes a good film, only a real one can say.
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const S = "lib/creative/studio/", { cutOff, CutOff, continued, pack, stopsShort, unpack } = await importApp(`${S}compact.ts`), { productionSchema } = await importApp(`${S}language.ts`), director = await importApp(`${S}director.ts`), layout = await importApp(`${S}layout.ts`), footage = await importApp(`${S}footage.ts`), makers = await importApp(`${S}makers.ts`);
const { SAMPLES } = await importApp(`${S}samples.ts`), { studioBrief, NO_WISH } = await importApp(`${S}briefs.ts`), { RECORDED } = await importApp(`${S}recorded.ts`), { OpenAiCompatibleProvider } = await importApp("lib/ai/openai-compatible.ts");
const films = Object.fromEntries(Object.entries(SAMPLES).map(([name, sample]) => [name, productionSchema.parse(sample.production)])), copy = (value) => structuredClone(value), size = (value) => JSON.stringify(value).length;
const chair = [{ kind: "drawing", shows: "a chair", d: "M10 10 L90 10 L90 90 L10 90 Z", x: 50, y: 50, w: 60, fill: "ink" }, { kind: "drawing", shows: "a chair", d: "M20 20 L80 20 L80 60 L20 60 Z", x: 50, y: 48, w: 40, fill: "lead" }], says = (text, y = 15) => ({ kind: "text", text, x: 50, y, size: 12 });
const scene = (job, layers, seconds = 2) => ({ job, seconds, ground: { colour: "paper" }, layers }), head = { ...copy(SAMPLES.plain_nothing.production), shots: [] }; delete head.scenes;
const repeated = { ...head, scenes: ["one", "two", "three", "four"].map((n) => scene(`Scene ${n}`, [...copy(chair), says(`Line ${n}`)])) };

test("the short form is the same film, said once", () => {
  for (const [name, film] of Object.entries({ ...films, repeated: productionSchema.parse(repeated) })) { const { film: back, problems } = unpack(pack(film)); assert.deepEqual([problems, productionSchema.parse(back)], [[], film], name); assert.ok(size(pack(film)) <= size(film), name); }
  const short = pack(productionSchema.parse(repeated)); assert.deepEqual(Object.keys(short.sets), ["chair"]); assert.equal(short.sets.chair.length, 2); assert.ok(size(short) < size(productionSchema.parse(repeated)) * 0.45);
});

test("the director is told the true usual values", () => {
  assert.match(director.FILM_PROMPT, /any layer start 0, enter cut, exit none, idle none, rotate 0, opacity 1; text [^;]*colour ink[^;]*; shape [^;]*colour lead/); assert.ok(director.EDIT_PROMPT.includes("WRITING IT DOWN"));
});

test("sets, moves and unchanged scenes become the full film", () => {
  const { film, problems } = unpack({ ...head, sets: { chair }, scenes: [scene("A chair stands there", [{ use: "chair", move: [10, -5], start: 0.5 }, says("Hello")])] }); assert.deepEqual(problems, []);
  assert.deepEqual(film.scenes[0].layers.map(({ x, y, start }) => [x, y, start]), [[60, 45, 0.5], [60, 43, 0.5], [50, 15, undefined]]); assert.equal("sets" in film, false); assert.equal(productionSchema.safeParse(film).success, true);
  // A correction names what stays. Everything it doesn't mention is kept to the letter.
  const before = productionSchema.parse(repeated), next = productionSchema.parse(unpack({ scenes: [{ same: 1 }, { same: 2, seconds: 4 }, scene("New words", [{ use: "chair" }, says("Changed")]), { same: 4 }] }, before).film);
  assert.deepEqual([next.scenes[0], next.scenes[3], next.palette, next.title], [before.scenes[0], before.scenes[3], before.palette, before.title]); assert.equal(next.scenes[1].seconds, 4); assert.deepEqual(next.scenes[1].layers, before.scenes[1].layers); assert.equal(next.scenes[2].layers.length, 3); assert.equal(next.scenes[2].layers[2].text, "Changed");
  // A name that leads nowhere is said in plain words, not as a missing number.
  assert.match(unpack({ ...head, scenes: [scene("x marks", [{ use: "table" }])] }).problems[0], /Scene 1 uses "table", which isn't in sets/); assert.match(unpack({ scenes: [{ same: 9 }] }, before).problems[0], /"same" as scene 9, which doesn't exist/);
});

test("an answer that ran out of room keeps its finished scenes, wherever it stopped", () => {
  const text = JSON.stringify({ ...head, scenes: repeated.scenes }), ends = repeated.scenes.map((_, i) => text.indexOf(JSON.stringify(repeated.scenes[i])) + size(repeated.scenes[i]));
  for (let at = 40; at < text.length - 2; at += 7) { const { kept } = cutOff(text.slice(0, at)), whole = ends.filter((end) => end <= at).length; assert.equal(kept?.scenes.length ?? 0, whole, `stopped at ${at}`); if (kept) assert.deepEqual(kept.scenes, repeated.scenes.slice(0, whole)); }
  // Brackets and quotes inside words don't fool it, and neither does a code fence.
  const odd = [scene("It says }] and \"scenes\":[{", [says("a } b ] \\ \" c")]), scene("Second", [says("two")])]; assert.deepEqual(cutOff("```json\n" + JSON.stringify({ ...head, scenes: odd }).slice(0, -20)).kept.scenes, odd.slice(0, 1));
  // A provider that closes the brackets makes half a scene look whole, so the last one isn't trusted.
  assert.equal(cutOff(text).kept.scenes.length, 3); assert.equal(cutOff("").kept, null); assert.equal(cutOff('{"title":"x"').kept, null);
  // The rest is added once, and an answer that starts over isn't added twice.
  const kept = { ...head, scenes: repeated.scenes.slice(0, 2) }; assert.equal(continued(kept, { scenes: repeated.scenes.slice(2) }).scenes.length, 4); assert.equal(continued(kept, { ...head, scenes: repeated.scenes }).scenes.length, 4);
});

/** A director that answers in turn and remembers what it was asked. A string is an answer that stopped there. */
const scripted = (answers) => { const asked = []; return { asked, async structured(request) { asked.push(JSON.parse(request.messages[1].content)); const answer = answers.shift(); if (typeof answer === "string") { assert.ok(request.onCutOff, "it isn't told that the answer was cut off"); return request.onCutOff(answer); } return request.parse(copy(answer)); } }; };
const words = ["morning kettle porch", "violin rooftop storm", "marble staircase whisper", "bicycle orchard lantern"], pitch = { customerTruth: "They already know this.", routes: ["a", "b", "c", "d"].map((id, i) => ({ id, name: `Film ${i}`, register: ["minimalist", "maximalist", "cinematic", "humorous"][i], idea: `${words[i]} idea here`, opening: `Opens ${words[i]}`, ending: "It ends well.", whyThem: "Because it is true.", film: "none" })) }, pick = { pick: "a", why: "It is the clearest of the four.", better: ["Shorter."] };
const brief = { ...studioBrief("tumble"), assets: {} }, plain = { ...head, register: "minimalist", scenes: repeated.scenes };

test("a retry after a cut-off asks for the rest, and says why", async () => {
  const text = JSON.stringify(plain), stop = text.indexOf(JSON.stringify(plain.scenes[2])) + 90, ai = scripted([pitch, pick, text.slice(0, stop), { scenes: plain.scenes.slice(2) }, plain, plain]);
  let state = director.START; for (let i = 0; i < 3; i += 1) state = await director.directStep(ai, brief, NO_WISH, [], state);
  assert.equal(state.cut.kept.scenes.length, 2); assert.deepEqual([state.rounds, state.done, state.problems], [0, false, []], "a cut-off isn't a round of corrections, and nothing is called wrong");
  state = await director.directStep(ai, brief, NO_WISH, [], state); const told = ai.asked[3]; assert.match(told.ranOutOfRoom, /reached the limit and was cut off[\s\S]*2 finished scenes are kept[\s\S]*scene 3 and on/); assert.equal(told.yourAnswerSoFar.scenes.length, 2); assert.equal("sentBackBecause" in told, false);
  assert.equal(state.rounds, 1); assert.equal((state.best?.production ?? productionSchema.parse(state.lastVersion)).scenes.length, 4); assert.equal(state.cut, null);
  // Nothing finished at all: the same idea in less room, never "a number is missing".
  const none = scripted([pitch, pick, text.slice(0, 200), plain]); state = director.START; for (let i = 0; i < 4; i += 1) state = await director.directStep(none, brief, NO_WISH, [], state);
  assert.match(none.asked[3].ranOutOfRoom, /before one scene was finished[\s\S]*far less room/); assert.equal("yourAnswerSoFar" in none.asked[3], false); assert.equal(state.rounds, 1);
  // It can't go on for ever, and it is called what it is.
  await assert.rejects(director.direct(scripted([pitch, pick, ...Array(6).fill(text.slice(0, 200))]), brief, NO_WISH, []), { code: "plan_too_long" });
});

test("a provider that hides the cut-off is still caught", async () => {
  // What really happened on 30 December: the brackets were closed after half a drawing, and MARA was told that x and y were missing.
  const half = { ...plain, scenes: [...plain.scenes.slice(0, 3), { job: "The chair is empty", seconds: 1.4, ground: { colour: "paper" }, layers: [{ kind: "drawing", shows: "a denim jacket", d: "M34 8 L50 14 Z", w: 94 }] }] }, issues = productionSchema.safeParse(half).error.issues;
  assert.equal(stopsShort(half, issues), true); const other = copy(half); delete other.scenes[0].layers[0].w; assert.equal(stopsShort(other, productionSchema.safeParse(other).error.issues), false, "a mistake elsewhere is a mistake");
  const ai = scripted([pitch, pick, half]); let state = director.START; for (let i = 0; i < 3; i += 1) state = await director.directStep(ai, brief, NO_WISH, [], state); assert.equal(state.cut.kept.scenes.length, 3); assert.deepEqual(state.problems, []);
});

test("a correction sends the short form, and an edit can be continued too", async () => {
  const wrong = { ...plain, scenes: plain.scenes.map((item, i) => (i ? item : { ...item, layers: [...item.layers, { ...says("tiny", 60), size: 2.5 }] })) }, ai = scripted([pitch, pick, wrong, { scenes: [scene("Scene one", [{ use: "chair" }, says("Line one")]), { same: 2 }, { same: 3 }, { same: 4 }] }]);
  let state = director.START; for (let i = 0; i < 4; i += 1) state = await director.directStep(ai, brief, NO_WISH, [], state); assert.deepEqual(Object.keys(ai.asked[3].yourLastVersion.sets), ["chair"]); assert.ok(ai.asked[3].sentBackBecause.length); assert.equal(state.rounds, 2); assert.equal(productionSchema.safeParse(state.lastVersion ?? state.best.production).success, true);
  const approved = productionSchema.parse(plain), text = JSON.stringify(plain), edit = scripted([text.slice(0, text.indexOf(JSON.stringify(plain.scenes[1])) + 20), { scenes: [{ same: 2 }, { same: 3 }, { same: 4 }] }]), start = { rounds: 0, why: ["Something is wrong."], lastVersion: null, problems: [], best: null, done: false };
  const one = await director.editStep(edit, brief, NO_WISH, [], approved, {}, start); assert.deepEqual([one.rounds, one.done, one.cut.kept.scenes.length], [1, false, 1]);
  const two = await director.editStep(edit, brief, NO_WISH, [], approved, {}, one); assert.equal(two.best.production.scenes.length, 4); assert.deepEqual(two.best.production.scenes.slice(1), approved.scenes.slice(1)); assert.ok(edit.asked[1].ranOutOfRoom);
});

test("the provider's own word for running out of room is heard, only where it is asked for", async () => {
  const real = globalThis.fetch, reply = (finish_reason, content) => { globalThis.fetch = async () => Response.json({ choices: [{ finish_reason, message: { content } }], usage: {} }); }, provider = new OpenAiCompatibleProvider({ provider: "openrouter", apiKey: "test", baseUrl: "https://example.test", model: "m" }), ask = (over = {}) => provider.structured({ messages: [], parse: (value) => value, ...over });
  try {
    reply("length", '{"title":"half'); assert.ok(await ask({ onCutOff: cutOff }) instanceof CutOff); await assert.rejects(ask(), { code: "malformed_response" });
    reply("length", '{"a":1}'); assert.ok(await ask({ onCutOff: cutOff }) instanceof CutOff, "even when it reads as complete"); assert.deepEqual(await ask(), { a: 1 }, "every other part of Voom is as it was");
    reply("stop", '{"a":1}'); assert.deepEqual(await ask({ onCutOff: cutOff }), { a: 1 });
  } finally { globalThis.fetch = real; }
});

// The café's own clip: he sits at the left, and a patterned coffee stands in the corner that this café never shows.
const room = { seconds: 6, faces: [{ from: 0, to: 2.33, box: [17, 37, 7, 6] }, { from: 2, to: 3.17, box: [18, 37, 12, 6] }, { from: 2.83, to: 3.67, box: [24, 38, 12, 6] }, { from: 3.33, to: 4.33, box: [31, 38, 15, 7] }, { from: 4.3, to: 6, box: [49, 40, 22, 6] }], product: [], glitches: [], said: [], moments: [] }, cup = { from: 0, to: 3.9, rule: "Never show latte art", box: [58, 68, 42, 22] };
const facts = footage.factsFrom({ own_room: room }), ruled = footage.factsFrom({ own_room: { ...room, breaks: [cup] } }), shown = (over, seconds = 2.9, more = []) => productionSchema.parse({ ...head, scenes: [scene("The café in the morning", [{ kind: "clip", clip: "own_room", x: 50, y: 50, w: 100, h: 178, ...over }, ...more], seconds)] });

test("a crop that cuts a person off is caught, explained and put right", () => {
  const asDelivered = shown({ y: 77.5, h: 80, zoom: 1.8, focus: [32, 28] }), found = layout.framingProblems(asDelivered, ruled); assert.match(found[0], /cuts the person off at the head\. Focus \[\d+,\d+\] with zoom [\d.]+ keeps their head and shoulders in/);
  const { production, moved } = layout.place(asDelivered, ruled); assert.ok(moved.some((line) => /nobody's head is cut off/.test(line))); assert.deepEqual(layout.framingProblems(production, ruled), []); assert.deepEqual(footage.cutProblems(production, { own_room: { ...room, breaks: [cup] } }), [], "and what the brand never shows stays out");
  // These are fine as they are: the whole room, a man who is left out altogether, and a close-up that trims his hair.
  for (const over of [{}, { zoom: 3, focus: [50, 90] }, { zoom: 4, focus: [23, 41] }]) assert.deepEqual(layout.framingProblems(shown(over), facts), [], JSON.stringify(over));
  // A solid panel can cut someone off just as well as a crop.
  assert.equal(layout.framingProblems(shown({}, 2.9, [{ kind: "shape", shape: "box", x: 50, y: 20, w: 100, h: 74, colour: "ink" }]), facts).length, 1);
});

test("earlier films with people in them are left as they were", () => {
  for (const [name, sample] of Object.entries(SAMPLES)) { const reviews = Object.fromEntries(Object.entries(sample.files.clips ?? {}).map(([id, file]) => [id, RECORDED[file]])); if (Object.keys(reviews).length) assert.deepEqual(layout.framingProblems(films[name], footage.factsFrom(reviews)), [], name); }
});

test("a brand rule is known before the film is planned", () => {
  const told = footage.describeFootage({ own_room: { ...room, breaks: [cup] } })[0]; assert.deepEqual(told.people[0], { from: 0, to: 2.3, head: { left: 17, top: 37, right: 24, bottom: 43 } }); assert.match(told.pictureNotUsable[0].why, /the client never shows this: Never show latte art/); assert.deepEqual(told.pictureNotUsable[0].onlyInThisArea, { left: 58, top: 68, right: 100, bottom: 90 });
  const wide = footage.cutProblems(shown({}), { own_room: { ...room, breaks: [cup] } }); assert.match(wide[0].text, /breaks a brand rule there/); assert.deepEqual(footage.cutProblems(shown({}), { own_room: room }), [], "clips checked before this still work");
  assert.deepEqual(JSON.parse(makers.ownClipRequest("our café", 6, ["Never show latte art"])).clientNeverShows, ["Never show latte art"]); assert.equal("clientNeverShows" in JSON.parse(makers.ownClipRequest("our café", 6)), false);
  const raw = { faces: [], product: [], glitches: [], said: [], moments: [] }, read = (over) => footage.readReview({ ...raw, ...over }, { seconds: 6, moments: [], times: 4 }); assert.equal(read({}).breaks, undefined); assert.deepEqual(read({ breaks: [{ from: 4, to: 8, rule: "No laptops", box: { left: 10, top: 20, right: 30, bottom: 50 } }] }).breaks[0].box, [10, 20, 20, 30]);
});

test("a fade named only at the end of a move happens at the end", () => {
  // From a real plan: tags slide away with a drawer and their words fade as they go under. The words were gone from the first moment.
  const item = productionSchema.parse({ ...head, scenes: [scene("The drawer shuts", [{ ...says("used twice", 32), keys: [{ t: 0, y: 32 }, { t: 0.7, y: 26 }, { t: 0.82, y: 18, opacity: 0 }] }])] }).scenes[0].layers[0], at = (t) => layout.along(item, t).opacity;
  assert.deepEqual([at(0), at(0.5), at(0.7), at(0.82), at(1)], [1, 1, 1, 0, 0]); assert.ok(at(0.76) > 0.4 && at(0.76) < 0.6); assert.equal(layout.along(item, 0).y, 32);
  // One step alone is a move from where it stands. A path that begins later still waits at its first point.
  const one = { ...item, keys: [{ t: 1, x: 80 }] }, later = { ...item, start: 0.5, keys: [{ t: 0.5, x: -20 }, { t: 1, x: 50 }] }; assert.deepEqual([layout.along(one, 0).x, layout.along(one, 1).x], [50, 80]); assert.equal(layout.along(later, 0.2).x, -20);
});
