import { retryDeadlock } from "@/lib/db/retry-deadlock";
import "server-only";
import { BrandKitReadError, BusinessContextReadError } from "@/lib/brand/context";

import { randomUUID } from "node:crypto";
import { createMediaProvider, getMediaConfig, MediaError } from "@/lib/media";
import { aspectMatches, inspectImageBytes } from "@/lib/media/media-inspect";
import { putWorkflowImageObject, removePostAssetObject, syncPostToCalendar, type AdminClient } from "@/lib/post/server-data";
import { advanceVideoJob, buildVideoService, enforceVideoJobHardTimeout, startPostStudioVideo } from "@/lib/mara/video-service";
import type { PostStudioVideoStartArgs, PostStudioVideoStartResult } from "@/lib/mara/video-service";
import { isTimedOutVideoGeneration, staleDecision } from "@/lib/mara/video-job";
import type { MediaSource } from "@/lib/mara/media-spend";
import { isActiveMediaStatus, isStaleMediaGeneration, MEDIA_GENERATION_HARD_TIMEOUT_MINUTES } from "./state";
import type { ContentType } from "@/lib/voom/cadence";
import { normalizePlan, type PlanId } from "@/lib/billing/plans";
import { creditCostForMedia } from "@/lib/billing/credits";
import { guardAndReserveMedia, releaseReservationOnFailure, confirmReservation } from "@/lib/billing/entitlement-guard";
import { normalizeAllowAutomaticPaidMedia, estimateMediaCostUsd } from "@/lib/mara/media-spend";
import { assertAutonomousWorkAllowed } from "@/lib/voom/automation-safety";
import { createUsageRecorder, recordUsageSafely } from "@/lib/ai/usage";
import { isEngineRefusal, refuseOlderEngine, type VideoChoice } from "@/lib/creative/studio/engine";

/**
 * Media generation for one workflow item, reusing the EXISTING durable MARA
 * media systems only.
 *
 * V1 Plans + Credits guarantees:
 * - Reservation before provider submission (never call Seedream/Seedance first and deduct later)
 * - Atomic reservation prevents concurrent overspend
 * - Refund on provider failure before real paid job
 * - No double-charge via unique generation_id
 * - Polling/reconciliation consumes zero additional credits
 * - Manual and Assisted never auto-generate paid media (deliberate product change)
 * - Autopilot auto-generates only if plan=Max, toggle true, enough credits, safety allows
 */

const GENERATED_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export interface MediaRequest {
  /** Optional reviewed text version for the words-first picture handoff. */
  expectedContentVersion?: number;
  /** Saved words supplied as context by the explicit words-first handoff. Never rewritten. */
  approvedCaption?: string;
  ownerId: string;
  draftId: string;
  conversationId: string;
  contentType: ContentType;
  concept: string;
  visualBrief: string;
  mode?: "manual" | "assisted" | "autopilot";
  /** Optional billing context to avoid extra DB read in tests. */
  planId?: PlanId;
  allowAutomaticPaidMedia?: boolean;
}

export type MediaOutcomeState = "exists" | "advanced" | "timed_out" | "queued" | "completed";
export type MediaOutcome = { ok: true; state: MediaOutcomeState } | { ok: false; code: string };

export function mediaOutcomeMessage(state: MediaOutcomeState): string {
  switch (state) {
    case "exists":
      return "A generation is already in flight for this item — nothing new was started, so nothing was charged.";
    case "advanced":
      return "Voom re-checked this item's existing generation with the provider — no new video was started and nothing new was charged.";
    case "timed_out":
      return `That generation ran past Voom's ${MEDIA_GENERATION_HARD_TIMEOUT_MINUTES}-minute limit, so Voom stopped it. No new generation was started and nothing was charged — retry it as a new generation, upload a replacement, or cancel the schedule.`;
    case "queued":
      return "MARA started a NEW generation for this item. Nothing was published.";
    case "completed":
      return "MARA generated the visual for this item. Nothing was published.";
  }
}

