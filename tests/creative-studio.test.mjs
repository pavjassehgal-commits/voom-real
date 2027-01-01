// Creative Studio (staging only): the director's work is checked by code, the
// edit follows the real voice, and nothing paid is sent without a budget and an
// operator's approval of that exact plan. Real migrations, no provider.
// None of this says whether a film is any good: only people can.
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test, { after } from "node:test";
import { pgrest } from "./helpers/pgrest-lite.mjs";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";
import { importApp, react, renderToStaticMarkup } from "./helpers/rendered-surface.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const language = await importApp("lib/creative/studio/language.ts");
const { SAMPLES } = await importApp("lib/creative/studio/samples.ts");
const { STUDIO_BRIEFS, studioBrief, NO_WISH } = await importApp("lib/creative/studio/briefs.ts");
const director = await importApp("lib/creative/studio/director.ts");
const variety = await importApp("lib/creative/studio/variety.ts");
const sound = await importApp("lib/creative/studio/sound.ts");
const makers = await importApp("lib/creative/studio/makers.ts");
const runner = await importApp("lib/creative/studio/runner.ts");
const { simulatedDirector } = await importApp("lib/creative/studio/simulate.ts");
const { loadFilmView, loadStudioHome } = await importApp("lib/creative/studio/views.ts");
const layout = await importApp("lib/creative/studio/layout.ts");
const footage = await importApp("lib/creative/studio/footage.ts");
const { RECORDED } = await importApp("lib/creative/studio/recorded.ts");
const final = await importApp("lib/creative/studio/final.ts");
const { writeMp4 } = await importApp("lib/creative/studio/mp4.ts");
const { movieSeconds, slowPictures } = await importApp("lib/creative/studio/slow.ts");
const { materialProblems } = await importApp("lib/creative/studio/browser.ts");
const { MediaError } = await importApp("lib/media/types.ts");
const { AiError } = await importApp("lib/ai/index.ts");

const films = Object.fromEntries(Object.entries(SAMPLES).map(([name, sample]) => [name, language.productionSchema.parse(sample.production)]));
const tumble = studioBrief("tumble"), copy = (value) => structuredClone(value), seen = copy(RECORDED["tumble_lite.mp4"]);

/* ── The director ── */
test("every sample meets the same rules the live director is held to", () => {
  for (const [name, sample] of Object.entries(SAMPLES)) assert.deepEqual(director.filmProblems(films[name], studioBrief(sample.brief), []), [], name);
  assert.deepEqual(new Set(Object.values(films).map((film) => film.register)), new Set(language.REGISTERS), "all six styles are covered");
});

