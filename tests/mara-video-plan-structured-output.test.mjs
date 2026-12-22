/**
 * Behavioral verification for MARA video-planning structured output reliability.
 *
 * Exercises the real schemas (`lib/mara/media-plan.ts`), real planning port
 * (`lib/mara/video-ports.ts`), real OpenAI-compatible adapter
 * (`lib/ai/openai-compatible.ts`), real video orchestrator
 * (`lib/mara/video-generation.ts`), real allow-listed diagnostics
 * (`lib/mara/video-poll-log.ts`), and the real `0061_ai_usage_cost_tracking.sql`
 * `record_ai_usage_attempt` RPC on embedded PGlite. No live network or secrets.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { z } from "zod";
import { SCAFFOLD, migrationSql } from "./helpers/pglite-supabase.mjs";

const { OpenAiCompatibleProvider, STRUCTURED_MAX_ATTEMPTS } = await import("../lib/ai/openai-compatible.ts");
const { AiError } = await import("../lib/ai/types.ts");
const { createUsageRecorder } = await import("../lib/ai/usage.ts");
const {
  reelVideoPlanJsonSchema,
  reelVideoPlanSchema,
  storyVideoPlanJsonSchema,
  storyVideoPlanSchema,
} = await import("../lib/mara/media-plan.ts");
const { buildVideoPlanFailureLogRecord, VIDEO_POLL_LOG_PREFIX } = await import("../lib/mara/video-poll-log.ts");
const { buildVideoGenerationPorts } = await import("../lib/mara/video-ports.ts");
const { startVideoGeneration } = await import("../lib/mara/video-generation.ts");

const GROQ_CONFIG = {
  provider: "groq",
  apiKey: "gsk_test_do_not_leak_12345",
  baseUrl: "https://api.groq.com/openai/v1",
  model: "openai/gpt-oss-120b",
  requestTimeoutMs: 5_000,
};

const VALID_REEL = {
  concept: "Morning espresso pour",
  visualObjective: "Show fresh roasted espresso poured over ice for busy commuters.",
  visualPrompt: "Warm morning sunlight hitting a clear glass on a pale oak counter as rich espresso pours slowly over clear ice cubes, shallow depth of field, clean vertical 9:16 commercial framing, editorial cafe mood.",
  motionDirection: "Slow smooth push-in toward the glass as the espresso swirls gently into the ice with soft shifting window light.",
  overlayCopy: {
    hook: "Start your morning right",
    message: "Fresh espresso poured over crystal ice",
    value: "Roasted daily in small batches",
    cta: "Visit us today",
  },
  cta: "Stop by for a cup",
  durationSeconds: 8,
};

const VALID_STORY = {
  concept: "Fresh pastry tray",
  visualObjective: "Highlight warm croissants straight from the oven at opening time.",
  visualPrompt: "Golden flaky croissants lined neatly on parchment paper atop a stone bakery counter in soft natural morning light, centered with breathing room at top and bottom, vertical 9:16 frame.",
  motionDirection: "Gentle horizontal parallax across the tray with soft rising morning light.",
  durationSeconds: 6,
};

const BRAND = {
  name: "SECRET_BRAND_ACME_ROASTERS",
  description: "Neighborhood coffee roaster.",
  industry: "Food & Beverage",
  targetCustomer: "Morning commuters",
  mainGoal: "Foot traffic",
  brandPersonality: "Warm, grounded",
};

const unusedAdmin = new Proxy({}, {
  get() {
    throw new Error("unexpected Supabase call during stubbed unit test");
  },
});

const unusedVideoProvider = {
  name: "openrouter",
  createVideoJob: async () => { throw new Error("video provider must not be called"); },
  pollVideoJob: async () => { throw new Error("video poller must not be called"); },
};

const unusedImageProvider = {
  generateImage: async () => { throw new Error("image provider must not be called"); },
  generateVideo: async () => { throw new Error("unused"); },
  pollVideo: async () => { throw new Error("unused"); },
};

function stripAnnotations(node) {
  if (Array.isArray(node)) return node.map(stripAnnotations);
  if (node && typeof node === "object") {
    return Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => !["$schema", "default", "description"].includes(key))
        .map(([key, value]) => [key, stripAnnotations(value)]),
    );
  }
  return node;
}

function assertStrictObjectTree(schema, path = "root") {
  assert.equal(schema.type, "object", `${path} must be an object`);
  assert.equal(schema.additionalProperties, false, `${path} must forbid additionalProperties`);
  const propKeys = Object.keys(schema.properties).sort();
  assert.deepEqual([...schema.required].sort(), propKeys, `${path} must require every property`);
  for (const [key, prop] of Object.entries(schema.properties)) {
    if (prop && typeof prop === "object" && prop.type === "object") {
      assertStrictObjectTree(prop, `${path}.${key}`);
    }
  }
}

function okResponse(payload, usage = { prompt_tokens: 420, completion_tokens: 598, total_tokens: 1018, completion_tokens_details: { reasoning_tokens: 381 } }) {
  return {
    status: 200,
    body: JSON.stringify({
      id: "chatcmpl-test-1",
      choices: [{ message: { content: JSON.stringify(payload) } }],
      usage,
    }),
  };
}

function jsonValidateFailed(raw = "RAW_FAILED_GENERATION_SECRET {{ truncated") {
  return {
    status: 400,
    body: JSON.stringify({
      error: {
        code: "json_validate_failed",
        message: "Failed to validate JSON. Please adjust your prompt.",
        failed_generation: raw,
      },
    }),
  };
}

function withMockFetch(responses, fn) {
  const calls = [];
  const original = globalThis.fetch;
  let index = 0;
  globalThis.fetch = async (url, init) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), init, body });
    const next = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return new Response(next.body, {
      status: next.status,
      headers: { "Content-Type": "application/json", ...(next.headers ?? {}) },
    });
  };
  return Promise.resolve().then(() => fn(calls)).finally(() => {
    globalThis.fetch = original;
  });
}

async function captureWarnings(fn) {
  const entries = [];
  const original = console.warn;
  console.warn = (...args) => entries.push(args);
  try {
    const result = await fn();
    return { result, entries };
  } finally {
    console.warn = original;
  }
}

function makePorts(aiProvider) {
  return buildVideoGenerationPorts({
    admin: unusedAdmin,
    provider: unusedVideoProvider,
    imageProvider: unusedImageProvider,
    brand: BRAND,
    plan: null,
    aiProvider,
  });
}

function makeOrchestratorPorts(planMedia, clockStepMs = 1_250) {
  let now = Date.parse("2026-12-17T21:00:00.000Z");
  const events = { reserved: [], refunded: [], inserts: 0, baseImages: 0, videoJobs: 0 };
  const ports = {
    now: () => {
      const current = now;
      now += clockStepMs;
      return current;
    },
    findActiveGeneration: async () => null,
    findGeneration: async () => null,
    findGenerationByIdempotency: async () => null,
    countRecentJobs: async () => 0,
    sumMonthlyVideoCost: async () => 0,
    reserveCredits: async ({ generationId }) => { events.reserved.push(generationId); return { ok: true }; },
    refundCredits: async (_ownerId, generationId) => { events.refunded.push(generationId); },
    insertGeneration: async () => { events.inserts += 1; return "inserted"; },
    updateGeneration: async () => null,
    planMedia,
    generateBaseImage: async () => { events.baseImages += 1; throw new Error("must not generate base image"); },
    createVideoJob: async () => { events.videoJobs += 1; throw new Error("must not submit video job"); },
    pollVideoJob: async () => { throw new Error("unused"); },
    uploadBaseImage: async () => { throw new Error("unused"); },
    loadReferenceImage: async () => null,
    storeFinalAsset: async () => { throw new Error("unused"); },
    removeAbandonedObject: async () => undefined,
    signPreview: async () => null,
  };
  return { ports, events };
}

test("strict JSON schemas match the real zod video-plan schemas and Groq strict rules recursively", () => {
  assert.deepEqual(stripAnnotations(z.toJSONSchema(reelVideoPlanSchema)), stripAnnotations(reelVideoPlanJsonSchema.schema));
  assert.deepEqual(stripAnnotations(z.toJSONSchema(storyVideoPlanSchema)), stripAnnotations(storyVideoPlanJsonSchema.schema));

  for (const spec of [reelVideoPlanJsonSchema, storyVideoPlanJsonSchema]) {
    assert.equal(spec.strict, true);
    assert.match(spec.name, /^[a-z0-9_]+$/);
    assertStrictObjectTree(spec.schema, spec.name);
  }
  assert.equal(reelVideoPlanJsonSchema.schema.properties.durationSeconds.minimum, 4);
  assert.equal(reelVideoPlanJsonSchema.schema.properties.durationSeconds.maximum, 15);
  assert.equal(storyVideoPlanJsonSchema.schema.properties.durationSeconds.minimum, 3);
  assert.equal(storyVideoPlanJsonSchema.schema.properties.durationSeconds.maximum, 15);
});

test("planMedia gives Reels sufficient reasoning budget and preserves strict schemas", async () => {
  const cases = [
    ["reel", "mara_reel_video_plan", VALID_REEL, true],
    ["tiktok_video", "mara_reel_video_plan", VALID_REEL, true],
    ["youtube_short", "mara_reel_video_plan", VALID_REEL, true],
    ["instagram_story", "mara_story_video_plan", VALID_STORY, false],
  ];

  for (const [contentType, schemaName, reply, expectsOverlay] of cases) {
    const attempts = [];
    const aiProvider = new OpenAiCompatibleProvider(GROQ_CONFIG, async (a) => attempts.push(a));
    const ports = makePorts(aiProvider);
    const generationId = randomUUID();

    await withMockFetch([okResponse(reply)], async (calls) => {
      const result = await ports.planMedia({
        ownerId: "owner-1",
        draftId: "draft-1",
        generationId,
        concept: "Morning launch",
        script: "",
        brief: "Keep it bright",
        contentType,
        hasSourceImage: false,
      });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].body.max_tokens, contentType === "reel" ? 3000 : 1500);
      assert.equal(calls[0].body.temperature, 0.6);
      assert.equal("reasoning" in calls[0].body, false, "do not send Groq-rejected reasoning object");
      assert.equal(calls[0].body.response_format.type, "json_schema");
      assert.equal(calls[0].body.response_format.json_schema.name, schemaName);
      assert.equal(calls[0].body.response_format.json_schema.strict, true);
      assert.equal(result.concept, reply.concept);
      assert.equal(result.durationSeconds, reply.durationSeconds);
      if (expectsOverlay) {
        assert.deepEqual(JSON.parse(result.overlayJson), VALID_REEL.overlayCopy);
        assert.equal(result.cta, VALID_REEL.cta);
      } else {
        assert.equal(result.overlayJson, null);
        assert.equal(result.cta, null);
      }
      assert.equal(attempts.length, 1);
      assert.equal(attempts[0].attemptNumber, 1);
      assert.equal(attempts[0].status, "succeeded");
      assert.equal(attempts[0].outputTokens, 598);
      assert.equal(attempts[0].reasoningTokens, 381);
    });
  }
});

test("definite invalid Reel outputs recover within the bounded limit", async () => {
  const attempts = [];
  const aiProvider = new OpenAiCompatibleProvider(GROQ_CONFIG, async (a) => attempts.push(a));
  const ports = makePorts(aiProvider);

  await withMockFetch([
    jsonValidateFailed(),
    okResponse({ ...VALID_REEL, durationSeconds: 999 }),
    okResponse(VALID_REEL),
  ], async (calls) => {
    const plan = await ports.planMedia({
      ownerId: "owner-1",
      draftId: "draft-retry",
      generationId: randomUUID(),
      concept: "Morning launch",
      script: "",
      brief: "",
      contentType: "reel",
      hasSourceImage: false,
    });
    assert.equal(plan.concept, VALID_REEL.concept);
    assert.equal(calls.length, STRUCTURED_MAX_ATTEMPTS);
    assert.ok(calls.every((c) => c.body.response_format.json_schema.strict === true));
    assert.deepEqual(
      attempts.map((a) => [a.attemptNumber, a.status, a.errorCode]),
      [
        [1, "failed", "provider_validation"],
        [2, "succeeded", null],
        [3, "succeeded", null],
      ],
    );
    assert.equal(new Set(attempts.map((a) => a.context.operationKey)).size, 1);
  });
});

test("truncated Reel JSON is resampled within the existing budget", async () => {
  const attempts = [];
  const ports = makePorts(new OpenAiCompatibleProvider(GROQ_CONFIG, async a => attempts.push(a)));
  const truncated = { status: 200, body: JSON.stringify({ choices: [{ message: { content: '{"concept":"truncated' } }] }) };
  await withMockFetch([truncated, okResponse(VALID_REEL)], async calls => {
    const plan = await ports.planMedia({ ownerId: "owner-1", draftId: "draft-1", generationId: randomUUID(), concept: "Idea", script: "", brief: "", contentType: "reel", hasSourceImage: false });
    assert.equal(plan.concept, VALID_REEL.concept);
    assert.equal(calls.length, 2);
    assert.ok(calls.every(call => call.body.max_tokens === 3000));
  });
});

test("uncertain Reel planning 5xx does not resubmit a paid request", async () => {
  const attempts=[];
  const ports=makePorts(new OpenAiCompatibleProvider(GROQ_CONFIG, async a=>attempts.push(a)));
  await withMockFetch([{status:500,body:"{}"},okResponse(VALID_REEL)],async calls=>{
    await assert.rejects(ports.planMedia({ownerId:"owner-1",draftId:"draft-1",generationId:randomUUID(),concept:"Idea",script:"",brief:"",contentType:"reel",hasSourceImage:false}),e=>e instanceof AiError && e.code==="unavailable");
    assert.equal(calls.length,1);assert.equal(attempts[0].errorCode,"provider_unavailable");
  });
});

test("persistent provider_validation stops at 3 attempts, refunds credits, skips Veo/base image, and logs sanitized diagnostics", async () => {
  const aiProvider = new OpenAiCompatibleProvider(GROQ_CONFIG, async () => undefined);
  const realPorts = makePorts(aiProvider);
  const generationId = randomUUID();
  const { ports, events } = makeOrchestratorPorts((input) => realPorts.planMedia(input), 400);

  await withMockFetch([jsonValidateFailed("RAW_SECRET_PAYLOAD_999")], async (calls) => {
    const { result, entries } = await captureWarnings(() => startVideoGeneration(ports, {
      ownerId: "owner-secret-uuid-999",
      draftId: "draft-secret-uuid-888",
      conversationId: "conv-1",
      scope: "post",
      kind: "reel",
      concept: "CONFIDENTIAL_LAUNCH_CONCEPT",
      script: "CONFIDENTIAL_SCRIPT",
      brief: "CONFIDENTIAL_USER_BRIEF",
      idempotencyKey: `video:post:draft-1:${randomUUID()}`,
      sourceAsset: null,
      providerName: "openrouter",
      providerModel: "google/veo-3.1-fast",
      supportsImageToVideo: true,
      supportsTextToVideo: true,
      estimatedCostUsd: 0.48,
      monthlySpendLimitUsd: null,
      generationId,
    }));

    assert.equal(calls.length, STRUCTURED_MAX_ATTEMPTS);
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
    assert.equal(result.code, "plan_failed");
    assert.equal(result.message, "MARA couldn't plan that video. Nothing was generated.");
    assert.deepEqual(events.reserved, [generationId]);
    assert.deepEqual(events.refunded, [generationId]);
    assert.equal(events.inserts, 0);
    assert.equal(events.baseImages, 0);
    assert.equal(events.videoJobs, 0);

    assert.equal(entries.length, 1);
    const [prefix, record] = entries[0];
    assert.equal(prefix, VIDEO_POLL_LOG_PREFIX);
    assert.equal(record.event, "plan_failed");
    assert.equal(record.generationId, generationId);
    assert.equal(record.contentType, "reel");
    assert.equal(record.hasSourceImage, false);
    assert.equal(record.errorCode, "malformed_response");
    assert.equal(record.stage, null);
    assert.equal(record.transient, true);
    assert.equal(record.durationMs, 400);

    const serialized = JSON.stringify({ result, record });
    assert.doesNotMatch(
      serialized,
      /gsk_test|RAW_SECRET_PAYLOAD|CONFIDENTIAL_|SECRET_BRAND_|owner-secret-uuid|draft-secret-uuid|failed_generation/,
    );
  });
});

test("unsupported json_schema mode degrades strict -> best_effort -> json_object and rejects strict-schema violations without retrying", async () => {
  const unsupportedStrict = { status: 400, body: JSON.stringify({ error: { message: "response_format json_schema strict mode is not supported" } }) };
  const unsupportedSchema = { status: 400, body: JSON.stringify({ error: { message: "json_schema structured output unsupported for this model" } }) };

  const attempts = [];
  const aiProvider = new OpenAiCompatibleProvider(GROQ_CONFIG, async (a) => attempts.push(a));
  const ports = makePorts(aiProvider);

  await withMockFetch([unsupportedStrict, unsupportedSchema, okResponse(VALID_STORY)], async (calls) => {
    const plan = await ports.planMedia({
      ownerId: "owner-1",
      draftId: "draft-downgrade",
      generationId: randomUUID(),
      concept: "Croissants",
      script: "",
      brief: "",
      contentType: "instagram_story",
      hasSourceImage: false,
    });
    assert.equal(plan.concept, VALID_STORY.concept);
    assert.deepEqual(
      calls.map((c) => c.body.response_format.type === "json_schema" ? `json_schema:${c.body.response_format.json_schema.strict}` : "json_object"),
      ["json_schema:true", "json_schema:false", "json_object"],
    );
    assert.deepEqual(
      attempts.map((a) => [a.attemptNumber, a.errorCode]),
      [
        [1, "unsupported_structured_mode"],
        [2, "unsupported_structured_mode"],
        [3, null],
      ],
    );
  });

  // Downgraded json_object output with an unexpected key fails Zod with zero retry.
  const badProvider = new OpenAiCompatibleProvider(GROQ_CONFIG, async () => undefined);
  const badRealPorts = makePorts(badProvider);
  const { ports: orchPorts, events } = makeOrchestratorPorts((input) => badRealPorts.planMedia(input), 100);
  const generationId = randomUUID();

  await withMockFetch([unsupportedStrict, unsupportedSchema, okResponse({ ...VALID_STORY, extraKey: "nope" })], async (calls) => {
    const { result, entries } = await captureWarnings(() => startVideoGeneration(orchPorts, {
      ownerId: "owner-1",
      draftId: "draft-1",
      conversationId: "conv-1",
      scope: "post",
      kind: "story",
      concept: "Croissants",
      script: "",
      brief: "",
      idempotencyKey: `video:post:draft-1:${randomUUID()}`,
      sourceAsset: null,
      providerName: "openrouter",
      supportsImageToVideo: true,
      estimatedCostUsd: 0.48,
      monthlySpendLimitUsd: null,
      generationId,
    }));
    assert.equal(calls.length, 3, "no retry after local zod validation rejection");
    assert.equal(result.ok, false);
    assert.equal(result.code, "plan_failed");
    assert.deepEqual(events.refunded, [generationId]);
    assert.equal(entries[0][1].contentType, "instagram_story");
    assert.equal(entries[0][1].stage, "structured_schema_validation");
    assert.equal(entries[0][1].transient, false);
  });
});

test("deterministic HTTP 401/404 fails fast on 1 attempt and logs provider_http; not_configured and rate_limited keep their codes", async () => {
  const aiProvider = new OpenAiCompatibleProvider(GROQ_CONFIG, async () => undefined);
  const realPorts = makePorts(aiProvider);
  const genId = randomUUID();
  const { ports, events } = makeOrchestratorPorts((input) => realPorts.planMedia(input), 50);

  await withMockFetch([{ status: 401, body: JSON.stringify({ error: { message: `bad ${GROQ_CONFIG.apiKey}` } }) }], async (calls) => {
    const { result, entries } = await captureWarnings(() => startVideoGeneration(ports, {
      ownerId: "owner-1",
      draftId: "draft-1",
      conversationId: "conv-1",
      scope: "post",
      kind: "reel",
      concept: "Test",
      script: "",
      brief: "",
      idempotencyKey: `video:post:draft-1:${randomUUID()}`,
      sourceAsset: null,
      providerName: "openrouter",
      supportsImageToVideo: true,
      estimatedCostUsd: 0.48,
      monthlySpendLimitUsd: null,
      generationId: genId,
    }));
    assert.equal(calls.length, 1, "deterministic auth 401 must not retry");
    assert.equal(result.ok, false);
    assert.equal(result.code, "plan_failed");
    assert.deepEqual(events.refunded, [genId]);
    assert.equal(entries[0][1].errorCode, "unavailable");
    assert.equal(entries[0][1].stage, "provider_http");
    assert.equal(entries[0][1].transient, false);
    assert.doesNotMatch(JSON.stringify(entries), /gsk_test/);
  });

  for (const [aiCode, expectedStatus, expectedCode] of [["not_configured", 503, "not_configured"], ["rate_limited", 429, "too_many"]]) {
    const { ports: p, events: ev } = makeOrchestratorPorts(async () => {
      throw new AiError(aiCode, "internal message", 5, aiCode === "rate_limited");
    }, 25);
    const id = randomUUID();
    const { result, entries } = await captureWarnings(() => startVideoGeneration(p, {
      ownerId: "owner-1",
      draftId: "draft-1",
      conversationId: "conv-1",
      scope: "post",
      kind: "reel",
      concept: "Test",
      script: "",
      brief: "",
      idempotencyKey: `video:post:draft-1:${randomUUID()}`,
      sourceAsset: null,
      providerName: "openrouter",
      supportsImageToVideo: true,
      estimatedCostUsd: 0.48,
      monthlySpendLimitUsd: null,
      generationId: id,
    }));
    assert.equal(result.ok, false);
    assert.equal(result.status, expectedStatus);
    assert.equal(result.code, expectedCode);
    assert.deepEqual(ev.refunded, [id]);
    assert.equal(entries[0][1].errorCode, aiCode);
  }
});

test("repeated planning calls on the same draft produce unique <=160-char operationKeys and retain every attempt in real 0061 SQL", async () => {
  const db = new PGlite();
  const ownerId = "30000000-0000-4000-8000-000000000001";
  const draftId = "40000000-0000-4000-8000-000000000001";
  const sharedGenId = "50000000-0000-4000-8000-000000000001";

  try {
    await db.exec(SCAFFOLD);
    await db.exec(`
      create table if not exists public.businesses (
        id uuid primary key default gen_random_uuid(),
        owner_user_id uuid not null references auth.users(id) on delete cascade
      );
      insert into auth.users (id, email) values ('${ownerId}', 'video-plan@example.invalid');
    `);
    await db.exec(migrationSql("0061_ai_usage_cost_tracking.sql"));

    const recordedKeys = [];
    const rpcAdmin = {
      async rpc(fn, params) {
        assert.equal(fn, "record_ai_usage_attempt");
        recordedKeys.push(params.p_operation_key);
        const cols = Object.keys(params);
        const placeholders = cols.map((name, i) => `${name} => $${i + 1}`).join(", ");
        await db.query(`select public.record_ai_usage_attempt(${placeholders})`, cols.map((c) => params[c]));
        return { data: null, error: null };
      },
    };

    const aiProvider = new OpenAiCompatibleProvider(GROQ_CONFIG, createUsageRecorder(rpcAdmin));
    const ports = makePorts(aiProvider);

    // Run 1: fails all 3 attempts with provider_validation.
    await withMockFetch([jsonValidateFailed()], async () => {
      await assert.rejects(() => ports.planMedia({
        ownerId,
        draftId,
        generationId: sharedGenId,
        concept: "First try",
        script: "",
        brief: "",
        contentType: "reel",
        hasSourceImage: false,
      }));
    });

    // Run 2: same draftId AND same generationId succeeds on attempt 1.
    await withMockFetch([okResponse(VALID_REEL)], async () => {
      await ports.planMedia({
        ownerId,
        draftId,
        generationId: sharedGenId,
        concept: "Retry",
        script: "",
        brief: "",
        contentType: "reel",
        hasSourceImage: false,
      });
    });

    // Run 3: omitted generationId; Run 4: oversized draftId + generationId.
    await withMockFetch([okResponse(VALID_STORY), okResponse(VALID_STORY)], async () => {
      await ports.planMedia({
        ownerId,
        draftId,
        concept: "No gen id",
        script: "",
        brief: "",
        contentType: "instagram_story",
        hasSourceImage: false,
      });
      await ports.planMedia({
        ownerId,
        draftId: "d".repeat(120),
        generationId: "g".repeat(120),
        concept: "Long ids",
        script: "",
        brief: "",
        contentType: "instagram_story",
        hasSourceImage: false,
      });
    });

    const uniqueKeys = [...new Set(recordedKeys)];
    assert.equal(uniqueKeys.length, 4, "each planning call must receive its own operation_key");
    for (const key of uniqueKeys) {
      assert.ok(key.startsWith("video-plan:"));
      assert.ok(key.length <= 160, `operation_key exceeded 160 chars: ${key.length}`);
    }
    assert.ok(uniqueKeys[0].includes(sharedGenId));
    assert.ok(uniqueKeys[1].includes(sharedGenId));

    const ops = await db.query(
      "select operation_key, status, attempt_count, output_tokens, reasoning_tokens from public.ai_usage_operations order by created_at asc, operation_key asc",
    );
    const attempts = await db.query(
      "select attempt_number, status, http_status, error_code from public.ai_provider_attempts order by created_at asc, attempt_number asc",
    );
    assert.equal(ops.rows.length, 4, "all 4 operations persisted without colliding on draftId");
    assert.equal(attempts.rows.length, 6, "3 failed attempts + 3 succeeded attempt_number=1 rows all persisted");
    assert.deepEqual(ops.rows.map((r) => [r.status, r.attempt_count]).sort(), [
      ["failed", 3],
      ["succeeded", 1],
      ["succeeded", 1],
      ["succeeded", 1],
    ]);
  } finally {
    await db.close();
  }
});

test("video-plan failure log builder strictly allow-lists fields and video-ports stays console-free", async () => {
  const sanitized = buildVideoPlanFailureLogRecord({
    generationId: "https://signed.invalid/video.mp4?token=secret",
    contentType: "evil_kind",
    hasSourceImage: "yes",
    errorCode: "gsk_leaked_code",
    stage: "provider raw message",
    transient: "true",
    durationMs: -5,
  }, Date.parse("2026-12-17T21:00:00.000Z"));

  assert.deepEqual(sanitized, {
    event: "plan_failed",
    at: "2026-12-17T21:00:00.000Z",
    generationId: null,
    contentType: null,
    hasSourceImage: null,
    errorCode: "plan_failed",
    stage: null,
    transient: null,
    durationMs: null,
  });

  const portsSource = await readFile(new URL("../lib/mara/video-ports.ts", import.meta.url), "utf8");
  const genSource = await readFile(new URL("../lib/mara/video-generation.ts", import.meta.url), "utf8");
  assert.doesNotMatch(portsSource, /console\.log|console\.error/);
  const planCatch = genSource.match(/ports\.planMedia\([\s\S]*?\} catch \(reason\) \{([\s\S]*?)return \{ ok: false, status: 503, code: "plan_failed"/);
  assert.ok(planCatch, "planMedia catch block must exist");
  assert.doesNotMatch(planCatch[1], /reason\.message|reason\.stack/);
});

test('autopilot never marks an uncertain AI planning submission for automatic replay', async () => {
  for (const [reason,expected] of [[new AiError('unavailable','transport',undefined,true,'transport'),0], [new AiError('unavailable','server',undefined,true),0], [new AiError('malformed_response','invalid'),1]]) {
    const {ports}=makeOrchestratorPorts(async()=>{throw reason});
    let marks=0;ports.markRefundedPlanFailure=async()=>{marks++};
    await captureWarnings(()=>startVideoGeneration(ports,{ownerId:'owner',draftId:'draft',conversationId:'conv',scope:'post',kind:'reel',concept:'Idea',script:'',brief:'',idempotencyKey:`video:post:draft:${randomUUID()}`,sourceAsset:null,providerName:'openrouter',supportsImageToVideo:false,estimatedCostUsd:.5,monthlySpendLimitUsd:null,source:'autopilot'}));
    assert.equal(marks,expected,reason.message);
  }
});

test('a refused uncertain-planning claim refunds only the new reservation and reports the hold', async () => {
  const {ports,events}=makeOrchestratorPorts(async()=>{throw new Error('must not plan')});
  ports.prepareGeneration=async()=> 'planning_uncertain';
  const generationId=randomUUID();
  const result=await startVideoGeneration(ports,{ownerId:'owner',draftId:'draft',conversationId:'conv',scope:'post',kind:'reel',concept:'Idea',script:'',brief:'',idempotencyKey:`video:post:draft:${generationId}`,sourceAsset:null,providerName:'openrouter',supportsImageToVideo:false,estimatedCostUsd:.5,monthlySpendLimitUsd:null,generationId,source:'user_request'});
  assert.equal(result.ok,false);assert.equal(result.errorCode,'planning_submission_uncertain');
  assert.deepEqual(events.refunded,[generationId]);assert.equal(events.videoJobs,0);
});