export interface LatestGeneration {
  id: string;
  status: string;
  mediaType: string | null;
  errorCode: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export function isTimedOutGeneration(latest: LatestGeneration | null): boolean {
  if (!latest) return false;
  if (latest.mediaType === "image") return false;
  return isTimedOutVideoGeneration(latest.status, latest.errorCode ?? null);
}

export type MediaStartDecision =
  | { kind: "exists" }
  | { kind: "advance"; generationId: string }
  | { kind: "timeout"; generationId: string }
  | { kind: "start_after_timeout"; generationId: string; token: "fresh" | string }
  | { kind: "start"; token: "stable" | "fresh" | string; retireGenerationId: string | null };

export function decideMediaStart(input: {
  contentType: ContentType;
  latest: LatestGeneration | null;
  hasAsset: boolean;
  explicitToken?: string;
  explicit?: boolean;
  now?: Date;
  staleMinutes?: number;
}): MediaStartDecision {
  const now = input.now ?? new Date();
  const latest = input.latest;
  const explicit = input.explicit === true || Boolean(input.explicitToken);
  const videoJob = input.contentType === "reel" && (latest?.mediaType ?? "video") !== "image";

  if (latest && isActiveMediaStatus(latest.status)) {
    if (!isStaleMediaGeneration(latest.status, latest.updatedAt, now, input.staleMinutes)) {
      return { kind: "exists" };
    }
    if (mustStopVideoJob(latest, input.contentType, now, input.staleMinutes)) {
      return explicit
        ? { kind: "start_after_timeout", generationId: latest.id, token: input.explicitToken ?? "fresh" }
        : { kind: "timeout", generationId: latest.id };
    }
    if (videoJob) {
      return { kind: "advance", generationId: latest.id };
    }
    // An expired image worker may still have submitted a paid request. Age is
    // not proof of non-submission, so never retire it to start a second one.
    return { kind: "exists" };
  }

  if (input.explicitToken) return { kind: "start", token: input.explicitToken, retireGenerationId: null };
  if (videoJob && !explicit && isTimedOutGeneration(latest)) return { kind: "exists" };
  if (input.contentType !== "reel") return { kind: "start", token: "fresh", retireGenerationId: null };
  if (!latest) return { kind: "start", token: "stable", retireGenerationId: null };
  if (latest.status === "completed" && input.hasAsset) return { kind: "exists" };
  if (videoJob && explicit && isTimedOutGeneration(latest)) {
    return { kind: "start_after_timeout", generationId: latest.id, token: "fresh" };
  }
  return { kind: "start", token: "fresh", retireGenerationId: null };
}

export function mustStopVideoJob(
  latest: LatestGeneration | null,
  contentType: ContentType,
  now: Date,
  staleMinutes?: number,
): boolean {
  if (!latest || !isActiveMediaStatus(latest.status)) return false;
  if (contentType !== "reel" || latest.mediaType === "image") return false;
  if (!isStaleMediaGeneration(latest.status, latest.updatedAt, now, staleMinutes)) return false;
  return videoJobDecision(latest, now) === "timeout";
}

function videoJobDecision(latest: LatestGeneration, now: Date): "timeout" | "reclaim" | "ok" {
  const nowMs = now.getTime();
  return staleDecision(latest.status, {
    nowMs,
    createdAtMs: parseInstantOr(latest.createdAt ?? latest.updatedAt, nowMs),
    updatedAtMs: parseInstantOr(latest.updatedAt ?? latest.createdAt, nowMs),
  });
}

function parseInstantOr(value: string | null | undefined, fallback: number): number {
  if (!value) return fallback;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : fallback;
}

export function resolveGenerationToken(token: string | "stable" | "fresh", draftId: string): string {
  if (token === "stable") return `workflow-${draftId}`;
  if (token === "fresh") return `workflow-${draftId}:${randomUUID()}`;
  return token;
}

export async function getLatestGeneration(admin: AdminClient, ownerId: string, draftId: string): Promise<LatestGeneration | null> {
  const { data, error } = await admin.from("mara_media_generations")
    .select("id,status,media_type,error_code,created_at,updated_at")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId)
    .order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("media_generation_read_failed");
  if (!data) return null;
  return {
    id: String(data.id),
    status: String(data.status),
    mediaType: typeof data.media_type === "string" ? data.media_type : null,
    errorCode: typeof data.error_code === "string" ? data.error_code : null,
    createdAt: typeof data.created_at === "string" ? data.created_at : null,
    updatedAt: typeof data.updated_at === "string" ? data.updated_at : null,
  };
}

