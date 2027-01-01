// What the provider really answers, read from the wire: the account's balance, and the two kinds of "no money".
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";

const env = { VOOM_CREATIVE_LAB_ENABLED: "true", OPENROUTER_API_KEY: "test-key", MEDIA_PROVIDER: "openrouter", VIDEO_PROVIDER: "openrouter", STUDIO_REVIEWER_MODEL: "x/z", OPENROUTER_IMAGE_MODEL: "x/picture" };
Object.assign(process.env, env);
const makers = await importApp("lib/creative/studio/makers.ts"), funds = await importApp("lib/creative/studio/funds.ts"), { OpenAiCompatibleProvider } = await importApp("lib/ai/openai-compatible.ts"), { createVideoProvider } = await importApp("lib/media/video-provider.ts"), { createMediaProvider } = await importApp("lib/media/index.ts"), { saysHeld } = await importApp("lib/ai/held-credits.ts"), { writeMp4 } = await importApp("lib/creative/studio/mp4.ts");
const real = globalThis.fetch; afterEach(() => { globalThis.fetch = real; });
const answers = (...list) => { const seen = []; globalThis.fetch = async (url, init) => { seen.push({ url: String(url), headers: init?.headers, body: init?.body }); const next = list.length > 1 ? list.shift() : list[0]; return typeof next === "function" ? next(String(url)) : next.clone(); }; return seen; };
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const held = () => json({ error: { code: 402, message: "This request would exceed your available credits.", metadata: { limit_source: "openrouter_in_flight_budget", reason: "in_flight_budget_exhausted" } } }, 402, { "retry-after": "45" }), gone = () => json({ error: { code: 402, message: "Insufficient credits", metadata: { limit_source: "openrouter_credits" } } }, 402);

test("the balance is what was bought less what was used, and anything unclear is no answer", async () => {
  const seen = answers(json({ data: { total_credits: 50, total_usage: 48.51 } })); assert.ok(Math.abs(await makers.accountBalance(env) - 1.49) < 1e-9); assert.match(seen[0].url, /\/api\/v1\/credits$/); assert.equal(seen.length, 1);
  answers(json({ data: { total_credits: 5, total_usage: 6 } })); assert.equal(await makers.accountBalance(env), -1);
  for (const bad of [json({ error: {} }, 403), json({ data: { total_credits: 50 } }), json({ data: { total_credits: "50", total_usage: 1 } })]) { const asked = answers(bad); await assert.rejects(makers.accountBalance(env), /balance_unknown/); assert.equal(asked.length, 3, "asked three times"); }
});

test("which of the two it is comes from the provider's own marks", () => {
  for (const [marks, want] of [[{ source: "openrouter_in_flight_budget", reason: "in_flight_budget_exhausted" }, true], [{ source: "openrouter_credits" }, false], [{ source: "openrouter_credits", message: "in-flight requests" }, false], [{ source: "openrouter_key_limit" }, false], [{ source: "openrouter_in_flight_budget", reason: "weight_exceeds_budget" }, false], [{ message: "This request would exceed your available credits given your current in-flight requests." }, true], [{ message: "Insufficient credits" }, false], [{}, false]]) assert.equal(saysHeld(marks), want, JSON.stringify(marks));
});

