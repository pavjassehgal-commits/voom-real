import "server-only";

import type { AiProvider } from "@/lib/ai";
import { aiRequestTimeoutMs } from "@/lib/ai/config";
import { brandKitPromptContext, loadBrandKit } from "@/lib/brand/context";
import { loadPerformancePlanContext } from "@/lib/performance/data";
import { composePostCaption } from "@/lib/post/core";
import type { AdminClient } from "@/lib/post/server-data";
import { postOnceTikTokQueuedDraftIds } from "@/lib/postonce/in-flight";
import { socialDraftMeta } from "@/lib/social/server-drafts";
import { normalizeCadence } from "@/lib/voom/cadence";
import { accountTimezone, isoToLocalDate } from "@/lib/voom/timezone";
import { composeLinkedInPlanText, type PlanChannel, type PlanFormat } from "./channels";
import { parseWorkflowSlotIdentity } from "./channel-planner";
import type { GeneratedContent, PlanSlot } from "./rolling-plan";
import { composeSocialVideoCaption, generateWorkflowPlannedContent } from "./service";
import { slotLeaseSeconds } from "./slot-lease";
import { planNoteWeek } from "./weekly-note";
import { noteFromSummary } from "./weekly-note-service";
import { assertEditable, ownedPlanDraft, updatePlanDraft, WordsError, type PlanDraftRow } from "./words-service";
import { WORDS_REVIEW_KEY } from "./words-receipt";

/**
 * "New idea from MARA": a completely new idea for ONE Weekly Plan post.
 *
 * The post itself is kept and rewritten in place, so its date, time, channel,
 * format and every link to it cannot move and a second post cannot appear. The
 * replaced idea is filed in the Library as a rejected copy. Nothing is saved
 * unless MARA's new idea passed the same checks as any planned post.
 *
 * Words only: nothing here can approve, schedule, publish, spend credits or
 * start a picture or video.
 */

/** What the old idea said. Publishing settings and anything unknown stay with the post. */
const IDEA_KEYS = ["concept", "hook", "cta", "hashtags", "description", "script", "productionGuidance", "ideaBasis", "idea_basis"];
/** Receipts given for the old words. The second one would let Autopilot approve by itself. */
const RECEIPT_KEYS = [WORDS_REVIEW_KEY, "autopilotAwaitingMedia"];
const FILM_IN_PROGRESS = ["direct", "plan", "film", "review", "ready", "uncertain"];

export type NewIdeaDeps = { provider?: AiProvider; now?: Date };

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export async function regeneratePlanIdea(
  admin: AdminClient, ownerId: string, draftId: string, version: number, deps: NewIdeaDeps = {},
): Promise<{ version: number; message: string }> {
  const first = await ownedPlanDraft(admin, ownerId, draftId);
  assertEditable(first, version);
  const planId = String(first.source_plan_id), slotKey = String(first.source_plan_item_key);

  // The planner takes the same lease for the same slot, so two requests, two
  // tabs or a background run can never write (or pay for) this post twice.
  const budget = writingBudget();
  const { data: claimed, error: claimError } = await admin.rpc("claim_plan_slot_generation", {
    p_owner_user_id: ownerId, p_plan_id: planId, p_slot_key: slotKey, p_lease_seconds: budget.leaseSeconds,
  });
  if (claimError || !Array.isArray(claimed)) throw new WordsError("MARA could not start. Your post has not changed. Try again in a moment.", 503);
  const lease = claimed[0] as { lease_id?: string; fence?: number | string } | undefined;
  if (!lease?.lease_id) throw new WordsError("MARA is already working on this post. Wait a moment, then refresh.");
  try {
    // Read again under the lease: a request that finished first moved the version on.
    const row = await ownedPlanDraft(admin, ownerId, draftId);
    assertEditable(row, version);
    await assertReplaceable(admin, ownerId, row, deps.now ?? new Date());
    const content = await writeNewIdea(admin, ownerId, row, { ...deps, mayRewriteTiming: budget.mayRewriteTiming });

    const { data: held, error: heldError } = await admin.rpc("plan_slot_lease_held", {
      p_owner_user_id: ownerId, p_plan_id: planId, p_slot_key: slotKey, p_lease_id: lease.lease_id, p_fence: Number(lease.fence),
    });
    if (heldError || held !== true) throw new WordsError("This took too long, so nothing was changed. Try again.");
    await assertReplaceable(admin, ownerId, row, deps.now ?? new Date());
    await replaceIdea(admin, ownerId, row, content);
    const saved = await ownedPlanDraft(admin, ownerId, draftId);
    return { version: saved.content_version, message: "Here is MARA's new idea. The earlier one is in your Library. Nothing is approved or published." };
  } finally {
    await Promise.resolve(admin.rpc("release_plan_slot_generation", {
      p_owner_user_id: ownerId, p_plan_id: planId, p_slot_key: slotKey, p_lease_id: lease.lease_id,
    })).catch(() => undefined);
  }
}

