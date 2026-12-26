import "server-only";
import { randomUUID } from "node:crypto";
import { detectReelAsset } from "@/lib/media/reel-asset";
import { aspectMatches, durationMatches, inspectImageBytes, inspectVideoBytes } from "@/lib/media/media-inspect";
import { MediaError, type GeneratedMedia } from "@/lib/media/types";
import { IngestionFailure } from "@/lib/media/ingestion-error";
import type { MediaAspectRatio } from "@/lib/media/types";
import { GENERATED_VIDEO_MAX_BYTES } from "@/lib/media/video-provider";
import type { CreatedVideoJob, ReferenceImage, VideoJobPoll } from "@/lib/media/video-provider";
import { AiError } from "@/lib/ai/types";
import type { ProviderUsageAttempt } from "@/lib/ai/usage";
import {
  VIDEO_JOB_POLL_INTERVAL_MS,
  VIDEO_JOB_TIMEOUT_MINUTES,
  isActiveVideoState,
  isFinalVideoFailure,
  VIDEO_JOB_PROVIDER_EXPIRED_ERROR_CODE,
  VIDEO_JOB_TIMEOUT_ERROR_CODE,
  isTimedOutVideoGeneration,
  staleDecision,
  videoJobSafeError,
} from "./video-job";
import { logVideoPlanFailure } from "./video-poll-log";

export const VIDEO_JOB_SELECT =
  "id,owner_user_id,draft_id,conversation_id,media_type,generation_mode,prompt,aspect_ratio,status,provider,provider_job_id,provider_polling_url,provider_status,provider_retry_after_at,provider_diagnostic,storage_path,mime_type,byte_size,duration_seconds,estimated_cost_usd,error_code,idempotency_key,source_asset_id,overlay,started_at,attempt_count,created_at,updated_at,completed_at";

export type VideoKind = "reel" | "story" | "tiktok_video" | "youtube_short";
export function isNativeVideoKind(kind: unknown): kind is "tiktok_video" | "youtube_short" {
  return kind === "tiktok_video" || kind === "youtube_short";
}

