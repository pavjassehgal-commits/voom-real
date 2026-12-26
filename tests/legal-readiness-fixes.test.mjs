import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";

process.env.EMAIL_UNSUBSCRIBE_SECRET = "test-only-unsubscribe-secret-0000000000";
const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const { openRouterDataPolicy } = await import("../lib/ai/openrouter-privacy.ts");
const { createVideoProvider } = await import("../lib/media/video-provider.ts");
const { OpenAiCompatibleProvider } = await import("../lib/ai/openai-compatible.ts");
const { createResendDeliveryProvider } = await import("../lib/email/providers/resend.ts");
const { mintUnsubscribeToken, oneClickUnsubscribeUrl, unsubscribeUrl } = await import("../lib/email/branded/unsubscribe.ts");

const { MediaError } = await import("../lib/media/types.ts");
// The picture adapter is read as text, never imported: no test may load a provider that can spend.
const adapter = await read("lib/media/provider.ts");
const Images = new Function("fetch", "MediaError", "providerReportedCostUsd", "openRouterDataPolicy", "parseProviderDiagnostic",
  `${stripTypeScriptTypes(adapter.slice(adapter.indexOf("class OpenRouterMediaProvider")))}\nreturn OpenRouterMediaProvider;`)((...args) => globalThis.fetch(...args), MediaError, () => null, openRouterDataPolicy, async () => null);

const OR = "https://openrouter.ai/api/v1";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function sent(policy, answer, run) {
  const { fetch } = globalThis;
  const before = process.env.OPENROUTER_DATA_POLICY;
  if (policy === undefined) delete process.env.OPENROUTER_DATA_POLICY; else process.env.OPENROUTER_DATA_POLICY = policy;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    if (init?.body) bodies.push(JSON.parse(init.body));
    return answer(String(url));
  };
  try { await run(); } catch { /* only the request matters here */ } finally {
    globalThis.fetch = fetch;
    if (before === undefined) delete process.env.OPENROUTER_DATA_POLICY; else process.env.OPENROUTER_DATA_POLICY = before;
  }
  assert.equal(bodies.length, 1, "one request");
  return bodies[0];
}
const image = (policy) => sent(policy, () => json({ data: [{ b64_json: "AA==" }] }), () =>
  new Images({ apiKey: "k", baseUrl: OR, imageModel: "google/gemini-nano-banana-3" }).generateImage({ prompt: "p", aspectRatio: "1:1" }));
const video = (policy) => sent(policy, (url) => url.endsWith("/videos/models")
  ? json({ data: [{ id: "google/veo-3.1-fast", supported_durations: [6], supported_resolutions: ["720p"], supported_aspect_ratios: ["9:16"], supported_frame_images: ["first_frame"] }] })
  : json({ id: "j", polling_url: `${OR}/videos/j`, status: "pending" }), () =>
  createVideoProvider({ provider: "openrouter", apiKey: "k", baseUrl: OR, model: "google/veo-3.1-fast", resolution: "720p", durationSeconds: 6, supportsImageToVideo: true, supportsTextToVideo: true })
    .createVideoJob({ prompt: "p", aspectRatio: "9:16", durationSeconds: 6, referenceImage: null, name: "n" }));
const text = (policy, provider) => sent(policy, () => json({ choices: [{ message: { content: "ok" } }] }), () =>
  new OpenAiCompatibleProvider({ provider, apiKey: "k", baseUrl: OR, model: "m", requestTimeoutMs: 5000 }).decideTools({ messages: [{ role: "user", content: "x" }], tools: [] }));

test("with no policy set, picture, video and text requests are exactly as before", async () => {
  for (const policy of [undefined, "", "  "]) {
    assert.deepEqual(openRouterDataPolicy("image", { OPENROUTER_DATA_POLICY: policy }), {});
  }
  assert.equal("provider" in await image(undefined), false);
  assert.equal("provider" in await video(undefined), false);
  assert.equal("provider" in await text(undefined, "openrouter"), false);
});

