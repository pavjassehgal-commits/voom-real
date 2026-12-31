import { assertTimely, timingCheckFor, withoutMistimedTags, withPublicationRules } from "@/lib/voom/publication";
import { loadPublicationContext } from "@/lib/voom/publication-server";
import { postBusinessWords } from "@/lib/post/prompt";
import { loadStarterCreditState } from "@/lib/billing/starter";
import { brandKitFailureResponse } from "@/lib/brand/context";
import { createHash, randomUUID } from "node:crypto";
import { createAiProvider, AiError } from "@/lib/ai";
import { createMediaProvider, getMediaConfig, MediaError } from "@/lib/media";
import { getCurrentUser } from "@/lib/voom/server-data";
import { composePostCaption } from "@/lib/post/core";
import { withBrandKitRules } from "@/lib/brand/context";
import { buildPostContextPayload, POST_COPY_SYSTEM_PROMPT, postDraftJsonSchema, postDraftSchema, STORY_VISUAL_SYSTEM_PROMPT, storyVisualJsonSchema, storyVisualSchema } from "@/lib/post/prompt";
import { approvalConflictMessage } from "@/lib/post/approval-safety";
import { assertPostNotOnInstagram } from "@/lib/post/instagram-lock";
import { getPostDraft, loadPostBrandContext, loadPostPlanContext, normalizeMediaBrief, putPostAsset, removePostAssetObject, syncPostToCalendar } from "@/lib/post/server-data";
import { startPostStudioVideo } from "@/lib/mara/video-service";
import { isEngineRefusal, videoChoice, type VideoChoice } from "@/lib/creative/studio/engine";
import { estimateMediaCostUsd, normalizeAllowAutomaticPaidMedia } from "@/lib/mara/media-spend";
import { aspectMatches, inspectImageBytes } from "@/lib/media/media-inspect";
import { applyPostOverlay } from "@/lib/media/image-overlay";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/utils/supabase/admin";
import { normalizePlan, canUseAutomationMode } from "@/lib/billing/plans";
import { guardAndReserveMedia, releaseReservationOnFailure, confirmReservation } from "@/lib/billing/entitlement-guard";
import { consumeAiRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { normalizeAutomationMode } from "@/lib/voom/automation";
import { createUsageRecorder, recordUsageSafely } from "@/lib/ai/usage";

export const runtime = "nodejs";
export const maxDuration = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GENERATED_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** Thrown when the visual is stored but the draft's new copy could not be saved. */
class DraftCopySaveError extends Error {}

/**
 * Derives a stable RFC-4122-shaped UUID scoped to (owner, post, key digest) so
 * concurrent or replayed retries carrying the same client idempotency key map
 * to one `voom_credit_ledger.generation_id` inside `reserve_media_credits`
 * without colliding across owners or posts.
 */
function deterministicImageGenerationId(ownerId: string, postId: string, keyDigest: string): string {
  const bytes = createHash("sha256")
    .update(`post-studio-img-gen:v1:${ownerId}:${postId}:${keyDigest}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type LedgerStatus = "reserved" | "settled" | "refunded" | "granted" | null;

async function readLedgerStatus(
  admin: SupabaseClient,
  ownerId: string,
  generationId: string,
): Promise<{ status: LedgerStatus; error: boolean }> {
  try {
    const { data, error } = await admin.from("voom_credit_ledger")
      .select("status")
      .eq("owner_user_id", ownerId)
      .eq("generation_id", generationId)
      .maybeSingle();
    if (error) return { status: null, error: true };
    const status = (data as { status?: unknown } | null)?.status;
    if (status === "reserved" || status === "settled" || status === "refunded" || status === "granted") {
      return { status, error: false };
    }
    return { status: null, error: false };
  } catch {
    return { status: null, error: true };
  }
}

/**
 * Releases a reservation and returns true ONLY when `voom_credit_ledger` is
 * confirmed `refunded`. RPC errors, ambiguous `refunded: false`, or unread
 * ledger state return false so no fresh idempotency key is authorized while
 * the original reservation remains unresolved.
 */
async function releaseAndConfirmRefund(
  admin: SupabaseClient,
  ownerId: string,
  generationId: string,
): Promise<boolean> {
  const result = await releaseReservationOnFailure(admin, ownerId, generationId).catch(() => null);
  if (result?.ok && result.refunded) return true;
  const ledger = await readLedgerStatus(admin, ownerId, generationId);
  return !ledger.error && ledger.status === "refunded";
}

/**
 * Settles a reservation and returns true ONLY when `voom_credit_ledger` is
 * confirmed `settled`.
 */
async function confirmAndVerifySettlement(
  admin: SupabaseClient,
  ownerId: string,
  generationId: string,
): Promise<boolean> {
  const result = await confirmReservation(admin, ownerId, generationId).catch(() => null);
  if (result?.ok && result.settled) return true;
  const ledger = await readLedgerStatus(admin, ownerId, generationId);
  return !ledger.error && ledger.status === "settled";
}

function unresolvedRefundResponse(status = 503): Response {
  return Response.json(
    {
      error: "That visual attempt did not finish, and its credit reservation is still being released. Please wait a moment and retry — you won't be charged twice.",
      idempotencyReset: false,
    },
    { status },
  );
}

function unresolvedSettlementResponse(): Response {
  return Response.json(
    {
      error: "MARA created your visual, and Voom is still finalizing your credit settlement. Please wait a moment and retry — you won't be charged twice.",
      idempotencyReset: false,
    },
    { status: 503 },
  );
}

async function replyForExistingImageGeneration(
  admin: SupabaseClient,
  ownerId: string,
  postId: string,
  generationId: string,
  status: string | null | undefined,
): Promise<Response | null> {
  if (status === "completed") {
    const ledger = await readLedgerStatus(admin, ownerId, generationId);
    if (ledger.error) return unresolvedSettlementResponse();
    if (ledger.status === "reserved") {
      const settled = await confirmAndVerifySettlement(admin, ownerId, generationId);
      if (!settled) return unresolvedSettlementResponse();
    } else if (ledger.status !== "settled") {
      return unresolvedSettlementResponse();
    }
    try {
      return Response.json({
        post: await getPostDraft(admin, ownerId, postId),
        message: "The visual from that request is already saved. Nothing was charged twice.",
      });
    } catch {
      return Response.json(
        {
          error: "The visual from that request is already saved, but Voom couldn't reload the post just now. Please refresh — you won't be charged twice.",
          idempotencyReset: false,
        },
        { status: 503 },
      );
    }
  }
  if (status === "queued" || status === "generating" || status === "processing" || status === "pending_confirmation") {
    return Response.json(
      {
        error: "MARA is still finishing that visual request. Wait a moment — you won't be charged twice.",
        idempotencyReset: false,
      },
      { status: 409 },
    );
  }
  if (status === "failed" || status === "cancelled") {
    const ledger = await readLedgerStatus(admin, ownerId, generationId);
    if (ledger.error || ledger.status === null) return unresolvedRefundResponse(503);
    if (ledger.status === "reserved") {
      const refunded = await releaseAndConfirmRefund(admin, ownerId, generationId);
      if (!refunded) return unresolvedRefundResponse(409);
    } else if (ledger.status !== "refunded") {
      return unresolvedRefundResponse(409);
    }
    return Response.json(
      {
        post: await getPostDraft(admin, ownerId, postId),
        error: "That previous visual attempt did not finish. No extra credits were charged — please try again.",
        idempotencyReset: true,
      },
      { status: 409 },
    );
  }
  return null;
}

/**
 * "Create with MARA" for an Instagram Post, Reel or Story — now with Voom credit reservation.
 *
 * Before any AI or provider call:
 * 1. calculate required Voom credits
 * 2. verify plan entitlement (Free has no AI generation)
 * 3. verify enough credits remain
 * 4. atomically reserve/deduct credits
 * 5. only then ask MARA for copy and submit the provider job
 * The generated copy reaches the draft only after the visual is stored, so a
 * refused or failed generation leaves the draft exactly as it was and the
 * response says why. If anything fails before a real paid job, refund.
 */

type BusinessBillingRow = { plan?: string | null; allow_automatic_paid_media?: unknown; automation_level?: string | null } | null;

async function loadBillingContext(admin: SupabaseClient, ownerId: string) {
  try {
    const { data } = await admin.from("businesses").select("plan,allow_automatic_paid_media,automation_level").eq("owner_user_id", ownerId).maybeSingle();

    const business = data as BusinessBillingRow;
    const plan = normalizePlan(business?.plan);
    const allowAutomatic = normalizeAllowAutomaticPaidMedia(business?.allow_automatic_paid_media);
    let mode = normalizeAutomationMode(business?.automation_level);
    if (!canUseAutomationMode(plan, mode, plan === "free" && mode === "assisted" ? (await loadStarterCreditState(admin,ownerId)).eligible : false)) {
      mode = plan === "pro" ? "assisted" : "manual";
    }
    return { plan, allowAutomatic, mode };
  } catch {
    return { plan: "free" as const, allowAutomatic: false, mode: "assisted" as const };
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  if (!(await consumeAiRateLimit(user.id, "post_generate"))) return rateLimitedResponse();
  const { id } = await params;
  if (!UUID_RE.test(id)) return Response.json({ error: "That post was not found." }, { status: 404 });

  let briefInput: string | null | undefined;
  let wantsVideo = false;
  let engine: VideoChoice;
  let preserveRequested = false;
  let idempotencyToken: string = randomUUID();
  let clientSuppliedIdempotencyKey = false;
  try {
    const body = await request.json() as { brief?: unknown; media?: unknown; idempotencyKey?: unknown; preserveCopy?: unknown; engine?: unknown };
    if (typeof body.brief === "string") {
      const trimmed = body.brief.trim();
      briefInput = trimmed ? trimmed.slice(0, 800) : null;
    }
    wantsVideo = body.media === "video";
    engine = videoChoice(body.engine);
    preserveRequested = body.preserveCopy === true;
    if (typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()) {
      idempotencyToken = body.idempotencyKey.trim();
      if (idempotencyToken.length >= 8 && idempotencyToken.length <= 200) clientSuppliedIdempotencyKey = true;
    }
  } catch { /* an empty body is fine */ }

  const admin = createAdminClient();
  const post = await getPostDraft(admin, user.id, id);
  if (!post) return Response.json({ error: "That post was not found." }, { status: 404 });

  // Checked before any credit or provider call.
  try { await assertPostNotOnInstagram(admin, user.id, id); } catch (reason) {
    const conflict = reason instanceof Error ? approvalConflictMessage(reason.message) : null;
    return Response.json({ error: conflict ?? "Voom couldn't check this post's publishing status. Nothing was charged. Please retry." }, { status: conflict ? 409 : 503 });
  }

  // Regenerating a visual never rewrites the owner's saved copy. The editor
  // also requests this for a first visual added to a manually written draft.
  const preserveCopy = preserveRequested || Boolean(post.visual);

  let effectiveBrief = "";
  if (briefInput !== undefined) {
    effectiveBrief = briefInput ?? "";
    const normalized = normalizeMediaBrief(briefInput);
    await admin.from("mara_drafts").update({ media_brief: normalized }).eq("owner_user_id", user.id).eq("id", id);
  } else {
    effectiveBrief = post.mediaBrief ?? "";
  }

  const billing = await loadBillingContext(admin, user.id);

  if (wantsVideo) {
    if (post.kind !== "reel" && post.kind !== "story") {
      return Response.json({ error: "MARA generates video for Reels and Stories. Use the Post flow for feed images." }, { status: 400 });
    }
    // Video path reserves credits inside video-ports → guardAndReserveMedia BEFORE provider submit.
    // We pass a stable generationId so ledger id == mara row id for traceability.
    const generationIdForLedger = randomUUID();
    const result = await startPostStudioVideo({
      admin,
      ownerId: user.id,
      post: { id, kind: post.kind, conversationId: post.conversationId, concept: post.concept },
      brief: effectiveBrief,
      idempotencyToken,
      engine,
      generationId: generationIdForLedger,
    });

    if ("error" in result) {
      return Response.json({ generation: result.generation, error: result.error, ...(isEngineRefusal(result.code) ? { code: result.code } : {}) }, { status: result.status });
    }

    return Response.json(
      { generation: result.generation, post: await getPostDraft(admin, user.id, id), message: result.message },
      { status: result.status },
    );
  }

  if (post.kind !== "instagram_post" && post.kind !== "story") {
    return Response.json({ error: "MARA generates visuals for Instagram Posts and Stories. Use the Reel workflow for Reels." }, { status: 400 });
  }

  const since = new Date(Date.now() - 60_000).toISOString();
  const { count } = await admin.from("mara_media_generations")
    .select("id", { count: "exact", head: true }).eq("owner_user_id", user.id)
    .gte("updated_at", since).in("status", ["processing", "completed"]);
  if ((count ?? 0) >= 4) return Response.json({ error: "MARA is generating visuals too quickly. Wait a minute and retry." }, { status: 429 });

  let brand: Awaited<ReturnType<typeof loadPostBrandContext>>;
  let planContext: Awaited<ReturnType<typeof loadPostPlanContext>>;
  try { [brand, planContext] = await Promise.all([loadPostBrandContext(admin, user.id), loadPostPlanContext(admin, user.id)]); } catch (reason) {
    const failure = brandKitFailureResponse(reason);
    if (failure) return failure;
    throw reason;
  }
  if (!brand) return Response.json({ error: "Complete your brand profile before creating posts with MARA." }, { status: 409 });

  // Brand Kit rules join the system prompt only when the account has a kit
  // with content (migration 0075, Brand Kit v2); otherwise the prompts are unchanged.
  const brandKit = brand.brandKit ?? null;

  const format = post.kind === "story" ? "9:16" : post.format;
  let generationId: string = randomUUID();
  let imageIdempotencyKey = `post-studio:${id}:${generationId}`;
  if (clientSuppliedIdempotencyKey) {
    const digest = createHash("sha256").update(idempotencyToken).digest("hex");
    imageIdempotencyKey = `post-studio-img:${id}:${digest}`;
    generationId = deterministicImageGenerationId(user.id, id, digest);
    const existing = await admin.from("mara_media_generations")
      .select("id,status")
      .eq("owner_user_id", user.id)
      .eq("idempotency_key", imageIdempotencyKey)
      .maybeSingle();
    if (existing.error) {
      return Response.json(
        { error: "Voom couldn't check that visual request right now. Please retry.", idempotencyReset: false },
        { status: 503 },
      );
    }
    const existingData = existing.data as { id?: string | null; status?: string | null } | null;
    const existingReply = await replyForExistingImageGeneration(
      admin,
      user.id,
      id,
      existingData?.id ?? generationId,
      existingData?.status,
    );
    if (existingReply) return existingReply;
  }

  // Plan + credit check and reservation come FIRST — before any AI call and
  // before anything is written to the draft. A Free account is refused here
  // with its draft exactly as it was.
  const guard = await guardAndReserveMedia(admin, {
    ownerId: user.id,
    planId: billing.plan,
    mode: billing.mode,
    allowAutomaticPaidMedia: billing.allowAutomatic,
    mediaType: "image",
    source: "user_request",
    generationId,
  });

  if (!guard.allow) {
    if (clientSuppliedIdempotencyKey && guard.reason === "starter_attempt_already_reserved") {
      const existing = await admin.from("mara_media_generations")
        .select("id,status")
        .eq("owner_user_id", user.id)
        .eq("idempotency_key", imageIdempotencyKey)
        .maybeSingle();
      if (existing.error) {
        return Response.json(
          { error: "Voom couldn't check that visual request right now. Please retry.", idempotencyReset: false },
          { status: 503 },
        );
      }
      const existingData = existing.data as { id?: string | null; status?: string | null } | null;
      const existingReply = await replyForExistingImageGeneration(
        admin,
        user.id,
        id,
        existingData?.id ?? generationId,
        existingData?.status,
      );
      if (existingReply) return existingReply;
      return Response.json(
        { error: "MARA is already handling that visual request. Wait a moment — you won't be charged twice.", idempotencyReset: false },
        { status: 409 },
      );
    }
    if (clientSuppliedIdempotencyKey && guard.reason === "invalid") {
      const ledger = await readLedgerStatus(admin, user.id, generationId);
      if (!ledger.error && ledger.status === "refunded") {
        const existing = await admin.from("mara_media_generations")
          .select("id,status")
          .eq("owner_user_id", user.id)
          .eq("idempotency_key", imageIdempotencyKey)
          .maybeSingle();
        if (existing.error) {
          return Response.json(
            { error: "Voom couldn't check that visual request right now. Please retry.", idempotencyReset: false },
            { status: 503 },
          );
        }
        const existingData = existing.data as { id?: string | null; status?: string | null } | null;
        if (existingData?.status) {
          const existingReply = await replyForExistingImageGeneration(admin, user.id, id, existingData.id ?? generationId, existingData.status);
          if (existingReply) return existingReply;
        }
        return Response.json(
          {
            error: "That previous visual attempt did not finish. No extra credits were charged — please try again.",
            idempotencyReset: true,
          },
          { status: 409 },
        );
      }
      if (!ledger.error && (ledger.status === "reserved" || ledger.status === "settled")) {
        return Response.json(
          { error: "MARA is already handling that visual request. Wait a moment — you won't be charged twice.", idempotencyReset: false },
          { status: 409 },
        );
      }
      return Response.json(
        { error: "Voom couldn't confirm your credit reservation right now. Please retry.", idempotencyReset: false },
        { status: 503 },
      );
    }
    if (guard.code === "plan_not_allowed") {
      return Response.json({
        error: `${guard.message} Your draft is unchanged.`,
        code: guard.code,
        creditsNeeded: guard.credits,
        upgradeRequired: true,
      }, { status: 402 });
    }
    return Response.json({
      error: `${guard.message} Your draft is unchanged.`,
      code: guard.code,
      creditsNeeded: guard.credits,
      remaining: 0,
    }, { status: 402 });
  }
  if (clientSuppliedIdempotencyKey && guard.reservation.already) {
    // Another request already owns this deterministic generationId reservation;
    // never release it or run a duplicate AI/image call.
    const existing = await admin.from("mara_media_generations")
      .select("id,status")
      .eq("owner_user_id", user.id)
      .eq("idempotency_key", imageIdempotencyKey)
      .maybeSingle();
    if (existing.error) {
      return Response.json(
        { error: "Voom couldn't check that visual request right now. Please retry.", idempotencyReset: false },
        { status: 503 },
      );
    }
    const existingData = existing.data as { id?: string | null; status?: string | null } | null;
    const existingReply = await replyForExistingImageGeneration(
      admin,
      user.id,
      id,
      existingData?.id ?? generationId,
      existingData?.status,
    );
    if (existingReply) return existingReply;
    return Response.json(
      { error: "MARA is already handling that visual request. Wait a moment — you won't be charged twice.", idempotencyReset: false },
      { status: 409 },
    );
  }

  const publication = await loadPublicationContext(admin, user.id, { publishAt: post.scheduledAt, businessWords: postBusinessWords(brand) });
  // What the owner already has on this post, and asked for now, is theirs to say.
  const timing = timingCheckFor(post.scheduledAt, publication, postBusinessWords(brand), [effectiveBrief, post.concept, post.caption]);

  // The generated copy is held here and written to the draft only once the
  // visual exists. Any refusal or failure before that leaves the draft untouched.
  let concept: string;
  let visualPrompt: string;
  let overlayCta = "";
  let draftCopy: { title: string; content: string };
  if (post.kind === "story") {
    let storyPlan;
    try {
      storyPlan = await createAiProvider().structured({
        messages: [
          { role: "system", content: withPublicationRules(withBrandKitRules(STORY_VISUAL_SYSTEM_PROMPT, brandKit), { mayBeUndated: true }) },
          { role: "user", content: JSON.stringify(buildPostContextPayload({ brand, plan: planContext, format: "9:16", kind: "story", brief: effectiveBrief, publication })) },
        ],
        temperature: 0.6,
        maxTokens: 600,
        usage: {
          ownerId: user.id,
          operationKey: `post-generate:${id}:${idempotencyToken}:story-plan`,
          operationType: "story_visual_plan",
          category: "planning",
        },
        jsonSchema: storyVisualJsonSchema,
        // The words go into the picture, so they are checked against the day before anything is made.
        retryInvalidOutput: true,
        parse: (value) => { const words = storyVisualSchema.parse(value); assertTimely([words.concept, words.visualPrompt], timing); return words; },
      });
    } catch (reason) {
      const refunded = await releaseAndConfirmRefund(admin, user.id, generationId);
      if (!refunded) return unresolvedRefundResponse(503);
      if (reason instanceof AiError && reason.code === "not_configured") {
        return Response.json({ error: "MARA's AI provider is not configured yet, so no Story visual was generated. Your draft is unchanged.", idempotencyReset: true }, { status: 503 });
      }
      if (reason instanceof AiError && reason.code === "rate_limited") {
        return Response.json({ error: "MARA is busy right now. Wait a moment and retry. Your draft is unchanged.", idempotencyReset: true }, { status: 429 });
      }
      return Response.json({ error: "MARA couldn't plan that Story. Please retry. Your draft is unchanged." }, { status: 502 });
    }
    concept = storyPlan.concept.trim().slice(0, 160);
    visualPrompt = storyPlan.visualPrompt;
    draftCopy = { title: concept, content: concept };
  } else {
    let copy;
    try {
      copy = await createAiProvider().structured({
        messages: [
          { role: "system", content: withPublicationRules(withBrandKitRules(POST_COPY_SYSTEM_PROMPT, brandKit), { mayBeUndated: true }) },
          { role: "user", content: JSON.stringify(buildPostContextPayload({ brand, plan: planContext, format: post.format, kind: "instagram_post", brief: effectiveBrief, publication })) },
        ],
        temperature: 0.6,
        maxTokens: 1200,
        usage: {
          ownerId: user.id,
          operationKey: `post-generate:${id}:${idempotencyToken}:caption`,
          operationType: "post_caption_generation",
          category: "caption",
        },
        jsonSchema: postDraftJsonSchema,
        retryInvalidOutput: true,
        parse: (value) => { const words = postDraftSchema.parse(value); assertTimely([words.concept, words.caption.replace(/#[\p{L}\p{N}_]+/gu, ""), words.cta, words.visualPrompt], timing); return words; },
      });
    } catch (reason) {
      const refunded = await releaseAndConfirmRefund(admin, user.id, generationId);
      if (!refunded) return unresolvedRefundResponse(503);
      if (reason instanceof AiError && reason.code === "not_configured") {
        return Response.json({ error: "MARA's AI provider is not configured yet, so no copy was generated. Your draft is unchanged.", idempotencyReset: true }, { status: 503 });
      }
      if (reason instanceof AiError && reason.code === "rate_limited") {
        return Response.json({ error: "MARA is busy right now. Wait a moment and retry. Your draft is unchanged.", idempotencyReset: true }, { status: 429 });
      }
      return Response.json({ error: "MARA couldn't write that post. Please retry. Your draft is unchanged." }, { status: 502 });
    }

    const caption = composePostCaption({ caption: copy.caption, cta: copy.cta, hashtags: timing ? withoutMistimedTags(copy.hashtags, timing) : copy.hashtags });
    concept = copy.concept.trim().slice(0, 160);
    visualPrompt = copy.visualPrompt;
    overlayCta = copy.cta;
    draftCopy = { title: concept, content: caption.slice(0, 12000) };
  }

  const { error: queuedError } = await admin.from("mara_media_generations").insert({
    id: generationId,
    owner_user_id: user.id,
    conversation_id: post.conversationId,
    draft_id: id,
    media_type: "image",
    prompt: visualPrompt.slice(0, 4000),
    aspect_ratio: format,
    status: "processing",
    idempotency_key: imageIdempotencyKey,
    spend_source: "user_request",
    estimated_cost_usd: estimateMediaCostUsd({ mediaType: "image" }),
  });
  if (queuedError) {
    if ((queuedError as { code?: unknown }).code === "23505") {
      const existing = clientSuppliedIdempotencyKey
        ? await admin.from("mara_media_generations")
          .select("id,status")
          .eq("owner_user_id", user.id)
          .eq("idempotency_key", imageIdempotencyKey)
          .maybeSingle()
        : { data: null, error: null };
      const existingRow = existing.error ? null : (existing.data as { id?: string | null; status?: string | null } | null);
      const isActiveDraftCollision = String((queuedError as { message?: unknown }).message ?? "").includes("mara_media_active_per_draft_uq");
      // Only release this reservation when another request does not own the exact same generationId.
      const shouldRelease = (!existing.error && existingRow?.id !== generationId) || (Boolean(existing.error) && isActiveDraftCollision);
      const refunded = shouldRelease ? await releaseAndConfirmRefund(admin, user.id, generationId) : false;
      if (shouldRelease && !refunded) {
        return Response.json(
          {
            error: "MARA is already handling a visual request for this post, and your extra credit reservation is still being released. Please wait a moment and retry.",
            idempotencyReset: false,
          },
          { status: 409 },
        );
      }
      if (!existing.error && existingRow?.status) {
        const existingReply = await replyForExistingImageGeneration(admin, user.id, id, existingRow.id ?? generationId, existingRow.status);
        if (existingReply) return existingReply;
      }
      return Response.json(
        {
          error: "MARA is already handling a visual request for this post. Wait a moment — you won't be charged twice.",
          idempotencyReset: Boolean(clientSuppliedIdempotencyKey && refunded),
        },
        { status: 409 },
      );
    }
    const landed = await admin.from("mara_media_generations")
      .select("id,status")
      .eq("owner_user_id", user.id)
      .eq("idempotency_key", imageIdempotencyKey)
      .maybeSingle();
    if (landed.error) {
      // Ambiguous insert outcome and readback failed: attempt refund (this request
      // owns generationId and never invoked the image provider), without resetting the key.
      await releaseAndConfirmRefund(admin, user.id, generationId);
      return Response.json(
        { error: "Voom couldn't confirm whether that generation started. Please wait a moment and retry — you won't be charged twice.", idempotencyReset: false },
        { status: 503 },
      );
    }
    const landedRow = landed.data as { id?: string | null; status?: string | null } | null;
    if (landedRow && landedRow.id !== generationId) {
      const releasedOwn = await releaseAndConfirmRefund(admin, user.id, generationId);
      if (!releasedOwn) return unresolvedRefundResponse(503);
      const existingReply = await replyForExistingImageGeneration(admin, user.id, id, landedRow.id ?? generationId, landedRow.status);
      if (existingReply) return existingReply;
      return Response.json(
        { error: "Voom couldn't start that generation safely. Please wait a moment and retry.", idempotencyReset: false },
        { status: 503 },
      );
    }
    if (landedRow?.status === "completed") {
      const existingReply = await replyForExistingImageGeneration(admin, user.id, id, landedRow.id ?? generationId, landedRow.status);
      if (existingReply) return existingReply;
    }
    const refunded = await releaseAndConfirmRefund(admin, user.id, generationId);
    let rowCleared = !landedRow || landedRow.status === "failed" || landedRow.status === "cancelled";
    if (!rowCleared) {
      const { error: failLandedError } = await admin.from("mara_media_generations")
        .update({ status: "failed", error_code: "db_failure" })
        .eq("id", generationId).eq("owner_user_id", user.id);
      rowCleared = !failLandedError;
    }
    if (!refunded || !rowCleared) {
      return Response.json(
        { error: "Voom couldn't confirm that generation was cancelled and released safely. Please wait a moment and retry — you won't be charged twice.", idempotencyReset: false },
        { status: 503 },
      );
    }
    return Response.json({ error: "Voom couldn't start that generation safely. Nothing changed.", idempotencyReset: true }, { status: 503 });
  }

  let providerAttemptRecorded = false;
  let providerName = "unconfigured";
  let providerModel = "unknown";
  let previousStoragePathToRemove: string | null = null;
  let completionWriteFailed = false;
  const usageRecorder = createUsageRecorder(admin);
  try {
    const config = getMediaConfig();
    providerName = config.provider;
    providerModel = config.imageModel;
    const result = await createMediaProvider(config).generateImage({ prompt: visualPrompt, aspectRatio: format });
    providerAttemptRecorded = true;
    await recordUsageSafely(usageRecorder, {
      context: { ownerId: user.id, operationKey: `image:${generationId}`, operationType: "image_generation", category: "image" },
      attemptNumber: 1, provider: providerName, model: providerModel, status: "succeeded",
      mediaUnits: 1, estimatedCostUsd: estimateMediaCostUsd({ mediaType: "image" }), observedCostUsd: result.reportedCostUsd ?? null,
    });
    if (!result.bytes.length || result.bytes.length > GENERATED_IMAGE_MAX_BYTES) throw new MediaError("malformed_response");

    const inspected = inspectImageBytes(result.bytes);
    if (!inspected || !aspectMatches(inspected.width, inspected.height, format)) throw new MediaError("malformed_response");
    result.mimeType = inspected.mimeType;

    if (post.kind === "instagram_post" && overlayCta.trim()) {
      try {
        const overlaid = await applyPostOverlay({ bytes: result.bytes, mimeType: result.mimeType }, { brandName: brand.brandName, cta: overlayCta });
        result.bytes = overlaid.bytes;
        result.mimeType = overlaid.mimeType;
      } catch { /* keep the valid base media */ }
    }

    const extension = result.mimeType === "image/png" ? "png" : result.mimeType === "image/webp" ? "webp" : "jpg";
    const { storagePath, previousStoragePath } = await putPostAsset(admin, user.id, id, {
      bytes: result.bytes,
      mimeType: result.mimeType,
      extension,
      displayName: `MARA visual · ${concept.slice(0, 60)}`,
      origin: "mara",
    });
    previousStoragePathToRemove = previousStoragePath && previousStoragePath !== storagePath ? previousStoragePath : null;

    // Initial Create with MARA still saves generated copy after its visual exists,
    // and before marking the generation row completed so a concurrent retry cannot
    // observe or settle `completed` while the copy write can still fail.
    if (!preserveCopy) {
      const { error: copyError } = await admin.from("mara_drafts")
        .update(draftCopy)
        .eq("owner_user_id", user.id).eq("id", id);
      if (copyError) throw new DraftCopySaveError();
    }

    const { error: completeError } = await admin.from("mara_media_generations").update({
      provider: config.provider,
      storage_path: storagePath,
      mime_type: result.mimeType,
      byte_size: result.bytes.length,
      status: "completed",
      completed_at: new Date().toISOString(),
      error_code: null,
    }).eq("id", generationId).eq("owner_user_id", user.id);
    if (completeError) {
      const check = await admin.from("mara_media_generations")
        .select("status")
        .eq("id", generationId).eq("owner_user_id", user.id)
        .maybeSingle();
      if (check.error || (check.data as { status?: string | null } | null)?.status !== "completed") {
        completionWriteFailed = true;
      }
    }
  } catch (reason) {
    if (!providerAttemptRecorded) {
      await recordUsageSafely(usageRecorder, {
        context: { ownerId: user.id, operationKey: `image:${generationId}`, operationType: "image_generation", category: "image" },
        attemptNumber: 1, provider: providerName, model: providerModel, status: "failed",
        mediaUnits: 1, estimatedCostUsd: estimateMediaCostUsd({ mediaType: "image" }),
        errorCode: reason instanceof MediaError ? reason.code : "unavailable",
        observedCostUsd: reason instanceof MediaError ? reason.reportedCostUsd : null,
      });
    }
    const code = reason instanceof MediaError ? reason.code : "unavailable";
    const refunded = await releaseAndConfirmRefund(admin, user.id, generationId);
    const { error: markFailedError } = await admin.from("mara_media_generations").update({ status: "failed", error_code: code, provider_diagnostic: reason instanceof MediaError ? reason.diagnostic : null })
      .eq("id", generationId).eq("owner_user_id", user.id);
    if (!refunded || markFailedError) {
      return unresolvedRefundResponse(503);
    }
    if (reason instanceof DraftCopySaveError) {
      return Response.json({
        post: await getPostDraft(admin, user.id, id),
        error: "MARA generated the visual, but Voom couldn't save the new caption, so your text is unchanged. Please retry.",
        idempotencyReset: true,
      }, { status: 503 });
    }
    if (code === "not_configured") {
      return Response.json({
        post: await getPostDraft(admin, user.id, id),
        error: "The image provider is not configured, so no visual was generated. Your draft is unchanged.",
        idempotencyReset: true,
      }, { status: 503 });
    }
    if (code === "rate_limited") return Response.json({ error: "The image provider is busy. Wait a moment and retry. Your draft is unchanged.", idempotencyReset: true }, { status: 429 });
    return Response.json({
      post: await getPostDraft(admin, user.id, id),
      error: "The visual could not be generated, so nothing was changed. Your draft is unchanged. Please retry.",
    }, { status: 503 });
  }

  // Post-completion: visual (and copy, when applicable) are already persisted.
  // Cleanup, settlement, calendar sync, and draft reload failures must never
  // enter the failure/refund catch block or authorize a premature key reset.
  if (previousStoragePathToRemove && !completionWriteFailed) {
    await removePostAssetObject(admin, user.id, previousStoragePathToRemove).catch(() => null);
  }
  const settled = await confirmAndVerifySettlement(admin, user.id, generationId);
  await syncPostToCalendar(admin, user.id, id).catch(() => null);
  if (completionWriteFailed || !settled) {
    return unresolvedSettlementResponse();
  }
  let updated;
  try {
    updated = await getPostDraft(admin, user.id, id);
  } catch {
    return Response.json(
      {
        error: "MARA saved your visual, but Voom couldn't reload the post just now. Please refresh — you won't be charged twice.",
        idempotencyReset: false,
      },
      { status: 503 },
    );
  }
  return Response.json({
    post: updated,
    message: preserveCopy
      ? "The visual was generated. Your saved title and caption were kept. Nothing was published."
      : "MARA wrote the copy and generated the visual. It is stored privately in Voom. Nothing was published.",
  });
}