export interface VideoJobRow extends Record<string, unknown> {
  id: string;
  owner_user_id: string;
  draft_id: string;
  conversation_id: string;
  media_type: "video";
  generation_mode: "image_to_video" | "generated_image_to_video" | "text_to_video" | null;
  prompt: string;
  aspect_ratio: "9:16";
  status: string;
  provider: string | null;
  provider_job_id: string | null;
  provider_polling_url: string | null;
  provider_status: string | null;
  provider_retry_after_at: string | null;
  provider_diagnostic: Record<string, unknown> | null;
  storage_path: string | null;
  mime_type: string | null;
  byte_size: number | null;
  duration_seconds: number | null;
  estimated_cost_usd: number | null;
  error_code: string | null;
  idempotency_key: string;
  source_asset_id: string | null;
  overlay: string | null;
  started_at: string | null;
  attempt_count: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface StoredReferenceImage {
  bytes: Uint8Array;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  extension: "jpg" | "png" | "webp";
  name: string;
  assetId: string | null;
  url: string | null;
}

export interface VideoPlanResult {
  concept: string;
  visualPrompt: string;
  motionDirection: string;
  durationSeconds: number;
  overlayJson: string | null;
  cta: string | null;
}

export interface VideoGenerationPorts {
  now(): number;
  findActiveGeneration(ownerId: string, draftId: string): Promise<VideoJobRow | null>;
  findGeneration(ownerId: string, id: string): Promise<VideoJobRow | null>;
  findGenerationByIdempotency(ownerId: string, key: string): Promise<VideoJobRow | null>;
  countRecentJobs(ownerId: string, sinceIso: string): Promise<number>;
  sumMonthlyVideoCost(ownerId: string, monthStartIso: string): Promise<number>;
  insertGeneration(row: Record<string, unknown>): Promise<"inserted" | "idempotency_conflict" | "active_conflict" | "error">;
  updateGeneration(ownerId: string, id: string, patch: Record<string, unknown>, whereStatuses?: string[]): Promise<VideoJobRow | null>;
  claimGenerationForPoll?(ownerId: string, id: string, nowIso: string, eligibleBeforeIso: string): Promise<VideoJobRow | null>;
  /**
   * Atomically fail a queued row that provably never reached the provider
   * (no provider_job_id AND provider_status still null). Returns the row only
   * to the single caller that won the transition; that caller alone refunds.
   */
  abandonQueuedGeneration?(ownerId: string, id: string, diagnostic: Record<string, unknown>): Promise<VideoJobRow | null>;
  planMedia(input: { ownerId: string; draftId: string; generationId?: string; concept: string; script: string; brief: string; contentType: "reel" | "instagram_story" | "tiktok_video" | "youtube_short"; hasSourceImage: boolean }): Promise<VideoPlanResult>;
  /** `usage` names the video this picture is for, so its own provider cost is recorded. */
  generateBaseImage(input: { prompt: string; aspectRatio: MediaAspectRatio; usage?: { ownerId: string; generationId: string } }): Promise<GeneratedMedia>;
  createVideoJob(input: { prompt: string; durationSeconds: number; referenceImage: ReferenceImage | null; name: string }): Promise<CreatedVideoJob>;
  pollVideoJob(providerJobId: string, pollingUrl?: string | null): Promise<VideoJobPoll>;
  uploadBaseImage(ownerId: string, draftId: string, bytes: Uint8Array, mimeType: string, extension: string): Promise<string>;
  signReferenceImage?(ownerId: string, storagePath: string): Promise<string | null>;
  loadReferenceImage(ownerId: string, storagePath: string, assetId: string | null): Promise<StoredReferenceImage | null>;
  storeFinalAsset(ownerId: string, draftId: string, generationId: string, input: { bytes: Uint8Array; mimeType: string; extension: string; displayName: string }): Promise<{ storagePath: string; previousStoragePath: string | null }>;
  removeAbandonedObject(ownerId: string, storagePath: string): Promise<void>;
  signPreview(storagePath: string): Promise<string | null>;
  /** V1 billing: reserve Voom credits before provider submission. Optional for test fakes. */
  reserveCredits?(input: { ownerId: string; generationId: string; mediaType: "video"; source: "user_request" | "autopilot" }): Promise<{ ok: boolean; reason?: string; message?: string }>;
  refundCredits?(ownerId: string, generationId: string): Promise<void>;
  markRefundedPlanFailure?(ownerId: string, generationId: string): Promise<void>;
  abortPlanPreparation?(ownerId: string, generationId: string, definite: boolean): Promise<boolean>;
  settleCredits?(ownerId: string, generationId: string): Promise<void>;
  recordUsageAttempt?(attempt: ProviderUsageAttempt): Promise<void>;
  /** Adds the charge the provider stated for a finished video. Never affects credits or the job. */
  recordReportedCost?(input: { ownerId: string; generationId: string; providerJobId: string; costUsd: number }): Promise<void>;
  /** Durable job and conservative provider-spend claim before any paid planning. */
  prepareGeneration?(input: { ownerId: string; draftId: string; generationId: string; idempotencyKey: string;
    conversationId: string; source: "user_request" | "autopilot" | "assisted"; estimate: number; limit: number | null; native: boolean; provider: string }): Promise<"claimed" | "active" | "existing" | "spend_limit" | "refused" | "planning_uncertain" | "retry_exhausted">;
  /**
   * Atomically link the generated asset and complete its generation. Null is a
   * definitive refusal; throws means the result is still uncertain and must
   * remain recoverable without refunding.
   */
  completeGeneration?(
    ownerId: string,
    draftId: string,
    generationId: string,
    input: {
      storagePath: string;
      byteSize: number;
      durationSeconds: number;
      displayName: string;
      previousStoragePath: string | null;
      providerStatus: string;
      pollingUrl: string | null;
    },
  ): Promise<VideoJobRow | null>;
}

export type StartResult =
  | { ok: true; generation: VideoJobRow; created: boolean }
  | { ok: false; status: 409; code: "active"; generation: VideoJobRow; message: string }
  | { ok: false; status: 429; code: "too_many"; message: string }
  | { ok: false; status: 402; code: "insufficient_credits" | "plan_not_allowed"; errorCode: string; message: string }
  | { ok: false; status: 503; code: "not_configured" | "plan_failed" | "provider_failed" | "spend_limit" | "unsupported_input" | "db_failure" | "automatic_media_disabled"; errorCode: string; message: string };

export interface StartInput {
  ownerId: string;
  draftId: string;
  conversationId: string;
  scope: "post" | "reel";
  kind: VideoKind;
  concept: string;
  script: string;
  brief: string;
  idempotencyKey: string;
  sourceAsset: { storagePath: string; assetId: string | null } | null;
  providerName: string;
  providerModel?: string | null;
  supportsImageToVideo: boolean;
  /** Optional image failure may fall back only when text input is explicitly supported. */
  supportsTextToVideo?: boolean;
  estimatedCostUsd: number | null;
  monthlySpendLimitUsd: number | null;
  source?: "user_request" | "assisted" | "autopilot";
  /** Optional pre-generated id for credit ledger traceability (if omitted, randomUUID is used). */
  generationId?: string;
}

const MAX_CONCURRENT_WINDOW_JOBS = 4;

export async function startVideoGeneration(ports: VideoGenerationPorts, input: StartInput): Promise<StartResult> {
  const now = ports.now();

  const active = await ports.findActiveGeneration(input.ownerId, input.draftId);
  if (active) {
    return {
      ok: false,
      status: 409,
      code: "active",
      generation: active,
      message: "A video generation is already running for this content. Check its status before starting another.",
    };
  }

  const since = new Date(now - 60_000).toISOString();
  const recent = await ports.countRecentJobs(input.ownerId, since);
  if (recent >= MAX_CONCURRENT_WINDOW_JOBS) {
    return { ok: false, status: 429, code: "too_many", message: "MARA is generating media too quickly. Wait a minute and retry." };
  }

  if (input.monthlySpendLimitUsd !== null) {
    const monthStart = new Date(new Date(now).toISOString().slice(0, 7) + "-01T00:00:00Z").toISOString();
    const spent = await ports.sumMonthlyVideoCost(input.ownerId, monthStart);
    if (spent + (input.estimatedCostUsd ?? 0) > input.monthlySpendLimitUsd) {
      return { ok: false, status: 503, code: "spend_limit", errorCode: "spend_limit", message: "This video would exceed your configured monthly media limit. No generation was started." };
    }
  }

  const generationId = input.generationId ?? randomUUID();


  // V1 billing: reserve credits BEFORE provider submission (hard boundary)
  if (ports.reserveCredits) {
    const creditSource = input.source === "autopilot" ? "autopilot" : "user_request";
    const reserve = await ports.reserveCredits({ ownerId: input.ownerId, generationId, mediaType: "video", source: creditSource });
    if (!reserve.ok) {
      const reason = reserve.reason ?? "spend_limit";
      if (reason === "insufficient_credits" || reason === "plan_not_allowed") {
        return { ok: false, status: 402, code: reason, errorCode: reason, message: reserve.message ?? "Not enough credits or plan does not allow generation." };
      }
      return { ok: false, status: 503, code: "automatic_media_disabled", errorCode: reason, message: reserve.message ?? "Automatic media generation disabled." };
    }
  }

  let prepared = false;
  if (ports.prepareGeneration) {
    let claim: "claimed" | "active" | "existing" | "spend_limit" | "refused" | "planning_uncertain" | "retry_exhausted";
    try {
      claim = await ports.prepareGeneration({ ownerId: input.ownerId, draftId: input.draftId, generationId,
        idempotencyKey: input.idempotencyKey, conversationId: input.conversationId,
        source: input.source ?? "user_request", estimate: input.estimatedCostUsd ?? 0,
        limit: input.monthlySpendLimitUsd, native: isNativeVideoKind(input.kind), provider: input.providerName });
    } catch {
      // A lost acknowledgement may hide a committed claim. Keep the credit
      // reservation; do not start paid planning without knowing ownership.
      return { ok: false, status: 503, code: "db_failure", errorCode: "db_failure", message: "Voom couldn't verify the video reservation. Contact support before retrying." };
    }
    if (claim !== "claimed") {
      const current = await ports.findActiveGeneration(input.ownerId, input.draftId);
      const sameId = claim === "existing" ? await ports.findGeneration(input.ownerId, generationId) : null;
      // A repeated generation UUID may be the winner, not a new reservation.
      if (!sameId && current?.id !== generationId && ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
      if (current) return { ok: false, status: 409, code: "active", generation: current, message: "A video generation is already running for this content." };
      if (sameId) return { ok: true, generation: sameId, created: false };
      if (claim === "planning_uncertain") return { ok: false, status: 503, code: "db_failure", errorCode: "planning_submission_uncertain", message: "A previous planning request could not be confirmed. Contact support before trying again." };
      if (claim === "retry_exhausted") return { ok: false, status: 503, code: "db_failure", errorCode: "retry_exhausted", message: "Automatic planning retries are exhausted. Review the item and retry explicitly." };
      if (claim === "spend_limit") return { ok: false, status: 503, code: "spend_limit", errorCode: "spend_limit", message: "This video would exceed your configured monthly media limit. No generation was started." };
      return { ok: false, status: 503, code: "db_failure", errorCode: "db_failure", message: "Voom couldn't reserve that draft safely. Nothing was generated." };
    }
    prepared = true;
  }

  const planContentType = isNativeVideoKind(input.kind) ? input.kind : input.kind === "reel" ? "reel" : "instagram_story";
  const planStartedAt = ports.now();
  let plan: VideoPlanResult;
  try {
    plan = await ports.planMedia({
      ownerId: input.ownerId,
      draftId: input.draftId,
      generationId,
      concept: input.concept,
      script: input.script,
      brief: input.brief,
      contentType: planContentType,
      hasSourceImage: input.sourceAsset !== null,
    });
  } catch (reason) {
    const code = reason instanceof Error ? (reason as Error & { code?: string }).code ?? "plan_failed" : "plan_failed";
    // A transport/5xx failure may conceal an accepted AI planning request.
    // Refunding the unsubmitted video does not authorize replay of that call.
    const definitePlanningFailure = reason instanceof AiError ? reason.outcome === "definite"
      : reason instanceof Error && (code === "malformed_response" || code === "not_configured");
    if (ports.abortPlanPreparation) {
      const aborted = await ports.abortPlanPreparation(input.ownerId, generationId, definitePlanningFailure).catch(() => false);
      if (!aborted) return {ok:false, status:503, code:"db_failure", errorCode:"planning_submission_uncertain", message:"Voom could not confirm the planning request. Contact support before retrying."};
    } else if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
    if (input.source === "autopilot" && definitePlanningFailure && ports.markRefundedPlanFailure) {
      await ports.markRefundedPlanFailure(input.ownerId, generationId).catch(() => undefined);
    }
    const failedAt = ports.now();
    logVideoPlanFailure({
      generationId,
      contentType: planContentType,
      hasSourceImage: input.sourceAsset !== null,
      errorCode: code,
      stage: reason instanceof AiError ? (reason.stage ?? null) : null,
      transient: reason instanceof AiError ? reason.transient : null,
      durationMs: Math.round(Math.max(0, failedAt - planStartedAt)),
    }, failedAt);
    if (code === "not_configured") {
      return { ok: false, status: 503, code: "not_configured", errorCode: "not_configured", message: "MARA's AI provider is not configured yet, so no video was planned." };
    }
    if (code === "rate_limited") {
      return { ok: false, status: 429, code: "too_many", message: "MARA is busy right now. Wait a moment and retry." };
    }
    return { ok: false, status: 503, code: "plan_failed", errorCode: "plan_failed", message: "MARA couldn't plan that video. Nothing was generated." };
  }

  let referenceImage: ReferenceImage | null = null;
  let baseImagePath: string | null = null;
  let mode: "image_to_video" | "generated_image_to_video" | "text_to_video";

  if (input.sourceAsset) {
    if (!input.supportsImageToVideo) {
      if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
      return { ok: false, status: 503, code: "unsupported_input", errorCode: "unsupported_input", message: "This video provider can't animate your image yet. Your previous asset is unchanged." };
    }
    const stored = await ports.loadReferenceImage(input.ownerId, input.sourceAsset.storagePath, input.sourceAsset.assetId);
    if (!stored) {
      if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
      return { ok: false, status: 503, code: "db_failure", errorCode: "db_failure", message: "The uploaded image could not be read safely. Nothing was generated." };
    }
    referenceImage = { bytes: stored.bytes, mimeType: stored.mimeType, extension: stored.extension, name: stored.name, url: stored.url ?? null };
    mode = "image_to_video";
  } else if (input.supportsImageToVideo) {
    const basePrompt = `${plan.visualPrompt.trim().replace(/\\s+/g, " ")} Vertical 9:16 composition, clean commercial look, no text, no logos, no watermarks.`.slice(0, 1500);
    let base: GeneratedMedia | null = null;
    try {
      base = await ports.generateBaseImage({ prompt: basePrompt, aspectRatio: "9:16", usage: { ownerId: input.ownerId, generationId } });
    } catch (reason) {
      const imageUnavailable = reason instanceof Error && reason.message === "image_provider_not_configured"
        || reason instanceof MediaError && ["not_configured", "unavailable", "rate_limited"].includes(reason.code);
      // An optional base image is not a terminal video failure. Refunding here
      // releases the native job's early lease before text-to-video can submit.
      // Keep existing non-OpenRouter image workflows and explicit rejections intact.
      if (input.providerName !== "openrouter" || input.supportsTextToVideo !== true || !imageUnavailable) {
        if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
        return { ok: false, status: 503, code: "provider_failed", errorCode: "unavailable", message: "MARA couldn't create the base visual for the video. Nothing was generated." };
      }
    }

    if (!base) {
      mode = "text_to_video";
    } else {
      const inspected = inspectImageBytes(base.bytes);
      if (!inspected || !aspectMatches(inspected.width, inspected.height, "9:16")) {
        if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
        return { ok: false, status: 503, code: "provider_failed", errorCode: "invalid_output", message: "The base visual didn't pass Voom's checks, so no video was generated. Nothing changed." };
      }
      const baseExtension = inspected.mimeType === "image/png" ? "png" as const : inspected.mimeType === "image/webp" ? "webp" as const : "jpg" as const;
      try {
        baseImagePath = await ports.uploadBaseImage(input.ownerId, input.draftId, base.bytes, inspected.mimeType, baseExtension);
      } catch {
        if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
        return { ok: false, status: 503, code: "provider_failed", errorCode: "storage_failure", message: "Voom couldn't store the base visual safely. Nothing was generated." };
      }
      let referenceUrl: string | null = null;
      if (ports.signReferenceImage) {
        try {
          referenceUrl = await ports.signReferenceImage(input.ownerId, baseImagePath);
        } catch {
          await ports.removeAbandonedObject(input.ownerId, baseImagePath).catch(() => undefined);
          if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => undefined);
          return { ok: false, status: 503, code: "provider_failed", errorCode: "storage_failure", message: "Voom couldn't prepare the base visual safely. Nothing was generated." };
        }
      }
      referenceImage = {
        bytes: base.bytes,
        mimeType: inspected.mimeType,
        extension: baseExtension,
        name: `mara-base-${input.draftId}.${baseExtension}`,
        url: referenceUrl,
      };
      mode = "generated_image_to_video";
    }
  } else {
    mode = "text_to_video";
  }

  const providerPrompt = `${plan.visualPrompt.trim().replace(/\\s+/g, " ")} ${plan.motionDirection.trim().replace(/\\s+/g, " ")}`.slice(0, 4000);


  const row: Record<string, unknown> = {
    id: generationId,
    owner_user_id: input.ownerId,
    conversation_id: input.conversationId,
    draft_id: input.draftId,
    media_type: "video",
    generation_mode: mode,
    prompt: providerPrompt.slice(0, 4000),
    aspect_ratio: "9:16",
    status: "queued",
    idempotency_key: input.idempotencyKey,
    source_asset_id: input.sourceAsset?.assetId ?? null,
    overlay: plan.overlayJson,
    duration_seconds: plan.durationSeconds,
    estimated_cost_usd: input.estimatedCostUsd,
    spend_source: input.source ?? null,
    provider_polling_url: null,
    provider_status: null,
    provider_retry_after_at: null,
    provider_diagnostic: null,
    attempt_count: 0,
  };
  const inserted = prepared
    ? (await ports.updateGeneration(input.ownerId, generationId, row, ["queued"]) ? "inserted" : "error")
    : await ports.insertGeneration(row);
  if (inserted === "idempotency_conflict") {
    const existing = await ports.findGenerationByIdempotency(input.ownerId, input.idempotencyKey);
    if (!existing) return { ok: false, status: 503, code: "db_failure", errorCode: "db_failure", message: "Voom couldn't verify that generation safely. Nothing changed." };
    // The caller may have reused the original generation UUID. Refunding that
    // UUID would refund the already accepted job, not a new reservation.
    if (existing.id !== generationId && ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => null);
    if (isActiveVideoState(existing.status)) {
      return { ok: false, status: 409, code: "active", generation: existing, message: "A video generation is already running for this content. Check its status before starting another." };
    }
    if (existing.status === "completed" && ports.settleCredits) await ports.settleCredits(input.ownerId, existing.id).catch(() => null);
    return { ok: true, generation: existing, created: false };
  }
  if (inserted === "active_conflict") {
    const activeNow = await ports.findActiveGeneration(input.ownerId, input.draftId);
    if (activeNow && activeNow.id !== generationId && ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => null);
    if (activeNow) return { ok: false, status: 409, code: "active", generation: activeNow, message: "A video generation is already running for this content. Check its status before starting another." };
    return { ok: false, status: 503, code: "db_failure", errorCode: "db_failure", message: "Voom couldn't start that generation safely. Nothing changed." };
  }
  if (inserted === "error") {
    if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => null);
    if (baseImagePath) await ports.removeAbandonedObject(input.ownerId, baseImagePath).catch(() => undefined);
    return { ok: false, status: 503, code: "db_failure", errorCode: "db_failure", message: "Voom couldn't start that generation safely. Nothing changed." };
  }

