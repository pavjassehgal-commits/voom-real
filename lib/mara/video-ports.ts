import "server-only";
import { assertTimely, timingCheckFor, withPublicationRules, type PublicationContext, type TimingCheck } from "@/lib/voom/publication";
import { loadPublicationContext } from "@/lib/voom/publication-server";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAiProvider, type AiProvider } from "@/lib/ai";
import { detectReelAsset } from "@/lib/media/reel-asset";
import { MediaError, type GeneratedMedia } from "@/lib/media/types";
import type { MediaProvider } from "@/lib/media/types";
import {
  buildMediaPlanContext,
  REEL_VIDEO_SYSTEM_PROMPT,
  STORY_VIDEO_SYSTEM_PROMPT,
  reelVideoPlanJsonSchema,
  reelVideoPlanSchema,
  storyVideoPlanJsonSchema,
  storyVideoPlanSchema,
  nativeVideoSystemPrompt,
  type ReelVideoPlan,
  type StoryVideoPlan,
} from "@/lib/mara/media-plan";
import { removePostAssetObject, putMaraGeneratedVideoObject } from "@/lib/post/server-data";
import type {
  StoredReferenceImage,
  VideoGenerationPorts,
  VideoJobRow,
  VideoPlanResult,
} from "./video-generation";
import { VIDEO_JOB_SELECT, isNativeVideoKind } from "./video-generation";
import type { CreatedVideoJob, ReferenceImage, VideoJobPoll, VideoGenerationProvider } from "@/lib/media/video-provider";
import { normalizePlan } from "@/lib/billing/plans";
import { estimateMediaCostUsd, normalizeAllowAutomaticPaidMedia } from "@/lib/mara/media-spend";
import { guardAndReserveMedia, releaseReservationOnFailure, confirmReservation } from "@/lib/billing/entitlement-guard";
import { normalizeAutomationMode } from "@/lib/voom/automation";
import { createUsageRecorder, recordReportedCostSafely, recordUsageSafely, type ProviderUsageAttempt } from "@/lib/ai/usage";

export const MEDIA_GENERATIONS_TABLE = "mara_media_generations";
const POST_ASSET_BUCKET = "mara-media";
const PREVIEW_TTL_SECONDS = 600;
const PROVIDER_REFERENCE_TTL_SECONDS = 3_600;
const DEFINITIVE_DB_REFUSAL = /^(?:22|23|P0)[0-9A-Z]{3}$/i;

type CompletionReadback =
  | { kind: "completed"; row: VideoJobRow }
  | { kind: "attached_processing"; row: VideoJobRow }
  | { kind: "not_attached"; row: VideoJobRow }
  | { kind: "uncertain" };

/** Both durable records are read back with tenant, draft and generation scope. */
async function readBackMaraVideoCompletion(
  admin: SupabaseClient,
  ownerId: string,
  draftId: string,
  generationId: string,
  input: { storagePath: string; byteSize: number },
): Promise<CompletionReadback> {
  const [generationResult, assetResult] = await Promise.all([
    admin.from(MEDIA_GENERATIONS_TABLE).select(VIDEO_JOB_SELECT)
      .eq("owner_user_id", ownerId).eq("draft_id", draftId).eq("id", generationId).maybeSingle(),
    admin.from("post_draft_assets").select("storage_path,mime_type,byte_size,origin,status")
      .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle(),
  ]);
  if (generationResult.error || assetResult.error) return { kind: "uncertain" };
  const row = generationResult.data as unknown as VideoJobRow | null;
  if (!row || row.owner_user_id !== ownerId || row.draft_id !== draftId || row.id !== generationId) return { kind: "uncertain" };

  // A completed generation row is the transaction's durable commit marker. A
  // later user replacement may change the current post asset, but cannot turn
  // a previously delivered video into an unpaid failure.
  if (row.status === "completed" && typeof row.storage_path === "string") return { kind: "completed", row };

  const asset = assetResult.data as {
    storage_path?: unknown; mime_type?: unknown; byte_size?: unknown; origin?: unknown; status?: unknown;
  } | null;
  const assetMatches = asset?.storage_path === input.storagePath
    && asset.mime_type === "video/mp4"
    && Number(asset.byte_size) === input.byteSize
    && asset.origin === "uploaded_asset"
    && asset.status === "uploaded";
  if (row.status === "processing" && assetMatches) return { kind: "attached_processing", row };
  return { kind: "not_attached", row };
}

