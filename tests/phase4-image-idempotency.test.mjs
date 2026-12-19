/**
 * Behavioral verification of Post Studio image-generation idempotency
 * (`POST /api/posts/[id]/generate` + `PostEditorModal` retry reset rules +
 * real PostgreSQL `0008`/`0025`/`0035`/`0087`/`0093` invariants via PGlite).
 *
 * Covers:
 *   1. Concurrent fresh retries with the same key (Pro, exact balance = 5)
 *   2. Concurrent fresh retries with the same key (Free, starter-funded 15)
 *   3. Network interruption after success (replay returns 200, no extra charge)
 *   4. Network interruption while in flight (processing/queued/generating -> 409, no reset)
 *   5. Refunded image-provider failure + concurrent retries with same key + recovery with fresh key
 *   6. Refund ordering (refund RPC executes before `mara_media_generations.status = 'failed'`)
 *   7. Refunded AI-copy failure (before generation row insert) + concurrent retries + recovery
 *   8. Concurrent distinct keys on the same draft (`mara_media_active_per_draft_uq` 23505)
 *   9. Duplicate 23505 when same deterministic generationId is already owned (must NOT refund winner)
 *  10. Fail-closed on DB read error / reserve RPC transport error (503, preserves idempotency key)
 *  11. Cross-owner & cross-post isolation (distinct deterministic generationIds)
 *  12. PostEditorModal client reset policy (502/503/409/408/402)
 *  13. Real PGlite check of `reserve_media_credits` (`already: true` on live retry, `invalid` after refund)
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";
import { createSupabaseLite } from "./helpers/pglite-supabase.mjs";

const OWNER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const POST_A = "11111111-1111-4111-8111-111111111111";
const POST_B = "22222222-2222-4222-8222-222222222222";
const ACTIVE_STATUSES = new Set(["queued", "generating", "processing"]);
const UUID_V5_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class AiError extends Error {
  constructor(code) { super(code); this.code = code; }
}
class MediaError extends Error {
  constructor(code, diagnostic = null) { super(code); this.code = code; this.diagnostic = diagnostic; }
}

/**
 * In-memory transactional store enforcing exact `0008`/`0025`/`0035`/`0087`/`0093`
 * schema constraints and RPC semantics for deterministic concurrency tests.
 */
