/**
 * ONE attention model for Voom: what needs the owner, what is merely waiting,
 * and what went wrong — computed the same way for Home, the Marketing Plan,
 * Approvals, the sidebar badge and the notification bell.
 *
 * Categories (each content item lands in at most one):
 *   approvals  — a genuine pending owner decision: a plan item ready for or
 *                awaiting approval, a planned LinkedIn post that still needs
 *                the owner's explicit LinkedIn approval, or a pending MARA
 *                decision card.
 *   mediaWaits — content waiting for media processing. Not an owner action.
 *   problems   — failures, missed times, timed-out media and failed decision
 *                cards. A post the owner rejected is a completed decision,
 *                not a problem.
 * Scheduled is not computed here: it is only ever the existing eligible
 * scheduled-job read (`loadScheduledPosts`), passed through as a number.
 *
 * Identity: a decision about a post shares that post's `draft:<id>` key, so a
 * plan item and its approval card count once. A decision with no post keeps
 * `decision:<id>`. Ordinary standalone drafts are not an input at all; they
 * count only if an explicit pending decision exists for them.
 *
 * Pure and client-safe. It never decides eligibility and changes nothing.
 */

import { LIBRARY_CALENDAR_HREF } from "./library-view.ts";

export type AttentionCategory = "approvals" | "mediaWaits" | "problems";

/** The plan-item facts the model reads (a subset of the shared WorkflowView). */
export interface AttentionPlanItem {
  draftId: string;
  channel: string;
  status: string;
  statusLabel: string;
  concept: string;
  publishAt: string;
  dayLabel?: string;
  localTime?: string;
  queueStatus?: string | null;
  approvalGranted?: boolean;
  approvalActionId?: string | null;
  failedStage?: string | null;
  /** Unapproved Plan draft whose current words have no matching review receipt. */
  wordsReviewPending?: boolean;
}

/** A MARA decision card, reduced to the fields attention needs (no content). */
export interface AttentionDecision {
  id: string;
  status: string;
  toolName: string;
  draftId: string | null;
  title: string;
  createdAt: string;
}

export interface AttentionEntry {
  key: string;
  category: AttentionCategory;
  draftId: string | null;
  /** The pending/failed decision card for this item, if any. */
  actionId: string | null;
  /** True when the owner's next step is reviewing this idea's words in Plan. */
  reviewWords?: boolean;
  title: string;
  statusLabel: string;
  reason: string;
  href: string;
  when: string | null;
  dayLabel: string | null;
  localTime: string | null;
}

export interface AttentionSummary {
  approvals: AttentionEntry[];
  mediaWaits: AttentionEntry[];
  problems: AttentionEntry[];
  counts: {
    approvals: number;
    mediaWaits: number;
    problems: number;
    /** What the bell shows: owner decisions plus problems. Media waits are not owner actions. */
    needsYou: number;
    /** Eligible scheduled jobs in the next 7 days, when the caller read them; otherwise null. */
    scheduledNext7: number | null;
  };
}

const PLAN_APPROVAL = new Set(["needs_approval", "ready_for_review"]);
const PLAN_MEDIA_WAIT = new Set(["generating", "waiting_for_media", "media_delayed"]);
const PLAN_PROBLEM = new Set(["failed", "missed", "media_timed_out"]);
/** When one item qualifies twice, the more urgent category wins. */
const PRIORITY: Record<AttentionCategory, number> = { problems: 0, approvals: 1, mediaWaits: 2 };

/** The post a decision card is about, read from its stored arguments. */
export function decisionDraftId(action: { new_value?: unknown; sanitized_arguments?: unknown }): string | null {
  for (const source of [action.new_value, action.sanitized_arguments]) {
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    const value = source as Record<string, unknown>;
    for (const field of ["draftId", "sourceDraftId"]) {
      if (typeof value[field] === "string" && value[field]) return value[field] as string;
    }
  }
  return null;
}

/** Reduces a stored `mara_pending_actions` row to an attention decision (drops all content). */
export function toAttentionDecision(action: {
  id: string | number; status: string; tool_name: string; summary?: string | null; created_at?: string | null;
  new_value?: unknown; sanitized_arguments?: unknown;
}): AttentionDecision {
  return {
    id: String(action.id),
    status: String(action.status),
    toolName: String(action.tool_name),
    draftId: decisionDraftId(action),
    title: String(action.summary ?? "").slice(0, 200),
    createdAt: String(action.created_at ?? ""),
  };
}