test("invented facts, fake customers, banned words and forbidden things are caught", () => {
  const change = (edit) => { const film = copy(films.tumble_dare); edit(film); return director.bindingProblems(film, tumble).join(" "); };
  assert.match(change((film) => { film.shots[0].lines = ["Now 40% off for you."]; }), /40%.*not supplied/);
  assert.match(change((film) => { film.shots[0].lines = ["I've been using this for a year."]; }), /real customer/);
  assert.match(change((film) => { film.shots[0].lines = ["This is a game-changer."]; }), /banned word/);
  assert.match(change((film) => { film.shots[0].showsProduct = false; }), /copied from the real photo/);
  assert.match(change((film) => { film.shots[0].place = "On a mountain at dawn"; }), /owner's rule/);
  assert.match(change((film) => { film.shots[0].person = "A teenager in a hoodie"; }), /invented adults/);
});

test("a film that looks like a recent one is sent back; the samples are not alike", () => {
  const signatures = Object.values(films).map(variety.signature);
  assert.match(variety.repeatProblem(films.plain_nothing, signatures), /recently/);
  signatures.forEach((a, i) => signatures.slice(0, i).forEach((b) => assert.ok(variety.alike(a, b) < variety.TOO_ALIKE, `${a.title} / ${b.title}`)));
});

const pitch = (over = []) => ({ customerTruth: "They already lost a laptop to a bottle.", routes: [["a", "humorous", "Someone pours a bottle over their own laptop and nothing happens"], ["b", "minimalist", "One orange circle sits still while the frame turns upside down"], ["c", "maximalist", "Every spilled drink in history arrives at once in giant type"], ["d", "cinematic", "Night train, sleeping passenger, bag tipping slowly from the rack"]].map(([id, register, idea], i) => ({ id, name: `Film ${id}`, register, idea, opening: `${idea.split(" ").slice(-3).join(" ")} first`, ending: "The bottle", whyThem: "Only they make one bottle", film: "none", ...over[i] })) });
const scripted = (answers) => { const asked = []; return { asked, structured: async (request) => { asked.push(request); const answer = answers.shift(); if (answer instanceof Error) throw answer; return request.parse(copy(answer)); } }; };
const pick = { pick: "a", why: "It is the only one where something happens.", better: ["Cut the first beat."] };

test("the director pitches, is judged separately, writes, and is told exactly what to fix", async () => {
  const bad = copy(films.tumble_dare); bad.shots[0].lines = ["Now 40% off."];
  const ai = scripted([pitch([{}, { register: "humorous" }, { register: "humorous" }, { register: "humorous" }]), pitch(), pick, bad, films.tumble_dare]);
  const result = await director.direct(ai, tumble, NO_WISH, []);
  assert.deepEqual(ai.asked.map((request) => request.usage.operationType), ["studio_pitch", "studio_pitch", "studio_choice", "studio_film", "studio_film"]);
  assert.match(ai.asked[1].messages[1].content, /fewer than three registers/); assert.match(ai.asked[4].messages[1].content, /40%/);
  assert.deepEqual(result.problems, []); assert.equal(result.production.title, films.tumble_dare.title);
  assert.ok(ai.asked.every((request) => request.maxAttempts === 1 && request.retryUncertain === false), "one paid attempt a request");
  for (const text of ai.asked.map((request) => JSON.stringify(request.messages))) assert.ok(!text.includes(films.tumble_object.idea), "the samples are never shown to the live director");
});

test("an answer that arrives broken is asked for again, within six requests", async () => {
  const broken = new AiError("malformed_response", "x"), ai = scripted([broken, pitch(), broken, pick, broken, films.tumble_dare]), result = await director.direct(ai, tumble, NO_WISH, []);
  assert.equal(result.requests, 6); assert.deepEqual(result.problems, []);
  assert.match(ai.asked[1].messages[1].content, /answerFormat/); assert.ok(ai.asked.every((request) => request.jsonSchema === undefined));
  await assert.rejects(director.direct(scripted([broken, broken]), tumble, NO_WISH, []), { code: "pitch_unusable" });
  const wordy = pitch(); wordy.routes[0].idea = `${wordy.routes[0].idea}. ${"Then more happens. ".repeat(30)}`; assert.equal((await director.direct(scripted([wordy, pick, films.tumble_dare]), tumble, NO_WISH, [])).requests, 3);
});

test("three bad versions end with the problems reported, and unusable ones stop", async () => {
  const bad = copy(films.tumble_dare); bad.shots[0].lines = ["Now 40% off."];
  const kept = await director.direct(scripted([pitch(), pick, bad, bad, bad]), tumble, NO_WISH, []);
  assert.match(kept.problems.join(" "), /40%/);
  await assert.rejects(director.direct(scripted([pitch(), pick, {}, {}, {}]), tumble, NO_WISH, []), { code: "film_unusable" });
});

test("what the owner asks for is binding", () => {
  const routes = pitch().routes;
  assert.match(director.pitchProblems(routes, { ...NO_WISH, register: "cinematic" }).join(" "), /asked for cinematic/);
  assert.match(director.pitchProblems(routes, { ...NO_WISH, people: "yes" }).join(" "), /person speaking/);
  assert.match(director.pitchProblems(routes.map((route) => ({ ...route, film: "speaking" })), { ...NO_WISH, people: "no" }).join(" "), /nobody/);
  assert.equal(runner.cleanWish({ register: "beige" }), null); assert.deepEqual(runner.cleanWish({}), NO_WISH);
});

/* ── The product, the footage and the words ── */
const still = (action, over = {}) => { const film = copy(films.tumble_dare); Object.assign(film.shots[0], { action, showsProduct: true }, over); return director.productProblems(film, tumble); };
test("a plan that would move the product on camera, or invent it, can't be filmed", () => {
  for (const action of ["She shakes the bottle hard over the sink", "They drop it in head first", "She lifts the bottle and unscrews the lid", "He tips it over the shirt", "One hand pours from the bottle", "The bottle spins slowly", "She carries the open bottle past the lens"]) assert.equal(still(action).length, 1, action);
  for (const action of ["The bottle stands beside her. She turns to the camera and raises an eyebrow", "She holds the bottle still, without shaking or opening it", "She opens the laptop. The bottle stands next to it, label to the lens"]) assert.deepEqual(still(action), [], action);
  assert.equal(still("The bottle stands still", { framing: "Close on the bottle as it rotates" }).length, 1, "framing counts too");
  const cafe = copy(films.tumble_dare); cafe.shots[0].showsProduct = true; assert.match(director.productProblems(cafe, studioBrief("cafe")).join(" "), /no photo/);
});

test("a cut may only show footage that was checked and found right", () => {
  const own = { ritual1: RECORDED["ritual1.mp4"], ritual2: RECORDED["ritual2.mp4"], bag: RECORDED["bag.mp4"] }, first = footage.cutProblems(films.sink_shake, own), second = language.productionSchema.parse(SAMPLES.sink_shake.recut);
  assert.ok(first.filter((problem) => problem.kind === "product").length > 8); assert.equal(first.filter((problem) => problem.kind === "missing").length, 2); assert.ok(first.some((problem) => problem.kind === "glitch"));
  assert.deepEqual(director.editProblems(second, tumble, own), [], "the second cut uses only what is right"); assert.ok(second.scenes.some((scene) => scene.layers.some((item) => item.kind === "clip" && !item.seen)), "and keeps the voice");
  assert.ok(footage.cutProblems(films.tumble_dare, {}).every((problem) => problem.kind === "unchecked"), "an unchecked clip is never assumed good"); assert.ok(footage.cutProblems(films.tumble_dare, {}).length);
  const gap = copy(seen); gap.product = gap.product.slice(0, 1); assert.match(footage.cutProblems(films.tumble_dare, { car: gap }).map((problem) => problem.text).join(" "), /nobody checked/);
  // The café clip of 30 December 2026: a word was reported in background noise, and the film was refused for it again and again.
  const cafe = copy(films.tumble_dare), used = cafe.scenes.flatMap((scene) => scene.layers).find((item) => item.kind === "clip"); cafe.scenes = [{ ...cafe.scenes[0], seconds: 2, layers: [{ ...used, clip: "own_bar", from: 0, start: 0, end: undefined, volume: 1, lines: ["Hello"] }] }];
  const noisy = { ...copy(seen), product: [], glitches: [], moments: [], said: [{ line: "Hello", from: 0.5, to: 1.2, whole: true }] }, room = { own_bar: [{ start: 1.6, end: 4 }] };
  const doubted = footage.onlyHeard(noisy, room.own_bar), sure = footage.onlyHeard(noisy, [{ start: 0.4, end: 1.3 }]); assert.deepEqual(doubted.said, []); assert.equal(sure.said.length, 1); assert.deepEqual(footage.describeFootage({ own_bar: doubted })[0].said, []);
  assert.match(footage.cutProblems(cafe, { own_bar: doubted }).map((problem) => problem.text).join(" "), /nothing is heard there/, "caught while planning"); assert.deepEqual(footage.speechProblems(cafe, footage.speaking(room, { own_bar: sure })), [], "chatter behind the owner's clip isn't a cut-off word");
  cafe.scenes[0].layers[0].lines = []; assert.ok(footage.speechProblems(cafe, room).length); assert.deepEqual(footage.speechProblems(cafe, footage.speaking(room, { own_bar: doubted })), []); assert.deepEqual(footage.cutProblems(cafe, { own_bar: doubted }), [], "the sound of the room may be used");
  const cutIn = copy(seen); cutIn.said[0].whole = false; assert.match(footage.cutProblems(films.tumble_dare, { car: cutIn }).map((problem) => problem.text).join(" "), /cut off or garbled/);
  const clipped = copy(films.tumble_dare); clipped.scenes[6].seconds = 1; assert.ok(footage.speechProblems(clipped, { car: [{ start: 5.82, end: 7.66 }] }).length, "a voice stopped mid-sentence is caught");
});

test("words are moved off faces, products and the phone app's buttons, and only when they have to be", () => {
  const facts = (name) => footage.factsFrom({ ...director.ownReviews(studioBrief(SAMPLES[name].brief)), ...Object.fromEntries(Object.entries(SAMPLES[name].files.clips).map(([id, file]) => [id, RECORDED[file]])) }, studioBrief(SAMPLES[name].brief).assets.productShape);
  assert.ok(layout.layoutProblems(films.sink_shake, facts("sink_shake")).filter((problem) => /face/.test(problem)).length >= 6, "the first real film did cover the face");
  for (const name of Object.keys(films)) { const placed = layout.place(films[name], facts(name)); assert.deepEqual(placed.problems, [], name); }
  const quiet = layout.place(films.stitch_rip, facts("stitch_rip")); assert.deepEqual(quiet.production, films.stitch_rip, "a clear layout is left exactly as it was directed");
  // The new place depends on where the words were: nothing is sent to one fixed spot.
  const film = copy(films.sink_shake), at = [17, 40, 70].map((y) => { film.scenes[7].layers[1].y = y; return layout.place(film, facts("sink_shake")).production.scenes[7].layers[1].y; }); assert.ok(new Set(at.map(Math.round)).size > 1, at.join());
  const covered = language.productionSchema.parse(SAMPLES.sink_shake.recut); covered.scenes[6].layers[1].y = 30; assert.match(layout.layoutProblems(covered, facts("sink_shake")).join(" "), /product picture covers a face/);
});

test("missing, frozen, misshapen or over-enlarged material stops the film", () => {
  const good = { car: { width: 720, height: 1280, seconds: 8 } }, photo = { product: { width: 864, height: 1152 } }, found = (clips, pictures = photo, film = films.tumble_dare) => materialProblems(film, clips, pictures).join(" ");
  assert.equal(found(good), ""); assert.match(found({}), /is missing/); assert.match(found(good, {}), /product picture is missing/);
  assert.match(found({ car: { ...good.car, seconds: 3 } }), /freeze/); assert.match(found({ car: { ...good.car, width: 1280 } }), /shape/); assert.match(found({ car: { width: 180, height: 320, seconds: 8 } }), /blurry/);
});

/* ── Sound and edit ── */
test("music is made from the film itself, without clipping, and the edit follows the voice", () => {
  for (const film of [films.plain_nothing, films.stitch_rip]) {
    const track = sound.composeSound(film), peak = track.left.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    assert.ok(Math.abs(track.left.length / sound.RATE - language.duration(film)) < 0.1); assert.ok(peak > 0.05 && peak <= 1, String(peak)); assert.ok(track.left.every(Number.isFinite));
  }
  const voice = new Float32Array(sound.RATE * 8), hum = (from, to) => { for (let i = from * sound.RATE; i < to * sound.RATE; i += 1) for (let h = 1; h < 6; h += 1) voice[i] += (0.2 / h) * Math.sin((2 * Math.PI * 140 * h * i) / sound.RATE); };
  hum(1, 2.5); hum(4, 6);
  const heard = sound.speech(voice);
  assert.equal(heard.length, 2); assert.ok(Math.abs(heard[0].start - 1) < 0.2 && Math.abs(heard[1].end - 6) < 0.25, JSON.stringify(heard));
});

test("the product is never stretched, whatever box the director gives it", async () => {
  const { createRenderer } = await importApp("lib/creative/studio/draw.ts"), drawn = [], photo = { width: 864, height: 1152 };
  const known = { drawImage(source, ...at) { if (source === photo) drawn.push(at.slice(-2)); }, measureText: () => ({ width: 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }) };
  const context = () => new Proxy({ ...known }, { get: (store, key) => store[key] ?? (() => ({ addColorStop() {} })), set: (store, key, value) => { store[key] = value; return true; } });
  const film = copy(films.tumble_object); film.scenes = film.scenes.slice(0, 1); film.scenes[0].layers = [{ kind: "picture", asset: "product", cutout: true, x: 50, y: 50, w: 46, h: 92, start: 0, enter: "cut" }];
  const canvas = (width, height) => ({ width, height, getContext: context });
  createRenderer(language.productionSchema.parse(film), { product: photo, productCutout: photo, words: [], clip: () => null, fonts: { bricolage: "a", dm_sans: "a", public_sans: "a", plex_mono: "a" } }, canvas).frame(context(), 0.5);
  assert.ok(drawn.length); for (const [w, h] of drawn) assert.ok(Math.abs(w / h - 0.75) < 0.001, `${w}x${h}`);
});

/* ── Filming ── */
const shot = films.tumble_dare.shots[0];
test("prompts carry the exact words and protect the product; prices follow the published rates", () => {
  const film = makers.shotPrompt(shot, tumble), opening = makers.openingPrompt({ ...shot, showsProduct: true }, tumble);
  for (const said of shot.lines) assert.ok(film.includes(`"${said}"`)); assert.match(film, /No music/); assert.match(opening, /exact product from the reference photo/); assert.match(opening, /No mountains/);
  assert.equal(makers.VIDEO_MODELS.lite, "google/veo-3.1-lite"); assert.equal(makers.filmReserve({ maker: "speaking", seconds: 8 }, "lite"), 0.42); assert.equal(makers.filmReserve({ maker: "speaking", seconds: 8 }, "fast"), 0.84);
  assert.throws(() => makers.directorConfig({ STUDIO_DIRECTOR_MODEL: "x/y" }), AiError);
});

test("sound and exact length reach the video request only when the Studio asks", async () => {
  const { createVideoProvider } = await importApp("lib/media/video-provider.ts"), { createMediaProvider } = await importApp("lib/media/index.ts"), original = globalThis.fetch, bodies = [];
  const config = { provider: "openrouter", apiKey: "test", baseUrl: "https://openrouter.ai/api/v1", model: "google/veo-3.1-lite", durationSeconds: 8, requestTimeoutMs: 5000, resolution: "720p" };
  globalThis.fetch = async (url, init = {}) => { if (init.body) bodies.push(JSON.parse(init.body)); return String(url).endsWith("/videos/models") ? new Response(JSON.stringify({ data: [{ id: "google/veo-3.1-lite", supported_durations: [4, 6, 8], supported_resolutions: ["720p"], supported_aspect_ratios: ["9:16"], supported_frame_images: ["first_frame"] }] }), { status: 200, headers: { "content-type": "application/json" } }) : new Response("{}", { status: 400 }); };
  try {
    const opening = { bytes: new Uint8Array(4), mimeType: "image/png", extension: "png", name: "o.png", url: "https://example.invalid/o.png" };
    for (const audio of [true, undefined]) await createVideoProvider({ ...config, ...(audio ? { audio } : {}) }).createVideoJob({ prompt: "p", aspectRatio: "9:16", durationSeconds: 8, name: "n", referenceImage: opening }).catch(() => {});
    const picture = createMediaProvider({ provider: "openrouter", apiKey: "test", baseUrl: "https://openrouter.ai/api/v1", model: "m", requestTimeoutMs: 5000 });
    await picture.generateImage({ prompt: "p", aspectRatio: "9:16", references: [{ bytes: new Uint8Array([1, 2]), mimeType: "image/png" }] }).catch(() => {}); await picture.generateImage({ prompt: "p", aspectRatio: "9:16" }).catch(() => {});
  } finally { globalThis.fetch = original; }
  const videos = bodies.filter((body) => "generate_audio" in body), pictures = bodies.filter((body) => !("generate_audio" in body));
  assert.ok(videos.some((body) => body.generate_audio === true && body.duration === 8)); assert.ok(videos.some((body) => body.generate_audio === false));
  assert.equal(pictures[0]?.input_references?.[0]?.image_url.url, "data:image/png;base64,AQI="); assert.ok(pictures.length > 1 && !("input_references" in pictures.at(-1)), "customers' pictures are requested as before");
});

/* ── Database and runner ── */
const lite = await createSupabaseLite(), db = lite.db; after(() => db.close()); await db.exec("update creative_studio_switch set stopped=false,reason='test'");
const ACTOR = "dddddddd-0000-4000-8000-000000000001", ON = { VOOM_CREATIVE_LAB_ENABLED: "true", VERCEL_ENV: "preview", NEXT_PUBLIC_SUPABASE_URL: "https://staging.example.invalid" };
const PAID = { ...ON, VOOM_CREATIVE_LAB_PAID_ENABLED: "true", STUDIO_DIRECTOR_MODEL: "x/y", STUDIO_REVIEWER_MODEL: "x/z", MEDIA_PROVIDER: "openrouter", VIDEO_PROVIDER: "openrouter", OPENROUTER_API_KEY: "x" };
const png = new Uint8Array((() => { const b = Buffer.alloc(200); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(1080, 16); b.writeUInt32BE(1920, 20); return b; })());
const mp4 = new Uint8Array(readFileSync(new URL("./helpers/synthetic-reel.mp4", import.meta.url))), stored = new Map([["samples/tumble_product.jpg", png]]);
const storage = { from: (bucket) => ({ upload: async (path, bytes) => { assert.equal(bucket, "creative-lab"); stored.set(path, bytes); return { data: {}, error: null }; }, download: async (path) => (stored.has(path) ? { data: new Blob([stored.get(path)]), error: null } : { data: null, error: {} }), createSignedUploadUrl: async (path) => ({ data: { signedUrl: `https://example.invalid/put/${path}` }, error: null }), createSignedUrl: async (path) => ({ data: { signedUrl: `https://example.invalid/${path}` }, error: null }) }) };
const admin = { ...pgrest(db), storage }; let clock = Date.now();
const refuse = () => { throw new Error("a simulated film touched a provider"); }, deps = (over = {}) => ({ admin, env: ON, now: () => clock, director: refuse, makers: refuse, allowance: async () => null, balance: async () => 20, ...over });
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0], until = async (d, id) => { for (let i = 0; i < 40; i += 1) { const { stage, paused, needs } = await runner.advanceProduction(d, id); if (needs) { await page(d, id, needs); continue; } if (paused) return "paused"; if (!["direct", "film", "review"].includes(stage)) return stage; } throw new Error("did not stop"); };
// What a browser would hand in: when each clip is heard to speak, and a film of the right length.
const filmOf = (seconds) => writeMp4({ width: 540, height: 960, fps: 30, avcC: new Uint8Array([1, 100, 0, 40, 255, 225, 0, 0, 1, 0, 0]), video: Array.from({ length: Math.round(seconds * 30) }, (_, i) => ({ data: new Uint8Array(40), key: i % 60 === 0, ticks: 1000 })) });
const page = async (d, id, needs, bytes) => { const view = await loadFilmView(id, d); if (needs === "listen") return runner.handIn(d, { id, heard: Object.fromEntries(view.production.shots.map((item) => [item.id, []])) }); await runner.copyAddress(d, { id, version: view.version }); stored.set(`studio/${id}/review-${view.version}.mp4`, bytes ?? filmOf(language.duration(view.production))); return runner.handIn(d, { id, version: view.version }); };
const start = (over = {}, env = ON) => runner.startProduction(deps({ env }), { briefKey: "tumble", mode: "simulated", wish: { register: "humorous" }, actor: ACTOR, ...over });