/** Two generations when the lease can cover them: the second corrects words that do not suit the day. */
function writingBudget(): { leaseSeconds: number; mayRewriteTiming: boolean } {
  const requestTimeoutMs = aiRequestTimeoutMs();
  const both = slotLeaseSeconds({ requestTimeoutMs, generationsPerSlot: 2 });
  const leaseSeconds = both ?? slotLeaseSeconds({ requestTimeoutMs, generationsPerSlot: 1 });
  if (leaseSeconds === null) throw new WordsError("MARA is not available right now. Your post has not changed.", 503);
  return { leaseSeconds, mayRewriteTiming: both !== null };
}

/** Only a plain, future draft that nothing else has been built on. Any uncertain read refuses. */
async function assertReplaceable(admin: AdminClient, ownerId: string, row: PlanDraftRow, now: Date): Promise<void> {
  const publishAt = Date.parse(String(row.proposed_publish_at ?? ""));
  if (!Number.isFinite(publishAt)) throw new WordsError("Choose a date for this post first.");
  if (publishAt <= now.getTime()) throw new WordsError("This post's time has passed. Choose a new time first.");
  if (Object.values(object(object(row.content_meta).planWeeklyBatches)).some((batch) => object(batch).state === "started")) {
    throw new WordsError("This post is part of a weekly review that is still finishing. Try again in a moment.");
  }
  const own = (table: string, select = "id") => admin.from(table).select(select).eq("owner_user_id", ownerId);
  const queue = (table: string) => own(table, "status").eq("draft_id", row.id).neq("status", "cancelled").limit(1);
  const [asset, made, films, action, decisions, tiktok, ...queues] = await Promise.all([
    own("post_draft_assets").eq("draft_id", row.id).limit(1),
    own("mara_media_generations", "status,error_code").eq("draft_id", row.id),
    own("creative_studio_productions").eq("post_id", row.id).is("delivered_at", null).in("stage", FILM_IN_PROGRESS).limit(1),
    own("voom_campaign_actions").eq("draft_id", row.id).limit(1),
    admin.from("mara_pending_actions").select("sanitized_arguments,new_value").eq("owner_user_id", ownerId)
      .in("tool_name", ["propose_calendar_item", "choose_reel_production"]).in("status", ["pending", "failed", "executing"]),
    row.kind === "tiktok_video" ? postOnceTikTokQueuedDraftIds(admin, ownerId, [row.id]) : Promise.resolve(new Set<string>()),
    queue("instagram_publish_queue"), queue("tiktok_publish_queue"), queue("youtube_publish_queue"), queue("linkedin_publish_queue"),
  ]);
  if ([asset, made, films, action, decisions, ...queues].some((result) => result.error)) {
    throw new WordsError("VOOM could not check this post safely. Nothing was changed. Try again.", 503);
  }
  if (action.data?.length) throw new WordsError("This post belongs to a campaign. Open the campaign and choose Regenerate draft with MARA.");
  if (new Set(tiktok).has(row.id) || queues.some((result) => result.data?.length)) throw new WordsError("This post is already on its way to being published, so its idea can't be replaced.");
  // An attempt that failed for certain left nothing behind; one whose outcome is unknown may still deliver.
  const making = ((made.data ?? []) as unknown as { status: string; error_code: string | null }[])
    .some((attempt) => !["failed", "cancelled"].includes(attempt.status) || String(attempt.error_code ?? "").includes("uncertain"));
  if (asset.data?.length || making || films.data?.length) {
    throw new WordsError("This post already has a picture or video made for its idea, so the idea can't be replaced.");
  }
  if ((decisions.data ?? []).some((decision) => [object(decision.sanitized_arguments), object(decision.new_value)]
    .some((value) => value.sourceDraftId === row.id || value.draftId === row.id))) {
    throw new WordsError("This post is waiting for a decision from you. Finish that first.");
  }
}

