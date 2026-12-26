/**
 * What AI work cost: the provider's own figure where it gives one, an estimate
 * where only a listed price exists, and nothing where neither does.
 *
 * Fake network, throwaway database. Recording must never change credits,
 * refunds, the job's outcome or the number of paid requests.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test, { after, before } from "node:test";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

const { providerReportedCostUsd } = await import("../lib/ai/reported-cost.ts");
const { openRouterDataPolicy } = await import("../lib/ai/openrouter-privacy.ts");
const { estimateTextCostUsd, AI_PRICING_VERSION } = await import("../lib/ai/pricing.ts");
const { OpenAiCompatibleProvider } = await import("../lib/ai/openai-compatible.ts");
const { createUsageRecorder, recordReportedCost, recordReportedCostSafely } = await import("../lib/ai/usage.ts");
const { createVideoProvider } = await import("../lib/media/video-provider.ts");
const { getVideoConfig } = await import("../lib/media/video-config.ts");
const { MediaError } = await import("../lib/media/types.ts");
const { advanceVideoGeneration } = await import("../lib/mara/video-generation.ts");
const { buildVideoGenerationPorts } = await import("../lib/mara/video-ports.ts");

const OWNER = "30000000-0000-4000-8000-000000000001", OTHER = "30000000-0000-4000-8000-000000000002";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function withFetch(handler, run) {
  const original = globalThis.fetch; let calls = 0;
  globalThis.fetch = async (input, init) => { calls += 1; return handler(String(input), init); };
  try { return { value: await run(), calls }; } finally { globalThis.fetch = original; }
}

let db, admin;
before(async () => {
  ({ db } = await createSupabaseLite());
  await db.exec(`insert into auth.users(id,email) values('${OWNER}','cost-a@example.invalid'),('${OTHER}','cost-b@example.invalid')`);
  admin = { rpc: async (name, args) => {
    const keys = Object.keys(args);
    try {
      const { rows } = await db.query(`select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(",")}) as r`, keys.map((k) => args[k]));
      return { data: rows[0].r, error: null };
    } catch (error) { return { data: null, error: { code: error.code } }; }
  } };
});
after(async () => { await db?.close(); });

const attempt = (operationKey, extra = {}) => ({ context: { ownerId: OWNER, operationKey, operationType: "video_generation", category: "video" }, attemptNumber: 1, provider: "openrouter", model: "m", status: "succeeded", mediaUnits: 1, estimatedCostUsd: 0.48, ...extra });
const operation = async (key) => (await db.query("select estimated_cost_usd::float e, observed_cost_usd::float o, confirmed_provider_charge_usd c, attempt_count n, media_units m, status from ai_usage_operations where owner_user_id=$1 and operation_key=$2", [OWNER, key])).rows[0];

test("a stated amount is used as it is; anything else is unknown, never zero", () => {
  assert.equal(providerReportedCostUsd({ cost: 0.04 }), 0.04);
  assert.equal(providerReportedCostUsd({ cost: 0 }), 0, "a stated zero is a real zero");
  assert.equal(providerReportedCostUsd({ cost: 0.25, is_byok: false }), 0.25);
  for (const usage of [undefined, null, {}, [], "0.04", { cost: null }, { cost: "0.04" }, { cost: -1 }, { cost: NaN }, { cost: Infinity }, { cost: 1e6 }]) assert.equal(providerReportedCostUsd(usage), null);
  assert.equal(providerReportedCostUsd({ cost: 0.01, is_byok: true }), null, "with an own key the figure is only a fee");
});

test("Groq text is estimated from its listed price, with cached input at the cached price, and never called a charge", async () => {
  const base = { provider: "groq", model: "openai/gpt-oss-120b", reasoningTokens: 0 };
  assert.deepEqual(estimateTextCostUsd({ ...base, inputTokens: 1_000_000, outputTokens: 1_000_000 }), { costUsd: 1.04, pricingVersion: AI_PRICING_VERSION });
  assert.equal(estimateTextCostUsd({ ...base, inputTokens: 1_000_000, cachedInputTokens: 1_000_000, outputTokens: 0 }).costUsd, 0.17);
  assert.equal(estimateTextCostUsd({ ...base, inputTokens: 10, cachedInputTokens: 999, outputTokens: 0 }).costUsd, 0.0000017, "never more cached than sent");
  assert.equal(estimateTextCostUsd({ ...base, inputTokens: 0, outputTokens: 1_000_000, reasoningTokens: 400_000 }).costUsd, 0.71, "reasoning is part of the output, not extra");
  assert.equal(estimateTextCostUsd({ ...base, model: "openai/gpt-oss-999b", inputTokens: 1, outputTokens: 1 }).costUsd, null);
  assert.equal(estimateTextCostUsd({ ...base, inputTokens: null, outputTokens: null }).costUsd, null);

  const seen = [], provider = new OpenAiCompatibleProvider({ provider: "groq", apiKey: "k", baseUrl: "https://groq.invalid/v1", model: base.model, requestTimeoutMs: 1000 }, async (a) => { seen.push(a); });
  await withFetch(() => json({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, prompt_tokens_details: { cached_tokens: 600 } } }),
    () => provider.complete({ messages: [{ role: "user", content: "x" }], usage: { ownerId: OWNER, operationKey: "g", operationType: "t", category: "text" } }));
  assert.equal(seen[0].estimatedCostUsd, Number(((400 * 0.33 + 600 * 0.17 + 200 * 0.71) / 1e6).toFixed(8)));
  assert.equal(seen[0].observedCostUsd, null);
});

// The paid picture adapter is never imported by a test: its shipping source runs here with only a fake network in reach.
const adapter = readFileSync(new URL("../lib/media/provider.ts", import.meta.url), "utf8");
const Images = new Function("fetch", "MediaError", "providerReportedCostUsd", "openRouterDataPolicy", "parseProviderDiagnostic",
  `${stripTypeScriptTypes(adapter.slice(adapter.indexOf("class OpenRouterMediaProvider")))}\nreturn OpenRouterMediaProvider;`)((...args) => globalThis.fetch(...args), MediaError, providerReportedCostUsd, openRouterDataPolicy, async () => null);
const images = new Images({ apiKey: "k", baseUrl: "https://or.invalid/v1", imageModel: "m" });
const picture = { prompt: "p", aspectRatio: "1:1" };

test("a picture carries its stated charge, and so does an answer without a usable picture", async () => {
  const b64 = Buffer.from("x").toString("base64");
  const good = await withFetch(() => json({ data: [{ b64_json: b64 }], usage: { cost: 0.04 } }), () => images.generateImage(picture));
  assert.equal(good.value.reportedCostUsd, 0.04); assert.equal(good.calls, 1);
  assert.equal((await withFetch(() => json({ data: [{ b64_json: b64 }] }), () => images.generateImage(picture))).value.reportedCostUsd, null);
  await withFetch(() => json({ data: [], usage: { cost: 0.04 } }), () => assert.rejects(images.generateImage(picture), (e) => e instanceof MediaError && e.code === "malformed_response" && e.reportedCostUsd === 0.04));
  await withFetch(() => json({ error: {} }, 400), () => assert.rejects(images.generateImage(picture), (e) => e.code === "rejected" && e.reportedCostUsd === null));
});

const videos = createVideoProvider(getVideoConfig({ VIDEO_PROVIDER: "openrouter", OPENROUTER_API_KEY: "k", VIDEO_BASE_URL: "https://or.invalid/v1" }));
const pollWith = (body, content = () => new Response("bytes", { headers: { "content-type": "video/mp4" } })) => withFetch((url) => (url.includes("/content") ? content() : json(body)), () => videos.pollVideoJob("job"));

test("a finished video states its charge, even when its file cannot be downloaded", async () => {
  assert.equal((await pollWith({ status: "completed", usage: { cost: 0.31, is_byok: false } })).value.reportedCostUsd, 0.31);
  assert.equal((await pollWith({ status: "completed", usage: { cost: null } })).value.reportedCostUsd, null);
  assert.equal((await pollWith({ status: "failed", usage: { cost: 0.1 } })).value.reportedCostUsd, 0.1);
  assert.equal((await pollWith({ status: "failed" })).value.reportedCostUsd, null, "a failed job without a figure stays unknown");
  assert.equal("reportedCostUsd" in (await pollWith({ status: "in_progress" })).value, false);
  await assert.rejects(pollWith({ status: "completed", usage: { cost: 0.31 } }, () => new Response("", { status: 503 })), (e) => e.code === "unavailable" && e.reportedCostUsd === 0.31);
});

test("0124 adds the stated amount to the recorded attempt once, and touches nothing else", async () => {
  await createUsageRecorder(admin)(attempt("video:one"));
  await db.query("insert into voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status) values($1,'one','video',40,'user_request','settled')", [OWNER]);
  const ledger = async () => JSON.stringify((await db.query("select * from voom_credit_ledger order by generation_id")).rows), was = await ledger();
  const note = (costUsd, extra = {}) => recordReportedCost(admin, { ownerId: OWNER, operationKey: "video:one", attemptNumber: 1, costUsd, providerRequestId: "job", ...extra });
  assert.equal(await note(0.31), true);
  assert.deepEqual(await operation("video:one"), { e: 0.48, o: 0.31, c: null, n: 1, m: 1, status: "succeeded" });
  assert.equal(await note(0.99), true, "a repeated check is accepted");
  assert.equal((await operation("video:one")).o, 0.31, "and the first figure stays");
  assert.equal(await note(0.31, { operationKey: "video:none" }), false, "nothing is invented");
  assert.equal(await note(0.31, { ownerId: OTHER }), false, "another customer's work is out of reach");
  assert.equal(await note(0.31, { attemptNumber: 2 }), false);
  await assert.rejects(note(-1), /ai_usage_record_failed:22023/); await assert.rejects(note(NaN), /ai_usage_record_failed/);
  const lines = [], original = console.error; console.error = (...args) => lines.push(JSON.stringify(args));
  try {
    await recordReportedCostSafely(admin, { ownerId: OWNER, operationKey: "video:none", attemptNumber: 1, costUsd: 0.31 });
    await recordReportedCostSafely({ rpc: async () => ({ data: null, error: { code: "PGRST202" } }) }, { ownerId: OWNER, operationKey: "video:one", attemptNumber: 1, costUsd: 0.31 });
  } finally { console.error = original; }
  assert.equal(lines.length, 2, "both are logged, neither throws"); assert.doesNotMatch(lines.join(), new RegExp(`${OWNER}|video:`), "without naming the customer or job");
  assert.equal(await ledger(), was);
  assert.equal((await db.query("select provider_request_id r from ai_provider_attempts where observed_cost_usd is not null")).rows[0].r, "job");

  await createUsageRecorder(admin)(attempt("video:zero"));
  await note(0, { operationKey: "video:zero" }); assert.equal((await operation("video:zero")).o, 0);
});

test("only the server may call it, and the undo script removes only it", async () => {
  const name = "public.record_ai_provider_reported_cost(uuid,text,integer,numeric,text)";
  const { rows: [r] } = await db.query(`select has_function_privilege('anon','${name}','execute') a, has_function_privilege('authenticated','${name}','execute') u, has_function_privilege('service_role','${name}','execute') s`);
  assert.deepEqual(r, { a: false, u: false, s: true });
  await db.exec("begin");
  try {
    await db.exec(readFileSync(new URL("../supabase/rollbacks/0124_provider_reported_cost.sql", import.meta.url), "utf8"));
    const left = (await db.query("select proname from pg_proc where proname in ('record_ai_provider_reported_cost','record_ai_usage_attempt')")).rows;
    assert.deepEqual(left, [{ proname: "record_ai_usage_attempt" }]);
  } finally { await db.exec("rollback"); }
});

/* The job itself: a fake store around the real state machine. */
const NOW = Date.parse("2026-12-26T12:00:00Z");
function job(poll, note) {
  let row = { id: "gen", owner_user_id: OWNER, draft_id: "d", media_type: "video", generation_mode: "text_to_video", prompt: "p", aspect_ratio: "9:16", status: "generating", provider: "openrouter", provider_job_id: "job", provider_polling_url: null, storage_path: null, error_code: null, idempotency_key: "video:reel:d:1", created_at: new Date(NOW - 120_000).toISOString(), updated_at: new Date(NOW - 60_000).toISOString(), started_at: new Date(NOW - 120_000).toISOString(), attempt_count: 1 };
  const noted = [], refunds = [];
  return { noted, refunds, row: () => row, ports: {
    now: () => NOW, findGeneration: async () => row,
    updateGeneration: async (_o, _id, patch, where) => { if (where && !where.includes(row.status)) return null; row = { ...row, ...patch }; return row; },
    pollVideoJob: poll, refundCredits: async (_o, id) => { refunds.push(id); }, signPreview: async () => null,
    recordReportedCost: async (input) => { noted.push(input); await note?.(); },
  } };
}