async function hasStoredAsset(admin: AdminClient, ownerId: string, draftId: string): Promise<boolean> {
  const { data, error } = await admin.from("post_draft_assets").select("id").eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
  if (error) throw new Error("workflow_media_read_failed");
  return Boolean(data?.id);
}

export function blocksAutomaticMedia(input: {
  hasAsset: boolean;
  hasActiveGeneration: boolean;
  latest: LatestGeneration | null;
}): boolean {
  if (input.hasAsset || input.hasActiveGeneration) return true;
  return isTimedOutGeneration(input.latest);
}

export async function mediaAlreadyHandled(admin: AdminClient, ownerId: string, draftId: string): Promise<boolean> {
  const [assetResult, liveResult, latest] = await Promise.all([
    admin.from("post_draft_assets").select("id").eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle(),
    admin.from("mara_media_generations").select("id")
      .eq("owner_user_id", ownerId).eq("draft_id", draftId).in("status", ["queued", "generating", "processing"]).limit(1).maybeSingle(),
    getLatestGeneration(admin, ownerId, draftId),
  ]);
  if (assetResult.error || liveResult.error) throw new Error("workflow_media_read_failed");
  return blocksAutomaticMedia({ hasAsset: Boolean(assetResult.data?.id), hasActiveGeneration: Boolean(liveResult.data?.id), latest });
}

export interface WorkflowMediaDeps {
  advance(admin: AdminClient, ownerId: string, draftId: string, generationId: string): Promise<"advanced" | "unavailable">;
  enforceTimeout(admin: AdminClient, ownerId: string, generationId: string, now: Date): Promise<{ enforced: boolean }>;
  startVideo(args: PostStudioVideoStartArgs): Promise<PostStudioVideoStartResult>;
  generateImage(input: { prompt: string; aspectRatio: "1:1" | "9:16" }): Promise<{ provider: string; model?: string; bytes: Uint8Array; reportedCostUsd?: number | null }>;
}

export const defaultWorkflowMediaDeps: WorkflowMediaDeps = {
  async generateImage(input) {
    const config = getMediaConfig();
    const result = await createMediaProvider(config).generateImage({ prompt: input.prompt, aspectRatio: input.aspectRatio });
    return { provider: config.provider, model: config.imageModel, bytes: result.bytes, reportedCostUsd: result.reportedCostUsd };
  },
  async advance(admin, ownerId, draftId, generationId) {
    const service = await buildVideoService(admin, ownerId);
    if (!service) return "unavailable";
    await advanceVideoJob(service, draftId, generationId, "reel").catch(() => null);
    return "advanced";
  },
  async enforceTimeout(admin, ownerId, generationId, now) {
    const result = await enforceVideoJobHardTimeout(admin, ownerId, generationId, { now: now.getTime() });
    return { enforced: result.enforced };
  },
  startVideo: startPostStudioVideo,
};

async function retryChannelAllowed(admin: AdminClient, ownerId: string): Promise<boolean> {
  const { data, error } = await admin.from("businesses").select("automation_plan_channel_opt_outs").eq("owner_user_id", ownerId).maybeSingle();
  return !error && data !== null && Array.isArray(data.automation_plan_channel_opt_outs) && !data.automation_plan_channel_opt_outs.includes("instagram");
}