test("0129: only approved shots may appear in a new cut, and undo is complete", async () => {
  const other = await createSupabaseLite(); await other.db.exec(read("supabase/rollbacks/0134_creative_studio_posts.sql")); await other.db.exec(read("supabase/rollbacks/0133_creative_studio_pilot.sql")); await other.db.exec(read("supabase/rollbacks/0132_creative_studio_control.sql")); await other.db.exec(read("supabase/rollbacks/0131_creative_studio_customers.sql")); await other.db.exec(read("supabase/rollbacks/0130_creative_studio_final.sql")); await other.db.exec(read("supabase/rollbacks/0129_creative_studio_edit.sql"));
  assert.equal((await other.db.query("select (select count(*) from information_schema.columns where table_name='creative_studio_productions' and column_name='edit')::int + (select count(*) from pg_proc where proname='creative_studio_edit_guard')::int n")).rows[0].n, 0); await other.db.close();
});

test("0128: customers can reach nothing, a film only links to its own owner, and undo is complete", async () => {
  for (const role of ["anon", "authenticated"]) {
    for (const right of ["select", "insert", "update", "delete"]) assert.equal((await one(`select has_table_privilege('${role}','public.creative_studio_productions','${right}') p`)).p, false);
    assert.equal((await one(`select has_function_privilege('${role}','public.creative_studio_reserve_spend(uuid,numeric)','execute') p`)).p, false);
  }
  assert.equal((await one("select has_table_privilege('service_role','public.creative_studio_productions','delete') p")).p, false);
  assert.equal((await one("select relrowsecurity r from pg_class where relname='creative_studio_productions'")).r, true);
  assert.deepEqual((await db.query("select pg_get_constraintdef(c.oid) d from pg_constraint c join pg_class t on t.oid=c.conrelid where t.relname='creative_studio_productions' and c.contype='f'")).rows.map((row) => row.d), ["FOREIGN KEY (owner_user_id) REFERENCES auth.users(id) ON DELETE CASCADE"], "the only link is a customer's own film, which goes when their account goes");
  const other = await createSupabaseLite(); await other.db.exec(read("supabase/rollbacks/0134_creative_studio_posts.sql")); await other.db.exec(read("supabase/rollbacks/0133_creative_studio_pilot.sql")); await other.db.exec(read("supabase/rollbacks/0132_creative_studio_control.sql")); await other.db.exec(read("supabase/rollbacks/0131_creative_studio_customers.sql")); await other.db.exec(read("supabase/rollbacks/0130_creative_studio_final.sql")); await other.db.exec(read("supabase/rollbacks/0129_creative_studio_edit.sql")); await other.db.exec(read("supabase/rollbacks/0128_creative_studio.sql"));
  assert.equal((await other.db.query("select (select count(*) from pg_class where relname like 'creative_studio%')::int + (select count(*) from pg_proc where proname like 'creative_studio%')::int n")).rows[0].n, 0); await other.db.close();
});