async function completeMaraVideoGeneration(
  admin: SupabaseClient,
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
): Promise<VideoJobRow | null> {
  const rpcArgs = {
    p_owner: ownerId,
    p_draft: draftId,
    p_generation: generationId,
    p_expected_previous_path: input.previousStoragePath,
    p_path: input.storagePath,
    p_bytes: input.byteSize,
    p_duration: input.durationSeconds,
    p_name: input.displayName,
    p_provider_status: input.providerStatus,
    p_polling_url: input.pollingUrl,
  };
  const invoke = async () => {
    try { return await admin.rpc("complete_mara_video_generation", rpcArgs); }
    catch { return { data: null, error: { code: null } }; }
  };
  const readback = () => readBackMaraVideoCompletion(admin, ownerId, draftId, generationId, input);
  const retryAttachedProcessing = async (): Promise<VideoJobRow | null> => {
    const retry = await invoke();
    const confirmed = await readback();
    if (confirmed.kind === "completed") return confirmed.row;
    const definite = retry.data === false
      || (typeof retry.error?.code === "string" && DEFINITIVE_DB_REFUSAL.test(retry.error.code));
    if (definite && confirmed.kind === "not_attached") return null;
    throw new Error("mara_video_completion_uncertain");
  };

  const result = await invoke();
  if (!result.error && result.data === true) {
    const confirmed = await readback();
    if (confirmed.kind === "completed") return confirmed.row;
    if (confirmed.kind === "attached_processing") return retryAttachedProcessing();
    throw new Error("mara_video_completion_uncertain");
  }

  // A lost transport acknowledgement is not evidence of failure. Read back
  // both owner/draft/generation records; if the generation is still processing
  // but the matching post asset is visible, one idempotent RPC retry completes
  // its durable state before this call reports success.
  const confirmed = await readback();
  if (confirmed.kind === "completed") return confirmed.row;
  if (confirmed.kind === "attached_processing") return retryAttachedProcessing();

  const definite = result.data === false
    || (typeof result.error?.code === "string" && DEFINITIVE_DB_REFUSAL.test(result.error.code));
  if (definite && confirmed.kind === "not_attached") return null;
  throw new Error("mara_video_completion_uncertain");
}

export interface VideoPortDependencies {
  admin: SupabaseClient;
  provider: VideoGenerationProvider;
  imageProvider: MediaProvider;
  /** Who makes the base picture, for the usage record. Absent when no picture provider is configured. */
  imageUsage?: { provider: string; model: string };
  brand: {
    name: string;
    description: string;
    industry: string;
    targetCustomer: string;
    mainGoal: string;
    brandPersonality: string;
  };
  plan: { businessGoal: string; weeklyStrategy: string; topics: string[] } | null;
  /** Test seam. Production omits this and uses `createAiProvider()`. */
  aiProvider?: AiProvider;
}

type BusinessBillingRow = { plan?: string | null; allow_automatic_paid_media?: unknown; automation_level?: string | null } | null;

async function loadBillingForVideo(admin: SupabaseClient, ownerId: string) {
  try {
    const { data } = await admin.from("businesses").select("plan,allow_automatic_paid_media,automation_level").eq("owner_user_id", ownerId).maybeSingle();
    const business = data as BusinessBillingRow;
    return {
      planId: normalizePlan(business?.plan),
      allowAutomatic: normalizeAllowAutomaticPaidMedia(business?.allow_automatic_paid_media),
      mode: normalizeAutomationMode(business?.automation_level),
    };
  } catch {
    return { planId: "free" as const, allowAutomatic: false, mode: "assisted" as const };
  }
}

/**
 * The single atomic "abandoned before submission" transition. Every predicate
 * is in the UPDATE itself, so of any number of concurrent callers at most one
 * receives the row, and a row that recorded a provider job or a submission
 * attempt (accepted or uncertain) can never match.
 */