function planCategory(item: AttentionPlanItem, now: Date): AttentionCategory | null {
  if (item.status === "failed" && item.failedStage === "rejected") return null;
  if (PLAN_PROBLEM.has(item.status)) return "problems";
  if (PLAN_APPROVAL.has(item.status)) return "approvals";
  if (PLAN_MEDIA_WAIT.has(item.status)) return "mediaWaits";
  // A planned LinkedIn post has no MARA card: it waits for the owner's
  // explicit approval in the LinkedIn editor. Once its suggested time passes
  // without approval it is a missed slot, not a pending decision.
  if (item.channel === "linkedin" && item.status === "planned" && !item.queueStatus && !item.approvalGranted) {
    const at = Date.parse(item.publishAt);
    return Number.isFinite(at) && at <= now.getTime() ? "problems" : "approvals";
  }
  if (wordsAwaitingReview(item, now)) return "approvals";
  return null;
}

/**
 * Week in words: an upcoming, unapproved Plan idea whose saved words were not
 * yet reviewed is an owner decision (approvals). Only items no other rule
 * placed reach this check, so a post with media, a decision card, a queue or a
 * final approval keeps its existing category. LinkedIn keeps its own editor
 * rule above. An idea whose time already passed is not counted: it can no
 * longer be published as planned and was never counted before.
 */
export function wordsAwaitingReview(item: AttentionPlanItem, now: Date): boolean {
  if (item.wordsReviewPending !== true || item.channel === "linkedin") return false;
  if (item.approvalGranted || item.queueStatus || item.approvalActionId || item.failedStage) return false;
  if (item.status !== "planned" && item.status !== "needs_content") return false;
  const at = Date.parse(item.publishAt);
  return Number.isFinite(at) && at > now.getTime();
}

function planEntry(item: AttentionPlanItem, category: AttentionCategory, now: Date): AttentionEntry {
  const linkedIn = item.channel === "linkedin";
  // Only a planned LinkedIn post whose suggested instant has actually passed is
  // a problem (`planCategory` compares instants, so the business timezone only
  // affects how the time is displayed). A future one is an approval and keeps
  // the read model's own label.
  const pastLinkedIn = linkedIn && item.status === "planned" && category === "problems";
  const words = category === "approvals" && !linkedIn && wordsAwaitingReview(item, now);
  const href = words ? "/app/plan" : category === "mediaWaits" ? "/app/plan"
    : category === "problems" ? (pastLinkedIn ? `/app/linkedin?draft=${encodeURIComponent(item.draftId)}` : LIBRARY_CALENDAR_HREF)
      : linkedIn ? `/app/linkedin?draft=${encodeURIComponent(item.draftId)}`
        : item.approvalActionId ? "/app/approvals" : `/app/content/${encodeURIComponent(item.draftId)}`;
  const reason = category === "mediaWaits"
    ? "Media is still being prepared. Nothing is needed from you; it stays held until the visual exists."
    : category === "problems"
      ? pastLinkedIn ? "Its suggested time passed without approval. Choose a new time or post now from the LinkedIn editor."
        : item.status === "missed" ? "Its scheduled time passed without publishing. Post now or reschedule."
          : item.status === "media_timed_out" ? "Media generation ran past its limit, so the schedule is held. Nothing was published."
            : "Stopped safely. Review and retry; nothing was published twice."
      : words ? "MARA's idea and caption are ready. Review the words in Plan; no credits are spent."
      : linkedIn ? "Review the text and approve it explicitly in the LinkedIn editor."
        : item.status === "ready_for_review" ? "Its media is ready. Review and approve it."
          : "Voom is waiting for your approval before scheduling.";
  return {
    key: `draft:${item.draftId}`,
    category,
    draftId: item.draftId,
    actionId: item.approvalActionId ?? null,
    ...(words ? { reviewWords: true } : {}),
    title: item.concept || "Untitled item",
    statusLabel: pastLinkedIn ? "Suggested time passed" : words ? "Words to review" : item.statusLabel,
    reason,
    href,
    when: item.publishAt || null,
    dayLabel: item.dayLabel ?? null,
    localTime: item.localTime ?? null,
  };
}

function decisionEntry(decision: AttentionDecision, category: AttentionCategory): AttentionEntry {
  return {
    key: decisionKey(decision),
    category,
    draftId: decision.draftId,
    actionId: decision.id,
    title: decision.title || "Decision waiting",
    statusLabel: category === "problems" ? "Retry needed" : "Needs your decision",
    reason: category === "problems"
      ? "This decision could not be completed. Review it in Approvals."
      : "MARA is waiting for your decision.",
    href: "/app/approvals",
    when: decision.createdAt || null,
    dayLabel: null,
    localTime: null,
  };
}

/** The identity key a decision shares with its post (`draft:<id>`), or its own `decision:<id>`. */
function decisionKey(decision: AttentionDecision): string {
  return decision.draftId ? `draft:${decision.draftId}` : `decision:${decision.id}`;
}

/**
 * The decisions that count, with their category. A plan approval card exists
 * exactly while its plan item awaits approval: when a fresher plan item says
 * otherwise (e.g. it was just approved on the Marketing Plan before the card
 * list reloaded), the item wins and the card is not placed.
 */