async function writeNewIdea(
  admin: AdminClient, ownerId: string, row: PlanDraftRow, options: NewIdeaDeps & { mayRewriteTiming: boolean },
): Promise<GeneratedContent> {
  const [business, plan, siblings, performance] = await Promise.all([
    admin.from("businesses").select("id,brand_name,brand_description,industry,target_customer,main_goal,brand_personality,timezone").eq("owner_user_id", ownerId).maybeSingle(),
    admin.from("marketing_plans").select("source_summary,content_frequency").eq("owner_user_id", ownerId).eq("id", String(row.source_plan_id)).maybeSingle(),
    admin.from("mara_drafts").select("id,title").eq("owner_user_id", ownerId).eq("source_plan_id", String(row.source_plan_id)).neq("status", "rejected"),
    row.social_channel === "instagram" ? loadPerformancePlanContext(admin, ownerId).catch(() => null) : null,
  ]);
  if (business.error || !business.data || plan.error || !plan.data || siblings.error) {
    throw new WordsError("VOOM could not read your business details. Nothing was changed. Try again.", 503);
  }
  const brandKit = brandKitPromptContext(await loadBrandKit(admin, ownerId));
  const timeZone = accountTimezone(business.data.timezone);
  const slot = slotOf(row, timeZone);
  // The note is for its own calendar week.
  const weeklyNote = noteFromSummary(plan.data.source_summary, planNoteWeek(slot.date));
  try {
    const content = await generateWorkflowPlannedContent({
      ownerId, businessId: String(business.data.id), business: business.data,
      goal: String(business.data.main_goal ?? "Grow awareness"), cadence: normalizeCadence(plan.data.content_frequency), timeZone, slot,
      // Every idea already in the plan, this one included, so the new one is different.
      plannedConcepts: (siblings.data ?? []).map((sibling) => String(sibling.title)),
      performance, brandKit, trendOpportunity: null, weeklyNote: weeklyNote || undefined,
      mayRewriteTiming: options.mayRewriteTiming,
      ...(options.provider ? { provider: options.provider } : {}),
    });
    return { ...content, ideaBasis: { kind: "evergreen" } };
  } catch (reason) {
    if (reason instanceof Error && reason.message === "content_rate_limited") {
      throw new WordsError("MARA is busy right now. Your post has not changed. Try again in a few minutes.", 429);
    }
    throw new WordsError("MARA could not finish a new idea. Your post has not changed.", 502);
  }
}

/** The post's own slot. A post the owner moved is written for the day it now goes out. */
function slotOf(row: PlanDraftRow, timeZone: string): PlanSlot {
  const identity = parseWorkflowSlotIdentity(row.source_plan_item_key);
  const legacy: Record<string, PlanFormat> = { instagram_post: "post", reel: "reel", story: "story" };
  const channel = (identity?.channel ?? "instagram") as PlanChannel, format = identity?.format ?? legacy[row.kind];
  if (!identity || !format) throw new WordsError("That Plan item was not found.", 404);
  const publishAt = new Date(String(row.proposed_publish_at)).toISOString();
  const contentType: PlanSlot["contentType"] = channel === "instagram" ? format as "post" | "reel" | "story"
    : channel === "linkedin" ? "text" : format === "short" ? "short" : "video";
  return { index: 0, date: isoToLocalDate(publishAt, timeZone), slotKey: String(row.source_plan_item_key), channel, format, contentType, publishAt };
}

async function replaceIdea(admin: AdminClient, ownerId: string, row: PlanDraftRow, content: GeneratedContent): Promise<void> {
  const kept = { ...object(row.content_meta) };
  for (const key of [...IDEA_KEYS, ...RECEIPT_KEYS]) delete kept[key];
  const video = row.kind === "tiktok_video" || row.kind === "youtube_short" || row.kind === "youtube_video";
  const caption = video ? composeSocialVideoCaption(content)
    : row.kind === "linkedin_text" ? composeLinkedInPlanText(content)
    : composePostCaption({ caption: content.caption, cta: content.cta, hashtags: content.hashtags });
  const idea = video ? socialDraftMeta({ ...content, productionGuidance: content.visualBrief })
    : { concept: content.concept, hook: content.hook, cta: content.cta, hashtags: content.hashtags, idea_basis: content.ideaBasis,
        ...(row.kind === "reel" && content.script.length ? { script: content.script } : {}) };
  const patch = {
    title: content.concept.slice(0, 160),
    content: (caption || content.concept).slice(0, video ? 4000 : 12000),
    media_brief: video || row.kind === "linkedin_text" ? null : content.visualBrief.slice(0, 800),
    content_meta: { ...kept, ...idea },
  };

  // File the earlier idea first; if the post cannot be updated, take the copy back.
  const { data: original, error: originalError } = await admin.from("mara_drafts").select("channel").eq("owner_user_id", ownerId).eq("id", row.id).maybeSingle();
  if (originalError || !original) throw new WordsError("Your post could not be read. Nothing was changed. Try again.", 503);
  const { data: copy, error: copyError } = await admin.from("mara_drafts").insert({
    owner_user_id: ownerId, conversation_id: row.conversation_id, kind: row.kind, channel: original.channel, title: row.title, content: row.content,
    content_meta: { ...Object.fromEntries(Object.entries(object(row.content_meta)).filter(([key]) => !RECEIPT_KEYS.includes(key) && key !== "planWeeklyBatches")), replacedInPlan: { draftId: row.id, version: row.content_version } },
    media_brief: row.media_brief ?? null, social_channel: row.social_channel, social_format: row.social_format,
    proposed_publish_at: row.proposed_publish_at, status: "rejected",
  }).select("id").single();
  if (copyError || !copy) throw new WordsError("The earlier idea could not be kept safe, so nothing was changed. Try again.", 503);
  try {
    await updatePlanDraft(admin, ownerId, row, patch);
  } catch (reason) {
    await admin.from("mara_drafts").delete().eq("owner_user_id", ownerId).eq("id", copy.id).eq("status", "rejected");
    throw reason;
  }
}
