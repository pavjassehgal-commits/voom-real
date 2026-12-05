import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AdminClient } from "@/lib/post/server-data";
import { loadApprovalFeed } from "./approval-feed";
import { loadTodayScheduledItems } from "./today-schedule";
import { filterApprovalActionsForCurrentWorkflow, loadWorkflowSnapshot, type WorkflowSnapshot } from "./workflow/read";
import { buildAttention, toAttentionDecision, type AttentionDecision, type AttentionPlanItem, type AttentionSummary } from "./attention";

type FeedRow = Awaited<ReturnType<typeof loadApprovalFeed>>[number];

/**
 * Decision cards that belong to the current workflow, reduced to the fields
 * attention needs. Only open (pending) and failed cards can need the owner;
 * history is dropped. No arguments, old/new values or content leave here.
 */
export function attentionDecisions(actions: FeedRow[], snapshot: Pick<WorkflowSnapshot, "items" | "planDraftIds">): AttentionDecision[] {
  return filterApprovalActionsForCurrentWorkflow(actions, snapshot)
    .filter((action) => action.status === "pending" || action.status === "failed")
    .map((action) => toAttentionDecision(action));
}

/** Only the plan-item facts attention reads, for passing to the browser (no captions or media). */
export function attentionPlanFacts(item: WorkflowSnapshot["items"][number]): AttentionPlanItem {
  return {
    draftId: item.draftId, channel: item.channel, status: item.status, statusLabel: item.statusLabel,
    concept: item.concept, publishAt: item.publishAt, dayLabel: item.dayLabel, localTime: item.localTime,
    queueStatus: item.queueStatus ?? null, approvalGranted: item.approvalGranted,
    approvalActionId: item.approvalActionId ?? null, failedStage: item.failedStage ?? null,
    wordsReviewPending: item.wordsReviewPending === true,
  };
}

/** The attention model over reads the caller already made (no extra I/O). */
export function attentionFromReads(snapshot: WorkflowSnapshot, actions: FeedRow[], scheduledNext7: number | null = null, now = new Date()): AttentionSummary {
  return buildAttention({ planItems: snapshot.items, decisions: attentionDecisions(actions, snapshot), scheduledNext7, now });
}

/**
 * Owner-scoped attention read for callers that hold nothing yet. Every read is
 * an existing bounded, owner-filtered loader; scheduled jobs are read only when
 * asked for, through the existing eligible scheduled-job read. Read failures
 * propagate (fail closed) — counts are never guessed.
 */
export async function loadAttention(
  admin: AdminClient,
  ownerId: string,
  options: { feedClient?: SupabaseClient; includeScheduled?: boolean; now?: Date } = {},
): Promise<{ snapshot: WorkflowSnapshot; attention: AttentionSummary }> {
  const now = options.now ?? new Date();
  const [snapshot, actions] = await Promise.all([
    loadWorkflowSnapshot(admin, ownerId, { now }),
    loadApprovalFeed((options.feedClient ?? admin) as SupabaseClient, ownerId),
  ]);
  const scheduled = options.includeScheduled
    ? (await loadTodayScheduledItems(admin, ownerId, snapshot.today, snapshot.timeZone, now)).length
    : null;
  return { snapshot, attention: attentionFromReads(snapshot, actions, scheduled, now) };
}
