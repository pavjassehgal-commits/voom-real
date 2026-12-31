import "server-only";

import { evaluateAutopilotRecommendation } from "@/lib/mara/autopilot-safety";
import { APPROVAL_CONTENT_CHANGED, type AdminClient } from "@/lib/post/server-data";
import { assertAutonomousWorkAllowed } from "@/lib/voom/automation-safety";
import { savedDraftTiming } from "@/lib/voom/publication";
import { accountTimezone } from "@/lib/voom/timezone";
import {
  approveWorkflowItem,
  draftHasVisual,
  ensureWorkflowApprovalCard,
  recordAutoApproval,
} from "./service";
import type { WorkflowItem } from "./rolling-plan";

/**
 * Asynchronous MARA media (e.g. a Reel video finishing minutes after the
 * Autopilot run) arrives for a draft Autopilot parked as awaiting media.
 *
 * Complete-content approval (migration 0059): an approval never extends to
 * media that did not exist when it was given. So instead of inheriting an
 * earlier approval, Autopilot evaluates the FINAL post here — current mode,
 * emergency pause and plan entitlement, the deterministic safety checks on
 * the final caption and schedule, and the presence of the stored media —
 * and approves exactly the content version it evaluated (compare-and-swap).
 *
 * Only a newly generated draft has a versioned receipt. One version advance
 * is allowed for its first media attachment; any intervening edit advances
 * the version too and requires owner review. The database approval boundary
 * also checks the receipt and matching automatic generation under a lock.
 */
export type MediaArrivalOutcome =
  | "not_awaiting"
  | "no_media"
  | "approved"
  | "held_for_review"
  | "autonomy_blocked"
  | "content_changed";

export interface MediaArrivalDeps {
  /** Approves exactly `contentVersion`; throws APPROVAL_CONTENT_CHANGED otherwise. */
  approve(admin: AdminClient, ownerId: string, draftId: string, contentVersion: number): Promise<unknown>;
  recordAudit: typeof recordAutoApproval;
  openApprovalCard: typeof ensureWorkflowApprovalCard;
}

const defaultDeps: MediaArrivalDeps = {
  approve: (admin, ownerId, draftId, contentVersion) => approveWorkflowItem(admin, ownerId, draftId, "autopilot", contentVersion),
  recordAudit: recordAutoApproval,
  openApprovalCard: ensureWorkflowApprovalCard,
};

