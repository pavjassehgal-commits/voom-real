"use server";
import { savedDraftTiming } from "@/lib/voom/publication";
import { engineRefusal, isEngineRefusal, videoChoice } from "@/lib/creative/studio/engine";
import { BrandKitReadError, BusinessContextReadError } from "@/lib/brand/context";
import { approvalConflictMessage } from "@/lib/post/approval-safety";

/**
 * Server actions behind the ONE Marketing Plan card.
 *
 * Every action advances the SAME workflow item (its `mara_drafts` row, its
 * calendar mirror and its queue row) — no duplicate drafts are ever created.
 * They reuse the existing systems only:
 *
 *   - media via the existing workflow media module (OpenRouter Seedream
 *     images, Seedance/Magic-Hour videos through startPostStudioVideo),
 *   - approval/scheduling via the existing approvePostDraft ->
 *     syncPostToCalendar -> syncPostToPublishQueue chain,
 *   - Post-now/Reschedule/Cancel via the SAME idempotent queue functions
 *     (one publish identity per draft, forever),
 *   - the existing business-timezone past-time guard (checkSchedule) on every
 *     schedule change, client-supplied times are never trusted.
 *
 * Mode semantics are preserved: Autopilot may advance safe content on its own
 * (existing evaluator, elsewhere); the actions here never publish anything
 * directly — only the existing publishing worker does.
 */

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";
import type { AdminClient } from "@/lib/post/server-data";
import { checkSchedule } from "@/lib/voom/schedule-guard";
import { accountTimezone } from "@/lib/voom/timezone";
import { isPublishableMime, publishMediaKindForMime } from "@/lib/instagram/publishing";
import {
  approvePostDraft,
  cancelPostSchedule,
  getPostDraft,
  syncPostToCalendar,
  type PostView,
} from "@/lib/post/server-data";
import { mediaOutcomeMessage, produceWorkflowMedia } from "./media";
import { isPostDraftKind } from "@/lib/post/core";
import { parseWorkflowSlotIdentity } from "./channel-planner";
import { postApprovalMessage } from "@/lib/post/approval-message";

export type ActionResult = { ok: true; message: string } | { ok: false; error: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function context() {
  const user = await getCurrentUser();
  if (!user) return null;
  return { userId: user.id, admin: createAdminClient() };
}

/**
 * Resolve the exact owned Instagram recommendation, never another item on its
 * date. Composite keys are the immutable channel/format assignment; legacy
 * date-only keys use the stored Instagram kind. Native TikTok, YouTube and
 * LinkedIn actions remain in their own editors, with their own consent gates.
 */
async function loadOwnedDraft(admin: AdminClient, ownerId: string, draftId: string) {
  if (!UUID_RE.test(draftId)) return null;
  const { data, error } = await admin.from("mara_drafts")
    .select("id,kind,channel,social_channel,social_format,title,content,proposed_publish_at,status,media_brief,content_meta,conversation_id,source_plan_item_key,content_version")
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (error || !data || !isPostDraftKind(data.kind)) return null;
  const identity = parseWorkflowSlotIdentity(data.source_plan_item_key);
  const format = draftContentType(data);
  if (!identity) return null;
  if (!identity.legacy && (identity.channel !== "instagram" || identity.format !== format)) return null;
  // Missing social columns are valid on old rows. Conflicting persisted
  // columns must never turn another platform/format into an Instagram post.
  if (data.social_channel != null && data.social_channel !== "instagram") return null;
  if (data.social_format != null && data.social_format !== format) return null;
  return data as Record<string, unknown>;
}

function draftContentType(row: Record<string, unknown>): "post" | "reel" | "story" {
  const kind = String(row.kind ?? "instagram_post");
  return kind === "reel" ? "reel" : kind === "story" ? "story" : "post";
}

function revalidate() {
  revalidatePath("/app/plan");
  revalidatePath("/app/today");
  revalidatePath("/app/calendar");
  revalidatePath("/app/approvals");
  revalidatePath("/app", "layout");
}

/**
 * "Create with MARA" / "Regenerate" / "Retry generation" / "Retry as new
 * generation" on the SAME item — always a real user click, which is why it is
 * the only caller that passes `explicit: true`.
 *
 * Images (Post 1:1, Story 9:16) go through the existing Seedream-backed
 * provider abstraction; Reels go through the existing durable video job
 * service (Seedance, Magic Hour fallback). Retry safety is decided by
 * `decideMediaStart` (lib/voom/workflow/media.ts): while a generation is in
 * flight a repeated click is a no-op (never a second charge); a job beyond its
 * hard timeout is stopped and only this explicit click may then submit ONE new
 * generation; after a finished attempt an explicit retry is a fresh attempt;
 * `regenerate` passes a fresh token so it is deliberately a NEW generation.
 * Nothing is published.
 *
 * The message is derived from what ACTUALLY happened (`mediaOutcomeMessage`),
 * so a retry that only re-checked an existing job never claims a new video was
 * started, and a retry that did submit one says so plainly.
 */
export async function producePlanItemMedia(draftId: string, options: { regenerate?: boolean; /** The older silent video, picked by name. */ engine?: string } = {}): Promise<ActionResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Your session has expired. Please log in again." };
  const draft = await loadOwnedDraft(ctx.admin, ctx.userId, draftId);
  if (!draft) return { ok: false, error: "That plan item was not found." };
  const contentType = draftContentType(draft);
  // Regenerate is an explicit second generation: new identity — but only when
  // nothing is in flight (the policy resolves to "exists"/"advance" otherwise,
  // so a repeated click can never pay for a second generation).
  const idempotencyToken = contentType === "reel" && options.regenerate
    ? `workflow-${draftId}:${randomUUID()}`
    : undefined;
  const outcome = await produceWorkflowMedia(ctx.admin, mediaRequest(ctx.userId, draft, contentType), {
    idempotencyToken,
    explicit: true,
    engine: videoChoice(options.engine),
  });
  if (!outcome.ok) {
    if (isEngineRefusal(outcome.code)) return { ok: false, error: engineRefusal(outcome.code).message };
    // The database's one-active-job guard refused a second job: truthful
    // idempotency, not a failure — nothing new was started or charged.
    if (outcome.code === "video_start_conflict") return { ok: true, message: mediaOutcomeMessage("exists") };
    // The provider stack is unavailable, so an in-flight job could not even be
    // re-checked: the truthful degraded state, never a claim that work ran.
    if (outcome.code === "brand_kit_unavailable") return { ok: false, error: new BrandKitReadError().message };
    if (outcome.code === "business_context_unavailable") return { ok: false, error: new BusinessContextReadError().message };
    if (outcome.code === "video_provider_unavailable") {
      return { ok: false, error: "Create with MARA is temporarily unavailable, so Voom couldn't re-check that generation. Nothing was started and nothing was charged." };
    }
    return {
      ok: false,
      error: contentType === "reel"
        ? "MARA couldn't start that Reel generation. Nothing was changed and nothing was charged."
        : "MARA couldn't generate that visual. Nothing was changed — retrying cannot double-charge you.",
    };
  }
  revalidate();
  return { ok: true, message: mediaOutcomeMessage(outcome.state) };
}