test("the charge is recorded whatever happens to the video, and a recording failure changes nothing", async () => {
  const bad = { kind: "complete", media: { kind: "complete", bytes: new Uint8Array([1]), mimeType: "video/mp4" }, reportedCostUsd: 0.31 };
  const cases = { invalid: async () => bad, failed: async () => ({ kind: "failed", code: "rejected", reportedCostUsd: 0.31 }), download: async () => { throw new MediaError("unavailable", null, { reportedCostUsd: 0.31 }); } };
  for (const [name, poll] of Object.entries(cases)) {
    const ok = job(poll), broken = job(poll, () => { throw new Error("database offline"); });
    await advanceVideoGeneration(ok.ports, OWNER, "gen", "reel"); await advanceVideoGeneration(broken.ports, OWNER, "gen", "reel");
    assert.deepEqual(ok.noted, [{ ownerId: OWNER, generationId: "gen", providerJobId: "job", costUsd: 0.31 }], name);
    assert.equal(ok.row().status, name === "download" ? "generating" : "failed", "a brief download outage is retried, not failed"); assert.deepEqual(broken.row(), ok.row(), name); assert.deepEqual(broken.refunds, ok.refunds, name);
  }
  for (const poll of [async () => ({ kind: "pending" }), async () => ({ kind: "failed", code: "rejected" })]) {
    const silent = job(poll); await advanceVideoGeneration(silent.ports, OWNER, "gen", "reel"); assert.deepEqual(silent.noted, [], "no figure, no record");
  }
});

