// Craft and reliability after the first real films of Stage 2 (30 December 2026). Free: nothing here reaches a provider.
// These prove what the checks catch and leave alone. Whether a film is any good, only people can say.
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const S = "lib/creative/studio/", language = await importApp(`${S}language.ts`), layout = await importApp(`${S}layout.ts`), director = await importApp(`${S}director.ts`), final = await importApp(`${S}final.ts`), makers = await importApp(`${S}makers.ts`);
const { SAMPLES } = await importApp(`${S}samples.ts`), { studioBrief, NO_WISH } = await importApp(`${S}briefs.ts`), { RECORDED } = await importApp(`${S}recorded.ts`), { cutOut, filled, trimmed } = await importApp(`${S}draw.ts`), { factsFrom } = await importApp(`${S}footage.ts`);
const films = Object.fromEntries(Object.entries(SAMPLES).map(([name, sample]) => [name, language.productionSchema.parse(sample.production)])), copy = (value) => structuredClone(value), tumble = studioBrief("tumble"), facts = factsFrom({}, tumble.assets.productShape);
const made = (scenes, over = {}) => language.productionSchema.parse({ ...copy(SAMPLES.plain_nothing.production), shots: [], ...over, scenes: scenes.map((layers) => ({ job: "Something happens", seconds: 3, ground: { colour: "paper" }, layers })) });
const clip = { kind: "clip", clip: "stare", x: 50, y: 50, w: 100, h: 178 }, bottle = { kind: "picture", asset: "product", cutout: true, x: 50, y: 50, w: 9.6, rotate: 90 }, words = (text, size, y, over = {}) => ({ kind: "text", text, size, x: 50, y, ...over });
const SOCK = "M35 5 L65 5 L65 55 Q65 64 73 70 L88 80 Q98 89 88 95 Q80 100 69 93 L43 76 Q35 70 35 60 Z";

test("a product photo laid over footage is never filmed and never goes out; a scene, a panel or a full cutaway is fine", () => {
  const over = (layers) => layout.pastedOn(made([layers]), facts);
  assert.deepEqual(over([clip, bottle]), [1], "as in the bottle film that was turned down"); assert.deepEqual(over([clip, { ...bottle, cutout: false, rotate: 0, w: 50 }]), [1]); assert.deepEqual(over([{ kind: "picture", asset: "photo_a", x: 50, y: 50, w: 100, h: 178 }, bottle]), [1], "over another photo too");
  assert.deepEqual(over([bottle]), []); assert.deepEqual(over([bottle, clip]), [], "under it is not over it"); assert.deepEqual(over([{ ...clip, seen: false }, bottle]), [], "only her voice"); assert.deepEqual(over([{ ...clip, end: 1 }, { ...bottle, start: 1 }]), [], "one after the other");
  assert.deepEqual(over([clip, { kind: "shape", shape: "box", x: 50, y: 50, w: 100, h: 90, colour: "paper" }, bottle]), [], "a solid panel of its own"); assert.deepEqual(over([clip, { kind: "shape", shape: "box", x: 50, y: 50, w: 100, h: 90, colour: "paper", opacity: 0.5 }, bottle]), [1], "a tint is no panel");
  assert.deepEqual(over([{ ...clip, h: 80, y: 77 }, { ...bottle, y: 20 }]), [], "beside it"); assert.deepEqual(over([clip, { kind: "picture", asset: "product", x: 50, y: 50, w: 100, h: 178 }]), [], "a cutaway to the whole photo");
  const bad = copy(films.tumble_object); bad.shots = copy(films.tumble_dare.shots); bad.scenes[0].layers.push({ ...language.productionSchema.parse(made([[bottle]])).scenes[0].layers[0], start: 0 }); bad.scenes[0].layers.unshift({ ...copy(films.tumble_dare.scenes.flatMap((scene) => scene.layers).find((item) => item.kind === "clip")), x: 50, y: 50, w: 100, h: 178, seen: true });
  assert.match(director.bindingProblems(bad, tumble).join(" "), /stuck on.*filmed there/); assert.match(layout.layoutProblems(bad, facts).join(" "), /stuck on/, "and the server's renderer refuses it as well");
});