function mediaRequest(ownerId: string, draft: Record<string, unknown>, contentType: "post" | "reel" | "story") {
  return {
    ownerId,
    draftId: String(draft.id),
    conversationId: String(draft.conversation_id ?? ""),
    contentType,
    concept: String(draft.title ?? ""),
    visualBrief: String(draft.media_brief ?? draft.title ?? ""),
  };
}

/**
 * "Approve & schedule". Advances the SAME item through the existing approval
 * chain. When the media is ready it lands in Scheduled with a queue row;
 * when it is still generating, the queue row is held truthfully in
 * 'waiting_for_media' and self-heals when the media arrives.
 */
export async function approvePlanItem(draftId: string, contentVersion?: number): Promise<ActionResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Your session has expired. Please log in again." };
  const draft = await loadOwnedDraft(ctx.admin, ctx.userId, draftId);
  if (!draft) return { ok: false, error: "That plan item was not found." };
  if (typeof contentVersion !== "number" || !Number.isSafeInteger(contentVersion) || contentVersion < 1) return { ok: false, error: approvalConflictMessage("approval_content_changed")! };
  try {
    const view = await approvePostDraft(ctx.admin, ctx.userId, draftId, { expectedContentVersion: contentVersion });
    if (!view) return { ok: false, error: "That plan item was not found." };
  } catch (reason) {
    return { ok: false, error: (reason instanceof Error && approvalConflictMessage(reason.message)) || "Voom couldn't approve that item safely. Nothing was published — please retry." };
  }
  revalidate();
  const post = await getPostDraft(ctx.admin, ctx.userId, draftId);
  if (!post) return { ok: false, error: "Approval was saved, but this item could not be reloaded. Refresh to verify its state." };
  return { ok: true, message: await postApprovalMessage(ctx.admin, ctx.userId, post) };
}

/**
 * "Change time" / "Reschedule". Validates with the EXISTING business-timezone
 * guard (client and server enforce identical rules) and updates the draft +
 * calendar mirror + queue row through the idempotent sync. A publish time is
 * never moved into the past, and a published or in-flight item is never
 * touched (the queue function refuses).
 */