  if (!isNativeVideoKind(input.kind)) {
    // Persist intent before crossing the non-transactional provider boundary,
    // so a later timeout can tell "never submitted" (safe to refund) from
    // "submission may have been accepted" (credits held, never auto-refunded).
    const marked = await ports.updateGeneration(input.ownerId, generationId, { provider_status: "submitting" }, ["queued"]).catch(() => null);
    if (!marked) {
      if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => null);
      if (baseImagePath) await ports.removeAbandonedObject(input.ownerId, baseImagePath).catch(() => undefined);
      return { ok: false, status: 503, code: "db_failure", errorCode: "db_failure", message: "Voom couldn't start that generation safely. Nothing was generated." };
    }
  }

  let createdJob: CreatedVideoJob;
  try {
    createdJob = await ports.createVideoJob({
      prompt: providerPrompt,
      durationSeconds: plan.durationSeconds,
      referenceImage,
      name: `Voom ${input.kind} · ${plan.concept.slice(0, 60)}`.slice(0, 120),
    });
  } catch (reason) {
    const code = reason instanceof Error ? (reason as Error & { code?: string }).code ?? "unavailable" : "unavailable";
    // Explicit refusals did not create a job; all other outcomes may have.
    const refused = ["rate_limited", "rejected", "insufficient_credits", "unsupported_input", "not_configured"].includes(String(code));
    await ports.recordUsageAttempt?.({
      context: { ownerId: input.ownerId, operationKey: `video:${generationId}`, operationType: "video_generation", category: "video" },
      attemptNumber: 1,
      provider: input.providerName,
      model: input.providerModel ?? "unknown",
      status: refused ? "failed" : "unknown",
      mediaUnits: 1,
      durationSeconds: plan.durationSeconds,
      estimatedCostUsd: input.estimatedCostUsd,
      errorCode: String(code),
    }).catch(() => undefined);
    // Unknown outcomes hold the active row and reservation until reconciled.
    if (!refused) {
      await ports.updateGeneration(input.ownerId, generationId, {
        provider_status: "submission_uncertain", error_code: "submission_uncertain",
      }, ["queued"]).catch(() => null);
      return { ok: false, status: 503, code: "provider_failed", errorCode: "submission_uncertain", message: videoJobSafeError("submission_uncertain")! };
    }
    await ports.updateGeneration(input.ownerId, generationId, {
      status: "failed",
      error_code: code,
      provider_diagnostic: reason instanceof MediaError ? reason.diagnostic : null,
    }).catch(() => undefined);
    if (ports.refundCredits) await ports.refundCredits(input.ownerId, generationId).catch(() => null);
    if (baseImagePath) await ports.removeAbandonedObject(input.ownerId, baseImagePath).catch(() => undefined);
    return {
      ok: false,
      status: 503,
      code: "provider_failed",
      errorCode: String(code),
      message: videoJobSafeError(String(code)) ?? "Generation couldn't finish. Nothing changed.",
    };
  }

  const acceptedPatch = {
    status: "generating", provider: input.providerName,
    provider_job_id: createdJob.providerJobId, provider_polling_url: createdJob.pollingUrl ?? null,
    provider_status: createdJob.providerStatus ?? "pending", provider_retry_after_at: null,
    provider_diagnostic: null, error_code: null, started_at: new Date(now).toISOString(), attempt_count: 1,
  };
  let started = await ports.updateGeneration(input.ownerId, generationId, acceptedPatch, ["queued"]).catch(() => null);
  if (!started) {
    // A lost DB acknowledgement may hide a committed handle. Read it, or
    // retry this same conditional write once; neither calls the provider.
    const current = await ports.findGeneration(input.ownerId, generationId).catch(() => null);
    if (current?.provider_job_id === createdJob.providerJobId && (isActiveVideoState(current.status) || current.status === "completed")) {
      started = current;
    } else if (current?.status === "queued" && !current.provider_job_id) {
      started = await ports.updateGeneration(input.ownerId, generationId, acceptedPatch, ["queued"]).catch(() => null);
    }
  }
  await ports.recordUsageAttempt?.({
    context: { ownerId: input.ownerId, operationKey: `video:${generationId}`, operationType: "video_generation", category: "video" },
    attemptNumber: 1, provider: input.providerName, model: input.providerModel ?? "unknown",
    status: "succeeded", mediaUnits: 1, durationSeconds: plan.durationSeconds, estimatedCostUsd: input.estimatedCostUsd,
  }).catch(() => undefined);
  if (!started) {
    // The provider accepted the job. Never refund or submit another merely
    // because recording its handle failed or the acknowledgement was lost.
    return { ok: false, status: 503, code: "db_failure", errorCode: "submission_uncertain", message: videoJobSafeError("submission_uncertain")! };
  }
  if (ports.settleCredits) await ports.settleCredits(input.ownerId, generationId).catch(() => null);
  return { ok: true, generation: started, created: true };
}