export async function completeAutopilotAfterMediaArrival(
  admin: AdminClient,
  ownerId: string,
  draftId: string,
  now: Date = new Date(),
  deps: MediaArrivalDeps = defaultDeps,
): Promise<MediaArrivalOutcome> {
  const { data: draft, error } = await admin.from("mara_drafts")
    .select("id,conversation_id,kind,title,content,proposed_publish_at,status,content_meta,content_version,source_plan_id")
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (error) throw new Error("media_arrival_read_failed");
  if (!draft) return "not_awaiting";
  const meta = draft.content_meta && typeof draft.content_meta === "object" ? draft.content_meta as Record<string, unknown> : {};
  const receipt = meta.autopilotAwaitingMedia;
  if (!receipt) return "not_awaiting";
  if (draft.status !== "draft") {
    await clearAwaitingMarker(admin, ownerId, draftId, receipt);
    return "not_awaiting";
  }
  const baseline = typeof receipt === "object" && receipt !== null
    ? (receipt as Record<string, unknown>).contentVersion : null;
  const version = Number(draft.content_version);
  if (typeof baseline !== "number" || !Number.isSafeInteger(baseline) || baseline < 1
    || !Number.isSafeInteger(version) || version < baseline || version > baseline + 1) {
    await clearAwaitingMarker(admin, ownerId, draftId, receipt);
    return "content_changed";
  }
  if (!(await draftHasVisual(admin, ownerId, draftId))) {
    if (version === baseline) return "no_media";
    await clearAwaitingMarker(admin, ownerId, draftId, receipt);
    return "content_changed";
  }
  if (version !== baseline + 1) {
    await clearAwaitingMarker(admin, ownerId, draftId, receipt);
    return "content_changed";
  }

  // Mode, pause and entitlement are re-read now — never trusted from the run
  // that queued the media. If Autopilot no longer applies, nothing is
  // approved; the rolling plan handles the item under the current mode.
  try {
    await assertAutonomousWorkAllowed(admin, ownerId);
  } catch {
    await clearAwaitingMarker(admin, ownerId, draftId, receipt);
    return "autonomy_blocked";
  }

  const rawPublishAt = draft.proposed_publish_at as string | Date | null;
  const publishAt = rawPublishAt && Number.isFinite(new Date(rawPublishAt).getTime()) ? new Date(rawPublishAt).toISOString() : "";
  const item: WorkflowItem = {
    draftId,
    slotKey: "",
    channel: "instagram",
    format: draft.kind === "reel" ? "reel" : draft.kind === "story" ? "story" : "post",
    contentType: draft.kind === "reel" ? "reel" : draft.kind === "story" ? "story" : "post",
    concept: String(draft.title ?? ""),
    caption: String(draft.content ?? ""),
    publishAt,
    status: "draft",
    contentVersion: Number(draft.content_version),
  };
  const { data: business, error: businessError } = await admin.from("businesses")
    .select("timezone,brand_name,brand_description,target_customer,industry,main_goal").eq("owner_user_id", ownerId).maybeSingle();
  // Nothing is approved on a guess about the date: the marker stays and the next pass asks again.
  if (businessError || !business) throw new Error("media_arrival_read_failed");
  const timeZone = accountTimezone((business as { timezone?: string | null }).timezone);
  // The post may have been moved, or its day may have come closer, since it was written.
  const mistimed = savedDraftTiming({ ...draft, proposed_publish_at: publishAt }, { timeZone, words: await ownerWords(admin, ownerId, business, draft.source_plan_id) });
  const conversationId = String(draft.conversation_id ?? "");

  const checked = evaluateAutopilotRecommendation({ title: item.concept, content: item.caption, publishAt }, now);
  const safety = { ...checked, safe: checked.safe && mistimed.length === 0 };
  if (!safety.safe) {
    // Held for the owner: the card shows the complete post, media included.
    await deps.openApprovalCard(admin, ownerId, {
      draftId, conversationId, concept: item.concept, caption: item.caption, publishAt,
      contentType: item.contentType as "post" | "reel" | "story", timeZone,
    });
    await clearAwaitingMarker(admin, ownerId, draftId, receipt);
    return "held_for_review";
  }

  try {
    await deps.approve(admin, ownerId, draftId, item.contentVersion as number);
  } catch (reason) {
    if (reason instanceof Error && reason.message === APPROVAL_CONTENT_CHANGED) {
      await clearAwaitingMarker(admin, ownerId, draftId, receipt);
      return "content_changed";
    }
    throw reason;
  }
  await deps.recordAudit(admin, { ownerId, conversationId, item, checks: safety.checks, timeZone });
  await clearAwaitingMarker(admin, ownerId, draftId, receipt);
  return "approved";
}

/** What the owner said about the business and these weeks: an occasion they named is theirs to use. */
async function ownerWords(admin: AdminClient, ownerId: string, business: Record<string, unknown>, planId: unknown): Promise<string[]> {
  let notes: unknown[] = [];
  if (typeof planId === "string") {
    const { data, error } = await admin.from("marketing_plans").select("source_summary").eq("owner_user_id", ownerId).eq("id", planId).maybeSingle();
    if (error) throw new Error("media_arrival_read_failed");
    const saved = (data as { source_summary?: { weeklyNotes?: unknown } | null } | null)?.source_summary?.weeklyNotes;
    if (saved && typeof saved === "object") notes = Object.values(saved);
  }
  return [business.brand_name, business.brand_description, business.target_customer, business.industry, business.main_goal, ...notes].flat()
    .filter((word): word is string => typeof word === "string");
}

async function clearAwaitingMarker(admin: AdminClient, ownerId: string, draftId: string, receipt: unknown) {
  const { error } = await admin.rpc("clear_autopilot_media_receipt", {
    p_owner: ownerId, p_draft: draftId, p_receipt: receipt,
  });
  if (error) throw new Error("media_receipt_clear_failed");
}