function createHarness(opts = {}) {
  const generations = new Map(); // id -> row
  const ledger = new Map(); // generation_id -> row
  const reconciliationTasks = [];
  const removedAssets = [];
  const businesses = new Map([
    [OWNER_A, { owner_user_id: OWNER_A, plan: opts.plan ?? "pro", allow_automatic_paid_media: false, automation_level: opts.automationLevel ?? "manual" }],
    [OWNER_B, { owner_user_id: OWNER_B, plan: "pro", allow_automatic_paid_media: false, automation_level: "manual" }],
  ]);
  const ownerAllowance = new Map([[OWNER_A, opts.allowance ?? 150], [OWNER_B, 150]]);
  const ownerStarter = new Map([[OWNER_A, opts.starterEligible ? 15 : 0], [OWNER_B, 0]]);

  const events = [];
  const rpcCalls = [];
  let aiCalls = 0;
  let imageCalls = 0;
  let assetPuts = 0;
  let currentUserId = OWNER_A;
  let postKind = opts.postKind ?? "instagram_post";
  let savedVisual = false;
  let previousStoragePath = null;
  let failNextGenerationRead = false;
  let failNextReserveRpc = false;
  let suppressAlreadyFlag = false;
  let onAi = null;
  let onImage = null;
  let onReserve = null;
  let onGenerationInsert = null;
  let onGenerationUpdate = null;
  let onDraftUpdate = null;
  let onLedgerRead = null;
  let onRefundRpc = null;
  let onSettleRpc = null;
  let onRemoveAsset = null;
  let onGetPostDraft = null;
  let aiError = null;
  let imageError = null;

  function computeBalance(ownerId) {
    const b = businesses.get(ownerId);
    const allowance = b?.plan === "free" ? 0 : (ownerAllowance.get(ownerId) ?? 150);
    const starterGrant = ownerStarter.get(ownerId) ?? 0;
    let ordinaryUsed = 0;
    let starterUsed = 0;
    for (const row of ledger.values()) {
      if (row.owner_user_id !== ownerId) continue;
      if (row.status === "reserved" || row.status === "settled") {
        ordinaryUsed += row.credits - row.starter_credits_used;
        starterUsed += row.starter_credits_used;
      }
    }
    const ordinaryRemaining = Math.max(0, allowance - ordinaryUsed);
    const starterRemaining = Math.max(0, starterGrant - starterUsed);
    return {
      allowance,
      additional: 0,
      used: ordinaryUsed + starterUsed,
      remaining: ordinaryRemaining + starterRemaining,
      ordinaryRemaining,
      starterRemaining,
      starterEligible: starterGrant > 0,
      imageRemaining: ordinaryRemaining + starterRemaining,
      bonusGranted: 0,
      bonusUsed: 0,
      bonusRemaining: 0,
      adminCreditEligible: false,
    };
  }

  function filterRows(map, filters) {
    return [...map.values()].filter((row) => filters.every(({ op, col, val }) => {
      if (op === "eq") return row[col] === val;
      if (op === "in") return val.includes(row[col]);
      if (op === "gte") return String(row[col] ?? "") >= String(val);
      return true;
    }));
  }

  function makeQuery(table) {
    const q = {
      op: "select",
      patch: null,
      row: null,
      counting: false,
      filters: [],
      select(_cols, options) { q.op = "select"; q.counting = Boolean(options?.count); return q; },
      update(patch) { q.op = "update"; q.patch = patch; return q; },
      insert(row) { q.op = "insert"; q.row = row; return q; },
      upsert(row) { q.op = "upsert"; q.row = row; return q; },
      eq(col, val) { q.filters.push({ op: "eq", col, val }); return q; },
      in(col, val) { q.filters.push({ op: "in", col, val }); return q; },
      gte(col, val) { q.filters.push({ op: "gte", col, val }); return q; },
      async maybeSingle() {
        if (table === "businesses") {
          const hit = filterRows(businesses, q.filters)[0] ?? null;
          return { data: hit ? { ...hit } : null, error: null };
        }
        if (table === "mara_media_generations") {
          if (failNextGenerationRead) {
            failNextGenerationRead = false;
            return { data: null, error: { code: "08006", message: "connection failure" } };
          }
          const hit = filterRows(generations, q.filters)[0] ?? null;
          return { data: hit ? { ...hit } : null, error: null };
        }
        if (table === "voom_credit_ledger") {
          if (onLedgerRead) {
            const override = await onLedgerRead(q.filters);
            if (override !== undefined) return override;
          }
          const hit = filterRows(ledger, q.filters)[0] ?? null;
          return { data: hit ? { ...hit } : null, error: null };
        }
        return { data: null, error: null };
      },
      async execute() {
        if (table === "credit_reconciliation_tasks" && q.op === "upsert") {
          reconciliationTasks.push({ ...q.row });
          return { error: null };
        }
        if (table === "mara_drafts" && q.op === "update" && ("title" in (q.patch ?? {}) || "content" in (q.patch ?? {}))) {
          events.push("draft:update-copy");
          if (onDraftUpdate) {
            const override = await onDraftUpdate(q.patch);
            if (override !== undefined) return override;
          }
          return { error: null };
        }
        if (table === "mara_media_generations") {
          if (q.op === "select" && q.counting) {
            return { count: filterRows(generations, q.filters).length, error: null };
          }
          if (q.op === "insert") {
            const row = { created_at: new Date().toISOString(), ...q.row };
            if (onGenerationInsert) {
              const override = await onGenerationInsert(row, generations);
              if (override !== undefined) return override;
            }
            assert.ok(row.idempotency_key.length >= 16 && row.idempotency_key.length <= 200, "0008 key length");
            if (generations.has(row.id)) {
              return { error: { code: "23505", message: 'duplicate key value violates unique constraint "mara_media_generations_pkey"' } };
            }
            for (const existing of generations.values()) {
              if (existing.owner_user_id === row.owner_user_id && existing.idempotency_key === row.idempotency_key) {
                return { error: { code: "23505", message: 'duplicate key value violates unique constraint "mara_media_generations_owner_user_id_idempotency_key_key"' } };
              }
              if (
                row.draft_id &&
                existing.owner_user_id === row.owner_user_id &&
                existing.draft_id === row.draft_id &&
                ACTIVE_STATUSES.has(existing.status) &&
                ACTIVE_STATUSES.has(row.status)
              ) {
                return { error: { code: "23505", message: 'duplicate key value violates unique constraint "mara_media_active_per_draft_uq"' } };
              }
            }
            generations.set(row.id, row);
            events.push(`gen:insert:${row.id}:${row.status}`);
            return { error: null };
          }
          if (q.op === "update") {
            const matched = filterRows(generations, q.filters);
            if (onGenerationUpdate) {
              const override = await onGenerationUpdate(q.patch, matched);
              if (override !== undefined) return override;
            }
            for (const row of matched) {
              Object.assign(row, q.patch);
              events.push(`gen:update:${row.id}:${q.patch.status ?? "patch"}`);
            }
            return { error: null };
          }
        }
        return { data: null, error: null };
      },
      then(resolve, reject) { return q.execute().then(resolve, reject); },
    };
    return q;
  }

  const admin = {
    from: makeQuery,
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === "starter_credit_state") {
        const grant = ownerStarter.get(args.p_owner_user_id) ?? 0;
        let used = 0;
        for (const row of ledger.values()) {
          if (row.owner_user_id === args.p_owner_user_id && (row.status === "reserved" || row.status === "settled")) {
            used += row.starter_credits_used;
          }
        }
        return { data: { eligible: grant > 0, remaining: grant - used, used }, error: null };
      }
      if (name === "admin_credit_state") {
        return { data: { eligible: false, granted: 0, used: 0, remaining: 0 }, error: null };
      }
      if (name === "media_credit_balance") {
        return { data: computeBalance(args.p_owner_user_id), error: null };
      }
      if (name === "reserve_media_credits") {
        if (onReserve) await onReserve(args);
        if (failNextReserveRpc) {
          failNextReserveRpc = false;
          return { data: null, error: { code: "57014", message: "statement timeout" } };
        }
        const { p_owner_user_id: ownerId, p_generation_id: genId, p_media_type: mediaType, p_credits: credits, p_source: source } = args;
        const b = businesses.get(ownerId);
        const bal = computeBalance(ownerId);
        if (!b) return { data: { ok: false, reason: "plan_not_allowed" }, error: null };
        if (b.plan === "free" && (!bal.starterEligible || mediaType !== "image" || credits !== 5)) {
          return { data: { ok: false, reason: "plan_not_allowed" }, error: null };
        }
        const prior = ledger.get(genId);
        if (prior) {
          if (prior.owner_user_id !== ownerId || prior.media_type !== mediaType || prior.source !== source || prior.credits !== credits || !["reserved", "settled"].includes(prior.status)) {
            events.push(`rpc:reserve:${genId}:invalid:${prior.status}`);
            return { data: { ok: false, reason: "invalid" }, error: null };
          }
          events.push(`rpc:reserve:${genId}:already`);
          return {
            data: {
              ...bal,
              ok: true,
              ...(suppressAlreadyFlag ? {} : { already: true }),
              starterFunded: prior.starter_credits_used > 0,
              bonusFunded: false,
            },
            error: null,
          };
        }
        const starterUsed = source === "user_request" && mediaType === "image" && credits === 5 && bal.starterRemaining >= 5 ? 5 : 0;
        const ordinaryUsed = starterUsed > 0 ? 0 : Math.min(credits, bal.ordinaryRemaining);
        if (starterUsed + ordinaryUsed < credits) {
          return { data: { ok: false, reason: "insufficient_credits", remaining: bal.remaining, allowance: bal.allowance, used: bal.used }, error: null };
        }
        ledger.set(genId, { owner_user_id: ownerId, generation_id: genId, media_type: mediaType, credits, starter_credits_used: starterUsed, source, status: "reserved" });
        events.push(`rpc:reserve:${genId}:ok`);
        const after = computeBalance(ownerId);
        return { data: { ...after, ok: true, starterFunded: starterUsed > 0, bonusFunded: false }, error: null };
      }
      if (name === "refund_media_credits") {
        if (onRefundRpc) {
          const override = await onRefundRpc(args, ledger);
          if (override !== undefined) return override;
        }
        const row = ledger.get(args.p_generation_id);
        if (row && row.owner_user_id === args.p_owner_user_id && ["reserved", "settled"].includes(row.status) && (row.starter_credits_used === 0 || row.status === "reserved")) {
          row.status = "refunded";
          events.push(`rpc:refund:${args.p_generation_id}:true`);
          return { data: { ok: true, refunded: true }, error: null };
        }
        events.push(`rpc:refund:${args.p_generation_id}:false`);
        return { data: { ok: true, refunded: false }, error: null };
      }
      if (name === "settle_media_credits") {
        if (onSettleRpc) {
          const override = await onSettleRpc(args, ledger);
          if (override !== undefined) return override;
        }
        const row = ledger.get(args.p_generation_id);
        if (row && row.owner_user_id === args.p_owner_user_id && row.status === "reserved") {
          row.status = "settled";
          events.push(`rpc:settle:${args.p_generation_id}:true`);
          return { data: { ok: true, settled: true }, error: null };
        }
        return { data: { ok: true, settled: false }, error: null };
      }
      return { data: null, error: null };
    },
  };

  return {
    generations,
    ledger,
    reconciliationTasks,
    removedAssets,
    events,
    rpcCalls,
    get aiCalls() { return aiCalls; },
    get imageCalls() { return imageCalls; },
    get assetPuts() { return assetPuts; },
    setUser(id) { currentUserId = id; },
    setPostKind(k) { postKind = k; },
    setPreviousStoragePath(p) { previousStoragePath = p; },
    setOnAi(fn) { onAi = fn; },
    setOnImage(fn) { onImage = fn; },
    setOnReserve(fn) { onReserve = fn; },
    setOnGenerationInsert(fn) { onGenerationInsert = fn; },
    setOnGenerationUpdate(fn) { onGenerationUpdate = fn; },
    setOnDraftUpdate(fn) { onDraftUpdate = fn; },
    setOnLedgerRead(fn) { onLedgerRead = fn; },
    setOnRefundRpc(fn) { onRefundRpc = fn; },
    setOnSettleRpc(fn) { onSettleRpc = fn; },
    setOnRemoveAsset(fn) { onRemoveAsset = fn; },
    setOnGetPostDraft(fn) { onGetPostDraft = fn; },
    setAiError(err) { aiError = err; },
    setImageError(err) { imageError = err; },
    setFailNextGenerationRead(v) { failNextGenerationRead = v; },
    setFailNextReserveRpc(v) { failNextReserveRpc = v; },
    setSuppressAlreadyFlag(v) { suppressAlreadyFlag = v; },
    computeBalance,
    doubles: {
      AiError,
      MediaError,
      createAiProvider: () => ({
        async structured() {
          aiCalls += 1;
          const idx = aiCalls;
          if (onAi) await onAi(idx);
          if (aiError) throw aiError;
          return { concept: "Fresh concept", caption: "New caption", cta: "", hashtags: [], visualPrompt: "clean studio photo" };
        },
      }),
      getMediaConfig: () => ({ provider: "fake", imageModel: "fake-img" }),
      createMediaProvider: () => ({
        async generateImage() {
          imageCalls += 1;
          const idx = imageCalls;
          if (onImage) await onImage(idx);
          if (imageError) throw imageError;
          return { bytes: Buffer.alloc(64, 1), mimeType: "image/png" };
        },
      }),
      inspectImageBytes: () => ({ width: 1080, height: 1080, mimeType: "image/png" }),
      aspectMatches: () => true,
      applyPostOverlay: async (input) => input,
      getCurrentUser: async () => ({ id: currentUserId, email: `${currentUserId}@voom.test` }),
      getPostDraft: async (_admin, _ownerId, id) => {
        if (onGetPostDraft) {
          const override = await onGetPostDraft(id);
          if (override !== undefined) return override;
        }
        return {
          id,
          kind: postKind,
          format: "1:1",
          mediaBrief: null,
          conversationId: "conv-1",
          concept: null,
          title: "Old title",
          content: "Old caption",
          visual: savedVisual ? { storagePath: "posts/saved.png" } : undefined,
        };
      },
      loadPostBrandContext: async () => ({
        brandName: "Acme",
        brandDescription: "Candles",
        industry: "Retail",
        targetCustomer: "Buyers",
        mainGoal: "Sales",
        brandPersonality: "Warm",
        contentFrequency: "weekly",
      }),
      loadPostPlanContext: async () => null,
      normalizeMediaBrief: (v) => v,
      putPostAsset: async () => {
        assetPuts += 1;
        savedVisual = true;
        return { storagePath: `posts/new-${assetPuts}.png`, previousStoragePath };
      },
      removePostAssetObject: async (_admin, _ownerId, path) => {
        removedAssets.push(path);
        if (onRemoveAsset) await onRemoveAsset(path);
      },
      syncPostToCalendar: async () => {},
      startPostStudioVideo: async () => { throw new Error("unexpected video call"); },
      estimateMediaCostUsd: () => 0.01,
      normalizeAllowAutomaticPaidMedia: () => false,
      consumeAiRateLimit: async () => true,
      rateLimitedResponse: () => Response.json({ error: "rate limited" }, { status: 429 }),
      createAdminClient: () => admin,
    },
  };
}