export type AdvanceResult =
  /** `busy`: another worker holds this job's fresh claim, so nothing was asked. */
  | { ok: true; generation: VideoJobRow; previewUrl: string | null; attached: boolean; safeError: string | null; busy?: boolean }
  | { ok: false; notFound: true };

/**
 * Give the credits back for a job that can never deliver. Safe to repeat: the
 * ledger moves a charge to refunded once, and later reads re-assert it after a
 * crash between the failure mark and the refund.
 */
async function ensureFinalFailureRefund(ports: VideoGenerationPorts, ownerId: string, row: VideoJobRow | null): Promise<void> {
  if (!row || !isFinalVideoFailure(row) || !ports.refundCredits) return;
  try {
    await ports.refundCredits(ownerId, row.id);
  } catch {
    // A later read or the worker's sweep retries this; do not hide the failure row.
  }
}

/** A queued row that never recorded a provider job nor a submission attempt. */
export function isAbandonedBeforeSubmission(row: Pick<VideoJobRow, "status" | "provider_job_id" | "provider_status">): boolean {
  return row.status === "queued" && !row.provider_job_id && (row.provider_status === null || row.provider_status === undefined);
}

export function abandonedDiagnostic(nowMs: number, createdAtMs: number): Record<string, unknown> {
  return {
    code: "provider_timeout",
    reason: "abandoned_before_submission",
    jobAgeMinutes: Math.round(Math.max(0, nowMs - createdAtMs) / 60_000),
    enforcedAt: new Date(nowMs).toISOString(),
  };
}