test("composition is said to the director in time, and every style can still pass", () => {
  const said = (layers) => layout.compositionProblems(made([layers]), facts).join(" ");
  assert.match(said([bottle]), /never shown whole and larger than 10 wide and \d+ tall. For its shape/); assert.equal(said([{ ...bottle, rotate: 0, w: 24 }]), "");
  assert.match(said([{ kind: "drawing", d: SOCK, x: 50, y: 50, w: 11, fill: "ink", shows: "a wool sock" }]), /drawing of a wool sock is only \d+ across/, "the sock that nobody recognised"); assert.equal(said([{ kind: "drawing", d: SOCK, x: 50, y: 50, w: 40, fill: "ink", shows: "a wool sock" }]), "");
  assert.equal(said([{ kind: "drawing", d: SOCK, x: 50, y: 50, w: 11, fill: "ink", shows: "a wool sock" }, words("One sock", 9, 30)]), "", "small is fine beside its name"); assert.match(said([{ kind: "drawing", d: SOCK, x: 50, y: 50, w: 40, fill: "ink" }]), /say in "shows"/); assert.equal(said([{ kind: "drawing", d: "M0 50 L100 50", x: 50, y: 50, w: 9, stroke: "ink", shows: "mark" }]), "", "a plain line needs no size");
  assert.match(said([{ kind: "drawing", d: "M0 50 C0 45 100 45 100 50 C100 55 0 55 0 50 Z", x: 50, y: 56, w: 70, fill: "ink", opacity: 0.42, shows: "mark" }, { ...bottle, rotate: 0, w: 24 }]), /^$/, "a mark is allowed"); assert.match(said([{ kind: "drawing", d: "M0 50 C0 45 100 45 100 50 Z", x: 50, y: 56, w: 70, fill: "ink", opacity: 0.42, shows: "shadow" }, { ...bottle, rotate: 0, w: 24 }]), /sits:"surface"/);
  assert.match(said([words("Fat", 6.2, 20), words("Wipes", 6.2, 40), words("Roots", 6.4, 60)]), /nothing leads/); assert.equal(said([words("Fat", 12, 20), words("Wipes", 6.2, 40), words("Roots", 6.4, 60)]), ""); assert.equal(said([words("RIP", 15, 20), words("TEAR", 15, 40), words("SPLIT", 15, 60)]), "", "a wall of large type is a choice"); assert.match(said([words("terms", 2.6, 50)]), /too small to read/);
  for (const [name, sample] of Object.entries(SAMPLES)) assert.deepEqual(layout.compositionProblems(films[name], factsFrom({}, studioBrief(sample.brief).assets.productShape)), [], name);
});

test("the size of a drawing is read from its path, whatever commands it uses", () => {
  const near = (d, box) => layout.outline(d).box.forEach((value, i) => assert.ok(Math.abs(value - box[i]) < 1, `${d}: ${layout.outline(d).box}`));
  near("M10 20 H60 V80 h-50 z", [10, 20, 60, 80]); near("m10 10 10 0 0 10", [10, 10, 20, 20]); near("M0 50 A50 50 0 0 1 100 50", [0, 0, 100, 50]); near("M50 0a50 50 0 1 0 0 100a50 50 0 1 0 0-100", [0, 0, 100, 100]); near("M0 0 Q50 100 100 0 T200 0", [0, -50, 200, 50]); near("M0 0C0 100 100 100 100 0S200-100 200 0", [0, -75, 200, 75]);
  assert.ok(Math.abs(layout.outline("M0 0 L100 0 M0 10 L30 10").longest - 100) < 1); for (const odd of ["M", "L5", "M1 2 L", "10 10 L 5", "M0 0 A1 1"]) assert.ok(layout.outline(odd).box.every(Number.isFinite), odd);
});

test("a film is judged by what must never go out; after her last try a sound cut is watched, not thrown away", async () => {
  const good = copy(SAMPLES.sink_shake.recut), reviews = { ritual1: RECORDED["ritual1.mp4"], ritual2: RECORDED["ritual2.mp4"], bag: RECORDED["bag.mp4"] }, brief = studioBrief(SAMPLES.sink_shake.brief), approved = films.sink_shake, small = copy(good); small.scenes.at(-1).layers.push(words("terms apply here", 2.6, 60, { colour: "ink" }));
  const ask = (answers) => ({ structured: async (request) => request.parse(copy(answers.shift())) }), start = { rounds: 0, why: ["x"], lastVersion: null, problems: [], best: null, done: false };
  const run = async (answers) => { const ai = ask(answers); let state = start; for (let n = 0; n < 2 && !state.done; n += 1) state = await director.editStep(ai, brief, NO_WISH, [], approved, reviews, state); return state; };
  const craft = await run([small, small]); assert.ok(craft.problems.length > 0, "she is told"); assert.equal(craft.rounds, 2); assert.equal(craft.done, true); assert.equal(craft.best.firm, 0);
  const broken = copy(good); for (const item of broken.scenes.flatMap((scene) => scene.layers)) if (item.kind === "clip") item.clip = "never_filmed"; const lost = await run([broken, broken]); assert.equal(lost.done, false, "what isn't checked still can't go out"); assert.equal((await run([broken, small])).best.firm, 0, "a sound cut beats a broken one");
});