test("a sample film goes from brief to ready without a provider, and waits for approval in between", async () => {
  const id = await start(); assert.equal(await until(deps(), id), "plan");
  let view = await loadFilmView(id, deps()); assert.deepEqual(view.problems, []); assert.equal(view.files, null); assert.equal(view.routes.length, 4); assert.ok(view.costs.lite < view.costs.fast);
  await assert.rejects(db.query("update creative_studio_productions set stage='film' where id=$1", [id]), /filming_approved/, "the database refuses filming nobody approved");
  await runner.approveFilming(deps(), { id, actor: ACTOR, choice: "lite" });
  await assert.rejects(db.query("update creative_studio_productions set direction='{}' where id=$1", [id]), /plan_is_approved/);
  assert.equal(await until(deps(), id), "ready"); view = await loadFilmView(id, deps());
  assert.match(view.files.clips[films.tumble_dare.shots[0].id], /samples\/tumble_lite\.mp4/); assert.match(view.files.product, /tumble_product/); assert.equal(view.reservedUsd, 0);
  await assert.rejects(db.query("update creative_studio_productions set stage='direct' where id=$1", [id]), /is_finished/);
  const drawn = await start({ wish: { register: "professional" } }); assert.equal(await until(deps(), drawn), "ready", "no footage, nothing to approve");
  const views = await importApp("components/admin/CreativeStudioViews.tsx"), home = await loadStudioHome(deps());
  assert.equal(home.films.length, 2); assert.ok(home.blockers.length > 0); assert.ok(typeof renderToStaticMarkup === "function" && react);
  assert.equal(typeof views.CreativeStudioFilm, "function");
});

test("it is refused in Production, for real accounts and without a sample", async () => {
  await assert.rejects(start({}, { ...ON, VERCEL_ENV: "production" }), { code: "unavailable" });
  await assert.rejects(start({ briefKey: "42162404-0000-4000-8000-000000000000" }), { code: "invalid" });
  await assert.rejects(start({ wish: { register: "cinematic" } }), { code: "no_sample" });
  assert.doesNotMatch(JSON.stringify(STUDIO_BRIEFS), /synra|@|https?:/i);
});