export async function advanceVideoGeneration(
  ports: VideoGenerationPorts,
  ownerId: string,
  generationId: string,
  kind: VideoKind,
  options: { reconcile?: boolean } = {},
): Promise<AdvanceResult> {
  const row = await ports.findGeneration(ownerId, generationId);
  if (!row) return { ok: false, notFound: true };

  const now = ports.now();
  const clock = { nowMs: now, createdAtMs: Date.parse(row.created_at) || 0, updatedAtMs: Date.parse(row.updated_at) || now };
  const reconciling = options.reconcile === true;
  const storedProviderJobId = typeof row.provider_job_id === "string" && row.provider_job_id ? row.provider_job_id : null;
  const recoveringTimedOut = reconciling
    && isTimedOutVideoGeneration(row.status, typeof row.error_code === "string" ? row.error_code : null)
    && storedProviderJobId !== null;

  // A durable provider handle proves acceptance. Reassert the idempotent
  // settlement if the starter crashed after recording it but before settling.
  if (storedProviderJobId && (isActiveVideoState(row.status) || row.status === "completed") && ports.settleCredits) {
    await ports.settleCredits(ownerId, generationId).catch(() => undefined);
  }

  const decision = staleDecision(row.status, clock);
  if (row.status === "queued" && !storedProviderJobId && (row.provider_status === "preparing" || row.provider_status === "submitting" || row.provider_status === "submission_uncertain")) {
    // A timeout does not prove non-acceptance. Keep the active-job uniqueness
    // barrier and reserved credits, even if a provider handle was lost.
    return { ok: true, generation: row, previewUrl: null, attached: false, safeError: videoJobSafeError("submission_uncertain") };
  }
  if (decision === "timeout" && !reconciling && isAbandonedBeforeSubmission(row) && ports.abandonQueuedGeneration) {
    const abandoned = await ports.abandonQueuedGeneration(ownerId, generationId, abandonedDiagnostic(now, clock.createdAtMs));
    if (abandoned) {
      if (ports.refundCredits) await ports.refundCredits(ownerId, generationId).catch(() => null);
      return { ok: true, generation: abandoned, previewUrl: null, attached: false, safeError: videoJobSafeError("provider_timeout") };
    }
    const current = await ports.findGeneration(ownerId, generationId);
    if (current) {
      return { ok: true, generation: current, previewUrl: null, attached: false, safeError: current.status === "failed" ? videoJobSafeError(current.error_code) : (current.provider_status === "submitting" || current.provider_status === "submission_uncertain") ? videoJobSafeError("submission_uncertain") : null };
    }
    // Failed to establish whether submission started; do not race a starter.
    return { ok: true, generation: row, previewUrl: null, attached: false, safeError: videoJobSafeError("submission_uncertain") };
  }
  if (decision === "timeout" && !reconciling) {
    const failed = await ports.updateGeneration(ownerId, generationId, { status: "failed", error_code: "provider_timeout" }, isActiveVideoState(row.status) ? [row.status] : undefined);
    const finalRow = failed ?? row;
    return { ok: true, generation: finalRow, previewUrl: null, attached: false, safeError: videoJobSafeError("provider_timeout") };
  }
  if (decision === "reclaim") {
    const reclaimed = await ports.updateGeneration(ownerId, generationId, { status: "generating" }, ["processing"]);
    return { ok: true, generation: reclaimed ?? row, previewUrl: null, attached: false, safeError: null };
  }

  if (!isActiveVideoState(row.status) && !recoveringTimedOut) {
    await ensureFinalFailureRefund(ports, ownerId, row);
    const previewUrl = row.status === "completed" && typeof row.storage_path === "string" ? await ports.signPreview(row.storage_path) : null;
    return { ok: true, generation: row, previewUrl, attached: row.status === "completed", safeError: row.status === "failed" ? videoJobSafeError(row.error_code) : null };
  }

  if (row.status === "generating" && row.provider_retry_after_at) {
    const retryAt = Date.parse(row.provider_retry_after_at);
    if (Number.isFinite(retryAt) && retryAt > now) {
      return { ok: true, generation: row, previewUrl: null, attached: false, safeError: null };
    }
  }

  if (row.status === "queued" && !row.provider_job_id) {
    // The start request inserts the row as queued and only then submits to the
    // provider (seconds for Veo). A concurrent UI poll must not fail that
    // still-running start request for ANY kind, or the provider accepts a job
    // whose id can no longer be recorded (refunded, provider charge orphaned).
    // A start request that really died is failed by the stale-queued timeout.
    if (decision !== "timeout") {
      return { ok: true, generation: row, previewUrl: null, attached: false, safeError: null };
    }
    const failed = await ports.updateGeneration(ownerId, generationId, { status: "failed", error_code: "provider_timeout" }, ["queued"]);
    const finalRow = failed ?? row;
    return { ok: true, generation: finalRow, previewUrl: null, attached: false, safeError: videoJobSafeError("provider_timeout") };
  }

  const nowIso = new Date(now).toISOString();
  const eligibleBeforeIso = new Date(now - VIDEO_JOB_POLL_INTERVAL_MS).toISOString();
  const claimed: VideoJobRow | null = recoveringTimedOut
    ? await ports.updateGeneration(ownerId, generationId, { status: "processing", error_code: null }, ["failed"])
    : ports.claimGenerationForPoll
      ? await ports.claimGenerationForPoll(ownerId, generationId, nowIso, eligibleBeforeIso)
      : row.status === "processing"
        ? row
        : await ports.updateGeneration(ownerId, generationId, { status: "processing" }, [row.status]);
  if (!claimed) {
    const current = await ports.findGeneration(ownerId, generationId);
    if (!current) return { ok: false, notFound: true };
    await ensureFinalFailureRefund(ports, ownerId, current);
    const previewUrl = current.status === "completed" && typeof current.storage_path === "string" ? await ports.signPreview(current.storage_path) : null;
    return { ok: true, generation: current, previewUrl, attached: current.status === "completed", safeError: current.status === "failed" ? videoJobSafeError(current.error_code) : null, ...(current.status === "processing" ? { busy: true } : {}) };
  }

  const providerJobId = typeof claimed.provider_job_id === "string" ? claimed.provider_job_id : null;
  if (!providerJobId) {
    const failed = await ports.updateGeneration(ownerId, generationId, { status: "failed", error_code: "provider_timeout" }, ["processing"]);
    return { ok: true, generation: failed ?? claimed, previewUrl: null, attached: false, safeError: videoJobSafeError("provider_timeout") };
  }

  // Bookkeeping only: a charge that cannot be recorded never changes the video's outcome.
  const noteReportedCost = async (costUsd: number | null | undefined) => {
    if (typeof costUsd !== "number") return;
    await ports.recordReportedCost?.({ ownerId, generationId, providerJobId, costUsd }).catch(() => undefined);
  };

  let poll: VideoJobPoll;
  try {
    poll = await ports.pollVideoJob(providerJobId, claimed.provider_polling_url);
    if (poll.kind !== "pending") await noteReportedCost(poll.reportedCostUsd);
  } catch (reason) {
    if (reason instanceof MediaError) await noteReportedCost(reason.reportedCostUsd);
    const code = reason instanceof Error ? (reason as Error & { code?: string }).code ?? "unavailable" : "unavailable";
    if (reason instanceof MediaError && isRetryableProviderError(reason) && (reason.retryAfterMs !== null || !recoveringTimedOut)) {
      // A brief outage while checking the job or downloading a finished video
      // is not a failure: the same job is asked again, never resubmitted, until
      // the hard timeout. With no stated delay the normal two-minute gap applies.
      const retryPatch = recoveringTimedOut
        ? { status: "failed", error_code: "provider_timeout", provider_diagnostic: reason.diagnostic }
        : {
            status: "generating",
            provider_status: "retry_wait",
            provider_retry_after_at: reason.retryAfterMs === null ? null : new Date(now + reason.retryAfterMs).toISOString(),
            provider_diagnostic: reason.diagnostic,
          };
      const retrying = await ports.updateGeneration(ownerId, generationId, retryPatch, ["processing"]).catch(() => null);
      return {
        ok: true,
        generation: retrying ?? claimed,
        previewUrl: null,
        attached: false,
        safeError: recoveringTimedOut ? videoJobSafeError("provider_timeout") : null,
      };
    }
    const failed = await ports.updateGeneration(ownerId, generationId, {
      status: "failed",
      error_code: String(code),
      provider_diagnostic: reason instanceof MediaError ? reason.diagnostic : null,
    }, ["processing"]).catch(() => null);
    // Only the worker whose write made the failure final refunds here.
    await ensureFinalFailureRefund(ports, ownerId, failed);
    return { ok: true, generation: failed ?? claimed, previewUrl: null, attached: false, safeError: videoJobSafeError(String(code)) };
  }

  if (poll.kind === "pending") {
    if (recoveringTimedOut) {
      const restored = await ports.updateGeneration(ownerId, generationId, {
        status: "failed",
        error_code: "provider_timeout",
        provider_status: poll.providerStatus ?? claimed.provider_status ?? null,
        provider_polling_url: poll.pollingUrl ?? claimed.provider_polling_url ?? null,
        provider_retry_after_at: null,
      }, ["processing"]).catch(() => null);
      return { ok: true, generation: restored ?? claimed, previewUrl: null, attached: false, safeError: videoJobSafeError("provider_timeout") };
    }
    const pending = await ports.updateGeneration(ownerId, generationId, {
      provider_status: poll.providerStatus ?? claimed.provider_status ?? null,
      provider_polling_url: poll.pollingUrl ?? claimed.provider_polling_url ?? null,
      provider_retry_after_at: null,
    }, ["processing"]).catch(() => null);
    return { ok: true, generation: pending ?? claimed, previewUrl: null, attached: false, safeError: null };
  }
  if (poll.kind === "failed") {
    // "provider_timeout" on a row means Voom stopped waiting and may still
    // recover the video. A provider that says the job expired is final.
    const failureCode = poll.code === VIDEO_JOB_TIMEOUT_ERROR_CODE ? VIDEO_JOB_PROVIDER_EXPIRED_ERROR_CODE : poll.code;
    const failed = await ports.updateGeneration(ownerId, generationId, {
      status: "failed",
      error_code: failureCode,
      provider_status: poll.providerStatus ?? claimed.provider_status ?? null,
      provider_polling_url: poll.pollingUrl ?? claimed.provider_polling_url ?? null,
      provider_retry_after_at: null,
      provider_diagnostic: poll.diagnostic ?? null,
    }, ["processing"]);
    await ensureFinalFailureRefund(ports, ownerId, failed);
    return { ok: true, generation: failed ?? claimed, previewUrl: null, attached: false, safeError: videoJobSafeError(failureCode) };
  }

  const media = poll.media;

  const problem = validateGeneratedVideo(media.bytes, kind);
  if (problem) {
    const failed = await ports.updateGeneration(ownerId, generationId, { status: "failed", error_code: "invalid_output" }, ["processing"]);
    await ensureFinalFailureRefund(ports, ownerId, failed);
    return { ok: true, generation: failed ?? claimed, previewUrl: null, attached: false, safeError: videoJobSafeError("invalid_output") };
  }
  const inspection = inspectVideoBytes(media.bytes)!;

  let stored: { storagePath: string; previousStoragePath: string | null };
  try {
    stored = await ports.storeFinalAsset(ownerId, claimed.draft_id, generationId, {
      bytes: media.bytes,
      mimeType: "video/mp4",
      extension: "mp4",
      displayName: `MARA video · ${String(claimed.prompt).slice(0, 60)}`.slice(0, 180),
    });
  } catch (reason) {
    const dbAttachmentFailure = reason instanceof IngestionFailure && reason.code === "db_failure";
    const errorCode = dbAttachmentFailure ? "db_failure" : "storage_failure";
    const failed = await ports.updateGeneration(ownerId, generationId, {
      status: "failed",
      error_code: errorCode,
      provider_status: poll.providerStatus ?? "completed",
      provider_polling_url: poll.pollingUrl ?? claimed.provider_polling_url ?? null,
      provider_retry_after_at: null,
      provider_diagnostic: dbAttachmentFailure
        ? { code: errorCode, phase: reason.stage }
        : { code: errorCode },
    }, ["processing"]);
    if (failed) await ensureFinalFailureRefund(ports, ownerId, failed);
    return { ok: true, generation: failed ?? claimed, previewUrl: null, attached: false, safeError: videoJobSafeError(errorCode) };
  }

  let completionUncertain = false;
  const completed = ports.completeGeneration
    ? await ports.completeGeneration(ownerId, claimed.draft_id, generationId, {
        storagePath: stored.storagePath,
        byteSize: media.bytes.length,
        durationSeconds: inspection.durationSeconds,
        displayName: `MARA video · ${String(claimed.prompt).slice(0, 60)}`.slice(0, 180),
        previousStoragePath: stored.previousStoragePath,
        providerStatus: poll.providerStatus ?? "completed",
        pollingUrl: poll.pollingUrl ?? claimed.provider_polling_url ?? null,
      }).catch(() => { completionUncertain = true; return null; })
    : await ports.updateGeneration(
    ownerId,
    generationId,
    {
      status: "completed",
      storage_path: stored.storagePath,
      mime_type: "video/mp4",
      byte_size: media.bytes.length,
      duration_seconds: Math.round(inspection.durationSeconds),
      completed_at: new Date(now).toISOString(),
      error_code: null,
      provider_status: poll.providerStatus ?? "completed",
      provider_polling_url: poll.pollingUrl ?? claimed.provider_polling_url ?? null,
      provider_retry_after_at: null,
      provider_diagnostic: null,
    },
    ["processing"],
  );
  if (!completed) {
    // The RPC may still be committing, or its acknowledgement/readback may
    // have been lost. Retain the MP4 and active job; a later poll reconciles
    // the persisted state without another submission or credit reservation.
    if (completionUncertain) {
      return { ok: true, generation: claimed, previewUrl: null, attached: false,
        safeError: "Voom couldn't confirm whether the video was saved. Its file has been kept safely; check this generation again before starting another." };
    }
    if (ports.completeGeneration) {
      // First win the terminal state transition. The atomic attach RPC locks
      // this same generation row, so after this update succeeds no worker can
      // attach the object. Cleaning it before the transition could race a
      // second worker that had uploaded the same generation-scoped key.
      const failed = await ports.updateGeneration(ownerId, generationId, {
        status: "failed",
        error_code: "db_failure",
        provider_status: poll.providerStatus ?? "completed",
        provider_polling_url: poll.pollingUrl ?? claimed.provider_polling_url ?? null,
        provider_retry_after_at: null,
        provider_diagnostic: { code: "db_failure", phase: "attach" },
      }, ["processing"]).catch(() => null);
      if (failed) {
        await ports.removeAbandonedObject(ownerId, stored.storagePath).catch(() => undefined);
        await ensureFinalFailureRefund(ports, ownerId, failed);
        return { ok: true, generation: failed, previewUrl: null, attached: false, safeError: videoJobSafeError("db_failure") };
      }

      // Another worker may have won completion (or a terminal transition).
      // Never delete or refund from a stale null update: inspect the durable
      // owner-scoped row first and retain the object if the result is unclear.
      const current = await ports.findGeneration(ownerId, generationId).catch(() => null);
      if (current?.status === "completed" && typeof current.storage_path === "string") {
        if (current.storage_path !== stored.storagePath) {
          await ports.removeAbandonedObject(ownerId, stored.storagePath).catch(() => undefined);
        }
        const previewUrl = await ports.signPreview(current.storage_path);
        return { ok: true, generation: current, previewUrl, attached: true, safeError: null };
      }
      if (current?.status === "failed") {
        await ports.removeAbandonedObject(ownerId, stored.storagePath).catch(() => undefined);
        await ensureFinalFailureRefund(ports, ownerId, current);
        return { ok: true, generation: current, previewUrl: null, attached: false, safeError: videoJobSafeError(current.error_code) };
      }
      return { ok: true, generation: current ?? claimed, previewUrl: null, attached: false,
        safeError: "Voom couldn't confirm whether the video was saved. Its file has been kept safely; check this generation again before starting another." };
    }
    return { ok: true, generation: claimed, previewUrl: null, attached: false, safeError: videoJobSafeError("db_failure") };
  }

  // A concurrent worker may have completed this generation with a different
  // deterministic output path. Its completed row wins; discard only this
  // worker's unreferenced upload and never turn that success into a refund.
  if (completed.status === "completed" && completed.storage_path && completed.storage_path !== stored.storagePath) {
    await ports.removeAbandonedObject(ownerId, stored.storagePath).catch(() => undefined);
    const previewUrl = await ports.signPreview(completed.storage_path);
    return { ok: true, generation: completed, previewUrl, attached: true, safeError: null };
  }

  if (stored.previousStoragePath && stored.previousStoragePath !== stored.storagePath) {
    await ports.removeAbandonedObject(ownerId, stored.previousStoragePath).catch(() => undefined);
  }

  const previewUrl = await ports.signPreview(stored.storagePath);
  return { ok: true, generation: completed, previewUrl, attached: true, safeError: null };
}

function isRetryableProviderError(error: MediaError): boolean {
  return error.code === "rate_limited" || error.code === "unavailable";
}

export function validateGeneratedVideo(bytes: Uint8Array, kind: VideoKind): string | null {
  const detected = detectReelAsset(bytes);
  if (!detected || detected.kind !== "video" || detected.mimeType !== "video/mp4") return "signature";
  if (!bytes.length || bytes.length > GENERATED_VIDEO_MAX_BYTES) return "size";
  if (isNativeVideoKind(kind) && bytes.length > 20 * 1024 * 1024) return "size";
  const inspection = inspectVideoBytes(bytes);
  if (!inspection) return "structure";
  if (!aspectMatches(inspection.width, inspection.height, "9:16")) return "aspect";
  const bounds = kind === "story" ? { min: 3, max: 30 } : { min: 4, max: 15 };
  if (!durationMatches(inspection.durationSeconds, bounds.min, bounds.max)) return "duration";
  return null;
}

export { VIDEO_JOB_TIMEOUT_MINUTES };