test("words that would shrink run over more lines, and the same footage keeps its light", () => {
  const long = made([[words("We find the blockage with a camera first", 12, 40, { colour: "ink" })]]), placed = layout.place(long, { clips: {} }).production.scenes[0].layers[0]; assert.ok(placed.text.includes("\n")); assert.equal(placed.text.replace(/\n/g, " "), "We find the blockage with a camera first");
  assert.ok(layout.drawnSize(placed, layout.estimate).size > layout.drawnSize(long.scenes[0].layers[0], layout.estimate).size * 1.2); const own = made([[words("Slow\ndrain?", 12, 40)]]); assert.equal(layout.place(own, { clips: {} }).production.scenes[0].layers[0].text, "Slow\ndrain?", "her own line breaks stay");
  const two = (y) => layout.place(made([[{ ...clip, shade: "top" }, words("Think.", 12, 19, { colour: "paper" })], [{ ...clip, shade: "all" }, words("Down.", 10, y, { colour: "paper" })]]), { clips: {} }).production.scenes[1].layers[0].shade; assert.equal(two(18), "top"); assert.equal(two(50), "all", "words elsewhere still need it");
});

test("the reviewer has to name every drawing, and one nobody can name can't go out", () => {
  const film = made([[{ kind: "drawing", d: SOCK, x: 21, y: 70, w: 40, fill: "ink", shows: "a wool sock" }], [{ kind: "drawing", d: SOCK, x: 70, y: 20, w: 20, fill: "ink", shows: "A wool sock" }, { kind: "drawing", d: "M0 50 L100 50", x: 50, y: 50, w: 60, stroke: "ink", shows: "mark" }]]), drawn = final.drawingsAsked(film), asked = JSON.parse(final.finalRequest(film, tumble));
  assert.equal(drawn.length, 1, "each thing once, where it is smallest"); assert.equal(asked.drawings[0].where, "top, right"); assert.ok(!JSON.stringify(asked.drawings).includes("sock"), "it isn't told what it should see before it looks"); assert.deepEqual(asked.meantToBe, [{ number: 1, meantToBe: "A wool sock" }]);
  const answer = (drawings) => ({ areas: final.AREAS.map((area) => ({ area, ok: true, note: "Fine." })), faults: [], ready: true, why: "", ...(drawings ? { drawings } : {}) });
  assert.equal(final.musts(final.readReport(answer([{ number: 1, looksLike: "a red blob", clear: false }]), 6, drawn)), 1); assert.match(final.readReport(answer([{ number: 1, looksLike: "a red blob", clear: false }]), 6, drawn).faults[0].what, /wool sock can't be recognised. It looks like a red blob/); assert.equal(final.musts(final.readReport(answer([{ number: 1, looksLike: "a sock", clear: true }]), 6, drawn)), 0);
  assert.equal(final.readReport(answer(null), 6, drawn), null, "unanswered is unchecked"); assert.equal(final.musts(final.readReport(answer(null), 6)), 0, "nothing drawn, nothing to name");
});

test("she is told the principles and no style, and new footage puts the product in its place", () => {
  for (const prompt of [director.FILM_PROMPT, director.EDIT_PROMPT]) { assert.match(prompt, /Never lay it over footage/); assert.match(prompt, /the one a road sign would use/); assert.match(prompt, /One thing leads in every scene/); assert.match(prompt, /sits:"surface"/); }
  const shot = { ...films.tumble_dare.shots[0], showsProduct: true }; assert.match(makers.openingPrompt(shot, tumble), /its true size beside the hands and things around it/); assert.match(makers.shotPrompt(shot, tumble), /the same way up, closed, completely still/); assert.match(makers.LOOK_PROMPT, /plainly the wrong size/);
});

test("a cut-out has a smooth edge and brings no scrap of its old shadow, and a pale product loses nothing", () => {
  const w = 300, h = 400, cut = (inside, shadow) => { const px = new Uint8ClampedArray(w * h * 4); for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const i = (y * w + x) * 4, on = x >= 100 && x < 200 && y >= 60 && y < 340, dark = !on && y >= 325 && y < 350 && x >= 200 && x < 240 ? shadow : null; const fades = (x - 200) / 40, c = on ? inside : dark ? dark.map((value, n) => Math.round(value + ([235, 232, 228][n] - value) * fades)) : [235, 232, 228]; px.set([...c, 255], i); }
    const canvas = { width: w, height: h, getContext: () => ({ drawImage() {}, getImageData: () => ({ data: px }), putImageData() {} }) }; const out = cutOut({ width: w, height: h }, () => canvas); return out && { alpha: (x, y) => px[(y * w + x) * 4 + 3], colour: (x, y) => [...px.slice((y * w + x) * 4, (y * w + x) * 4 + 3)] }; };
  const orange = cut([224, 100, 27], [150, 122, 112]); assert.equal(orange.alpha(150, 200), 255); assert.deepEqual(orange.colour(150, 200), [224, 100, 27], "its own colours are untouched"); assert.equal(orange.alpha(210, 335), 0, "the tinted scrap is gone"); assert.equal(orange.alpha(150, 334), 255, "its base is whole");
  const edge = Array.from({ length: 8 }, (_, i) => orange.alpha(96 + i, 200)); assert.deepEqual(edge, [...edge].sort((a, b) => a - b), "one clean step outwards"); const grey = cut([120, 118, 116], [120, 118, 116]); assert.equal(grey, null, "a grey product that can't be told from its shadow is shown in its whole photo, never with a piece missing"); assert.equal(cut([120, 118, 116], null).alpha(150, 334), 255, "without one it is cut out as usual");
});