export async function abandonQueuedVideoGenerationRow(
  admin: SupabaseClient,
  ownerId: string,
  id: string,
  diagnostic: Record<string, unknown>,
): Promise<VideoJobRow | null> {
  const { data, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
    .update({ status: "failed", error_code: "provider_timeout", provider_diagnostic: diagnostic })
    .eq("owner_user_id", ownerId)
    .eq("id", id)
    .eq("status", "queued")
    .is("provider_job_id", null)
    .is("provider_status", null)
    .select(VIDEO_JOB_SELECT)
    .maybeSingle();
  if (error) throw new Error("video_job_update_failed");
  return (data as unknown as VideoJobRow | null) ?? null;
}

/** When this draft goes out. Never throws: an unread date is left out, not guessed. */
async function loadDraftPublication(admin: SupabaseClient, ownerId: string, draftId: string, brand: VideoPortDependencies["brand"], owned: readonly (string | null | undefined)[]): Promise<{ publication: PublicationContext; timing: TimingCheck | null } | null> {
  try {
    const { data, error } = await admin.from("mara_drafts").select("proposed_publish_at").eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
    if (error || !data) return null;
    const publishAt = (data as { proposed_publish_at?: unknown }).proposed_publish_at;
    const at = typeof publishAt === "string" ? publishAt : null;
    const businessWords = [brand.description, brand.targetCustomer, brand.name, brand.industry, brand.mainGoal];
    const publication = await loadPublicationContext(admin, ownerId, { publishAt: at, businessWords });
    // The post being filmed is already the owner's. Only what the plan adds is checked.
    return publication && { publication, timing: timingCheckFor(at, publication, businessWords, owned) };
  } catch {
    return null;
  }
}

export function buildVideoGenerationPorts(deps: VideoPortDependencies): VideoGenerationPorts {
  const { admin, provider, imageProvider, brand, plan } = deps;
  const usageRecorder = createUsageRecorder(admin);

  const readRow = (data: Record<string, unknown> | null): VideoJobRow | null => {
    if (!data) return null;
    return data as unknown as VideoJobRow;
  };

  return {
    now: () => Date.now(),

    async findActiveGeneration(ownerId, draftId) {
      const { data, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
        .select(VIDEO_JOB_SELECT)
        .eq("owner_user_id", ownerId)
        .eq("draft_id", draftId)
        .in("status", ["queued", "generating", "processing"])
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error("video_job_read_failed");
      return readRow((data as Record<string, unknown> | null) ?? null);
    },

    async findGeneration(ownerId, id) {
      const { data, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
        .select(VIDEO_JOB_SELECT)
        .eq("owner_user_id", ownerId)
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error("video_job_read_failed");
      return readRow((data as Record<string, unknown> | null) ?? null);
    },

    async findGenerationByIdempotency(ownerId, key) {
      const { data, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
        .select(VIDEO_JOB_SELECT)
        .eq("owner_user_id", ownerId)
        .eq("idempotency_key", key)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error("video_job_read_failed");
      return readRow((data as Record<string, unknown> | null) ?? null);
    },

    async countRecentJobs(ownerId, sinceIso) {
      const { count, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
        .select("id", { count: "exact", head: true })
        .eq("owner_user_id", ownerId)
        .gte("updated_at", sinceIso)
        .in("status", ["queued", "generating", "processing", "completed"]);
      if (error) throw new Error("video_job_count_failed");
      return count ?? 0;
    },

    async sumMonthlyVideoCost(ownerId, monthStartIso) {
      const { data, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
        .select("estimated_cost_usd")
        .eq("owner_user_id", ownerId)
        .eq("media_type", "video")
        .gte("created_at", monthStartIso)
        .in("status", ["queued", "generating", "processing", "completed"]);
      if (error) throw new Error("video_job_cost_failed");
      return (data ?? []).reduce((total: number, row) => total + Number((row as { estimated_cost_usd?: unknown }).estimated_cost_usd ?? 0), 0);
    },

    async insertGeneration(row) {
      const { error } = await admin.from(MEDIA_GENERATIONS_TABLE).insert(row);
      if (!error) return "inserted";
      const code = String(error.code ?? "");
      const message = String(error.message ?? "").toLowerCase();
      if (code === "23505") {
        if (message.includes("mara_media_active_per_draft_uq")) return "active_conflict";
        return "idempotency_conflict";
      }
      return "error";
    },

    async updateGeneration(ownerId, id, patch, whereStatuses) {
      let query = admin.from(MEDIA_GENERATIONS_TABLE).update(patch).eq("owner_user_id", ownerId).eq("id", id);
      if (whereStatuses && whereStatuses.length) query = query.in("status", whereStatuses);
      const { data, error } = await query.select(VIDEO_JOB_SELECT).maybeSingle();
      if (error) throw new Error("video_job_update_failed");
      return readRow((data as Record<string, unknown> | null) ?? null);
    },

    async abandonQueuedGeneration(ownerId, id, diagnostic) {
      return abandonQueuedVideoGenerationRow(admin, ownerId, id, diagnostic);
    },

    async claimGenerationForPoll(ownerId, id, _nowIso, eligibleBeforeIso) {
      const { data, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
        .update({ status: "processing" })
        .eq("owner_user_id", ownerId)
        .eq("id", id)
        .in("status", ["queued", "generating", "processing"])
        .or(`updated_at.is.null,updated_at.lte.${eligibleBeforeIso}`)
        .select(VIDEO_JOB_SELECT)
        .maybeSingle();
      if (error) throw new Error("video_job_claim_failed");
      return readRow((data as Record<string, unknown> | null) ?? null);
    },

    async prepareGeneration(input) {
      const { data, error } = await admin.rpc("claim_video_preparation", {
        p_owner: input.ownerId, p_draft: input.draftId, p_generation: input.generationId,
        p_key: input.idempotencyKey, p_conversation: input.conversationId, p_source: input.source,
        p_estimate: input.estimate, p_monthly_limit: input.limit, p_native: input.native, p_provider: input.provider,
      });
      // Constraint/data/application SQL errors definitively roll back this
      // transaction; connection errors can hide a committed claim.
      if (error && /^(?:22|23|P0)[0-9A-Z]{3}$/i.test(String(error.code ?? ""))) return "refused";
      if (error || !["claimed", "active", "existing", "spend_limit", "planning_uncertain", "retry_exhausted"].includes(String(data))) throw new Error("video_preparation_unconfirmed");
      return data as "claimed" | "active" | "existing" | "spend_limit" | "planning_uncertain" | "retry_exhausted";
    },

    async reserveCredits(input) {
      const billing = await loadBillingForVideo(admin, input.ownerId);
      const guard = await guardAndReserveMedia(admin, {
        ownerId: input.ownerId,
        planId: billing.planId,
        mode: billing.mode,
        allowAutomaticPaidMedia: billing.allowAutomatic,
        mediaType: input.mediaType,
        source: input.source,
        generationId: input.generationId,
      });
      if (!guard.allow) {
        return { ok: false, reason: guard.code, message: guard.message };
      }
      return { ok: true };
    },

    async refundCredits(ownerId, generationId) {
      const { data: row, error } = await admin.from(MEDIA_GENERATIONS_TABLE)
        .select("status,provider_status,provider_job_id").eq("owner_user_id", ownerId).eq("id", generationId).maybeSingle();
      if (error) return;
      if (row && ["queued", "generating", "processing"].includes(String(row.status))) {
        if (row.status !== "queued" || row.provider_status !== "preparing" || row.provider_job_id) return;
        const aborted = await admin.rpc("abort_video_preparation", { p_owner: ownerId, p_generation: generationId });
        if (aborted.error || aborted.data !== true) return;
      }
      await releaseReservationOnFailure(admin, ownerId, generationId).catch(() => null);
    },

    async abortPlanPreparation(ownerId, generationId, definite) {
      const {data, error} = await admin.rpc("abort_video_plan_preparation", { p_owner: ownerId, p_generation: generationId, p_definite: definite });
      return !error && data === true;
    },

    async markRefundedPlanFailure(ownerId, generationId) {
      await admin.rpc("mark_refunded_video_plan_failure", { p_owner: ownerId, p_generation: generationId });
    },

    async settleCredits(ownerId, generationId) {
      await confirmReservation(admin, ownerId, generationId).catch(() => null);
    },

    async recordUsageAttempt(attempt) {
      await usageRecorder(attempt);
    },

    async recordReportedCost({ ownerId, generationId, providerJobId, costUsd }) {
      await recordReportedCostSafely(admin, { ownerId, operationKey: `video:${generationId}`, attemptNumber: 1, costUsd, providerRequestId: providerJobId });
    },

    async planMedia(input): Promise<VideoPlanResult> {
      const contentType = input.contentType;
      const shortVideo = contentType === "reel" || isNativeVideoKind(contentType);
      const systemPrompt = isNativeVideoKind(contentType) ? nativeVideoSystemPrompt(contentType)
        : contentType === "reel" ? REEL_VIDEO_SYSTEM_PROMPT : STORY_VIDEO_SYSTEM_PROMPT;
      const context = buildMediaPlanContext({
        brand,
        plan,
        contentType,
        concept: input.concept,
        script: input.script,
        brief: input.brief,
        hasSourceImage: input.hasSourceImage,
      });
      const { publication, timing } = await loadDraftPublication(admin, input.ownerId, input.draftId, brand, [input.concept, Array.isArray(input.script) ? input.script.join(". ") : input.script, input.brief]) ?? { publication: null, timing: null };
      const generationSegment = input.generationId ? `${input.generationId.slice(0, 48)}:` : "";
      const operationKey = `video-plan:${input.draftId.slice(0, 48)}:${generationSegment}${randomUUID()}`;
      const parsed = await (deps.aiProvider ?? createAiProvider()).structured({
        messages: [
          { role: "system", content: publication ? withPublicationRules(systemPrompt, { mayBeUndated: true }) : systemPrompt },
          { role: "user", content: JSON.stringify({ ...context, ...(publication ?? {}) }) },
        ],
        temperature: 0.6,
        // Room for a reasoning model's thinking tokens, which count against
        // max_tokens alongside the JSON payload (see lib/brand/voice.ts).
        maxTokens: contentType === "reel" ? 3000 : 1500,
        // A received invalid Reel plan may be resampled within the existing cap, but never
        // repeat a transport/5xx request with an unknown provider outcome.
        ...(contentType === "reel" ? { retryInvalidOutput: true, retryUncertain: false } : {}),
        jsonSchema: shortVideo ? reelVideoPlanJsonSchema : storyVideoPlanJsonSchema,
        usage: {
          ownerId: input.ownerId,
          operationKey,
          operationType: "video_generation_plan",
          category: "planning",
        },
        parse: (value) => {
          const words = shortVideo ? reelVideoPlanSchema.parse(value) : storyVideoPlanSchema.parse(value);
          const reel = shortVideo ? (words as unknown as ReelVideoPlan) : null;
          assertTimely([words.concept, words.visualPrompt, words.motionDirection, ...(reel ? [reel.cta, JSON.stringify(reel.overlayCopy).replace(/["{}[\],]+/g, "\n")] : [])], timing);
          return words;
        },
      });
      if (shortVideo) {
        const reel = parsed as unknown as ReelVideoPlan;
        return {
          concept: reel.concept,
          visualPrompt: reel.visualPrompt,
          motionDirection: reel.motionDirection,
          durationSeconds: reel.durationSeconds,
          overlayJson: JSON.stringify(reel.overlayCopy),
          cta: reel.cta,
        };
      }
      const story = parsed as unknown as StoryVideoPlan;
      return {
        concept: story.concept,
        visualPrompt: story.visualPrompt,
        motionDirection: story.motionDirection,
        durationSeconds: story.durationSeconds,
        overlayJson: null,
        cta: null,
      };
    },

    async generateBaseImage({ usage, ...input }): Promise<GeneratedMedia> {
      // A paid picture of its own, so it gets a usage record of its own.
      const record = async (outcome: Pick<ProviderUsageAttempt, "status" | "observedCostUsd" | "errorCode">) => {
        if (!usage || !deps.imageUsage) return;
        await recordUsageSafely(usageRecorder, {
          context: { ownerId: usage.ownerId, operationKey: `video-base-image:${usage.generationId}`, operationType: "video_base_image", category: "image" },
          attemptNumber: 1, provider: deps.imageUsage.provider, model: deps.imageUsage.model, mediaUnits: 1,
          estimatedCostUsd: estimateMediaCostUsd({ mediaType: "image" }), ...outcome,
        });
      };
      try {
        const image = await imageProvider.generateImage(input);
        await record({ status: "succeeded", observedCostUsd: image.reportedCostUsd ?? null });
        return image;
      } catch (reason) {
        await record({ status: "failed", observedCostUsd: reason instanceof MediaError ? reason.reportedCostUsd : null, errorCode: reason instanceof MediaError ? reason.code : "unavailable" });
        throw reason;
      }
    },

    async createVideoJob(input: { prompt: string; durationSeconds: number; referenceImage: ReferenceImage | null; name: string }): Promise<CreatedVideoJob> {
      return provider.createVideoJob({
        prompt: input.prompt,
        aspectRatio: "9:16",
        durationSeconds: input.durationSeconds,
        referenceImage: input.referenceImage,
        name: input.name,
      });
    },

    async pollVideoJob(providerJobId, pollingUrl): Promise<VideoJobPoll> {
      return provider.pollVideoJob(providerJobId, pollingUrl);
    },

    async uploadBaseImage(ownerId, draftId, bytes, mimeType, extension) {
      const path = `${ownerId}/generated-base/${draftId}-${randomUUID().slice(0, 8)}.${extension}`;
      const { error } = await admin.storage.from(POST_ASSET_BUCKET).upload(path, bytes, { contentType: mimeType, upsert: false });
      if (error) throw new Error("base_image_upload_failed");
      return path;
    },

    async signReferenceImage(ownerId, storagePath) {
      if (provider.name !== "openrouter" || !storagePath.startsWith(`${ownerId}/`)) return null;
      const { data } = await admin.storage.from(POST_ASSET_BUCKET).createSignedUrl(storagePath, PROVIDER_REFERENCE_TTL_SECONDS);
      return data?.signedUrl ?? null;
    },

    async loadReferenceImage(ownerId, storagePath, assetId): Promise<StoredReferenceImage | null> {
      if (!storagePath.startsWith(`${ownerId}/`)) return null;
      const { data, error } = await admin.storage.from(POST_ASSET_BUCKET).download(storagePath);
      if (error || !data) return null;
      const bytes = new Uint8Array(await data.arrayBuffer());
      const detected = detectReelAsset(bytes);
      if (!detected || detected.kind !== "image") return null;
      const mimeType = detected.mimeType === "image/jpeg" ? "image/jpeg" : detected.mimeType === "image/png" ? "image/png" : "image/webp";
      const extension = detected.mimeType === "image/jpeg" ? "jpg" : detected.mimeType === "image/png" ? "png" : "webp";
      const signed = provider.name === "openrouter"
        ? (await admin.storage.from(POST_ASSET_BUCKET).createSignedUrl(storagePath, PROVIDER_REFERENCE_TTL_SECONDS)).data
        : null;
      return { bytes, mimeType, extension, name: assetId ?? "source-image", assetId, url: signed?.signedUrl ?? null };
    },

    async storeFinalAsset(ownerId, draftId, generationId, input) {
      // Upload only. The asset row and generation completion commit together in
      // complete_mara_video_generation, with the observed prior path as a CAS.
      return putMaraGeneratedVideoObject(admin, ownerId, draftId, generationId, {
        bytes: input.bytes,
        mimeType: "video/mp4",
        displayName: input.displayName,
      });
    },

    async completeGeneration(ownerId, draftId, generationId, input) {
      return completeMaraVideoGeneration(admin, ownerId, draftId, generationId, input);
    },

    async removeAbandonedObject(ownerId, storagePath) {
      await removePostAssetObject(admin, ownerId, storagePath);
    },

    async signPreview(storagePath) {
      const { data } = await admin.storage.from(POST_ASSET_BUCKET).createSignedUrl(storagePath, PREVIEW_TTL_SECONDS);
      return data?.signedUrl ?? null;
    },
  };
}

export function buildVideoPollingPorts(deps: { admin: SupabaseClient; provider: VideoGenerationProvider }): VideoGenerationPorts {
  const imageProvider: MediaProvider = {
    generateImage: async () => { throw new Error("poller_image_generation_disabled"); },
    generateVideo: async () => { throw new Error("poller_video_generation_disabled"); },
    pollVideo: async () => { throw new Error("poller_video_generation_disabled"); },
  };
  return buildVideoGenerationPorts({
    admin: deps.admin,
    provider: deps.provider,
    imageProvider,
    brand: { name: "", description: "", industry: "", targetCustomer: "", mainGoal: "", brandPersonality: "" },
    plan: null,
  });
}
