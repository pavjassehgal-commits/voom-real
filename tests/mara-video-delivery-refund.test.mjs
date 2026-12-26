/**
 * MARA video delivery failures: classification, credit protection and
 * provider-status correctness — fake ports only, no network, no database.
 *
 * The incident this pins: a valid generated MP4 that passed validation and
 * uploaded was rejected on attach; Voom deleted the file, stamped
 * `storage_failure` (even for a database rejection), left the provider status
 * stale, and never refunded the settled charge.
 *
 *   - upload vs database-attachment failures are distinguished, and the
 *     diagnostic carries only whitelisted codes (never a message/URL),
 *   - a definitive delivery failure refunds the settled charge exactly once
 *     (the ledger RPC is idempotent; see the pglite test for the real RPC),
 *   - uncertain attachments keep the file, keep the job, and never refund,
 *   - terminal delivery-failed rows re-assert the refund on every later read
 *     (crash recovery), concurrent attempts are safe, other tenants and
 *     uncertain submissions and recoverable timeouts are never refunded,
 *   - provider status/diagnostic/retry fields are corrected on failure,
 *   - synthetic MP4s: accepted below and above 4 MiB, rejected at the app's
 *     500 MiB generated-video limit and (for native TikTok/YouTube kinds) at
 *     20 MiB.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const gen = await import("../lib/mara/video-generation.ts");
const { IngestionFailure } = await import("../lib/media/ingestion-error.ts");
const { GENERATED_VIDEO_MAX_BYTES } = await import("../lib/media/video-provider.ts");

// ---------------------------------------------------------------- synthetic MP4
const U32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
function mp4({ width = 1080, height = 1920, durationSeconds = 8, timescale = 1000 } = {}) {
  const box = (type, payload) => Buffer.concat([U32(8 + payload.length), Buffer.from(type, "ascii"), payload]);
  const ftyp = box("ftyp", Buffer.concat([Buffer.from("isom", "ascii"), U32(0x200)]));
  const units = Math.round(durationSeconds * timescale);
  const mvhd = box("mvhd", Buffer.concat([Buffer.from([0, 0, 0, 0]), U32(0), U32(0), U32(timescale), U32(units)]));
  const hdlr = box("hdlr", Buffer.concat([Buffer.from([0, 0, 0, 0]), U32(0), Buffer.from("vide", "ascii")]));
  const mdhd = box("mdhd", Buffer.concat([Buffer.from([0, 0, 0, 0]), U32(0), U32(0), U32(timescale), U32(units)]));
  const mdia = box("mdia", Buffer.concat([hdlr, mdhd]));
  const tkhdPayload = Buffer.alloc(24);
  U32(width << 16).copy(tkhdPayload, 16);
  U32(height << 16).copy(tkhdPayload, 20);
  const trak = box("trak", Buffer.concat([mdia, box("tkhd", tkhdPayload)]));
  const moov = box("moov", Buffer.concat([mvhd, trak]));
  return new Uint8Array(Buffer.concat([ftyp, moov, Buffer.from("mdat-filler")]));
}
/** A structurally valid MP4 padded to `bytes` with a well-formed `free` box. */
function paddedMp4(bytes) {
  const base = mp4();
  const payload = Math.max(0, bytes - base.length - 8);
  const free = Buffer.concat([U32(8 + payload), Buffer.from("free", "ascii"), Buffer.alloc(payload)]);
  return new Uint8Array(Buffer.concat([Buffer.from(base), free]));
}
/** Simulates a declared length without allocating it (validation reads only). */
function sizedMp4(length) {
  const real = mp4();
  return new Proxy(real, {
    get(target, property, receiver) {
      if (property === "length") return length;
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const NOW = Date.parse("2026-09-09T12:00:00Z");
const minutesAgo = (m) => new Date(NOW - m * 60_000).toISOString();

function row(overrides = {}) {
  return {
    id: "gen-1",
    owner_user_id: "owner-1",
    draft_id: "draft-1",
    conversation_id: "conv-1",
    media_type: "video",
    generation_mode: null,
    prompt: "prompt",
    aspect_ratio: "9:16",
    status: "generating",
    provider: "magic-hour",
    provider_job_id: "mh-123",
    provider_polling_url: null,
    provider_status: "pending",
    provider_retry_after_at: null,
    provider_diagnostic: null,
    storage_path: null,
    mime_type: null,
    byte_size: null,
    duration_seconds: 8,
    estimated_cost_usd: null,
    error_code: null,
    idempotency_key: "video:post:draft-1:t1",
    source_asset_id: null,
    overlay: null,
    started_at: minutesAgo(1),
    attempt_count: 1,
    created_at: minutesAgo(2),
    updated_at: minutesAgo(1),
    completed_at: null,
    ...overrides,
  };
}

function fakePorts(overrides = {}) {
  const calls = { poll: 0, store: 0, remove: [], sign: 0, refunds: [], updates: [] };
  const state = { row: row() };
  const ports = {
    now: () => NOW,
    findGeneration: async (owner, id) =>
      state.row && owner === state.row.owner_user_id && state.row.id === id ? state.row : null,
    claimGenerationForPoll: async () => {
      if (!state.row || !["queued", "generating", "processing"].includes(state.row.status)) return null;
      state.row = { ...state.row, status: "processing", updated_at: new Date(NOW).toISOString() };
      return state.row;
    },
    updateGeneration: async (_owner, id, patch, where) => {
      calls.updates.push({ id, patch, where });
      if (!state.row || state.row.id !== id) return null;
      if (where && !where.includes(state.row.status)) return null;
      state.row = { ...state.row, ...patch, updated_at: new Date(NOW).toISOString() };
      return state.row;
    },
    pollVideoJob: async () => {
      calls.poll += 1;
      return { kind: "complete", media: { bytes: mp4(), mimeType: "video/mp4", model: "test" }, providerStatus: "succeeded" };
    },
    storeFinalAsset: async () => {
      calls.store += 1;
      if (overrides.storeThrows) throw overrides.storeThrows;
      return { storagePath: "owner-1/post-assets/new.mp4", previousStoragePath: "owner-1/post-assets/old.mp4" };
    },
    completeGeneration: overrides.completeGeneration,
    removeAbandonedObject: async (_owner, path) => { calls.remove.push(path); },
    signPreview: async (path) => { calls.sign += 1; return `signed:${path}`; },
    refundCredits: async (owner, id) => { calls.refunds.push({ owner, id }); },
  };
  return { ports, state, calls };
}

const advance = (ports, owner = "owner-1", id = "gen-1") =>
  gen.advanceVideoGeneration(ports, owner, id, "reel");

// ---------------------------------------------------------------- validation

test("synthetic MP4s: accepted below and above 4 MiB, rejected at the app limits", () => {
  assert.equal(gen.validateGeneratedVideo(mp4(), "reel"), null, "small valid MP4 passes");
  const aboveFour = paddedMp4(4 * 1024 * 1024 + 512 * 1024);
  assert.ok(aboveFour.length > 4 * 1024 * 1024);
  assert.equal(gen.validateGeneratedVideo(aboveFour, "reel"), null, "the app never capped generated video at 4 MiB");

  const nativeOk = paddedMp4(20 * 1024 * 1024);
  assert.equal(gen.validateGeneratedVideo(nativeOk, "tiktok_video"), null, "native kinds accept up to 20 MiB");
  const nativeOver = paddedMp4(20 * 1024 * 1024 + 1);
  assert.equal(gen.validateGeneratedVideo(nativeOver, "tiktok_video"), "size", "native kinds reject over 20 MiB");

  assert.equal(gen.validateGeneratedVideo(sizedMp4(GENERATED_VIDEO_MAX_BYTES), "reel"), null,
    "the exact 500 MiB maximum is accepted without a 500 MiB allocation");
  const over = sizedMp4(GENERATED_VIDEO_MAX_BYTES + 1);
  assert.equal(gen.validateGeneratedVideo(over, "reel"), "size", "over the 500 MiB generated limit");
  assert.equal(gen.validateGeneratedVideo(mp4({ width: 1920, height: 1080 }), "reel"), "aspect");
});

// ------------------------------------------------- classification + refunds

test("a database-attachment rejection refunds once and corrects the stale provider status", async () => {
  const { ports, state, calls } = fakePorts({
    storeThrows: new IngestionFailure("db_failure", "db_upsert"),
  });
  const result = await advance(ports);
  assert.equal(result.ok, true);
  assert.equal(result.attached, false);
  assert.equal(state.row.status, "failed");
  assert.equal(state.row.error_code, "db_failure", "an attach rejection is a db_failure, not storage_failure");
  assert.equal(state.row.provider_status, "succeeded", "provider status no longer left stale at 'pending'");
  assert.equal(state.row.provider_retry_after_at, null);
  assert.deepEqual(state.row.provider_diagnostic, { code: "db_failure", phase: "db_upsert" });
  assert.equal(calls.refunds.length, 1, "the settled charge is refunded exactly once");
  assert.deepEqual(calls.refunds[0], { owner: "owner-1", id: "gen-1" });
  assert.equal(calls.remove.length, 0, "storeFinalAsset failed before returning a path; nothing to remove here");
  assert.match(result.safeError, /Voom/i, "a sanitized safe error is returned");
});

test("when a completed provider omits status, delivery failure does not leave the stale pending status", async () => {
  const { ports, state } = fakePorts({ storeThrows: new IngestionFailure("db_failure", "db_upsert") });
  ports.pollVideoJob = async () => ({ kind: "complete", media: { bytes: mp4(), mimeType: "video/mp4", model: "test" } });
  const result = await advance(ports);
  assert.equal(result.ok, true);
  assert.equal(state.row.error_code, "db_failure");
  assert.equal(state.row.provider_status, "completed", "the old pending status is not kept after confirmed provider completion");
});

test("a lost failure transition never refunds when a concurrent writer completed the generation", async () => {
  const { ports, state, calls } = fakePorts({
    storeThrows: new IngestionFailure("db_failure", "db_upsert"),
  });
  const update = ports.updateGeneration;
  ports.updateGeneration = async (owner, id, patch, where) => {
    if (patch.status === "failed" && patch.error_code === "db_failure") {
      state.row = { ...state.row, status: "completed", storage_path: "owner-1/post-assets/concurrent.mp4" };
      return null;
    }
    return update(owner, id, patch, where);
  };
  await advance(ports);
  assert.equal(state.row.status, "completed", "the concurrent writer owns the terminal state");
  assert.equal(calls.refunds.length, 0, "a null compare-and-set cannot refund a generation that may have completed");
});

test("an upload failure is storage_failure and its diagnostic never carries the thrown message", async () => {
  const leaky = new Error("upload failed: https://internal.example/secret-key?token=abc");
  const { ports, state, calls } = fakePorts({ storeThrows: leaky });
  const result = await advance(ports);
  assert.equal(result.ok, true);
  assert.equal(state.row.status, "failed");
  assert.equal(state.row.error_code, "storage_failure");
  assert.deepEqual(state.row.provider_diagnostic, { code: "storage_failure" }, "no phase, no message, no URL");
  assert.equal(JSON.stringify(state.row.provider_diagnostic).includes("secret-key"), false);
  assert.equal(calls.refunds.length, 1);
  assert.equal(result.attached, false);
});

test("a concurrent successful attach wins a stale refusal without deleting the shared object or refunding", async () => {
  const { ports, state, calls } = fakePorts({ completeGeneration: async () => {
    state.row = { ...state.row, status: "completed", storage_path: "owner-1/post-assets/new.mp4", completed_at: new Date(NOW).toISOString() };
    return null;
  } });
  const result = await advance(ports);
  assert.equal(result.ok, true);
  assert.equal(result.attached, true);
  assert.equal(state.row.status, "completed");
  assert.equal(calls.remove.length, 0, "the winning worker's same generation-scoped object is not deleted");
  assert.equal(calls.refunds.length, 0, "a stale refusal cannot refund another worker's delivery");
});

test("a definite attach refusal removes only the new object, keeps the previous asset, refunds once", async () => {
  const { ports, state, calls } = fakePorts({ completeGeneration: async () => null });
  const result = await advance(ports);
  assert.equal(result.ok, true);
  assert.equal(result.attached, false);
  assert.equal(state.row.status, "failed");
  assert.equal(state.row.error_code, "db_failure");
  assert.equal(state.row.provider_status, "succeeded");
  assert.deepEqual(state.row.provider_diagnostic, { code: "db_failure", phase: "attach" });
  assert.deepEqual(calls.remove, ["owner-1/post-assets/new.mp4"], "only the just-uploaded object is removed");
  assert.equal(calls.refunds.length, 1);
  assert.match(result.safeError, /Voom/i, "a sanitized safe error is returned");
});

test("an uncertain attachment keeps the file and the job and never refunds", async () => {
  const { ports, state, calls } = fakePorts({ completeGeneration: async () => { throw new Error("transport"); } });
  const result = await advance(ports);
  assert.equal(result.ok, true);
  assert.equal(result.attached, false);
  assert.equal(state.row.status, "processing", "the job stays active for reconciliation");
  assert.equal(state.row.storage_path, null);
  assert.equal(calls.remove.length, 0, "the uploaded MP4 is retained while the outcome is unknown");
  assert.equal(calls.refunds.length, 0, "uncertain outcomes are never refunded");
  assert.match(result.safeError, /kept safely/i);
});

test("a successful delivery settles nothing extra and never refunds", async () => {
  const { ports, state, calls } = fakePorts({ completeGeneration: async () => {
    state.row = { ...state.row, status: "completed", storage_path: "owner-1/post-assets/new.mp4", completed_at: new Date(NOW).toISOString(), provider_status: "succeeded" };
    return state.row;
  } });
  const result = await advance(ports);
  assert.equal(result.ok, true);
  assert.equal(result.attached, true);
  assert.equal(state.row.status, "completed");
  assert.deepEqual(calls.remove, ["owner-1/post-assets/old.mp4"], "previous asset removed only after success");
  assert.equal(calls.refunds.length, 0, "delivered media is never refunded");
});

// ------------------------------------------------------ crash-safe recovery

test("MARA video start re-reads terminal delivery failures before any new charge", async () => {
  const source = await readFile(new URL("../lib/mara/video-service.ts", import.meta.url), "utf8");
  const start = source.slice(source.indexOf("export async function startPostStudioVideo"));
  assert.ok(start.indexOf("await latestVideoGeneration(admin, ownerId, post.id)") < start.indexOf("await startVideoJob(service"),
    "the existing generation's idempotent failure refund is attempted before authorizing a new charge");
});

test("a terminal delivery-failed row re-asserts its refund on every later read", async () => {
  const { ports, state, calls } = fakePorts();
  state.row = row({ status: "failed", error_code: "db_failure" });
  await advance(ports);
  assert.equal(calls.refunds.length, 1, "first read after a crash between mark and refund recovers it");
  await advance(ports);
  assert.equal(calls.refunds.length, 2, "re-assertions reach the idempotent ledger RPC again");
  assert.equal(state.row.status, "failed", "the row is terminal and untouched");
});

test("concurrent reads of a failed delivery row are safe", async () => {
  const { ports, state, calls } = fakePorts();
  state.row = row({ status: "failed", error_code: "storage_failure" });
  await Promise.all([advance(ports), advance(ports), advance(ports)]);
  assert.equal(calls.refunds.length, 3, "each caller reaches the idempotent RPC; the ledger dedupes");
  assert.equal(state.row.status, "failed");
});

test("another tenant can never read or refund the owner's generation", async () => {
  const { ports, state, calls } = fakePorts();
  state.row = row({ status: "failed", error_code: "db_failure" });
  const result = await advance(ports, "owner-2", "gen-1");
  assert.deepEqual(result, { ok: false, notFound: true }, "owner-scoped read finds nothing");
  assert.equal(calls.refunds.length, 0, "no refund is issued for another tenant's row");
});

test("a final provider failure re-asserts its refund on read; a recoverable timeout and delivered media never do", async () => {
  const { ports, state, calls } = fakePorts();
  state.row = row({ status: "failed", error_code: "rejected" });
  await advance(ports);
  assert.equal(calls.refunds.length, 1, "a provider failure can never deliver, so its credits go back");
  calls.refunds.length = 0;
  state.row = row({ status: "failed", error_code: "submission_uncertain", provider_job_id: null });
  await advance(ports);
  assert.equal(calls.refunds.length, 0, "an uncertain submission stays held for an operator");
  state.row = row({ status: "failed", error_code: "provider_timeout" });
  await advance(ports);
  assert.equal(calls.refunds.length, 0, "timeout reconciliation keeps the existing held-credit rule");
  state.row = row({ status: "completed", storage_path: "owner-1/post-assets/new.mp4" });
  await advance(ports);
  assert.equal(calls.refunds.length, 0, "delivered media is never refunded");
});