// The same rules for any product in any photo: [name, photo width, photo height, product left, top, width, height] in pixels, and the real thing's longest side in centimetres.
const GOODS = [["a tall bottle in a portrait photo", 864, 1152, 280, 120, 290, 920, 25], ["a wide pair of glasses in a landscape photo", 1500, 1000, 300, 380, 900, 260, 15], ["a square box far off centre in a square photo", 1200, 1200, 60, 700, 320, 320, 12], ["a slim pencil that fills its photo", 400, 1600, 150, 20, 90, 1560, 19], ["a sofa in a very wide photo", 2000, 700, 500, 250, 1200, 380, 220]];
const shapeFor = ([, W, H, x, y, w, h]) => ({ clips: {}, product: { aspect: H / W, inside: [(x / W) * 100, (y / H) * 100, (w / W) * 100, (h / H) * 100] } });
const SQUARE = "M0 0 H100 V100 H0 Z", BAR = "M0 45 H100 V55 H0 Z", goods = (over = {}) => ({ kind: "picture", asset: "product", cutout: true, x: 50, y: 50, w: 20, ...over });

test("any product, any photo: its size on screen is its own, and 'large' suits its shape", () => {
  for (const item of GOODS) {
    const shape = shapeFor(item), [w, h] = layout.largeEnough("9:16", shape.product), said = (over) => layout.compositionProblems(made([[goods(over)]]), shape).join(" ");
    assert.ok(Math.abs(h / w - item[6] / item[5]) < 0.01, item[0]); assert.ok(w <= 42.01 && h <= 55.2, `${item[0]}: ${w} by ${h}`); assert.equal(said({ w: w + 0.5 }), "", item[0]); assert.match(said({ w: w * 0.7 }), /never shown whole and larger/, item[0]);
    assert.equal(said({ w: w * 0.6, keys: [{ t: 0, scale: 1 }, { t: 1, scale: 1.8 }] }), "", "growing counts"); assert.match(said({ w: w + 0.5, x: 0 }), /never shown whole/, "half off the frame isn't whole");
  }
});