export async function ensureWorkflowMedia(
  admin: AdminClient,
  request: MediaRequest,
  options: { now?: Date; deps?: Partial<WorkflowMediaDeps> } = {},
): Promise<MediaOutcome> {
  const now = options.now ?? new Date();
  const deps: WorkflowMediaDeps = { ...defaultWorkflowMediaDeps, ...options.deps };
  const latest = await getLatestGeneration(admin, request.ownerId, request.draftId);
  if (latest && mustStopVideoJob(latest, request.contentType, now)) {
    return stopTimedOutGeneration(admin, request.ownerId, latest.id, now, deps);
  }
  // A stale active Reel is reconciled against its existing provider job,
  // never replaced by a fresh paid submission. The hard timeout above bounds it.
  if (latest && request.contentType === "reel" && isActiveMediaStatus(latest.status)
    && isStaleMediaGeneration(latest.status, latest.updatedAt, now)) {
    return produceWorkflowMedia(admin, request, { now, deps });
  }
  // Historical terminal jobs are never replayed by a coordinator run. The
  // owner can explicitly retry or upload media after reviewing the failure.
  if (latest && ["failed", "cancelled", "completed"].includes(latest.status)) {
    if (await hasStoredAsset(admin, request.ownerId, request.draftId)) return { ok: true, state: "exists" };
    if (request.mode === "autopilot" && request.contentType === "reel" && latest.status === "failed" && latest.errorCode === "preparation_failed") {
      const retry = await admin.rpc("can_retry_refunded_video_plan", { p_owner: request.ownerId, p_draft: request.draftId, p_generation: latest.id });
      if (!retry.error && retry.data === true) {
        // This is a new paid operation: re-read current settings and opt-out,
        // never rely on billing or authorization captured by an earlier run.
        if (!await retryChannelAllowed(admin, request.ownerId)) return {ok:false, code:"plan_channel_state_unavailable_or_opted_out"};
        try { await assertAutonomousWorkAllowed(admin, request.ownerId); }
        catch { return {ok:false, code:"automatic_media_disabled"}; }
        return produceWorkflowMedia(admin, { ...request, planId: undefined, allowAutomaticPaidMedia: undefined }, { now, deps, automaticPlanningRetry: true });
      }
    }
    return { ok: false, code: "media_generation_requires_attention" };
  }
  if (await mediaAlreadyHandled(admin, request.ownerId, request.draftId)) return { ok: true, state: "exists" };
  return produceWorkflowMedia(admin, request, { now, deps });
}

async function stopTimedOutGeneration(
  admin: AdminClient,
  ownerId: string,
  generationId: string,
  now: Date,
  deps: WorkflowMediaDeps,
): Promise<MediaOutcome> {
  const result = await deps.enforceTimeout(admin, ownerId, generationId, now).catch(() => ({ enforced: false }));
  return result.enforced ? { ok: true, state: "timed_out" } : { ok: false, code: "video_timeout_unresolved" };
}

async function loadBusinessBilling(admin: AdminClient, ownerId: string): Promise<{ planId: PlanId; allowAutomatic: boolean }> {
  try {
    const { data } = await admin.from("businesses").select("plan,allow_automatic_paid_media").eq("owner_user_id", ownerId).maybeSingle();
    const business = data as { plan?: string | null; allow_automatic_paid_media?: unknown } | null;
    const planId = normalizePlan(business?.plan);
    const allowAutomatic = normalizeAllowAutomaticPaidMedia(business?.allow_automatic_paid_media);
    return { planId, allowAutomatic };
  } catch {
    return { planId: "free", allowAutomatic: false };
  }
}