const fine = () => ({ by: "watched", areas: Object.fromEntries(final.AREAS.map((area) => [area, { ok: true, note: "" }])), faults: [] }), calls = { picture: 0, film: 0, look: 0 }, crew = (over = {}) => () => ({ picture: async ({ references }) => { calls.picture += 1; calls.product = references.length === 1; return { bytes: png, reportedCostUsd: 0.05 }; }, film: async ({ choice, shot: filmed }) => { calls.film += 1; calls.choice = choice; calls.seconds = filmed.seconds; return { providerJobId: "job" }; }, look: async ({ product, clip }) => { calls.look += 1; assert.ok(product && clip.length, "a clip is checked beside the real photo"); return { review: copy(seen), reportedCostUsd: 0.01 }; }, watch: async ({ film, seconds, product }) => { calls.watch = (calls.watch ?? 0) + 1; assert.ok(product && film.length && seconds > 3); return { report: fine(), reportedCostUsd: 0.05 }; }, poll: async () => ({ kind: "complete", media: { bytes: mp4, mimeType: "video/mp4" }, reportedCostUsd: 0.4 }), ...over });
const live = (over = {}) => deps({ env: PAID, director: () => simulatedDirector(tumble, "humorous", []), makers: crew(), ...over });
const budget = async (cap) => { await db.query("update creative_lab_budgets set closed_at=now() where closed_at is null"); await db.query("insert into creative_lab_budgets(cap_usd,brief_keys,approved_by,expires_at) values($1,'{tumble}','test owner',now()+interval '1 day')", [cap]); };
const paid = () => start({ mode: "paid" }, PAID);

test("real AI needs the switch and a budget, and spends no more than was set aside", async () => {
  await assert.rejects(start({ mode: "paid" }), { code: "paid_off" }); await assert.rejects(paid(), { code: "no_budget" });
  await budget(5); await db.query("delete from creative_studio_productions");
  const id = await paid(), d = live(); assert.equal(await until(d, id), "plan"); assert.equal(calls.picture + calls.film, 0, "nothing is filmed before approval");
  await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" }); assert.equal(await until(d, id), "ready");
  assert.deepEqual({ ...calls }, { picture: 1, film: 1, look: 1, watch: 1, product: true, choice: "lite", seconds: shot.seconds });
  const row = await one("select reserved_usd,reported_usd from creative_studio_productions where id=$1", [id]); assert.ok(Number(row.reported_usd) <= Number(row.reserved_usd)); assert.equal(Number(row.reported_usd), 0.51);
  await budget(0.35); const small = await paid(); assert.equal(await until(d, small), "failed"); assert.equal((await one("select error_code e from creative_studio_productions where id=$1", [small])).e, "budget_reached");
});

test("filming with an unknown outcome is never sent twice; a clear refusal pauses until someone says to go on", async () => {
  for (const [reason, stage] of [[new MediaError("timeout"), "uncertain"], [new MediaError("rejected"), "paused"]]) {
    await budget(5); await db.query("delete from creative_studio_productions"); calls.film = 0;
    const id = await paid(), d = live({ makers: crew({ film: async () => { calls.film += 1; throw reason; } }) }); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "fast" });
    assert.equal(await until(d, id), stage); const again = await runner.advanceProduction(d, id); assert.equal(again.paused ? "paused" : again.stage, stage); assert.equal(calls.film, 1);
    if (stage !== "paused") { await assert.rejects(runner.resumeFilming(live(), id), { code: "invalid" }); continue; }
    const pictures = calls.picture; await assert.rejects(runner.resumeFilming(live({ allowance: async () => 0.9 }), id), { code: "key_too_low" });
    await runner.resumeFilming(live(), id); assert.equal(await until(live(), id), "ready"); assert.deepEqual([calls.film, calls.picture], [2, pictures], "only the refused clip is sent again; its picture is kept");
    assert.equal(Number((await one("select reported_usd from creative_studio_productions where id=$1", [id])).reported_usd), 0.51, "the refused request is not counted as a cost");
  }
  await budget(5); await db.query("delete from creative_studio_productions"); const id = await paid(), d = live(); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" });
  await db.query("update creative_studio_productions set claimed_at=$2 where id=$1", [id, new Date(clock).toISOString()]); assert.equal((await runner.advanceProduction(d, id)).waiting, true); clock += 11 * 60_000;
  assert.equal((await runner.advanceProduction(d, id)).stage, "uncertain", "a request that died halfway may have been charged");
});

test("unusable footage becomes a new cut from what exists, never another take", async () => {
  await db.query("delete from creative_studio_productions"); await until(deps(), await start()); const id = await start(); assert.equal(await until(deps(), id), "plan");
  assert.equal((await loadFilmView(id, deps())).production.title, "The sink shake"); await runner.approveFilming(deps(), { id, actor: ACTOR, choice: "lite" }); assert.equal(await until(deps(), id), "ready");
  const view = await loadFilmView(id, deps()), row = await one("select direction,edit from creative_studio_productions where id=$1", [id]);
  assert.ok(view.recutWhy.length > 8); assert.deepEqual(view.looks.map((look) => [look.version, final.musts(look.report)]), [[1, 1], [2, 0]], "the noted fault is sent back, corrected and looked at again"); assert.equal(view.production.scenes[1].job, SAMPLES.sink_shake.recut.scenes[1].job); assert.deepEqual(row.edit.best.production.shots, row.direction.best.production.shots); assert.ok(view.files.reviews.ritual1);
});

test("the live director re-edits from the same budget; two bad cuts pause with every clip kept", async () => {
  const bad = copy(seen); bad.product = [{ from: 0, to: 8, state: "wrong", why: "the lid has no handle" }];
  const editor = (cut) => () => { const base = simulatedDirector(tumble, "humorous", []); return { structured: async (request) => { if (request.usage.operationType !== "studio_edit") return base.structured(request); calls.edits += 1; assert.match(request.messages[1].content, /no handle/); return request.parse(copy(cut)); } }; };
  const saved = copy(films.tumble_dare); saved.shots = []; for (const scene of saved.scenes) for (const item of scene.layers) if (item.kind === "clip") item.seen = false;
  for (const scene of saved.scenes) if (scene.layers.every((item) => item.kind === "clip" || item.kind === "text" || item.kind === "shape")) scene.layers.unshift({ kind: "picture", asset: "product", x: 50, y: 50, w: 100, h: 178, zoom: 2 });
  for (const [cut, end, edits] of [[saved, "ready", 1], [films.tumble_dare, "paused", 2]]) {
    await budget(5); await db.query("delete from creative_studio_productions"); Object.assign(calls, { film: 0, edits: 0, look: 0 });
    const id = await paid(), d = live({ director: editor(cut), makers: crew({ look: async () => { calls.look += 1; return { review: copy(bad), reportedCostUsd: 0.01 }; } }) }); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" });
    assert.equal(await until(d, id), end); assert.deepEqual([calls.film, calls.look, calls.edits], [1, 1, edits], "one take, one check");
    const view = await loadFilmView(id, d); assert.ok(view.reservedUsd >= 0.3 * edits); if (end === "paused") { assert.ok(view.refused.length); assert.ok(view.resumeUsd <= runner.FINISH + 0.31, "trying again pays for an edit, not a take"); assert.equal((await runner.advanceProduction(d, id)).paused, true); assert.equal(calls.edits, 2); }
  }
  const id = (await one("select id from creative_studio_productions limit 1")).id;
  await assert.rejects(db.query("update creative_studio_productions set edit=jsonb_set(edit,'{best,production,shots}','[]') where id=$1", [id]), /edit_changes_shots/, "the database refuses a new cut that changes what was filmed");
});