test("any product, any photo: things drawn beside it are in proportion, or wrong on purpose", () => {
  for (const item of GOODS) {
    const shape = shapeFor(item), [w, h] = layout.largeEnough("9:16", shape.product), long = Math.max(w, h), cm = item[7], other = { kind: "drawing", d: SQUARE, x: 50, y: 80, w: 40, fill: "ink", shows: "a crate", cm: (40 / long) * cm }, film = (over = {}, size = 1, productCm = cm) => made([[goods({ w: w * size }), { ...other, ...over }], [goods({ w: w + 1 })]], { productCm });
    const firm = (one) => layout.outOfProportion(one, shape), soft = (one) => layout.compositionProblems(one, shape).join(" ");
    assert.deepEqual(firm(film()), [], item[0]); assert.equal(soft(film()), "", item[0]); assert.match(firm(film({}, 0.4)).join(" "), new RegExp(`beside a crate the product looks far too small.*about ${Math.round(long)} on its longest side there, not ${Math.round(long * 0.4)}`), item[0]); assert.match(firm(film({ cm: other.cm * 3 }, 1)).join(" "), /far too large/, item[0]);
    assert.match(soft(film({}, 0.6)), /far too small/, "a smaller slip is said, not refused"); assert.deepEqual(firm(film({}, 0.6)), []); assert.deepEqual(firm(film({ rotate: 90 }, 1)), [], "turning a thing doesn't change its size"); assert.equal(soft(film({ cm: 0 }, 0.4)), "", "a joke stays a joke"); assert.match(soft(film({ cm: undefined })), /a crate is drawn beside the product. Give productCm/);
  }
  assert.match(director.bindingProblems(made([[goods({ w: 6 }), { kind: "drawing", d: BAR, x: 50, y: 80, w: 60, fill: "ink", shows: "a laptop", cm: 33 }]], { productCm: 25 }), tumble).join(" "), /far too small/, "such a plan isn't filmed"); assert.deepEqual(layout.outOfProportion(made([[{ kind: "drawing", d: SQUARE, x: 50, y: 50, w: 40, fill: "ink", shows: "a crate", cm: 40 }]]), { clips: {} }), [], "no product, nothing to compare");
});

test("any product, any photo: a pointer ends on the part it names, however the product is turned", () => {
  for (const item of GOODS) for (const rotate of [0, 90, 180, 37]) {
    const shape = shapeFor(item), [w, h] = layout.largeEnough("9:16", shape.product), a = (rotate * Math.PI) / 180, T = layout.tall("9:16"), lx = 0.3 * w, ly = -0.4 * h, spot = [50 + lx * Math.cos(a) - ly * Math.sin(a), 50 + ((lx * Math.sin(a) + ly * Math.cos(a)) / T) * 100];
    const film = (dx, dy, over = {}) => made([[goods({ w: w + 0.01, rotate, ...over }), { kind: "drawing", d: "M50 50 L95 50 L100 20", x: spot[0] + dx, y: spot[1] + (dy / T) * 100, w: 30, stroke: "accent", shows: "mark", pointsTo: [80, 10] }]]), said = (one) => layout.compositionProblems(one, shape).filter((line) => /pointer/.test(line)).join(" ");
    assert.equal(said(film(0, 0)), "", `${item[0]} at ${rotate}`); assert.match(said(film(-9, 6)), /pointer ends at x -?\d+, y -?\d+, but the spot it names on the product is at x/, `${item[0]} at ${rotate}`);
    const put = layout.place(film(-9, 6), shape); assert.match(put.moved.join(" "), /pointer now ends on the spot/); assert.equal(said(put.production), "", `${item[0]} at ${rotate}, put right`); assert.doesNotMatch(layout.place(film(0, 0), shape).moved.join(" "), /pointer/, "one that is right is left alone");
  }
  const shape = shapeFor(GOODS[0]), stray = made([[goods({ w: 22 }), words("Sealed lid", 5, 14, { x: 78 }), { kind: "drawing", d: "M100 0 L100 40 L20 100", x: 80, y: 22, w: 40, stroke: "accent", shows: "mark" }]]); assert.match(layout.compositionProblems(stray, shape).join(" "), /name the spot with pointsTo/, "as in the second bottle film");
});

test("a cut-out loses the empty space around it, so nothing else has to know how the photo was taken", () => {
  const w = 60, h = 90, px = new Uint8ClampedArray(w * h * 4); for (let y = 20; y < 70; y += 1) for (let x = 40; x < 52; x += 1) px[(y * w + x) * 4 + 3] = 255; px[3] = 30; // A faint speck in the corner isn't the product.
  assert.deepEqual([...filled(px, w, h)], [40, 20, 12, 50]); assert.equal(filled(new Uint8ClampedArray(16), 2, 2), null);
  let drew = null; const cut = { width: w, height: h, getContext: () => ({ getImageData: () => ({ data: px }) }) }, out = trimmed(cut, (width, height) => ({ width, height, getContext: () => ({ drawImage: (...args) => { drew = args.slice(1); } }) })); assert.deepEqual([out.width, out.height], [12, 50]); assert.deepEqual(drew, [40, 20, 12, 50, 0, 0, 12, 50]);
});