test("every kind of request tells the two apart, with the wait that was asked for", async () => {
  const video = createVideoProvider({ provider: "openrouter", model: "x/v", apiKey: "k", baseUrl: "https://openrouter.ai/api/v1", resolution: "720p", durationSeconds: 8 }), models = json({ data: [{ id: "x/v", supported_durations: [8], supported_resolutions: ["720p"], supported_aspect_ratios: ["9:16"] }] });
  const picture = createMediaProvider({ provider: "openrouter", imageModel: "x/p", apiKey: "k", baseUrl: "https://openrouter.ai/api/v1" }), text = new OpenAiCompatibleProvider({ provider: "openrouter", apiKey: "k", baseUrl: "https://openrouter.ai/api/v1", model: "x/t" }), clip = writeMp4({ width: 720, height: 1280, fps: 30, avcC: Uint8Array.from([1, 100, 0, 40, 255, 225, 0, 0, 1, 0, 0]), video: Array.from({ length: 60 }, (_, n) => ({ data: Uint8Array.from([0, 0, 0, 1, 9]), key: n % 30 === 0, ticks: 1000 })) });
  const kinds = { film: () => video.createVideoJob({ prompt: "p", aspectRatio: "9:16", durationSeconds: 8, name: "n", orderKey: "voom-film-a-1" }), text: () => text.structured({ messages: [{ role: "user", content: "hi" }], parse: (x) => x }), look: () => makers.paidMakers().look({ prompt: "p", clip, seconds: 2, moments: [] }), picture: () => makers.paidMakers().picture({ prompt: "p", references: [] }) };
  for (const [name, ask] of Object.entries(kinds)) for (const [answer, want] of [[held, true], [gone, false]]) {
    const seen = answers((url) => (/videos\/models/.test(url) ? models.clone() : answer())), reason = await ask().then(() => null, (error) => error); assert.ok(reason, name); assert.equal(funds.refusedForMoney(reason), true, `${name}: ${reason.code}`); assert.equal(funds.heldByOthers(reason), want, name); assert.equal(funds.askedToWait(reason), want ? 45 : null, name);
    assert.equal(seen.filter((one) => one.body).length, 1, `${name} is sent once`); if (name === "film") assert.equal(seen.at(-1).headers["Idempotency-Key"], "voom-film-a-1");
  }
  // The rest of Voom sees exactly what it saw before.
  answers(gone()); await assert.rejects(picture.generateImage({ prompt: "p", aspectRatio: "9:16" }), { code: "rejected" }); await assert.rejects(kinds.text(), { code: "unavailable", stage: "provider_http", transient: false });
  const seen = answers((url) => (/videos\/models/.test(url) ? models.clone() : json({ id: "j", polling_url: "https://openrouter.ai/api/v1/videos/j" }))); await video.createVideoJob({ prompt: "p", aspectRatio: "9:16", durationSeconds: 8, name: "n" }); assert.ok(!("Idempotency-Key" in seen.at(-1).headers), "other videos are ordered as before");
});

test("it waits longer each time, never less than asked, and not for ever", () => {
  const at = Date.parse("2027-01-01T08:00:00Z"), one = (wait) => ({ at: new Date(at).toISOString(), seconds: 1, held: { wait } }), rests = (...list) => (funds.restsUntil(list) - at) / 1000 - 1;
  assert.equal(funds.restsUntil([]), 0); assert.equal(funds.restsUntil([one(30), { at: new Date(at).toISOString(), seconds: 1 }]), 0, "anything that got through ends it");
  assert.equal(rests(one(null)), 20); assert.equal(rests(one(45)), 45); assert.equal(rests(one(5), one(5), one(5)), 80); assert.equal(rests(...Array(9).fill(one(5))), 300); assert.equal(rests(one(99_999)), 1800); assert.equal(funds.mayWait(Array(11).fill(one(5))), true); assert.equal(funds.mayWait(Array(12).fill(one(5))), false);
});

test("a server draws one film at a time, in order, and one that fails doesn't hold up the next", async () => {
  const { oneAtATime } = await importApp("lib/creative/studio/render.ts"), turn = oneAtATime(), log = []; let busy = 0, most = 0;
  const draw = (name, fails) => turn(async () => { most = Math.max(most, busy += 1); log.push(name); await new Promise((done) => setTimeout(done, 5)); busy -= 1; if (fails) throw new Error(name); return name; });
  const all = await Promise.allSettled([draw("a"), draw("b", true), draw("c")]); assert.equal(most, 1); assert.deepEqual(log, ["a", "b", "c"]); assert.deepEqual(all.map((one) => one.status), ["fulfilled", "rejected", "fulfilled"]);
});