let activeDoubles = null;
globalThis.__voomImageIdemGet = () => activeDoubles;
globalThis.__voomImageIdemErrors = { AiError, MediaError };
const shimSource = [
  "const g = () => globalThis.__voomImageIdemGet();",
  "export const { AiError, MediaError } = globalThis.__voomImageIdemErrors;",
  ...[
    "createAiProvider", "getMediaConfig", "createMediaProvider", "inspectImageBytes", "aspectMatches",
    "applyPostOverlay", "getCurrentUser", "getPostDraft", "loadPostBrandContext", "loadPostPlanContext",
    "normalizeMediaBrief", "putPostAsset", "removePostAssetObject", "syncPostToCalendar",
    "startPostStudioVideo", "estimateMediaCostUsd", "normalizeAllowAutomaticPaidMedia",
    "consumeAiRateLimit", "rateLimitedResponse", "createAdminClient",
  ].map((name) => `export const ${name} = (...args) => g().${name}(...args);`),
].join("\n");
const shimUrl = `data:text/javascript;base64,${Buffer.from(shimSource).toString("base64")}`;
const IO = new Set([
  "@/lib/ai", "@/lib/media", "@/lib/media/media-inspect", "@/lib/media/image-overlay",
  "@/lib/voom/server-data", "@/lib/post/server-data", "@/lib/mara/video-service",
  "@/lib/mara/media-spend", "@/lib/rate-limit", "@/utils/supabase/admin",
]);
registerHooks({
  resolve(specifier, ctx, next) {
    if (IO.has(specifier) && decodeURIComponent(ctx.parentURL ?? "").endsWith("/app/api/posts/[id]/generate/route.ts")) {
      return { url: shimUrl, shortCircuit: true };
    }
    return next(specifier, ctx);
  },
});

const route = await importApp("app/api/posts/[id]/generate/route.ts");