export async function reschedulePlanItem(draftId: string, date: string, time: string, contentVersion?: number): Promise<ActionResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Your session has expired. Please log in again." };
  const draft = await loadOwnedDraft(ctx.admin, ctx.userId, draftId);
  if (!draft) return { ok: false, error: "That plan item was not found." };
  const { data: business } = await ctx.admin.from("businesses").select("timezone,brand_name,brand_description,target_customer,industry,main_goal").eq("owner_user_id", ctx.userId).maybeSingle();
  const timeZone = accountTimezone((business as { timezone?: string | null } | null)?.timezone);
  const guard = checkSchedule({ date, time, now: new Date(), timeZone, original: typeof draft.proposed_publish_at === "string" ? draft.proposed_publish_at : null });
  if (!guard.ok) return { ok: false, error: guard.error };
  if (typeof contentVersion !== "number" || Number(draft.content_version) !== contentVersion) return { ok: false, error: "This item changed. Review its latest version before changing the schedule." };
  if (draft.status === "approved") {
    const { error } = await ctx.admin.rpc("reschedule_reviewed_draft", { p_owner_user_id: ctx.userId, p_draft_id: draftId, p_content_version: contentVersion, p_publish_at: guard.publishAt });
    if (error?.message.includes("approval_queue_cancelled")) return { ok: false, error: "Publishing was cancelled. Changing the time cannot resume it. Open the platform editor, review and explicitly approve again." };
    if (error) return { ok: false, error: "This approved item could not be rescheduled safely. If Instagram already has a submission, check its status there before trying again." };
  } else {
    const { data, error } = await ctx.admin.from("mara_drafts").update({ proposed_publish_at: guard.publishAt })
      .eq("owner_user_id", ctx.userId).eq("id", draftId).eq("content_version", contentVersion).eq("status", "draft").select("id").maybeSingle();
    if (error || !data) return { ok: false, error: "This item changed or was withdrawn. Review its current state before scheduling." };
  }
  try { await syncPostToCalendar(ctx.admin, ctx.userId, draftId); } catch {
    return { ok: false, error: "The time was saved, but the schedule mirror could not be updated. Please retry." };
  }
  revalidate();
  if (draft.status === "approved" && !await publishJobReady(ctx.admin, ctx.userId, draftId)) {
    return { ok: false, error: "The new time was saved, but this post is not queued to publish yet. Choose the time again to retry. Nothing was published." };
  }
  const owner = (business ?? {}) as Record<string, unknown>;
  const doubts = savedDraftTiming({ ...draft, proposed_publish_at: guard.publishAt }, {
    timeZone, words: [owner.brand_name, owner.brand_description, owner.target_customer, owner.industry, owner.main_goal].flat().filter((word): word is string => typeof word === "string"),
  });
  return { ok: true, message: doubts.length ? `Rescheduled. Check the words against the new date: ${doubts[0]}` : "Rescheduled." };
}

/**
 * "Post now" — valid from Missed or Failed states (and legitimately from any
 * approved item whose media is ready). NO late automatic publishing happens
 * anywhere: this is an explicit user action. It works entirely through the
 * existing idempotent queue: the row keeps its ONE publish identity, its
 * scheduled_at moves to now, and the existing worker claims it within
 * minutes. A published item can never be posted twice.
 */
export async function postPlanItemNow(draftId: string, contentVersion?: number): Promise<ActionResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Your session has expired. Please log in again." };
  const draft = await loadOwnedDraft(ctx.admin, ctx.userId, draftId);
  if (!draft) return { ok: false, error: "That plan item was not found." };
  if (String(draft.status) !== "approved") return { ok: false, error: "Approve this item before posting it." };
  const view = await getPostDraft(ctx.admin, ctx.userId, draftId);
  if (!view) return { ok: false, error: "That plan item was not found." };
  if (!view.visualReady || !view.visual) return { ok: false, error: "This item has no stored visual yet, so it cannot post now." };
  const mediaKind = publishMediaKindForMime(view.visual.mimeType, view.kind);
  if (!mediaKind || !isPublishableMime(view.visual.mimeType)) return { ok: false, error: "This item's file type cannot publish to Instagram." };
  try {
    if (typeof contentVersion !== "number" || view.contentVersion !== contentVersion) throw new Error("approval_content_changed");
    const { error } = await ctx.admin.rpc("schedule_reviewed_instagram_now", {
      p_owner_user_id: ctx.userId, p_draft_id: draftId, p_content_version: contentVersion,
    });
    if (error?.message.includes("approval_queue_cancelled")) throw new Error("approval_queue_cancelled");
    if (error) throw new Error(error.message.includes("approval_invalid_state") ? "post_already_submitted" : "post_now_not_available");
    await syncPostToCalendar(ctx.admin, ctx.userId, draftId);
  } catch (reason) {
    if (reason instanceof Error && reason.message === "approval_queue_cancelled") return { ok: false, error: "Publishing was cancelled. Open the platform editor, review and explicitly approve again before posting." };
    return { ok: false, error: reason instanceof Error && reason.message === "post_already_submitted"
      ? "Instagram already has a submission for this item. Check its status on Instagram before preparing another post. Nothing new was queued."
      : "This item could not be queued safely. Review its current version and schedule before trying again." };
  }
  revalidate();
  if (!await publishJobReady(ctx.admin, ctx.userId, draftId)) {
    return { ok: false, error: "This post is not queued yet, so nothing was published. Please try Post now again; it can't post twice." };
  }
  return { ok: true, message: "Queued to post now through the normal publishing worker. It cannot post twice." };
}