test("a video's base picture is recorded as paid work of its own", async () => {
  const ports = (generateImage, imageUsage = { provider: "openrouter", model: "pic" }) => buildVideoGenerationPorts({ admin, provider: {}, imageProvider: { generateImage }, imageUsage, brand: {}, plan: null });
  const usage = (generationId) => ({ prompt: "p", aspectRatio: "9:16", usage: { ownerId: OWNER, generationId } });
  let sent;
  await ports(async (input) => { sent = input; return { kind: "complete", bytes: new Uint8Array(1), mimeType: "image/png", reportedCostUsd: 0.04 }; }).generateBaseImage(usage("b1"));
  assert.deepEqual(sent, { prompt: "p", aspectRatio: "9:16" }, "the provider is sent exactly what it was before");
  assert.equal((await operation("video-base-image:b1")).o, 0.04);
  await assert.rejects(ports(async () => { throw new MediaError("rejected"); }).generateBaseImage(usage("b2")), (e) => e.code === "rejected");
  assert.deepEqual([(await operation("video-base-image:b2")).status, (await operation("video-base-image:b2")).o], ["failed", null]);
  await assert.rejects(ports(async () => { throw new Error("image_provider_not_configured"); }, null).generateBaseImage(usage("b3")));
  assert.equal(await operation("video-base-image:b3"), undefined, "no provider, no cost record");
});

test("every picture path passes the stated charge to the usage log", () => {
  for (const file of ["app/api/posts/[id]/generate/route.ts", "lib/voom/workflow/media.ts", "app/api/mara/media/[id]/route.ts"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(source, /observedCostUsd: result\.reportedCostUsd \?\? null/, file); assert.match(source, /reason instanceof MediaError \? reason\.reportedCostUsd : null/, file);
  }
});
