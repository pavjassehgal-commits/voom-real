/**
 * How the Plan screen words and counts each post for the customer.
 *
 * Pure and client-safe. It decides nothing about eligibility: whether a post
 * needs the owner comes from the shared attention model (lib/voom/attention),
 * passed in as `needsYou`, and everything else from the item's own status.
 */
import { isTikTokProviderOwnedQueueStatus } from "../social/publish-state.ts";
import { offsetMs } from "./timezone.ts";
import type { WorkflowView } from "./workflow/read";

export type PlanPostGroup = "needs" | "progress" | "scheduled" | "published" | "open";

export const PLAN_GROUPS: { id: PlanPostGroup; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "progress", label: "In progress" },
  { id: "scheduled", label: "Scheduled" },
  { id: "published", label: "Published" },
  { id: "open", label: "Not started" },
];

type Item = Pick<WorkflowView, "draftId" | "channel" | "format" | "status" | "statusLabel" | "failedStage" | "queueStatus"
  | "wordsReviewPending" | "mediaMimeType" | "mediaSubmissionUncertain">;

/** Approved work that is not on the schedule yet: only the owner can move it on. */
const OWNER_MUST_FINISH = new Set(["approved", "ready_to_schedule", "needs_connection"]);
const IN_PROGRESS = new Set(["generating", "waiting_for_media", "media_delayed", "publishing"]);
const PLAIN_QUEUE = new Set(["scheduled", "published", "cancelled", "waiting_for_media"]);

/** MARA or the channel is working on it: nothing for the owner to decide right now. */
export function isInProgress(item: Pick<WorkflowView, "status" | "mediaSubmissionUncertain">): boolean {
  return IN_PROGRESS.has(item.status) && !item.mediaSubmissionUncertain;
}

export function isVideoPost(item: Pick<WorkflowView, "format" | "mediaMimeType">): boolean {
  if (item.mediaMimeType) return item.mediaMimeType.startsWith("video/");
  return item.format === "reel" || item.format === "short" || item.format === "video";
}

export function planPostGroup(item: Item, needsYou: ReadonlySet<string>): PlanPostGroup {
  if (item.status === "published") return "published";
  if (item.mediaSubmissionUncertain) return "needs";
  // A draft's approval card can already exist while its visual is being made.
  // There is nothing to approve yet, so it is in progress until the visual is ready.
  if (isInProgress(item)) return "progress";
  if (needsYou.has(item.draftId) || OWNER_MUST_FINISH.has(item.status)) return "needs";
  if (item.status === "scheduled") return "scheduled";
  return "open";
}

/** Short status for a card. Provider-specific queue states keep their own exact wording. */
export function planPostLabel(item: Item, needsYou: ReadonlySet<string>): string {
  const visual = isVideoPost(item) ? "Video" : "Picture";
  if (item.mediaSubmissionUncertain) return "Needs support";
  if (item.channel !== "instagram" && item.queueStatus
    && (!PLAIN_QUEUE.has(item.queueStatus) || isTikTokProviderOwnedQueueStatus(item.queueStatus))) return item.statusLabel;
  if (item.status === "generating") return `Making ${visual.toLowerCase()}`;
  if (item.status === "media_delayed") return "Taking longer than usual";
  if (item.status === "media_timed_out") return `${visual} didn’t finish`;
  if (item.status === "publishing") return "Publishing now";
  if (item.status === "missed") return "Missed its time";
  if (item.status === "failed") {
    if (item.failedStage === "rejected") return "Declined";
    return item.failedStage === "media" ? `${visual} didn’t finish` : "Didn’t publish";
  }
  if (item.status === "planned" || item.status === "needs_content") {
    if (item.channel === "linkedin") return needsYou.has(item.draftId) ? "Ready for review" : "Draft";
    if (item.wordsReviewPending && needsYou.has(item.draftId)) return "Words to review";
    return `Needs a ${visual.toLowerCase()}`;
  }
  return item.statusLabel;
}

/** The workflow status whose colour matches the group a card is shown in. */
export function planPostTone(item: Item, group: PlanPostGroup): string {
  return group === "needs" && !["failed", "media_timed_out", "missed"].includes(item.status) ? "needs_approval" : item.status;
}

export function planSummary(items: Item[], needsYou: ReadonlySet<string>): Record<PlanPostGroup, number> {
  const counts: Record<PlanPostGroup, number> = { needs: 0, progress: 0, scheduled: 0, published: 0, open: 0 };
  for (const item of items) counts[planPostGroup(item, needsYou)] += 1;
  return counts;
}

/** "Asia/Dubai" → "Dubai time"; zones without a city keep their own name. */
export function zoneName(timeZone: string): string {
  if (!timeZone.includes("/") || timeZone.startsWith("Etc/")) return timeZone.replace("Etc/", "");
  return `${timeZone.split("/").at(-1)!.replaceAll("_", " ")} time`;
}

/** "Dubai time (GMT+4)", using the offset in force on that date. */
export function zoneNameWithOffset(timeZone: string, at: string | null | undefined): string {
  const instant = at ? new Date(at) : new Date();
  if (Number.isNaN(instant.getTime())) return zoneName(timeZone);
  const minutes = Math.round(offsetMs(instant, timeZone) / 60_000);
  const rest = Math.abs(minutes) % 60;
  const offset = `GMT${minutes === 0 ? "" : `${minutes < 0 ? "-" : "+"}${Math.floor(Math.abs(minutes) / 60)}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`}`;
  return `${zoneName(timeZone)} (${offset})`;
}