test("a film's clips can be checked and edited afresh, and nothing can be filmed", async () => {
  await budget(5); await db.query("delete from creative_studio_productions"); const id = await paid(), d = live(); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" }); assert.equal(await until(d, id), "ready");
  Object.assign(calls, { film: 0, picture: 0, look: 0 }); await assert.rejects(runner.recutProduction(live({ allowance: async () => 0.5 }), { id, actor: ACTOR }), { code: "key_too_low" });
  const again = await runner.recutProduction(d, { id, actor: ACTOR }), never = () => { throw new Error("filmed"); }; assert.notEqual(again, id); assert.equal(await until(live({ makers: crew({ film: never, picture: never }) }), again), "ready");
  assert.deepEqual([calls.film, calls.picture, calls.look], [0, 0, 1]); const row = await one("select shots,direction,requests from creative_studio_productions where id=$1", [again]); assert.ok(row.requests.every((request) => /^(check_|studio_edit|watch_film)/.test(request.step)));
  const sample = await start(); await until(deps(), sample); await assert.rejects(runner.recutProduction(d, { id: sample, actor: ACTOR }), { code: "invalid" });
});

test("the checker's answer becomes clip time, and anything it left out counts against the clip", async () => {
  const box = { left: 20, top: 10, right: 60, bottom: 50 }, answer = { faces: [{ from: 0, to: 6, box }], product: [{ from: 0, to: 11, state: "right", box }, { from: 12, to: 17, state: "wrong", why: "no handle", box }, { from: 18, to: 47, state: "right", box }], glitches: [], said: [{ line: "Hi.", from: 1, to: 2, whole: true }], moments: [{ number: 2, seen: true }] };
  const review = footage.readReview(answer, { seconds: 8, moments: ["one", "two"], times: 6 }), bad = footage.badSpans(review, true);
  assert.deepEqual(bad.map((span) => [Number(span.from.toFixed(2)), Number(span.to.toFixed(2))]), [[1.38, 3.45]]); assert.deepEqual(review.faces[0].box, [20, 10, 40, 40]); assert.deepEqual(review.moments.map((moment) => moment.seen), [false, true]);
  assert.equal(footage.readReview({ ...answer, product: undefined }, { seconds: 8, moments: [], times: 6 }), null); assert.ok(footage.badSpans(footage.readReview({ ...answer, product: answer.product.slice(0, 1) }, { seconds: 8, moments: [], times: 6 }), true).length, "a part nobody looked at");
  const { slowPictures } = await importApp("lib/creative/studio/slow.ts"); assert.equal(slowPictures(new Uint8Array(40)), null);
});

test("a check that fails or can't be read pauses the film; a plan that risks the product is refused on the server", async () => {
  for (const look of [async () => ({ review: null, reportedCostUsd: 0.01 }), async () => { throw new MediaError("timeout"); }]) {
    await budget(5); await db.query("delete from creative_studio_productions"); calls.film = 0; const id = await paid(), d = live({ makers: crew({ look }) }); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" });
    assert.equal(await until(d, id), "paused"); await runner.resumeFilming(live(), id); assert.equal(await until(live(), id), "ready"); assert.equal(calls.film, 1, "the clip is kept");
  }
  await db.query("delete from creative_studio_productions"); const id = await start(); await until(deps(), id);
  await db.query("update creative_studio_productions set direction=jsonb_set(direction,'{best,production,shots,0,action}','\"She shakes the bottle over her shirt\"') where id=$1", [id]);
  await assert.rejects(runner.approveFilming(deps(), { id, actor: ACTOR, choice: "lite" }), { code: "product_rule" }); assert.ok((await loadFilmView(id, deps())).binding.length);
});

test("a returning presenter is copied from their first shot; a different person is not", () => {
  const first = { ...shot, id: "one", person: "An adult in their thirties, short dark curly hair, round tortoiseshell glasses, charcoal jumper", place: "A small real kitchen in flat morning light" };
  const again = { ...first, id: "two", person: `The same ${first.person}`, showsProduct: true }, other = { ...first, id: "three", person: "A tall bearded man of sixty wearing a yellow raincoat", place: "A harbour wall" };
  assert.deepEqual(makers.sameCast(again, [first, again]), { shot: first, place: true }); assert.equal(makers.sameCast({ ...again, place: "The same kitchen. A tote bag and a laptop stand on the worktop" }, [first, again]).place, true); assert.equal(makers.sameCast(first, [first, again]), null); assert.equal(makers.sameCast(other, [first, other]), null);
  assert.match(makers.openingPrompt(again, tumble, { place: true }), /second reference photo.*same person.*same room/); assert.doesNotMatch(makers.openingPrompt(first, tumble), /earlier moment/);
});

test("filming is refused when the provider key can't cover the whole plan", async () => {
  await budget(5); await db.query("delete from creative_studio_productions"); calls.film = 0; const id = await paid(); await until(live(), id);
  await assert.rejects(runner.approveFilming(live({ allowance: async () => 2.8 }), { id, actor: ACTOR, choice: "lite" }), { code: "key_too_low" });
  await assert.rejects(runner.approveFilming(live({ allowance: async () => { throw new Error("x"); } }), { id, actor: ACTOR, choice: "lite" }), { code: "unavailable" });
  assert.equal(calls.film, 0); await runner.approveFilming(live({ allowance: async () => 3.3 }), { id, actor: ACTOR, choice: "lite" });
});

/* ── The last look ── */
const wrong = (over = {}) => ({ ...fine(), faults: [{ area: "story", from: 1, to: 2, what: "The bottle goes in lid up and comes out upside down.", must: true, fix: "Turn the photo.", ...over }] });
const again = (production) => () => { const base = simulatedDirector(tumble, "humorous", []); return { structured: async (request) => { if (request.usage.operationType !== "studio_edit") return base.structured(request); calls.edits = (calls.edits ?? 0) + 1; calls.asked = JSON.parse(request.messages[1].content); return request.parse(copy(production)); } }; };
const watchedRun = async (reports, production, over = {}) => {
  await budget(5); await db.query("delete from creative_studio_productions"); Object.assign(calls, { film: 0, picture: 0, watch: 0, edits: 0 }); const list = [...reports], look = { watch: async () => { calls.watch += 1; return { report: list.shift(), reportedCostUsd: 0.05 }; } };
  const id = await paid(), d = live({ director: again(production), makers: crew(look), ...over }); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" }); return { id, d, end: await until(d, id) };
};
const better = copy(films.tumble_dare); better.idea = "The corrected version of the same film.";