export async function produceWorkflowMedia(
  admin: AdminClient,
  request: MediaRequest,
  options: {
    idempotencyToken?: string;
    /** Internal marker: recheck channel preference at the final paid boundary. */
    automaticPlanningRetry?: boolean;
    explicit?: boolean;
    /** Set only when the owner picked the older video engine by name. */
    engine?: VideoChoice;
    mode?: "manual" | "assisted" | "autopilot";
    now?: Date;
    deps?: Partial<WorkflowMediaDeps>;
  } = {},
): Promise<MediaOutcome> {
  const now = options.now ?? new Date();
  const reviewedVersionStillCurrent = async () => {
    if (request.expectedContentVersion === undefined) return true;
    const {data,error} = await admin.from("mara_drafts").select("content_version,status")
      .eq("owner_user_id",request.ownerId).eq("id",request.draftId).maybeSingle();
    return !error && data?.status === "draft" && data.content_version === request.expectedContentVersion;
  };
  if (!await reviewedVersionStillCurrent()) return {ok:false,code:"approval_content_changed"};
  const deps: WorkflowMediaDeps = { ...defaultWorkflowMediaDeps, ...options.deps };
  const [latest, hasAsset] = await Promise.all([
    getLatestGeneration(admin, request.ownerId, request.draftId),
    hasStoredAsset(admin, request.ownerId, request.draftId),
  ]);
  if (latest?.errorCode === "planning_submission_uncertain") return {ok:false, code:"video_planning_uncertain"};
  const decision = decideMediaStart({
    contentType: request.contentType,
    latest,
    hasAsset,
    explicitToken: options.idempotencyToken,
    explicit: options.explicit,
    now,
  });

  if (decision.kind === "exists") return { ok: true, state: "exists" };

  if (decision.kind === "advance") {
    let advanced: "advanced" | "unavailable";
    try { advanced = await deps.advance(admin, request.ownerId, request.draftId, decision.generationId); } catch (reason) {
      if (reason instanceof BrandKitReadError || reason instanceof BusinessContextReadError) return { ok: false, code: reason.code };
      advanced = "unavailable";
    }
    if (advanced === "unavailable") return { ok: false, code: "video_provider_unavailable" };
    return { ok: true, state: "advanced" };
  }

  if (decision.kind === "timeout") {
    return stopTimedOutGeneration(admin, request.ownerId, decision.generationId, now, deps);
  }

  // Before any credits are set aside: an owner with films gets a film, and never the older engine unasked.
  if (request.contentType === "reel") {
    const refused = await refuseOlderEngine(admin, { owner: request.ownerId, post: request.draftId, choice: options.engine });
    if (refused) return { ok: false, code: refused.code };
  }

  // Billing context: prefer explicit passed in request, else load from DB
  const billing = request.planId !== undefined && request.allowAutomaticPaidMedia !== undefined
    ? { planId: request.planId, allowAutomatic: request.allowAutomaticPaidMedia }
    : await loadBusinessBilling(admin, request.ownerId);

  const mode = options.mode ?? request.mode ?? "assisted";
  const isExplicit = options.explicit === true;
  const mediaType = request.contentType === "reel" ? "video" : "image";
  const source = isExplicit ? "user_request" : (mode === "autopilot" ? "autopilot" : "user_request" as const);
  // For automatic path, source is autopilot only if mode is autopilot and not explicit
  const effectiveSource = isExplicit ? "user_request" : "autopilot";

  // For automatic (non-explicit) we must be in autopilot mode per new product rules
  if (!isExplicit && mode !== "autopilot") {
    return { ok: false, code: "automatic_media_disabled" };
  }

  const generationIdForLedger = randomUUID();
  const requiredCredits = creditCostForMedia({ mediaType, durationSeconds: mediaType === "video" ? 8 : null });

  // Central guard + atomic reservation BEFORE provider
  const guard = await guardAndReserveMedia(admin, {
    ownerId: request.ownerId,
    planId: billing.planId,
    mode,
    allowAutomaticPaidMedia: billing.allowAutomatic,
    mediaType,
    durationSeconds: mediaType === "video" ? 8 : null,
    source: effectiveSource,
    generationId: generationIdForLedger,
    now,
  });

  if (!guard.allow) {
    // Map guard codes to legacy block reasons for workflow failures
    const codeMap: Record<string, string> = {
      plan_not_allowed: "plan_not_allowed",
      mode_not_allowed: "automatic_media_disabled",
      automatic_disabled: "automatic_media_disabled",
      insufficient_credits: "insufficient_credits",
      safety_blocked: "safety_blocked",
      autopilot_not_allowed: "autopilot_not_allowed",
    };
    return { ok: false, code: codeMap[guard.code] ?? guard.code };
  }

  // Existing reservations may belong to a paid in-flight operation; never refund them here.
  if (guard.reservation.already) return { ok: true, state: "exists" };
  // A concurrent text edit after reservation must not authorize a stale paid request.
  if (!await reviewedVersionStillCurrent()) {
    await releaseReservationOnFailure(admin, request.ownerId, generationIdForLedger).catch(() => null);
    return {ok:false,code:"approval_content_changed"};
  }

  if (decision.kind === "start_after_timeout") {
    await stopTimedOutGeneration(admin, request.ownerId, decision.generationId, now, deps);
  }

  if (decision.kind === "start" && decision.retireGenerationId) {
    try {
      await admin.from("mara_media_generations")
        .update({ status: "cancelled", error_code: "superseded_by_retry" })
        .eq("id", decision.retireGenerationId).eq("owner_user_id", request.ownerId)
        .eq("status", "processing");
    } catch { /* best effort */ }
  }

  // This is the final boundary immediately before either paid provider is
  // invoked. A pause, downgrade or entitlement change after reservation is
  // honored and the unused reservation is released. Explicit user actions do
  // not pass through this autonomous-only gate.
  if (!isExplicit) {
    try {
      await assertAutonomousWorkAllowed(admin, request.ownerId);
    } catch {
      await releaseReservationOnFailure(admin, request.ownerId, generationIdForLedger).catch(() => null);
      return { ok: false, code: "automatic_media_disabled" };
    }
  }

  if (options.automaticPlanningRetry && !await retryChannelAllowed(admin, request.ownerId)) {
    await releaseReservationOnFailure(admin, request.ownerId, generationIdForLedger).catch(() => null);
    return {ok:false, code:"plan_channel_state_unavailable_or_opted_out"};
  }

  if (request.contentType === "reel") {
    // For video, we already reserved with generationIdForLedger. Pass same id to startVideo
    // so its internal guard uses same ledger row and does not double-charge.
    let result: PostStudioVideoStartResult;
    try {
      result = await deps.startVideo({
        admin,
        ownerId: request.ownerId,
        post: { id: request.draftId, kind: "reel", conversationId: request.conversationId, concept: request.concept },
        brief: request.visualBrief,
        idempotencyToken: resolveGenerationToken(decision.token, request.draftId),
        source: isExplicit ? "user_request" : "autopilot",
        engine: options.engine,
        generationId: generationIdForLedger,
      });
    } catch {
      // A thrown call can have crossed the provider boundary. Never refund or
      // retry on the assumption that no job exists; reconciliation must inspect it.
      return { ok: false, code: "video_submission_uncertain" };
    }

    if ("error" in result) {
      // Only the orchestrator's known pre-submission failures and explicit
      // provider refusals prove that this reservation is safe to release.
      // Future/unrecognized error codes must not silently become refunds.
      const definite = result.code && (isEngineRefusal(result.code) || ["active", "too_many", "spend_limit", "insufficient_credits", "plan_not_allowed",
        "automatic_media_disabled", "not_configured", "plan_failed", "unsupported_input", "unavailable",
        "invalid_output", "storage_failure", "rate_limited", "rejected"].includes(result.code));
      if (!definite || !result.code) return { ok: false, code: "video_submission_uncertain" };
      // No job was started under THIS call's ledger identity — including on a
      // 409, where the active job (and its own reservation) belongs to a
      // different generation id — so the reservation taken above must be
      // released, or the losing click of a race would keep credits charged for
      // a video that never existed. The refund RPC is idempotent, so this is a
      // no-op when the video orchestrator already refunded at insert time.
      await releaseReservationOnFailure(admin, request.ownerId, generationIdForLedger).catch(() => null);
      return { ok: false, code: result.code === "active" && result.status === 409 ? "video_start_conflict" : result.code };
    }

    await confirmReservation(admin, request.ownerId, generationIdForLedger).catch(() => null);
    return { ok: true, state: result.status === 202 ? "queued" : "exists" };
  }

  // Image path — use same ledger generationId as mara row id for traceability
  const imageGenId = generationIdForLedger;
  const format = request.contentType === "story" ? "9:16" : "1:1";
  const prompt = buildVisualPrompt(request);
  // Capture both fences before the paid call. Neither an intervening text edit
  // nor a newly uploaded asset may be overwritten when the image arrives.
  const [draftFence, assetFence] = await Promise.all([
    admin.from("mara_drafts").select("content_version,status").eq("owner_user_id", request.ownerId).eq("id", request.draftId).maybeSingle(),
    admin.from("post_draft_assets").select("storage_path").eq("owner_user_id", request.ownerId).eq("draft_id", request.draftId).maybeSingle(),
  ]);
  const expectedVersion = draftFence.data?.content_version;
  if (draftFence.error || assetFence.error || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1
    || draftFence.data?.status === "rejected"
    || (request.expectedContentVersion !== undefined && request.expectedContentVersion !== expectedVersion)) {
    await releaseReservationOnFailure(admin, request.ownerId, generationIdForLedger).catch(() => null);
    return { ok: false, code: "approval_content_changed" };
  }
  const previousStoragePath = typeof assetFence.data?.storage_path === "string" ? assetFence.data.storage_path : null;
  const { error: queueError } = await admin.from("mara_media_generations").insert({
    id: imageGenId,
    owner_user_id: request.ownerId,
    conversation_id: request.conversationId,
    draft_id: request.draftId,
    media_type: "image",
    prompt: prompt.slice(0, 4000),
    aspect_ratio: format,
    status: "processing",
    workflow_atomic_attachment: true,
    // Durable before the synchronous provider call: a crash here is ambiguous,
    // and must never trigger an automatic refund or duplicate submission.
    provider_status: "submitting",
    spend_source: isExplicit ? "user_request" : "autopilot",
    estimated_cost_usd: estimateMediaCostUsd({ mediaType: "image" }),
    idempotency_key: request.expectedContentVersion !== undefined
      ? `workflow-words:${request.draftId}:${request.expectedContentVersion}:${latest?.id ?? "first"}`
      : `workflow:${request.draftId}:${imageGenId}`,
  });
  if (queueError) {
    await releaseReservationOnFailure(admin, request.ownerId, generationIdForLedger).catch(() => null);
    return { ok: false, code: "media_job_failed" };
  }

  let providerAttemptRecorded = false;
  const usageRecorder = createUsageRecorder(admin);
  try {
    const result = await deps.generateImage({ prompt, aspectRatio: format });
    providerAttemptRecorded = true;
    await recordUsageSafely(usageRecorder, {
      context: { ownerId: request.ownerId, operationKey: `image:${imageGenId}`, operationType: "workflow_image_generation", category: "image" },
      attemptNumber: 1, provider: result.provider, model: result.model ?? "unknown", status: "succeeded",
      mediaUnits: 1, estimatedCostUsd: estimateMediaCostUsd({ mediaType: "image" }), observedCostUsd: result.reportedCostUsd ?? null,
    });
    if (!result.bytes.length || result.bytes.length > GENERATED_IMAGE_MAX_BYTES) throw new MediaError("malformed_response");
    const inspected = inspectImageBytes(result.bytes);
    if (!inspected || !aspectMatches(inspected.width, inspected.height, format)) throw new MediaError("malformed_response");

    const mimeType = inspected.mimeType;
    const extension = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
    const storagePath = await putWorkflowImageObject(admin, request.ownerId, request.draftId, imageGenId, {
      bytes: result.bytes, mimeType, extension,
    });
    const completion = await retryDeadlock(() => admin.rpc("complete_workflow_image_generation", {
      p_owner: request.ownerId, p_draft: request.draftId, p_generation: imageGenId,
      p_version: expectedVersion, p_previous_path: previousStoragePath, p_path: storagePath,
      p_mime: mimeType, p_bytes: result.bytes.length,
      p_name: `MARA visual · ${request.concept.slice(0, 60)}`, p_provider: result.provider,
    }));
    if (completion.error || completion.data !== true) throw new Error("image_completion_unconfirmed");
    if (previousStoragePath && previousStoragePath !== storagePath) {
      await removePostAssetObject(admin, request.ownerId, previousStoragePath).catch(() => undefined);
    }
    await confirmReservation(admin, request.ownerId, generationIdForLedger).catch(() => null);
    await syncPostToCalendar(admin, request.ownerId, request.draftId).catch(() => null);
    // No-op unless Autopilot parked this draft awaiting media.
    const { completeAutopilotAfterMediaArrival } = await import("./media-arrival");
    await completeAutopilotAfterMediaArrival(admin, request.ownerId, request.draftId).catch(() => null);
    return { ok: true, state: "completed" };
  } catch (reason) {
    const code = reason instanceof MediaError ? reason.code : "unavailable";
    const refused = !providerAttemptRecorded && reason instanceof MediaError
      && ["rate_limited", "rejected", "insufficient_credits", "unsupported_input", "not_configured"].includes(code);
    if (!providerAttemptRecorded) {
      await recordUsageSafely(usageRecorder, {
        context: { ownerId: request.ownerId, operationKey: `image:${imageGenId}`, operationType: "workflow_image_generation", category: "image" },
        attemptNumber: 1, provider: "unknown", model: "unknown", status: refused ? "failed" : "unknown",
        mediaUnits: 1, estimatedCostUsd: estimateMediaCostUsd({ mediaType: "image" }), errorCode: code,
        observedCostUsd: reason instanceof MediaError ? reason.reportedCostUsd : null,
      });
    }
    if (!refused) {
      // A lost provider or database acknowledgement does not prove that the
      // request failed or that an asset was not attached. Keep the barrier and
      // reservation; a later reconciliation must establish what happened.
      await admin.from("mara_media_generations").update({
        provider_status: "submission_uncertain", error_code: "submission_uncertain",
      }).eq("id", imageGenId).eq("owner_user_id", request.ownerId).eq("status", "processing");
      return { ok: false, code: "image_submission_uncertain" };
    }
    const failed = await admin.from("mara_media_generations").update({
      status: "failed", error_code: code,
      provider_diagnostic: reason.diagnostic,
    }).eq("id", imageGenId).eq("owner_user_id", request.ownerId).eq("status", "processing").select("id").maybeSingle();
    if (!failed.error && failed.data) await releaseReservationOnFailure(admin, request.ownerId, generationIdForLedger).catch(() => null);
    return { ok: false, code: failed.error || !failed.data ? "image_submission_uncertain" : code };
  }
}

export function buildVisualPrompt(request: MediaRequest): string {
  const surface = request.contentType === "story" ? "9:16 full-screen Instagram Story frame" : "clean, brandable Instagram feed image";
  if (request.approvedCaption !== undefined) return [
    `${surface} for the concept "${request.concept}".`,
    "Photographic, natural light, no readable text, no logos, no watermarks, no real identifiable people.",
    `Approved caption context (do not draw these words): ${request.approvedCaption.slice(0, 500)}`,
    request.visualBrief.slice(0, 500),
  ].filter(Boolean).join(" ").slice(0, 1200);
  return [
    `${surface} for the concept "${request.concept}".`,
    request.visualBrief,
    "Photographic, natural light, no readable text, no logos, no watermarks, no real identifiable people.",
  ].filter(Boolean).join(" ").slice(0, 1200);
}