/**
 * True once the saved time is backed by a live publishing job. A brief outage
 * can leave the job parked after the time was saved, so the idempotent sync is
 * repeated once before the owner is told the truth.
 */
async function publishJobReady(admin: AdminClient, ownerId: string, draftId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await admin.from("instagram_publish_queue").select("status")
      .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
    if (!error && data && ["scheduled", "waiting_for_media", "publishing", "published"].includes(String(data.status))) return true;
    if (attempt === 0) await syncPostToCalendar(admin, ownerId, draftId).catch(() => null);
  }
  return false;
}

/**
 * "Cancel schedule" / "Discard". Un-approves the draft (back to Needs
 * content/Planned semantics), removes the calendar mirror and cancels the
 * queue row. Published or in-flight items are never cancelled by the queue
 * function — that guarantee is reused, not reimplemented.
 */
export async function cancelPlanItemSchedule(draftId: string): Promise<ActionResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Your session has expired. Please log in again." };
  const draft = await loadOwnedDraft(ctx.admin, ctx.userId, draftId);
  if (!draft) return { ok: false, error: "That plan item was not found." };
  // Publishing is stopped before anything else changes, so a post Instagram
  // already has keeps its approval and calendar record.
  let heldSubmission = false;
  try { heldSubmission = Boolean((await cancelPostSchedule(ctx.admin, ctx.userId, draftId))?.heldSubmission); } catch (reason) {
    return { ok: false, error: (reason instanceof Error && approvalConflictMessage(reason.message)) || "Voom couldn't confirm that cancellation. Refresh to check this post before trying again." };
  }
  if (String(draft.status) === "approved") {
    const { error } = await ctx.admin.from("mara_drafts").update({ status: "draft" }).eq("owner_user_id", ctx.userId).eq("id", draftId);
    if (error) return { ok: false, error: "Publishing was stopped, but the item could not be reset to a draft. Please retry." };
  }
  await ctx.admin.from("mara_pending_actions")
    .update({ status: "cancelled", result_summary: "Cancelled from the Marketing Plan card. Nothing changed.", executed_at: new Date().toISOString() })
    .eq("owner_user_id", ctx.userId).eq("tool_name", "propose_calendar_item")
    .in("status", ["pending", "failed"]).contains("sanitized_arguments", { sourceDraftId: draftId });
  revalidate();
  if (heldSubmission) return { ok: true, message: "Voom stopped publishing this. Instagram may already have it, so check your account. Voom won't send it again." };
  return { ok: true, message: "Schedule cancelled. The item stays in your plan as a draft. Nothing was published." };
}

/**
 * Records the user's Reel production choice on the item ("Film it myself" /
 * "Upload video") by opening the SAME approval card used by the rolling
 * workflow, pre-seeded with the chosen method. Assisted stops at Needs
 * approval exactly as before.
 */
export async function choosePlanItemProduction(draftId: string, method: "film_yourself" | "upload_asset" | "create_with_mara"): Promise<ActionResult> {
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Your session has expired. Please log in again." };
  const draft = await loadOwnedDraft(ctx.admin, ctx.userId, draftId);
  if (!draft) return { ok: false, error: "That plan item was not found." };
  const { ensureWorkflowApprovalCard } = await import("./service");
  const view: PostView | null = await getPostDraft(ctx.admin, ctx.userId, draftId);
  if (method === "create_with_mara") return producePlanItemMedia(draftId);
  const status = method === "film_yourself" ? "Waiting for you to film the requested vertical clip." : "Waiting for one existing asset upload.";
  try {
    await ensureWorkflowApprovalCard(ctx.admin, ctx.userId, {
      draftId,
      conversationId: String(draft.conversation_id ?? ""),
      concept: String(draft.title ?? ""),
      caption: view?.composedCaption ?? String(draft.content ?? ""),
      publishAt: String(draft.proposed_publish_at ?? ""),
      contentType: draftContentType(draft),
      timeZone: accountTimezone(),
      productionStatus: method === "film_yourself" ? "waiting_for_filming" : "waiting_for_asset_upload",
      statusNote: status,
    });
  } catch {
    return { ok: false, error: "Voom couldn't record that choice safely. Please retry." };
  }
  revalidate();
  return { ok: true, message: status };
}