test("no-training refuses collecting providers everywhere; an unknown value is treated the same", async () => {
  for (const policy of ["no-training", " No-Training ", "typo"]) {
    assert.deepEqual((await image(policy)).provider, { data_collection: "deny" });
    assert.deepEqual((await video(policy)).provider, { data_collection: "deny" });
    assert.deepEqual((await text(policy, "openrouter")).provider, { data_collection: "deny" });
  }
});

test("no-retention asks for zero retention on text and pictures, never on video, which has none", async () => {
  assert.deepEqual((await image("no-retention")).provider, { data_collection: "deny", zdr: true });
  assert.deepEqual((await text("no-retention", "openrouter")).provider, { data_collection: "deny", zdr: true });
  assert.deepEqual((await video("no-retention")).provider, { data_collection: "deny" });
});

test("other text providers never receive OpenRouter's fields", async () => {
  assert.equal("provider" in await text("no-retention", "groq"), false);
});

const owner = "11111111-1111-4111-8111-111111111111";
const page = () => unsubscribeUrl("https://voom.today", mintUnsubscribeToken(owner, "person@example.com"));

test("marketing email carries the one-click headers, pointed at the endpoint with the same signed token", async () => {
  const url = oneClickUnsubscribeUrl(page());
  assert.equal(new URL(url).pathname, "/api/unsubscribe");
  assert.equal(new URL(url).searchParams.get("token"), new URL(page()).searchParams.get("token"));
  assert.equal(oneClickUnsubscribeUrl("http://voom.today/unsubscribe?token=a"), null, "https only");
  assert.equal(oneClickUnsubscribeUrl("https://voom.today/unsubscribe"), null, "never without a token");
  assert.equal(oneClickUnsubscribeUrl("nonsense"), null);

  const payloads = [];
  const client = { provider: "resend", config: { provider: "resend" }, async post(_path, payload) { payloads.push(payload); return json({ id: "m", last_event: "accepted" }); } };
  const base = { from: "a@example.com", to: "b@example.com", replyTo: null, subject: "s", preheader: "", html: "h", text: "t", idempotencyKey: "i" };
  await createResendDeliveryProvider(client).send({ ...base, oneClickUnsubscribeUrl: url });
  await createResendDeliveryProvider(client).send(base);
  assert.deepEqual(payloads[0].headers, { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  assert.equal("headers" in payloads[1], false);
  assert.match(await read("lib/email/branded/dispatch.ts"), /oneClickUnsubscribeUrl: oneClickUnsubscribeUrl\(payload\.unsubscribeUrl\)/);
});

test("the endpoint accepts a mail app's form, and still needs a genuine token", async () => {
  const { GET, POST } = await import("../app/api/unsubscribe/route.ts");
  const post = (url, body, type = "application/x-www-form-urlencoded") => POST(new Request(url, { method: "POST", headers: { "content-type": type }, body }));
  const form = "List-Unsubscribe=One-Click";
  const good = oneClickUnsubscribeUrl(page());

  const forged = await post("https://voom.today/api/unsubscribe?token=Zm9yZ2Vk.bad", form);
  assert.equal(forged.status, 400);
  assert.equal((await post("https://voom.today/api/unsubscribe", form)).status, 400);
  const notOneClick = await post(good, "something=else");
  assert.deepEqual([notOneClick.status, (await notOneClick.json()).reason], [400, "malformed"]);
  // A genuine token gets past verification; with no database here it fails safely.
  const genuine = await post(good, form);
  assert.deepEqual([genuine.status, (await genuine.json()).reason], [503, "processing_failed"]);

  const opened = GET(new Request(good));
  assert.equal(opened.status, 303);
  const token = new URL(good).searchParams.get("token");
  assert.equal(new URL(opened.headers.get("location"), "https://voom.today").searchParams.get("token"), token);
  assert.match(opened.headers.get("location"), /^\/unsubscribe\?token=/, "never leaves this site");
});