function placedDecisions(planItems: AttentionPlanItem[], decisions: AttentionDecision[]) {
  const planById = new Map(planItems.map((item) => [item.draftId, item]));
  const placed: Array<{ decision: AttentionDecision; category: AttentionCategory }> = [];
  for (const decision of decisions) {
    if (decision.toolName === "propose_calendar_item" && decision.draftId) {
      const planned = planById.get(decision.draftId);
      if (planned && planned.approvalActionId !== decision.id) continue;
    }
    const category: AttentionCategory | null = decision.status === "pending" ? "approvals"
      : decision.status === "failed" ? "problems" : null;
    if (category) placed.push({ decision, category });
  }
  return placed;
}

/** Categorises the owner's current plan items and decision cards into one model. */
export function buildAttention(input: {
  planItems: AttentionPlanItem[];
  decisions: AttentionDecision[];
  scheduledNext7?: number | null;
  now?: Date;
}): AttentionSummary {
  const now = input.now ?? new Date();
  const byKey = new Map<string, AttentionEntry>();
  // Plan items are placed first, so `existing` always holds the richer facts
  // (title, time) when a decision about the same post arrives.
  const place = (entry: AttentionEntry) => {
    const existing = byKey.get(entry.key);
    if (!existing) { byKey.set(entry.key, entry); return; }
    const winner = PRIORITY[entry.category] < PRIORITY[existing.category] ? entry : existing;
    byKey.set(entry.key, {
      ...existing,
      category: winner.category,
      statusLabel: winner.statusLabel,
      reason: winner.reason,
      href: winner.href,
      actionId: existing.actionId ?? entry.actionId,
    });
  };

  for (const item of input.planItems) {
    const category = planCategory(item, now);
    if (category) place(planEntry(item, category, now));
  }
  for (const { decision, category } of placedDecisions(input.planItems, input.decisions)) {
    place(decisionEntry(decision, category));
  }

  const entries = [...byKey.values()].sort((a, b) => (a.when ?? "").localeCompare(b.when ?? "") || a.key.localeCompare(b.key));
  const approvals = entries.filter((entry) => entry.category === "approvals");
  const mediaWaits = entries.filter((entry) => entry.category === "mediaWaits");
  const problems = entries.filter((entry) => entry.category === "problems");
  return {
    approvals, mediaWaits, problems,
    counts: {
      approvals: approvals.length,
      mediaWaits: mediaWaits.length,
      problems: problems.length,
      needsYou: approvals.length + problems.length,
      scheduledNext7: input.scheduledNext7 ?? null,
    },
  };
}

export interface ApprovalsSummary {
  /** "Waiting on you": the shared model's approvals (cards and items reviewed in their own editor). */
  waiting: number;
  /** "Retry needed": shared-model problems that come from a failed decision card, one per post. */
  retry: number;
  /** Approvals with no card here (e.g. planned LinkedIn posts), listed separately. */
  elsewhere: AttentionEntry[];
}

/**
 * The Approvals page summary from its LIVE card list (it changes in place as
 * the owner decides) and the current plan facts, through `buildAttention`, so
 * it uses exactly the shared identity and category-precedence rules:
 *  - cards about one post count once (`draft:<id>`);
 *  - when a post has a failed and a pending card, the problem wins, so it
 *    counts under "Retry needed", not also under "Waiting on you";
 *  - "Waiting on you" equals the badge and the bell's approvals.
 * "Retry needed" is the subset of the model's problems that a failed card
 * placed (missed or failed posts without a card are reviewed in the Calendar).
 * Pure; it changes no card, status or eligibility.
 */
export function approvalsSummary(input: {
  cards: Array<{ id: string | number; status: string; tool_name: string; summary?: string | null; created_at?: string | null; new_value?: unknown; sanitized_arguments?: unknown }>;
  planItems: AttentionPlanItem[];
  now?: Date;
}): ApprovalsSummary {
  const decisions = input.cards
    .filter((card) => card.status === "pending" || card.status === "failed")
    .map((card) => toAttentionDecision(card));
  const model = buildAttention({ planItems: input.planItems, decisions, now: input.now });
  const failedKeys = new Set(placedDecisions(input.planItems, decisions)
    .filter(({ category }) => category === "problems")
    .map(({ decision }) => decisionKey(decision)));
  return {
    waiting: model.counts.approvals,
    retry: model.problems.filter((entry) => failedKeys.has(entry.key)).length,
    elsewhere: model.approvals.filter((entry) => !entry.actionId),
  };
}

/** Bounded entry lists for responses; counts always reflect the full model. */
export function limitAttention(summary: AttentionSummary, perCategory = 50): AttentionSummary {
  return {
    ...summary,
    approvals: summary.approvals.slice(0, perCategory),
    mediaWaits: summary.mediaWaits.slice(0, perCategory),
    problems: summary.problems.slice(0, perCategory),
  };
}