test("the finished film is watched, corrected from what exists and watched again", async () => {
  const { id, d, end } = await watchedRun([wrong(), fine()], better); assert.equal(end, "ready"); assert.deepEqual([calls.watch, calls.edits, calls.film], [2, 1, 1]);
  assert.equal(calls.asked.theFilmWasWatched, true); assert.match(calls.asked.whatIsWrong[0], /^Scene \d+, 1\.0–2\.0 s\. The bottle goes in lid up.*Turn the photo\./);
  const view = await loadFilmView(id, d); assert.equal(view.production.idea, better.idea); assert.deepEqual(view.looks.map((look) => look.report.faults.length), [1, 0]); assert.ok(view.reservedUsd <= view.costs.lite + 0.3 + runner.FINISH + 0.6);
  await assert.rejects(runner.handIn(d, { id, version: 2 }), { code: "invalid" });
});

test("a fault that won't go away stops the film; a correction that makes it worse is thrown away", async () => {
  const stubborn = await watchedRun([wrong(), wrong(), wrong()], better); assert.equal(stubborn.end, "paused"); assert.deepEqual([calls.watch, calls.edits, calls.film], [3, 2, 1]);
  const view = await loadFilmView(stubborn.id, stubborn.d); assert.match(view.refused[0].reason, /lid up/); assert.equal((await runner.advanceProduction(stubborn.d, stubborn.id)).paused, true); assert.equal(calls.edits, 2, "it doesn't go on by itself");
  const worse = await watchedRun([wrong({ must: false }), wrong(), wrong()], better); assert.equal(worse.end, "ready"); assert.equal((await loadFilmView(worse.id, worse.d)).production.idea, films.tumble_dare.idea);
});

test("what the page's own checks find is corrected before anyone is paid to watch", async () => {
  await budget(5); await db.query("delete from creative_studio_productions"); Object.assign(calls, { watch: 0, edits: 0 }); const id = await paid(), d = live({ director: again(better) }); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" });
  let step; do { step = await runner.advanceProduction(d, id); if (step.needs === "listen") await page(d, id, "listen"); } while (step.needs !== "render");
  await assert.rejects(runner.handIn(d, { id, version: 7 }), { code: "invalid" }); await assert.rejects(page(d, id, "render", filmOf(2)), { code: "invalid" }, "a film of the wrong length"); await assert.rejects(page(d, id, "render", new Uint8Array(500)), { code: "invalid" });
  await runner.handIn(d, { id, version: 1, problems: ["Scene 6: the product is cut off by a shape the same colour as the background."] }); assert.equal(calls.watch, 0);
  assert.equal(await until(d, id), "ready"); assert.deepEqual([calls.watch, calls.edits], [1, 1]); assert.equal((await loadFilmView(id, d)).looks[0].report.by, "checks");
});

test("a look that fails or runs out of budget pauses, and never passes the film", async () => {
  for (const [over, error] of [[{ makers: crew({ watch: async () => ({ report: null, reportedCostUsd: 0.05 }) }) }, "check_unreadable"], [{ makers: crew({ watch: async () => { throw new MediaError("timeout"); } }) }, "outcome_unknown"]]) { const { id, d, end } = await watchedRun([], better, over); assert.equal(end, "paused"); assert.equal((await loadFilmView(id, d)).refused[0].reason, error); await runner.resumeFilming(live(), id); assert.equal(await until(live(), id), "ready"); }
  await budget(5); await db.query("delete from creative_studio_productions"); const id = await paid(), d = live(); await until(d, id); await runner.approveFilming(d, { id, actor: ACTOR, choice: "lite" });
  let step; do { step = await runner.advanceProduction(d, id); if (step.needs === "listen") await page(d, id, "listen"); } while (step.needs !== "render"); await db.query("update creative_lab_budgets set reserved_usd=cap_usd where closed_at is null");
  assert.equal(await until(d, id), "paused"); await assert.rejects(db.query("update creative_studio_productions set stage='film' where id=$1", [id]), /review_is_last/);
});

test("the reviewer's answer: every area must be answered for, and slow time becomes film time", () => {
  const areas = final.AREAS.map((area) => ({ area, ok: true, note: "" })), answer = { areas, faults: [{ area: "picture", clock: "slow", from: 20, to: 24, what: "The bottle is cut off.", must: true, fix: "" }], ready: false, why: "Cut off." };
  assert.deepEqual([final.readReport(answer, 20).faults[0].from, final.readReport(answer, 20).faults[0].to], [5, 6]); assert.equal(final.readReport(answer, 20).areas.picture.ok, false);
  assert.equal(final.readReport({ ...answer, areas: areas.slice(1) }, 20), null); assert.equal(final.musts(final.readReport({ ...answer, faults: [] }, 20)), 1, "not ready always has a reason"); assert.equal(final.musts(final.readReport({ areas: areas.map((item) => ({ ...item, ok: item.area !== "sound" })), faults: [], ready: true }, 20)), 1);
  for (const word of ["mustAvoid", "lips", "lid", "music", "Never suggest filming"]) assert.ok(final.FINAL_PROMPT.includes(word)); assert.equal(movieSeconds(filmOf(6)), 6); assert.equal(movieSeconds(slowPictures(filmOf(6), 4)), 24);
});

test("a claim that footage is frozen is only set aside where it was measured to play", async () => {
  const { withMeasured, judge, compare } = await importApp("lib/creative/studio/movement.ts"), production = language.productionSchema.parse({ ...films.tumble_dare, shots: [], subtitles: { look: "none" }, scenes: [["type"], ["clip"], ["clip"]].map(([kind]) => ({ job: "One thing", seconds: 3, ground: { colour: "paper" }, layers: kind === "clip" ? [{ kind: "clip", clip: "own_bar", x: 50, y: 50, w: 100, from: 0 }] : [{ kind: "text", text: "Hello", x: 50, y: 50, size: 12 }] })) });
  const fault = (over = {}) => ({ area: "picture", from: 3, to: 9, what: "Both barista scenes are completely frozen single frames with zero motion.", must: true, fix: "", ...over }), report = (...faults) => ({ by: "watched", areas: { picture: { ok: false, note: "x" }, sound: { ok: true, note: "" } }, faults }), at = (...states) => states.map((state, n) => ({ scene: n + 2, clip: "own_bar", state, part: 9, along: null })), after = (faults, ...states) => withMeasured(report(...faults), production, at(...states));
  const plays = after([fault()], "moves", "moves"); assert.equal(final.musts(plays), 0); assert.equal(plays.areas.picture.ok, true); assert.equal(plays.disputed.length, 1, "the claim is kept on record");
  for (const states of [["moves", "unsure"], ["frozen", "moves"], ["moves"]]) assert.equal(final.musts(after([fault()], ...states)), 1, states.join()); assert.equal(final.musts(withMeasured(report(fault()), production, undefined)), 1, "nothing measured, nothing set aside");
  const quiet = after([fault()], "still", "moves"); assert.equal(final.musts(quiet), 0); assert.match(quiet.faults[0].what, /hardly moves here/); assert.equal(final.musts(after([fault({ from: 0, to: 2.9 })], "moves", "moves")), 0, "type stands still on purpose");
  for (const other of [{ area: "product" }, { area: "sound", what: "Loud static, frozen sound." }, { what: "The picture is frozen and the label is blurred." }, { what: "The cup is cut off." }]) assert.equal(final.musts(after([fault(other)], "moves", "moves")), 1, JSON.stringify(other)); assert.equal(final.musts(after([fault(), fault({ what: "Black bars at the sides." })], "moves", "moves")), 1, "its other faults still count");
  assert.equal(judge([]).state, "unsure"); assert.equal(judge([{ part: 0.1, along: 0 }]).state, "still"); assert.equal(judge([{ part: 9, along: 0.9 }, { part: 9, along: 0.1 }]).state, "frozen", "it stopped halfway"); assert.equal(judge([{ part: 9, along: 0.5 }]).state, "unsure");
  assert.ok(compare(Uint8Array.from([200, 9]), Uint8Array.from([50, 9]), Uint8Array.from([190, 9])).along > 0.9);
  const asked = JSON.parse(final.finalRequest(production, tumble, at("moves", "still"))); assert.deepEqual(asked.scenes.map((scene) => scene.footage), ["no footage", "plays", "plays, but hardly anything moves in it"]);
});