function invoke(postId, body) {
  return route.POST(
    new Request(`http://voom.test/api/posts/${postId}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: postId }) },
  );
}

test("1. concurrent fresh retries with same key (Pro, exact balance 5): single reservation, single charge, winner not refunded", async () => {
  const h = createHarness({ plan: "pro", allowance: 5 });
  activeDoubles = h.doubles;
  const gate = deferred();
  const aiEntered = deferred();
  h.setOnAi(async () => { aiEntered.resolve(); await gate.promise; });

  const key = "idem-concurrent-pro-0001";
  const reqA = invoke(POST_A, { idempotencyKey: key });
  await aiEntered.promise;
  // Request B arrives while A holds the reservation and is inside AI copy generation (before mara_media_generations insert).
  const resB = await invoke(POST_A, { idempotencyKey: key });
  const bodyB = await resB.json();
  assert.equal(resB.status, 409, "duplicate in-flight retry must return 409, not 402 insufficient_credits");
  assert.equal(bodyB.idempotencyReset, false, "in-flight 409 must keep caller key");

  gate.resolve();
  const resA = await reqA;
  assert.equal(resA.status, 200);
  assert.equal(h.ledger.size, 1, "exactly one ledger row created");
  const [entry] = [...h.ledger.values()];
  assert.match(entry.generation_id, UUID_V5_RE);
  assert.equal(entry.status, "settled", "loser must not refund winner's reservation");
  assert.equal(h.computeBalance(OWNER_A).remaining, 0);
  assert.equal(h.aiCalls, 1);
  assert.equal(h.imageCalls, 1);
});

test("2. concurrent fresh retries with same key (Free starter-funded): single starter debit, loser gets 409", async () => {
  const h = createHarness({ plan: "free", starterEligible: true });
  activeDoubles = h.doubles;
  const gate = deferred();
  const aiEntered = deferred();
  h.setOnAi(async () => { aiEntered.resolve(); await gate.promise; });

  const key = "idem-concurrent-starter-01";
  const reqA = invoke(POST_A, { idempotencyKey: key });
  await aiEntered.promise;
  const resB = await invoke(POST_A, { idempotencyKey: key });
  const bodyB = await resB.json();
  assert.equal(resB.status, 409, "starter_attempt_already_reserved maps to 409");
  assert.equal(bodyB.idempotencyReset, false);

  gate.resolve();
  const resA = await reqA;
  assert.equal(resA.status, 200);
  assert.equal(h.ledger.size, 1);
  const [entry] = [...h.ledger.values()];
  assert.equal(entry.status, "settled");
  assert.equal(entry.starter_credits_used, 5);
  assert.equal(h.computeBalance(OWNER_A).starterRemaining, 10);
  assert.equal(h.imageCalls, 1);
});

test("3. network interruption after success: replay with same key returns 200 with zero new reservations", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  const key = "idem-dropped-200-key-0001";

  const first = await invoke(POST_A, { idempotencyKey: key });
  assert.equal(first.status, 200);
  const rpcCountAfterFirst = h.rpcCalls.length;

  const replay = await invoke(POST_A, { idempotencyKey: key });
  const replayBody = await replay.json();
  assert.equal(replay.status, 200);
  assert.equal(replayBody.post.id, POST_A);
  assert.equal(h.rpcCalls.length, rpcCountAfterFirst, "no credit RPC called on completed replay");
  assert.equal(h.imageCalls, 1);
  assert.equal(h.computeBalance(OWNER_A).remaining, 15);
});

test("4. network interruption while in flight: queued/generating/processing replay returns 409 without reset", async () => {
  const key = "idem-inflight-states-0001";
  const expectedKey = `post-studio-img:${POST_A}:${createHash("sha256").update(key).digest("hex")}`;
  for (const status of ["queued", "generating", "processing", "pending_confirmation"]) {
    const h = createHarness({ plan: "pro" });
    activeDoubles = h.doubles;
    h.generations.set("99999999-9999-4999-8999-999999999999", {
      id: "99999999-9999-4999-8999-999999999999",
      owner_user_id: OWNER_A,
      draft_id: POST_A,
      idempotency_key: expectedKey,
      status,
    });
    const res = await invoke(POST_A, { idempotencyKey: key });
    const body = await res.json();
    assert.equal(res.status, 409, `${status} must return 409`);
    assert.equal(body.idempotencyReset, false, `${status} must not reset key`);
    assert.equal(h.rpcCalls.filter((c) => c.name === "reserve_media_credits").length, 0);
  }
});

test("5. refunded image failure + concurrent retries with same key + successful recovery with fresh key", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  h.setImageError(new MediaError("unavailable"));
  const key1 = "idem-failed-image-key-001";

  const failed = await invoke(POST_A, { idempotencyKey: key1 });
  const failedBody = await failed.json();
  assert.equal(failed.status, 503);
  assert.ok(failedBody.post, "503 preserves post so PostEditorModal resets its key");
  assert.equal(h.ledger.size, 1);
  const [g1] = [...h.ledger.values()];
  assert.equal(g1.status, "refunded");
  assert.equal(h.computeBalance(OWNER_A).remaining, 20);

  // Refund must happen before status = 'failed' becomes visible.
  const refundIdx = h.events.findIndex((e) => e.startsWith("rpc:refund:"));
  const failedIdx = h.events.findIndex((e) => e.endsWith(":failed"));
  assert.ok(refundIdx >= 0 && failedIdx > refundIdx, `refund (${refundIdx}) must precede failed update (${failedIdx})`);

  // Concurrent retries carrying the SAME failed key (e.g. response lost / duplicate retry)
  // must NEVER mint fresh random keys, reserve credits, or invoke providers.
  h.setImageError(null);
  const [retry1, retry2] = await Promise.all([
    invoke(POST_A, { idempotencyKey: key1 }),
    invoke(POST_A, { idempotencyKey: key1 }),
  ]);
  for (const res of [retry1, retry2]) {
    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.idempotencyReset, true);
  }
  assert.equal(h.generations.size, 1, "no fresh random generation rows minted for failed key");
  assert.equal(h.ledger.size, 1, "no duplicate ledger reservations");
  assert.equal(h.rpcCalls.filter((c) => c.name === "reserve_media_credits").length, 1);
  assert.equal(h.imageCalls, 1);

  // Recovery: explicit retry with a fresh key succeeds and charges exactly once net.
  const key2 = "idem-failed-image-key-002";
  const recovered = await invoke(POST_A, { idempotencyKey: key2 });
  assert.equal(recovered.status, 200);
  assert.equal(h.ledger.size, 2);
  const statuses = [...h.ledger.values()].map((r) => r.status).sort();
  assert.deepEqual(statuses, ["refunded", "settled"]);
  assert.equal(h.computeBalance(OWNER_A).remaining, 15);
  assert.equal(h.imageCalls, 2);

  // Replaying key2 after a dropped 200 returns 200 without charging again.
  const replay2 = await invoke(POST_A, { idempotencyKey: key2 });
  assert.equal(replay2.status, 200);
  assert.equal(h.computeBalance(OWNER_A).remaining, 15);
});

test("6. refunded AI-copy failure (before row insert) + concurrent retries with same key + recovery", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  h.setAiError(new Error("upstream_502"));
  const key1 = "idem-failed-ai-copy-0001";

  const failed = await invoke(POST_A, { idempotencyKey: key1 });
  const failedBody = await failed.json();
  assert.equal(failed.status, 502);
  assert.match(failedBody.error, /Your draft is unchanged\./);
  assert.equal(h.generations.size, 0, "no mara_media_generations row inserted when AI copy fails");
  assert.equal(h.ledger.size, 1);
  assert.equal([...h.ledger.values()][0].status, "refunded");

  // Concurrent replays of key1 (when response was dropped) must be rejected via ledger refunded state.
  h.setAiError(null);
  const [r1, r2] = await Promise.all([
    invoke(POST_A, { idempotencyKey: key1 }),
    invoke(POST_A, { idempotencyKey: key1 }),
  ]);
  for (const res of [r1, r2]) {
    const body = await res.json();
    assert.equal(res.status, 409);
    assert.equal(body.idempotencyReset, true);
  }
  assert.equal(h.ledger.size, 1, "no second reservation created for refunded key");
  assert.equal(h.aiCalls, 1, "AI provider not invoked again");

  // Fresh key recovers cleanly.
  const ok = await invoke(POST_A, { idempotencyKey: "idem-failed-ai-copy-0002" });
  assert.equal(ok.status, 200);
  assert.equal(h.computeBalance(OWNER_A).remaining, 15);
});

test("7. concurrent distinct keys on same draft (mara_media_active_per_draft_uq 23505): loser refunds only its own reservation", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  const imgGate = deferred();
  const imgEntered = deferred();
  h.setOnImage(async () => { imgEntered.resolve(); await imgGate.promise; });

  const req1 = invoke(POST_A, { idempotencyKey: "idem-distinct-key-alpha-1" });
  await imgEntered.promise; // Request 1 has inserted processing row for POST_A.

  const res2 = await invoke(POST_A, { idempotencyKey: "idem-distinct-key-beta-02" });
  const body2 = await res2.json();
  assert.equal(res2.status, 409);
  assert.equal(body2.idempotencyReset, true, "loser's refunded key must be rotated");

  imgGate.resolve();
  const res1 = await req1;
  assert.equal(res1.status, 200);
  assert.equal(h.ledger.size, 2);
  const statuses = [...h.ledger.values()].map((r) => r.status).sort();
  assert.deepEqual(statuses, ["refunded", "settled"]);
  assert.equal(h.computeBalance(OWNER_A).remaining, 15, "only winner stayed charged");
});

test("8. duplicate 23505 for the SAME deterministic generationId does not refund winner", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  h.setSuppressAlreadyFlag(true); // Simulate a caller/mock bypassing `already: true` and racing into INSERT.
  const imgGate = deferred();
  const imgEntered = deferred();
  h.setOnImage(async () => { imgEntered.resolve(); await imgGate.promise; });

  const key = "idem-same-gen-23505-0001";
  const req1 = invoke(POST_A, { idempotencyKey: key });
  await imgEntered.promise;

  const res2 = await invoke(POST_A, { idempotencyKey: key });
  const body2 = await res2.json();
  assert.equal(res2.status, 409);
  assert.equal(body2.idempotencyReset, false);

  imgGate.resolve();
  const res1 = await req1;
  assert.equal(res1.status, 200);
  const [entry] = [...h.ledger.values()];
  assert.equal(entry.status, "settled", "23505 loser sharing generationId must not refund winner");
});

test("9. DB read failure and reserve RPC failure fail closed with 503 and preserve idempotency key", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  h.setFailNextGenerationRead(true);
  const readFail = await invoke(POST_A, { idempotencyKey: "idem-db-blip-read-000001" });
  const readBody = await readFail.json();
  assert.equal(readFail.status, 503);
  assert.equal(readBody.idempotencyReset, false);
  assert.equal(h.rpcCalls.filter((c) => c.name === "reserve_media_credits").length, 0);

  h.setFailNextReserveRpc(true);
  const rpcFail = await invoke(POST_A, { idempotencyKey: "idem-db-blip-rpc-0000002" });
  const rpcBody = await rpcFail.json();
  assert.equal(rpcFail.status, 503);
  assert.equal(rpcBody.idempotencyReset, false);
  assert.equal(h.aiCalls, 0);
});

test("10. same idempotencyKey across distinct owners or distinct posts maps to distinct generationIds", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  const sharedKey = "idem-shared-client-token1";

  h.setUser(OWNER_A);
  assert.equal((await invoke(POST_A, { idempotencyKey: sharedKey })).status, 200);
  assert.equal((await invoke(POST_B, { idempotencyKey: sharedKey })).status, 200);
  h.setUser(OWNER_B);
  assert.equal((await invoke(POST_A, { idempotencyKey: sharedKey })).status, 200);

  assert.equal(h.ledger.size, 3, "no cross-owner or cross-post generationId collision");
});

test("11. PostEditorModal keeps key on uncertain gateway failures and resets on refunded/terminal errors", () => {
  const src = readFileSync(new URL("../components/voom/modals/PostEditorModal.tsx", import.meta.url), "utf8");
  const match = src.match(/if \(([^\n{}]+)\) \{\s*imageIdemRef\.current = null;\s*\}/);
  assert.ok(match, "found imageIdemRef reset guard");
  const shouldReset = new Function("response", "body", `return Boolean(${match[1]});`);

  assert.equal(shouldReset({ status: 409 }, { idempotencyReset: true }), true);
  assert.equal(shouldReset({ status: 409 }, {}), false);
  assert.equal(shouldReset({ status: 408 }, {}), false);
  assert.equal(shouldReset({ status: 402 }, {}), true);
  assert.equal(shouldReset({ status: 429 }, {}), true);
  assert.equal(shouldReset({ status: 503 }, { post: { id: POST_A } }), true);
  assert.equal(shouldReset({ status: 503 }, { idempotencyReset: true }), true);
  assert.equal(shouldReset({ status: 503 }, {}), false);
  assert.equal(shouldReset({ status: 502 }, { error: "MARA couldn't write that post. Please retry. Your draft is unchanged." }), true);
  assert.equal(shouldReset({ status: 502 }, {}), false);
  // Explicit idempotencyReset: false MUST override status/body heuristics so
  // unresolved reservations never authorize a fresh key.
  assert.equal(shouldReset({ status: 503 }, { post: { id: POST_A }, idempotencyReset: false }), false);
  assert.equal(shouldReset({ status: 502 }, { error: "Your draft is unchanged.", idempotencyReset: false }), false);
  assert.equal(shouldReset({ status: 429 }, { idempotencyReset: false }), false);
  assert.equal(shouldReset({ status: 409 }, { idempotencyReset: false }), false);
});

test("12. real PostgreSQL (PGlite 0008..0106): reserve_media_credits returns already:true while active and invalid after refund", async () => {
  const { db } = await createSupabaseLite();
  try {
    const owner = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const genId = "dddddddd-dddd-5ddd-8ddd-dddddddddddd";
    await db.query("insert into auth.users (id) values ($1)", [owner]);
    await db.query("insert into public.businesses (owner_user_id, brand_name, plan, automation_level) values ($1, 'Idem', 'pro', 'manual')", [owner]);

    const r1 = (await db.query("select public.reserve_media_credits($1, $2, 'image', 5, 'user_request') as r", [owner, genId])).rows[0].r;
    assert.equal(r1.ok, true);
    assert.equal(r1.already, undefined);

    const r2 = (await db.query("select public.reserve_media_credits($1, $2, 'image', 5, 'user_request') as r", [owner, genId])).rows[0].r;
    assert.equal(r2.ok, true);
    assert.equal(r2.already, true);

    const rf = (await db.query("select public.refund_media_credits($1, $2) as r", [owner, genId])).rows[0].r;
    assert.equal(rf.ok, true);
    assert.equal(rf.refunded, true);

    const r3 = (await db.query("select public.reserve_media_credits($1, $2, 'image', 5, 'user_request') as r", [owner, genId])).rows[0].r;
    assert.equal(r3.ok, false);
    assert.equal(r3.reason, "invalid");

    const ledgerRows = (await db.query("select status from public.voom_credit_ledger where owner_user_id = $1 and generation_id = $2", [owner, genId])).rows;
    assert.deepEqual(ledgerRows, [{ status: "refunded" }]);
  } finally {
    await db.close();
  }
});

test("13. refund failure on image error (default, not_configured, rate_limited): never resets key while unresolved, recovers after refund", async () => {
  for (const err of [new MediaError("unavailable"), new MediaError("not_configured"), new MediaError("rate_limited")]) {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setImageError(err);
    let refundBroken = true;
    h.setOnRefundRpc(async () => (refundBroken ? { data: null, error: { code: "57014", message: "refund timeout" } } : undefined));

    const key1 = `idem-refund-fail-${err.code}-1`;
    const first = await invoke(POST_A, { idempotencyKey: key1 });
    const firstBody = await first.json();
    assert.equal(first.status, 503, `${err.code}: unresolved refund returns 503 (never 429)`);
    assert.equal(firstBody.idempotencyReset, false, `${err.code}: must not authorize fresh key`);
    assert.equal(firstBody.post, undefined, `${err.code}: omit post so legacy clients cannot reset key`);
    assert.equal([...h.ledger.values()][0].status, "reserved");
    assert.ok(h.reconciliationTasks.some((t) => t.action === "refund"), "refund reconciliation task enqueued");

    // Replaying key1 while refund RPC is still failing keeps key locked and never re-reserves.
    const replayBlocked = await invoke(POST_A, { idempotencyKey: key1 });
    const replayBlockedBody = await replayBlocked.json();
    assert.equal(replayBlocked.status, 409);
    assert.equal(replayBlockedBody.idempotencyReset, false);
    assert.equal(h.rpcCalls.filter((c) => c.name === "reserve_media_credits").length, 1);

    // Once refund RPC recovers, replay completes the refund and then authorizes key rotation.
    refundBroken = false;
    const replayRecovered = await invoke(POST_A, { idempotencyKey: key1 });
    const replayRecoveredBody = await replayRecovered.json();
    assert.equal(replayRecovered.status, 409);
    assert.equal(replayRecoveredBody.idempotencyReset, true);
    assert.equal([...h.ledger.values()][0].status, "refunded");
    assert.equal(h.computeBalance(OWNER_A).remaining, 20);
  }
});

test("14. refund RPC returning refunded:false or timing out after commit relies on verified ledger state", async () => {
  // (a) refunded:false while ledger stays reserved -> NOT reset.
  const h1 = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h1.doubles;
  h1.setImageError(new MediaError("not_configured"));
  h1.setOnRefundRpc(async () => ({ data: { ok: true, refunded: false }, error: null }));
  const r1 = await invoke(POST_A, { idempotencyKey: "idem-refund-false-res-01" });
  const b1 = await r1.json();
  assert.equal(r1.status, 503);
  assert.equal(b1.idempotencyReset, false);

  // (b) refund RPC times out AFTER actually committing refunded -> readback confirms refunded -> reset allowed.
  const h2 = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h2.doubles;
  h2.setImageError(new MediaError("not_configured"));
  h2.setOnRefundRpc(async (args, ledger) => {
    const row = ledger.get(args.p_generation_id);
    if (row) row.status = "refunded";
    return { data: null, error: { code: "08006", message: "connection dropped after commit" } };
  });
  const r2 = await invoke(POST_A, { idempotencyKey: "idem-refund-postcommit-1" });
  const b2 = await r2.json();
  assert.equal(r2.status, 503);
  assert.equal(b2.idempotencyReset, true);
});

test("15. refund failure on AI-copy failure (post 502 & story rate_limited/not_configured): holds key until reconciled", async () => {
  for (const [kind, err] of [["instagram_post", new Error("boom")], ["story", new AiError("rate_limited")], ["story", new AiError("not_configured")]]) {
    const h = createHarness({ plan: "pro", allowance: 20, postKind: kind });
    activeDoubles = h.doubles;
    h.setAiError(err);
    h.setOnRefundRpc(async () => ({ data: null, error: { code: "57014", message: "refund timeout" } }));

    const key1 = `idem-ai-refund-${kind}-${err.code ?? "502"}`;
    const failed = await invoke(POST_A, { idempotencyKey: key1 });
    const failedBody = await failed.json();
    assert.equal(failed.status, 503);
    assert.equal(failedBody.idempotencyReset, false);
    assert.ok(!String(failedBody.error).includes("Your draft is unchanged."), "must not trigger legacy 502 reset");
    assert.equal(h.generations.size, 0);
    assert.equal([...h.ledger.values()][0].status, "reserved");

    // Replay while ledger is still reserved (no generation row) hits `already: true` -> 409, no reset, no AI call.
    h.setAiError(null);
    const blocked = await invoke(POST_A, { idempotencyKey: key1 });
    const blockedBody = await blocked.json();
    assert.equal(blocked.status, 409);
    assert.equal(blockedBody.idempotencyReset, false);
    assert.equal(h.aiCalls, 1);

    // Simulate reconciliation cron completing the refund.
    [...h.ledger.values()][0].status = "refunded";
    const ready = await invoke(POST_A, { idempotencyKey: key1 });
    const readyBody = await ready.json();
    assert.equal(ready.status, 409);
    assert.equal(readyBody.idempotencyReset, true);

    const ok = await invoke(POST_A, { idempotencyKey: `${key1}-fresh` });
    assert.equal(ok.status, 200);
    assert.equal(h.computeBalance(OWNER_A).remaining, 15);
  }
});

test("16. refund failure on 23505 active-draft collision: loser keeps key until its own refund completes", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  const imgGate = deferred();
  const imgEntered = deferred();
  h.setOnImage(async () => { imgEntered.resolve(); await imgGate.promise; });
  h.setOnRefundRpc(async () => ({ data: null, error: { code: "57014", message: "refund timeout" } }));

  const req1 = invoke(POST_A, { idempotencyKey: "idem-23505-winner-key-01" });
  await imgEntered.promise;

  const key2 = "idem-23505-loser-key-002";
  const res2 = await invoke(POST_A, { idempotencyKey: key2 });
  const body2 = await res2.json();
  assert.equal(res2.status, 409);
  assert.equal(body2.idempotencyReset, false, "loser must not rotate key when its own refund failed");

  imgGate.resolve();
  assert.equal((await req1).status, 200);
  // Winner settled, loser still reserved (pending reconciliation).
  assert.deepEqual([...h.ledger.values()].map((r) => r.status).sort(), ["reserved", "settled"]);

  // Replaying key2 while still reserved stays locked; after reconciliation finishes it unlocks.
  const stillLocked = await invoke(POST_A, { idempotencyKey: key2 });
  assert.equal(stillLocked.status, 409);
  assert.equal((await stillLocked.json()).idempotencyReset, false);

  const loserRow = [...h.ledger.values()].find((r) => r.status === "reserved");
  loserRow.status = "refunded";
  const unlocked = await invoke(POST_A, { idempotencyKey: key2 });
  assert.equal(unlocked.status, 409);
  assert.equal((await unlocked.json()).idempotencyReset, true);
});

test("17. ambiguous non-23505 generation insert outcomes: reset only when row and refund are both confirmed", async () => {
  // (a) Insert fails without committing, refund succeeds -> 503 + idempotencyReset: true.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setOnGenerationInsert(async () => ({ error: { code: "40001", message: "serialization failure" } }));
    const res = await invoke(POST_A, { idempotencyKey: "idem-ins-fail-clean-0001" });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.idempotencyReset, true);
    assert.equal([...h.ledger.values()][0].status, "refunded");
  }
  // (b) Insert fails without committing, refund fails -> 503 + idempotencyReset: false.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setOnGenerationInsert(async () => ({ error: { code: "40001", message: "serialization failure" } }));
    h.setOnRefundRpc(async () => ({ data: null, error: { code: "57014", message: "timeout" } }));
    const res = await invoke(POST_A, { idempotencyKey: "idem-ins-fail-norefund-1" });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.idempotencyReset, false);
  }
  // (c) Insert times out AFTER committing processing row; readback sees it, refund + mark-failed succeed -> true.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setOnGenerationInsert(async (row, map) => {
      map.set(row.id, { ...row });
      return { error: { code: "08006", message: "connection lost after commit" } };
    });
    const res = await invoke(POST_A, { idempotencyKey: "idem-ins-timeout-landed1" });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.idempotencyReset, true);
    assert.equal([...h.generations.values()][0].status, "failed");
    assert.equal([...h.ledger.values()][0].status, "refunded");
  }
  // (d) Insert times out AFTER committing, mark-failed update FAILS -> 503 + idempotencyReset: false.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setOnGenerationInsert(async (row, map) => {
      map.set(row.id, { ...row });
      return { error: { code: "08006", message: "connection lost after commit" } };
    });
    h.setOnGenerationUpdate(async () => ({ error: { code: "57014", message: "update failed" } }));
    const res = await invoke(POST_A, { idempotencyKey: "idem-ins-timeout-upderr1" });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.idempotencyReset, false);
    assert.equal([...h.generations.values()][0].status, "processing");
  }
  // (e) Insert fails AND readback fails -> 503 + idempotencyReset: false.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setOnGenerationInsert(async () => {
      h.setFailNextGenerationRead(true);
      return { error: { code: "08006", message: "connection lost" } };
    });
    const res = await invoke(POST_A, { idempotencyKey: "idem-ins-readback-err-01" });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.idempotencyReset, false);
  }
});

test("18. failed mark-failed update in catch blocks idempotency reset even when refund succeeds", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  h.setImageError(new MediaError("unavailable"));
  h.setOnGenerationUpdate(async (patch) => (patch.status === "failed" ? { error: { code: "57014", message: "update failed" } } : undefined));

  const res = await invoke(POST_A, { idempotencyKey: "idem-mark-failed-err-001" });
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.equal(body.idempotencyReset, false);
  assert.equal(body.post, undefined);
  assert.equal([...h.ledger.values()][0].status, "refunded");
});

test("19. ambiguous/failed completed update: never refunds stored visual; recovers if post-commit readback confirms completed", async () => {
  // (a) Update fails and row stays processing -> no refund, no old asset removal, settles, returns 503 + false.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setPreviousStoragePath(`${OWNER_A}/post-assets/old.png`);
    h.setOnGenerationUpdate(async (patch) => (patch.status === "completed" ? { error: { code: "57014", message: "update timeout" } } : undefined));
    const key = "idem-complete-upd-fail-1";
    const res = await invoke(POST_A, { idempotencyKey: key });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.idempotencyReset, false);
    assert.equal(body.post, undefined);
    assert.equal(h.rpcCalls.filter((c) => c.name === "refund_media_credits").length, 0);
    assert.equal([...h.ledger.values()][0].status, "settled");
    assert.equal([...h.generations.values()][0].status, "processing");
    assert.deepEqual(h.removedAssets, [], "previous asset kept when completion write could not be confirmed");

    const replay = await invoke(POST_A, { idempotencyKey: key });
    assert.equal(replay.status, 409);
    assert.equal((await replay.json()).idempotencyReset, false);
  }
  // (b) Update returns timeout AFTER committing completed -> readback confirms completed -> 200 settled.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setOnGenerationUpdate(async (patch, matched) => {
      if (patch.status === "completed") {
        for (const row of matched) Object.assign(row, patch);
        return { error: { code: "08006", message: "dropped after commit" } };
      }
      return undefined;
    });
    const res = await invoke(POST_A, { idempotencyKey: "idem-complete-postcomm-1" });
    assert.equal(res.status, 200);
    assert.equal([...h.ledger.values()][0].status, "settled");
    assert.equal([...h.generations.values()][0].status, "completed");
  }
});

test("20. settlement failure keeps reservation unresolved (503, idempotencyReset: false), never refunds, recovers on replay", async () => {
  const h = createHarness({ plan: "pro", allowance: 20 });
  activeDoubles = h.doubles;
  let settleMode = "error";
  h.setOnSettleRpc(async () => {
    if (settleMode === "error") return { data: null, error: { code: "57014", message: "settle timeout" } };
    if (settleMode === "false") return { data: { ok: true, settled: false }, error: null };
    return undefined;
  });

  const key = "idem-settle-failure-0001";
  const first = await invoke(POST_A, { idempotencyKey: key });
  const firstBody = await first.json();
  assert.equal(first.status, 503);
  assert.equal(firstBody.idempotencyReset, false);
  assert.equal(firstBody.post, undefined);
  assert.equal(h.rpcCalls.filter((c) => c.name === "refund_media_credits").length, 0);
  assert.equal([...h.generations.values()][0].status, "completed");
  assert.equal([...h.ledger.values()][0].status, "reserved");
  assert.ok(h.reconciliationTasks.some((t) => t.action === "settle"));

  // Replay returning settled:false while ledger is still reserved remains 503 + false.
  settleMode = "false";
  const second = await invoke(POST_A, { idempotencyKey: key });
  assert.equal(second.status, 503);
  assert.equal((await second.json()).idempotencyReset, false);
  assert.equal(h.imageCalls, 1);

  // Once settlement RPC succeeds, replay finalizes settlement and returns 200 with a single charge.
  settleMode = "ok";
  const third = await invoke(POST_A, { idempotencyKey: key });
  assert.equal(third.status, 200);
  assert.equal([...h.ledger.values()][0].status, "settled");
  assert.equal(h.computeBalance(OWNER_A).remaining, 15);
  assert.equal(h.imageCalls, 1);
});

test("21. post-completion cleanup/reload throws never refund a settled generation or revert completed", async () => {
  // (a) removePostAssetObject throws -> still 200 and settled.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.setPreviousStoragePath(`${OWNER_A}/post-assets/old.png`);
    h.setOnRemoveAsset(async () => { throw new Error("storage delete hiccup"); });
    const res = await invoke(POST_A, { idempotencyKey: "idem-cleanup-throw-00001" });
    assert.equal(res.status, 200);
    assert.equal(h.rpcCalls.filter((c) => c.name === "refund_media_credits").length, 0);
    assert.equal([...h.ledger.values()][0].status, "settled");
    assert.equal([...h.generations.values()][0].status, "completed");
  }
  // (b) getPostDraft throws after settlement -> 503 + idempotencyReset: false, stays completed & settled, replay returns 200.
  {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    let draftCalls = 0;
    h.setOnGetPostDraft(async () => {
      draftCalls += 1;
      if (draftCalls === 2) throw new Error("post reload failed");
      return undefined;
    });
    const key = "idem-reload-throw-000001";
    const res = await invoke(POST_A, { idempotencyKey: key });
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.idempotencyReset, false);
    assert.equal(h.rpcCalls.filter((c) => c.name === "refund_media_credits").length, 0);
    assert.equal([...h.ledger.values()][0].status, "settled");
    assert.equal([...h.generations.values()][0].status, "completed");

    const replay = await invoke(POST_A, { idempotencyKey: key });
    assert.equal(replay.status, 200);
    assert.equal(h.imageCalls, 1);
  }
});

test("22. draft copy save runs before status=completed; concurrent replay cannot prematurely settle starter-funded copy failure", async () => {
  const h = createHarness({ plan: "free", starterEligible: true });
  activeDoubles = h.doubles;
  const copyEntered = deferred();
  const copyGate = deferred();
  h.setOnDraftUpdate(async () => {
    copyEntered.resolve();
    await copyGate.promise;
    return { error: { code: "57014", message: "copy update failed" } };
  });

  const key = "idem-copy-before-comp-01";
  const reqA = invoke(POST_A, { idempotencyKey: key });
  await copyEntered.promise;

  // While copy write is in flight, generation row MUST still be `processing`, not `completed`.
  assert.equal([...h.generations.values()][0].status, "processing");
  const replay = await invoke(POST_A, { idempotencyKey: key });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json()).idempotencyReset, false);
  assert.equal(h.rpcCalls.filter((c) => c.name === "settle_media_credits").length, 0);

  copyGate.resolve();
  const resA = await reqA;
  const bodyA = await resA.json();
  assert.equal(resA.status, 503);
  assert.equal(bodyA.idempotencyReset, true);
  assert.equal([...h.generations.values()][0].status, "failed");
  assert.equal([...h.ledger.values()][0].status, "refunded");
  assert.equal(h.computeBalance(OWNER_A).starterRemaining, 15, "starter credit cleanly refunded");

  // Same copy failure when refund fails -> 503, idempotencyReset: false, no post.
  const h2 = createHarness({ plan: "free", starterEligible: true });
  activeDoubles = h2.doubles;
  h2.setOnDraftUpdate(async () => ({ error: { code: "57014", message: "copy failed" } }));
  h2.setOnRefundRpc(async () => ({ data: null, error: { code: "57014", message: "refund failed" } }));
  const res2 = await invoke(POST_A, { idempotencyKey: "idem-copy-fail-norefund1" });
  const body2 = await res2.json();
  assert.equal(res2.status, 503);
  assert.equal(body2.idempotencyReset, false);
  assert.equal(body2.post, undefined);
});

test("23. conflicting or unreadable ledger on replay fails closed without resetting key", async () => {
  const key = "idem-ledger-conflict-001";
  const expectedKey = `post-studio-img:${POST_A}:${createHash("sha256").update(key).digest("hex")}`;
  const genId = "77777777-7777-5777-8777-777777777777";
  for (const [genStatus, ledgerStatus, expectedHttp] of [
    ["completed", "refunded", 503],
    ["completed", "error", 503],
    ["completed", null, 503],
    ["failed", "settled", 409],
    ["failed", "error", 503],
    ["failed", null, 503],
  ]) {
    const h = createHarness({ plan: "pro", allowance: 20 });
    activeDoubles = h.doubles;
    h.generations.set(genId, { id: genId, owner_user_id: OWNER_A, draft_id: POST_A, idempotency_key: expectedKey, status: genStatus });
    if (ledgerStatus === "error") {
      h.setOnLedgerRead(async () => ({ data: null, error: { code: "08006", message: "ledger down" } }));
    } else if (ledgerStatus !== null) {
      h.ledger.set(genId, { owner_user_id: OWNER_A, generation_id: genId, media_type: "image", credits: 5, starter_credits_used: 0, source: "user_request", status: ledgerStatus });
    }
    const res = await invoke(POST_A, { idempotencyKey: key });
    const body = await res.json();
    assert.equal(res.status, expectedHttp, `${genStatus}/${ledgerStatus}`);
    assert.equal(body.idempotencyReset, false, `${genStatus}/${ledgerStatus} must not reset key`);
    assert.equal(h.rpcCalls.filter((c) => c.name === "reserve_media_credits").length, 0);
  }
});