test("cut-off products, skipped numbers and a buried voice are found by code", () => {
  const scene = (layers, seconds = 2) => ({ job: "One thing", seconds, ground: { colour: "paper" }, layers }), photo = { kind: "picture", asset: "product", x: 50, y: 50, w: 82, h: 172, cutout: true }, word = (text, y, over = {}) => ({ kind: "text", text, x: 50, y, size: 12, ...over });
  const made = (...scenes) => language.productionSchema.parse({ ...films.tumble_dare, shots: [], subtitles: { look: "none" }, scenes }), shape = { clips: {}, product: tumble.assets.productShape };
  const cut = made(scene([photo, { kind: "shape", shape: "box", x: 50, y: 75, w: 100, h: 34, colour: "paper" }, word("Again.", 75)])); assert.ok(layout.layoutProblems(cut, shape).some((problem) => /cut off/.test(problem)));
  const placed = layout.place(cut, shape); assert.deepEqual(placed.problems, []); assert.ok(placed.moved.some((note) => /in front of a shape/.test(note)));
  assert.ok(layout.layoutProblems(made(scene([word("Hello", 50)])), shape).some((problem) => /never clearly seen/.test(problem)));
  const steps = (...numbers) => final.countProblems(made(...numbers.map((number) => scene([word(String(number), 20), word("Do", 60)])))); assert.match(steps(1, 2, 3, 4, 6)[0], /jumps from 4 to 6/); assert.deepEqual(steps(1, 2, 3), []); assert.deepEqual(steps(3, 9), []);
  const quiet = { left: new Float32Array(48000).fill(0.1), right: new Float32Array(48000).fill(0.1) }; assert.match(sound.soundProblems(films.tumble_dare, { ...quiet, voiceOver: 2 })[0], /hard to hear/); assert.deepEqual(sound.soundProblems(films.tumble_dare, { ...quiet, voiceOver: 14 }), []); assert.match(sound.soundProblems(films.tumble_dare, { left: new Float32Array(9), right: new Float32Array(9) })[0], /missing/);
  const heard = footage.withHeard({ ...seen, said: [{ line: "Hi.", from: 1.1, to: 2, whole: true }] }, [{ start: 1.6, end: 2.4 }]); assert.equal(heard.said[0].from, 1.6);
});

test("0130: undo is complete", async () => {
  const other = await createSupabaseLite(), before = async (database) => (await database.query("select md5(string_agg(prosrc, '' order by proname)) h from pg_proc where proname in ('creative_studio_edit_guard','creative_studio_reserve_spend')")).rows[0].h, now = await before(other.db);
  await other.db.exec(read("supabase/rollbacks/0130_creative_studio_final.sql")); assert.notEqual(await before(other.db), now); assert.equal((await other.db.query("select count(*)::int n from information_schema.columns where table_name='creative_studio_productions' and column_name='final'")).rows[0].n, 0); await other.db.close();
});

test("only the named customer files reach the Studio, and each of them checks the switch", () => {
  const walk = (dir) => readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(`${dir}/${entry.name}`) : /\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : []));
  const users = ["app", "lib", "components"].flatMap(walk).filter((file) => !file.startsWith("lib/creative/studio/") && /creative\/studio\//.test(read(file)));
  const staff = users.filter((file) => /admin/.test(file)), customers = users.filter((file) => !/admin/.test(file));
  assert.deepEqual(staff.sort(), ["app/admin/(console)/creative-studio/[productionId]/page.tsx", "app/admin/(console)/creative-studio/actions.ts", "app/admin/(console)/creative-studio/page.tsx", "components/admin/CreativeStudioForms.tsx", "components/admin/CreativeStudioViews.tsx"]);
  // The older engine's own files. They only ask whether it may start, and must not reach further into the Studio.
  const older = ["app/api/posts/[id]/generate/route.ts", "app/api/posts/[id]/generation/route.ts", "app/api/reels/produce/[actionId]/route.ts", "app/api/social-drafts/[id]/generation/route.ts", "lib/mara/video-service.ts", "lib/social/video-generation.ts", "lib/voom/workflow/actions-server.ts", "lib/voom/workflow/media.ts"]; for (const file of older) assert.deepEqual([...new Set([...read(file).matchAll(/creative\/studio\/([\w-]+)/g)].map((match) => match[1]))], ["engine"], file);
  assert.match(read("lib/mara/video-service.ts"), /export async function startVideoJob[\s\S]{0,1200}?refuseOlderEngine\(/, "the one door every older video goes through");
  assert.deepEqual(customers.filter((file) => !older.includes(file)).sort(), ["app/api/cron/creative-studio/route.ts", "app/api/voom/films/[id]/route.ts", "app/api/voom/films/clips/route.ts", "app/api/voom/films/route.ts", "app/app/(shell)/films/[id]/page.tsx", "app/app/(shell)/films/page.tsx", "app/app/(shell)/studio/page.tsx", "app/app/layout.tsx", "components/voom/films/FilmStart.tsx", "components/voom/films/FilmView.tsx", "components/voom/films/PostFilm.tsx"]);
  for (const file of customers.filter((name) => name.startsWith("app/") && !older.includes(name))) assert.match(read(file), /offersFilms\(|makesFilms\(|accessOf\(|forOwner\(|workOnNextFilm\(/, file);
  for (const file of ["customer-request.ts", "customer.ts"]) assert.match(read(`lib/creative/studio/${file}`), /accessOf\(/);
});

test("every Studio action has a plain label in the audit history", () => {
  const root = "app/admin/(console)/creative-studio", names = [...(read(`${root}/actions.ts`) + read(`${root}/page.tsx`) + read(`${root}/[productionId]/page.tsx`)).matchAll(/action: "(admin\.creative_studio\.\w+)"/g)].map((match) => match[1]);
  assert.equal(names.length, 15); for (const name of names) assert.ok(read("components/admin/TeamView.tsx").includes(`"${name}":`), name);
});
