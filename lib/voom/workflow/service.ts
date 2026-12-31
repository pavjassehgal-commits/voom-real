import { loadStarterCreditState } from "@/lib/billing/starter";
import "server-only";
import { ensureWorkflowPlanHeader } from "./plan-header";
import { isCustomerFirstWeekRequest, resolveAutomatedPlanChannels, resolvePlanChannels, resolveRetainedPlanChannels } from "./channel-defaults";
import { requirePlanChannelReadiness } from "./channel-readiness";
import { normalizeWeeklyNote, planNoteWeek } from "./weekly-note";
import { noteFromSummary } from "./weekly-note-service";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AiError, createAiProvider, type AiProvider } from "@/lib/ai";
import { composePostCaption } from "@/lib/post/core";
import { APPROVAL_CONTENT_CHANGED, approvePostDraft, syncPostToCalendar, type AdminClient } from "@/lib/post/server-data";
import { loadPerformancePlanContext } from "@/lib/performance/data";
import type { PerformancePlanContext } from "@/lib/performance/plan-context";
import { mayAutomaticallyGeneratePaidMedia, type AutomationModeValue, type WorkflowTrigger } from "@/lib/voom/automation";
import { normalizePlan } from "@/lib/billing/plans";
import { assertAutonomousWorkAllowed, effectiveAutomationMode } from "@/lib/voom/automation-safety";
import { CADENCE_LABELS, cadenceAnchorDate, normalizeCadence, type Cadence, type ContentType } from "@/lib/voom/cadence";
import { accountTimezone, formatLocalTime, localDate } from "@/lib/voom/timezone";
import { ensureWorkflowMedia, type WorkflowMediaDeps } from "./media";
import type { TrendPromptContext } from "@/lib/trends/opportunity";
import { checkTrendGroundedContent, checkTrendUsage } from "@/lib/trends/claim-check";
import { loadOwnerTrendPromptContext, type TrendWorkflowClient } from "@/lib/trends/workflow-context";
import { loadBusinessTrendIdeas } from "@/lib/trends/business-trends";
import { buildMarketingState } from "@/lib/coordinator/state";
import { identifyCalendarGaps } from "@/lib/coordinator/engine";
import { recordTrendRejection, trendRejectionCode } from "@/lib/voom/workflow/trend-rejection";
import { MAX_TREND_IDEAS_PER_RUN } from "@/lib/trends/relevance";
import { businessMarkets, publicationTime, seasonalCalendar, timingProblems, trendFitsPublication, withoutMistimedInlineTags, withoutMistimedTags } from "@/lib/voom/publication";
import type { TrendRpcClient } from "@/lib/trends/supabase-rpc";
import { buildPlannedContentPayload, plannedContentJsonSchema, plannedContentSchema, plannedContentSystemPrompt } from "./prompt";
import { brandKitPromptContext, loadBrandKit, type BrandKitPromptContext } from "@/lib/brand/context";
import { trendContextEnabled } from "./trend-flag";
import { slotLeaseSeconds } from "./slot-lease";
import { aiRequestTimeoutMs } from "@/lib/ai/config";
import {
  ensureRollingPlan,
  type GeneratedContent,
  type IdeaBasis,
  type PlanSlot,
  type RollingPlanPorts,
  type RollingPlanResult,
  type WorkflowItem,
  type WorkflowStage,
} from "./rolling-plan";
import { calendarChannelForContentType, draftKindForContentType } from "./state";
import { createSocialDraft } from "@/lib/social/server-drafts";
import { postOnceTikTokQueuedDraftIds } from "@/lib/postonce/in-flight";
import {
  PLAN_CHANNEL_LABELS,
  planActionChannelFor,
  isPlanChannelFormat,
  type PlanFormat,
  type PlanChannel,
  composeLinkedInPlanText,
} from "./channels";
import {
  normalizeSelectedSocialChannels,
  parseWorkflowSlotIdentity,
  type ChannelCoverage,
  type PlannedContentType,
} from "./channel-planner";

/**
 * Wires the pure rolling-plan engine to Voom's existing production systems.
 *
 * Reused, never re-implemented:
 *   - marketing_plans          -> the plan header + rendered horizon,
 *   - mara_drafts              -> THE executable content item (one per assigned slot),
 *   - TikTok/YouTube drafts    -> the existing social-draft + provider-queue architecture,
 *   - mara_media_generations   -> the existing Instagram media-generation workflow,
 *   - mara_pending_actions     -> existing Instagram approvals,
 *   - content_calendar_items   -> the visual schedule (mirror of the draft),
 *   - instagram_publish_queue  -> the existing Instagram publish queue,
 *   - evaluateAutopilotRecommendation -> the one Instagram safety evaluator.
 */

export const WORKFLOW_CONVERSATION_TITLE = "Voom marketing workflow";

// Only these local evidence checks permit a fresh evergreen idea. A provider
// or transport failure must never be mistaken for an evidence rejection.
class TrendContentRejectedError extends Error {
  readonly reasonCode: string;
  readonly operationKey: string;
  constructor(reasonCode: string, operationKey: string) {
    super("content_generation_failed");
    this.reasonCode = reasonCode;
    this.operationKey = operationKey;
  }
}
/** A received answer that failed one of Voom's own content checks. */
class ContentRejectedError extends Error {}

/** The timing rewrite already classified its own failure: pass it on untouched. */
class RewriteFailure extends Error {
  readonly reason: unknown;
  constructor(reason: unknown) { super("content_generation_failed"); this.reason = reason; }
}
function rethrow(reason: unknown): never { throw new RewriteFailure(reason); }

/** The countries this business names in its own words. */
const planMarkets = (business: Record<string, unknown>) => {
  const words = businessTrendProfileInput(business);
  return businessMarkets(words.description, Array.isArray(words.targetCustomer) ? words.targetCustomer.join(" • ") : words.targetCustomer, words.brandName, words.industry, words.goal);
};

export interface WorkflowRunInput {
  ownerId: string;
  now?: Date;
  /** Worker fence: do not resume an attempt belonging to an old plan. */
  expectedPlanId?: string;
  cadence?: Cadence;
  /**
   * What started the run. Defaults to "scheduled" (cron). The Marketing Plan
   * route passes "replenish" for the owner's explicit Build/Replenish click.
   */
  trigger?: WorkflowTrigger;
  /**
   * "planning_only" runs the same cadence-aware rolling planner and persists
   * the same drafts/plan items, but stops before `ensureMedia` and
   * `autoApproveAndSchedule`: no provider call, no media job, no approval, no
   * calendar scheduling, no queueing, no publishing. Defaults to "full" —
   * except that the central paid-media policy forces Manual runs to
   * planning-only regardless of what is requested.
   */
  stage?: WorkflowStage;
  /** Optional explicit context (onboarding). Otherwise use the saved Plan week note; never a permanent brand fact. */
  weeklyNote?: string;
  /** Optional fence for a Plan tab left open across the account's week boundary. */
  weeklyNoteWeek?: string;
  /**
   * Test seam only: the provider-side effects of the media stage (see
   * lib/voom/workflow/media.ts). Production callers never pass this, so the
   * real Seedream/Seedance wiring is used.
   */
  mediaDeps?: Partial<WorkflowMediaDeps>;
  /** Actual local-date gaps from the coordinator; when supplied, no other date is generated. */
  targetDates?: string[];
  /** Resume only these durable slot identities, not a reassigned channel. */
  targetSlotKeys?: string[];
  /**
   * Finishes a week the customer already asked for (migration 0136). Whatever
   * their plan or mode, it writes text drafts only: it is never scheduled
   * planning, and never makes media, approves, schedules or publishes. A pause
   * stops automation, not the week the customer asked for.
   */
  finishingRequest?: boolean;
  /** See RollingPlanInput.creatableDates. Replenish derives it when omitted. */
  creatableDates?: string[];
  /**
   * Test seam only: how long a run waits for another worker that holds a
   * slot's generation lease. Production uses the defaults below.
   */
  slotLeaseWait?: { pollMs: number; maxWaitMs: number };
  /** Other channel commitments in the coordinator's authoritative horizon. */
  channelCoverage?: ChannelCoverage[];
  /**
   * Test seam only: MARA's structured-output provider and the performance
   * context loader. Production callers never pass this, so planning uses the
   * real provider and the real stored performance snapshots.
   */
  planningDeps?: WorkflowPlanningDeps;
}

/**
 * The two planning side inputs, injectable for tests. Both default to the
 * production implementations, so a normal run reads real snapshots and calls
 * the real model.
 */
export interface WorkflowPlanningDeps {
  provider?: AiProvider;
  performanceContext?: (db: AdminClient, ownerId: string) => Promise<PerformancePlanContext | null>;
  /**
   * Verified trend evidence for this owner. Consulted ONLY when the
   * VOOM_TREND_CONTEXT_ENABLED flag is on. Production uses the fail-closed
   * service-role loader; tests may inject a deterministic fixture.
   */
  trendContext?: (db: AdminClient, ownerId: string, now: Date) => Promise<TrendPromptContext | null>;
  /**
   * Automatically matched trend ideas for this business (flag-gated; used only
   * when no reviewed owner context exists). Production reads governed evidence
   * and matches it to the business's own profile; tests may inject fixtures.
   */
  trendIdeas?: (db: AdminClient, business: Record<string, unknown>, now: Date) => Promise<TrendPromptContext[]>;
}

type TrendPlan =
  | { mode: "reviewed"; context: TrendPromptContext }
  | { mode: "matched"; ideasFor: (slot: PlanSlot) => TrendPromptContext[] }
  | { mode: "none"; enabled: boolean };

function businessTrendProfileInput(business: Record<string, unknown>) {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    brandName: text(business.brand_name),
    description: text(business.brand_description),
    industry: text(business.industry),
    targetCustomer: Array.isArray(business.target_customer) ? business.target_customer.map(String) : text(business.target_customer),
    goal: text(business.main_goal),
  };
}

function ideaBasisFor(kind: "reviewed_trend" | "verified_trend", context: TrendPromptContext): IdeaBasis {
  return {
    kind,
    topic: context.topic,
    market: context.market.country,
    sources: [...new Set(context.facts.flatMap((fact) => fact.sources))].slice(0, 3),
    observedAt: context.observedAt,
  };
}

/**
 * Runs the rolling workflow for one owner under the account's SAVED automation
 * mode. The mode is deliberately not a parameter: no caller can run a Manual
 * account "as Assisted" (the production Replenish bug) — Manual stays Manual
 * for the whole run, and the paid-media ports refuse accordingly.
 */
export async function runOwnerWorkflow(admin: AdminClient, request: WorkflowRunInput): Promise<RollingPlanResult> {
  const input: WorkflowRunInput = request.finishingRequest ? { ...request, trigger: "replenish", stage: "planning_only" } : request;
  const now = input.now ?? new Date();
  const { data: business } = await admin.from("businesses")
    .select("id,brand_name,brand_description,industry,target_customer,main_goal,brand_personality,preferred_channels,automation_plan_channel_opt_outs,content_frequency,automation_level,automation_paused_at,onboarding_completed,timezone,plan")
    .eq("owner_user_id", input.ownerId).maybeSingle();
  if (!business) throw new Error("business_not_found");

  const timeZone = accountTimezone((business as { timezone?: string | null }).timezone);
  let cadence = input.cadence ?? normalizeCadence(business.content_frequency);
  
  const planId = normalizePlan((business as { plan?: string | null }).plan);
  // Only a confirmed mode, capped at the plan, may act: an unconfirmed answer
  // or a forged/stale value runs as Manual (or Assisted for Autopilot on Pro).
  const mode = effectiveAutomationMode(business.automation_level, planId, planId === "free" && business.automation_level === "assisted" ? (await loadStarterCreditState(admin,input.ownerId)).eligible : false);
  const trigger: WorkflowTrigger = input.trigger === "replenish" ? "replenish" : "scheduled";
  if (trigger === "scheduled" && (business as { automation_paused_at?: string | null }).automation_paused_at) {
    throw new Error("automation_paused");
  }
  // Manual and unconfirmed legacy answers have no standing authorization.
  // Return before even creating a workflow conversation or querying providers.
  if (trigger === "scheduled" && mode === "manual") {
    return ensureRollingPlan({} as RollingPlanPorts, { now, timeZone, cadence, mode, goal: "", trigger });
  }
  const goal = String(business.main_goal ?? "Grow awareness");
  const readiness = await requirePlanChannelReadiness(admin, input.ownerId, { businessId: String(business.id) });
  // The customer's own choice, and the part of it that may receive new drafts:
  // connected channels only, except for a Manual owner's explicit request and
  // the customer's explicit first week during setup (drafts only).
  const customerChannels = resolvePlanChannels(business.preferred_channels, business.automation_plan_channel_opt_outs, readiness);
  const firstWeek = isCustomerFirstWeekRequest({ trigger, stage: input.stage,
    onboardingCompleted: (business as { onboarding_completed?: unknown }).onboarding_completed,
    automationPausedAt: (business as { automation_paused_at?: unknown }).automation_paused_at });
  const selectedChannels = mode === "manual" || firstWeek || input.finishingRequest ? customerChannels
    : resolveAutomatedPlanChannels(business.preferred_channels, business.automation_plan_channel_opt_outs, readiness);
  // Read once before any workflow generation. A read failure must not become an empty kit.
  const brandKit = brandKitPromptContext(await loadBrandKit(admin, input.ownerId));
  // The cadence pattern is pinned to the active plan's start so every run, on
  // any day, plans the same dates (the coordinator resolves the same anchor).
  const { data: activePlan, error: activePlanError } = await admin.from("marketing_plans").select("id,created_at,source_summary,content_frequency")
    .eq("owner_user_id", input.ownerId).eq("status", "active")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (activePlanError) throw new Error("plan_read_failed");
  if (input.expectedPlanId && activePlan?.id !== input.expectedPlanId) throw new Error("plan_changed");
  // The frequency chosen with the request, which may differ from the saved one.
  if (input.finishingRequest && activePlan?.content_frequency) cadence = normalizeCadence(String(activePlan.content_frequency));
  const noteWeek = planNoteWeek(localDate(now, timeZone));
  if (input.weeklyNoteWeek !== undefined && input.weeklyNoteWeek !== noteWeek) throw new Error("The week changed. Reload Plan before building.");
  // Explicit onboarding context retains precedence, including an explicitly
  // empty note. Otherwise read this week's saved context once for the run.
  const weeklyNote = input.weeklyNote !== undefined ? normalizeWeeklyNote(input.weeklyNote)
    : activePlan ? noteFromSummary(activePlan.source_summary, noteWeek) : '';
  const anchorDate = cadenceAnchorDate(activePlan?.created_at, timeZone, localDate(now, timeZone), now);
  // An explicit Replenish fills only dates that keep every rolling 7-day
  // window within the cadence, using the same evaluation as scheduled runs
  // (published, approved and later-scheduled work all count). Coordinator runs
  // pass their own gap dates instead.
  let creatableDates = input.creatableDates;
  if (creatableDates === undefined && (input.targetDates === undefined || input.finishingRequest)) {
    const state = await buildMarketingState(admin, input.ownerId, String(business.id), now, { channelReadiness: Promise.resolve(readiness) });
    creatableDates = identifyCalendarGaps({ ...state, cadence }).map((gap) => gap.date);
  }

  const ports = await buildWorkflowPorts(admin, {
    ownerId: input.ownerId,
    businessId: String(business.id),
    expectedPlanId: input.expectedPlanId,
    requestedStage: input.stage === "planning_only" ? "planning_only" : "full",
    business,
    timeZone,
    cadence,
    goal,
    now,
    mode,
    trigger,
    finishingRequest: input.finishingRequest,
    selectedChannels,
    brandKit,
    weeklyNote: weeklyNote || undefined,
    savedNoteWeek: input.weeklyNote === undefined ? noteWeek : undefined,
    targetDates: input.targetDates,
    channelCoverage: input.channelCoverage,
    mediaDeps: input.mediaDeps,
    planningDeps: input.planningDeps,
    slotLeaseWait: input.slotLeaseWait,
  });
  return ensureRollingPlan(ports, {
    now,
    timeZone,
    cadence,
    mode,
    goal,
    selectedChannels,
    retainedChannels: resolveRetainedPlanChannels(business.automation_plan_channel_opt_outs),
    customerChannels,
    targetDates: input.targetDates,
    targetSlotKeys: input.targetSlotKeys,
    channelCoverage: input.channelCoverage,
    cadenceAnchorDate: anchorDate,
    creatableDates,
    stage: input.stage,
    trigger,
    finishingRequest: input.finishingRequest,
  });
}

interface PortContext {
  expectedPlanId?: string;
  requestedStage: WorkflowStage;
  weeklyNote?: string;
  /** Saved Plan notes apply to their own calendar week, even in a rolling horizon. Explicit onboarding input keeps its existing scope. */
  savedNoteWeek?: string;
  ownerId: string;
  businessId: string;
  business: Record<string, unknown>;
  timeZone: string;
  cadence: Cadence;
  goal: string;
  now: Date;
  /** The account's saved mode and what started the run — the paid-media guard reads both. */
  mode: AutomationModeValue;
  trigger: WorkflowTrigger;
  finishingRequest?: boolean;
  /** Canonical selected social channels from businesses.preferred_channels. */
  selectedChannels?: PlanChannel[];
  /** Brand Kit extras for every prompt of this run (migration 0075, Brand Kit v2); null = none. */
  brandKit?: BrandKitPromptContext | null;
  /** Coordinator gap dates and the actual existing channel commitments. */
  targetDates?: string[];
  channelCoverage?: ChannelCoverage[];
  /** Test seam only; production uses the module defaults. */
  mediaDeps?: Partial<WorkflowMediaDeps>;
  /** Test seam only; production uses the real provider and stored snapshots. */
  planningDeps?: WorkflowPlanningDeps;
  /** Test seam only; see WorkflowRunInput.slotLeaseWait. */
  slotLeaseWait?: { pollMs: number; maxWaitMs: number };
}

const SLOT_LEASE_WAIT = { pollMs: 1_000, maxWaitMs: 20_000 };

/**
 * Returned by the paid-media / approval ports when the central policy forbids
 * automatic media for this (mode, trigger). The engine never reaches these
 * ports for such a run, so seeing this code means a caller bypassed the
 * engine — and it is refused here regardless. Server-side, not UI-side.
 */
export const AUTOMATIC_MEDIA_FORBIDDEN = "automatic_media_forbidden_for_mode";

export async function buildWorkflowPorts(admin: AdminClient, context: PortContext): Promise<RollingPlanPorts> {
  const conversationId = await ensureWorkflowConversation(admin, context.ownerId);
  const plannedConcepts: string[] = [];
  // Read measured Instagram results once, lazily. A read failure is advisory
  // only and cannot change the immutable platform assignment.
  let performanceContext: Promise<PerformancePlanContext | null> | null = null;
  const performanceContextForPlanning = () => {
    performanceContext ??= (context.planningDeps?.performanceContext ?? loadPerformancePlanContext)(admin, context.ownerId)
      .catch(() => null);
    return performanceContext;
  };
  // Trend evidence: flag-gated and loaded at most once per run. A reviewed
  // owner context applies to every slot (existing behavior). Otherwise up to
  // MAX_TREND_IDEAS_PER_RUN automatically matched ideas fill the first slots
  // and the rest stay evergreen. Any failure to load simply plans without it.
  let trendPlan: Promise<TrendPlan> | null = null;
  const usedTrendTopics = new Set<string>();
  const trendPlanForRun = (): Promise<TrendPlan> => {
    if (!trendContextEnabled()) return Promise.resolve({ mode: "none", enabled: false });
    trendPlan ??= (async (): Promise<TrendPlan> => {
      const reviewedLoader = context.planningDeps?.trendContext
        ?? ((db: AdminClient, ownerId: string, now: Date) => loadOwnerTrendPromptContext(db as unknown as TrendWorkflowClient, ownerId, now));
      const reviewed = await reviewedLoader(admin, context.ownerId, context.now).catch(() => null);
      if (reviewed) return { mode: "reviewed", context: reviewed };
      // Each date is finished in its own run, so trying trend ideas here could
      // pay for a rejected draft on every date. The first run already tried.
      if (context.finishingRequest) return { mode: "none", enabled: true };
      const supplied = context.planningDeps?.trendIdeas;
      const markets = planMarkets(context.business);
      // Each idea is judged on the day its post is read, never on the day it is planned.
      const dayOf = (slot: PlanSlot) => {
        const post = { date: slot.date, publishAt: slot.publishAt };
        return { ...post, fits: (idea: Pick<TrendPromptContext, "topic" | "eventWindow" | "observedAt">) => trendFitsPublication(idea, { ...post, markets }) };
      };
      try {
        if (supplied) {
          const ideas = await supplied(admin, context.business, context.now);
          return { mode: "matched", ideasFor: (slot) => ideas.filter(dayOf(slot).fits) };
        }
        const { forPost } = await loadBusinessTrendIdeas(admin as unknown as TrendRpcClient, businessTrendProfileInput(context.business), context.now);
        return { mode: "matched", ideasFor: (slot) => forPost(dayOf(slot)).map((idea) => idea.context) };
      } catch {
        return { mode: "none", enabled: true };
      }
    })();
    return trendPlan;
  };

  return {
    async getActivePlan() {
      const { data, error } = await admin.from("marketing_plans").select("id")
        .eq("owner_user_id", context.ownerId).eq("status", "active")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) throw new Error("plan_read_failed");
      return data?.id ? String(data.id) : null;
    },

    async ensurePlan({ validFrom, validUntil, cadence, goal, selectedChannels }) {
      const planId = await ensureWorkflowPlanHeader(admin, context, {validFrom, validUntil, cadence, goal, selectedChannels});
      if (context.expectedPlanId && planId !== context.expectedPlanId) throw new Error("plan_changed");
      return planId;
    },

    async listItems(planId) {
      const { data, error } = await admin.from("mara_drafts")
        .select("id,kind,social_channel,social_format,title,content,content_meta,proposed_publish_at,status,source_plan_item_key,content_version")
        .eq("owner_user_id", context.ownerId).eq("source_plan_id", planId);
      if (error) throw new Error("plan_items_read_failed");
      const rows = (data ?? []) as Record<string, unknown>[];
      if (!rows.length) return [];
      const ids = rows.map((row) => String(row.id));
      const [approvalRows, instagramQueues, tiktokQueues, youtubeQueues, linkedinQueues, postOnceQueued] = await Promise.all([
        admin.from("mara_pending_actions").select("sanitized_arguments,new_value,status")
          .eq("owner_user_id", context.ownerId).eq("tool_name", "propose_calendar_item").in("status", ["pending", "failed"]),
        admin.from("instagram_publish_queue").select("draft_id,status").eq("owner_user_id", context.ownerId).in("draft_id", ids),
        admin.from("tiktok_publish_queue").select("draft_id,status").eq("owner_user_id", context.ownerId).in("draft_id", ids),
        admin.from("youtube_publish_queue").select("draft_id,status").eq("owner_user_id", context.ownerId).in("draft_id", ids),
        admin.from("linkedin_publish_queue").select("draft_id,status").eq("owner_user_id", context.ownerId).in("draft_id", ids),
        // A live PostOnce row protects its draft like every other queue (throws on an uncertain read).
        postOnceTikTokQueuedDraftIds(admin, context.ownerId, ids),
      ]);
      if (approvalRows.error || instagramQueues.error || tiktokQueues.error || youtubeQueues.error || linkedinQueues.error) {
        throw new Error("plan_reconcile_state_read_failed");
      }
      const approvalIds = new Set<string>();
      for (const row of approvalRows.data ?? []) {
        const value = (row.new_value ?? row.sanitized_arguments ?? null) as Record<string, unknown> | null;
        if (typeof value?.sourceDraftId === "string") approvalIds.add(value.sourceDraftId);
      }
      const queuedIds = new Set<string>(postOnceQueued);
      for (const queue of [instagramQueues, tiktokQueues, youtubeQueues, linkedinQueues]) {
        for (const row of queue.data ?? []) {
          if (row.status !== "cancelled") queuedIds.add(String(row.draft_id));
        }
      }
      const items = rows.flatMap((row) => {
        const draftId = String(row.id);
        const item = toWorkflowItem(row, {
          protected: row.status === "approved" || approvalIds.has(draftId) || queuedIds.has(draftId),
        });
        return item ? [item] : [];
      });
      for (const item of items) plannedConcepts.push(item.concept);
      return items;
    },

    async detachDrafts(planId, draftIds) {
      if (!draftIds.length) return;
      // Retire a receipt only in the same transaction that detaches an
      // explicitly rejected draft. Otherwise a completed prior attempt may be
      // mistaken for a newly generated replacement.
      for (const draftId of draftIds) {
        const { error: detachError } = await admin.rpc("detach_rejected_plan_draft", {
          p_owner: context.ownerId, p_plan: planId, p_draft: draftId,
        });
        if (detachError) throw new Error("plan_reconcile_failed");
      }
      const { error } = await admin.from("mara_drafts").update({ source_plan_id: null, source_plan_item_key: null })
        .eq("owner_user_id", context.ownerId).eq("source_plan_id", planId).in("status", ["draft", "rejected"]).in("id", draftIds);
      if (error) throw new Error("plan_reconcile_failed");
    },

    async generateContent(slot) {
      await assertPlanChannelAllowed(admin, context.ownerId, slot.channel);
      const plan = await trendPlanForRun();
      const noteRejection = async (reason: unknown) => {
        if (reason instanceof TrendContentRejectedError) {
          await recordTrendRejection(admin, { ownerId: context.ownerId, operationKey: reason.operationKey, code: reason.reasonCode });
        }
      };
      const base = {
        ownerId: context.ownerId,
        businessId: context.businessId,
        business: context.business,
        goal: context.goal,
        cadence: context.cadence,
        timeZone: context.timeZone,
        slot,
        plannedConcepts,
        brandKit: context.brandKit ?? null,
        weeklyNote: !context.savedNoteWeek || planNoteWeek(slot.date) === context.savedNoteWeek ? context.weeklyNote : undefined,
        performance: slot.channel === "instagram" ? await performanceContextForPlanning() : null,
        ...(context.planningDeps?.provider ? { provider: context.planningDeps.provider } : {}),
      };
      // A reviewed topic still has to make sense on the day this post is read.
      if (plan.mode === "reviewed" && trendFitsPublication(plan.context, { date: slot.date, publishAt: slot.publishAt, markets: [], reviewed: true })) {
        try {
          const content = await generateWorkflowPlannedContent({ ...base, trendOpportunity: plan.context });
          return { ...content, ideaBasis: ideaBasisFor("reviewed_trend", plan.context) };
        } catch (reason) {
          await noteRejection(reason);
          throw reason;
        }
      }
      const opportunity = plan.mode === "matched" && usedTrendTopics.size < MAX_TREND_IDEAS_PER_RUN
        ? plan.ideasFor(slot).find((idea) => !usedTrendTopics.has(idea.topic)) : undefined;
      if (opportunity) {
        usedTrendTopics.add(opportunity.topic);
        try {
          const content = await generateWorkflowPlannedContent({ ...base, trendOpportunity: opportunity });
          return { ...content, ideaBasis: ideaBasisFor("verified_trend", opportunity) };
        } catch (reason) {
          // A trend idea that cannot be written within its evidence becomes an
          // evergreen idea for this slot. A rate limit is never retried.
          if (!(reason instanceof TrendContentRejectedError)) throw reason;
          await noteRejection(reason);
        }
      }
      const content = await generateWorkflowPlannedContent({ ...base, trendOpportunity: null,
        // The slot's lease covers two generations while trends are on: one
        // rewrite of mistimed words may use the second when no trend idea did.
        mayRewriteTiming: trendContextEnabled() && !opportunity,
      });
      return plan.mode === "none" && !plan.enabled ? content : { ...content, ideaBasis: { kind: "evergreen" } };
    },

    async createDraft({ planId, slot, content }) {
      await assertPlanChannelAllowed(admin, context.ownerId, slot.channel);
      if (slot.channel !== "instagram" && slot.channel !== "linkedin") {
        const kind = socialDraftKind(slot.channel, slot.format);
        const draftId = await createSocialDraft(admin, context.ownerId, {
          kind,
          title: content.concept,
          caption: composeSocialVideoCaption(content),
          description: content.description,
          concept: content.concept,
          hook: content.hook,
          cta: content.cta,
          hashtags: content.hashtags,
          script: content.script,
          productionGuidance: content.visualBrief,
          ...(content.ideaBasis ? { ideaBasis: content.ideaBasis } : {}),
          scheduledAt: slot.publishAt,
          planSource: { planId, slotKey: slot.slotKey },
        });
        const item: WorkflowItem = {
          draftId,
          slotKey: slot.slotKey,
          channel: slot.channel,
          format: slot.format,
          contentType: slot.contentType,
          concept: content.concept,
          caption: composeSocialVideoCaption(content),
          publishAt: slot.publishAt,
          status: "draft",
          protected: false,
        };
        plannedConcepts.push(content.concept);
        return item;
      }

      const isLinkedIn = slot.channel === "linkedin";
      const caption = isLinkedIn ? composeLinkedInPlanText(content)
        : composePostCaption({ caption: content.caption, cta: content.cta, hashtags: content.hashtags });
      const row = {
        owner_user_id: context.ownerId,
        conversation_id: conversationId,
        source_plan_id: planId,
        source_plan_item_key: slot.slotKey,
        kind: isLinkedIn ? "linkedin_text" : draftKindForContentType(slot.contentType as ContentType),
        channel: isLinkedIn ? "LinkedIn" : calendarChannelForContentType(slot.contentType as ContentType),
        title: content.concept.slice(0, 160),
        content: (caption || content.concept).slice(0, 12000),
        proposed_publish_at: slot.publishAt,
        status: "draft",
        media_brief: isLinkedIn ? null : content.visualBrief.slice(0, 800),
        social_channel: slot.channel,
        social_format: slot.format,
        content_meta: {
          concept: content.concept,
          hook: content.hook,
          cta: content.cta,
          hashtags: content.hashtags,
          ...(content.ideaBasis ? { idea_basis: content.ideaBasis } : {}),
          // Only a newly inserted generated draft receives this receipt. An
          // existing or customer-edited draft is never silently re-authorized.
          ...(slot.channel === "instagram" && context.mode === "autopilot"
            ? { autopilotAwaitingMedia: { since: new Date().toISOString(), contentVersion: 1 } } : {}),
        },
      };
      const { data, error } = await admin.from("mara_drafts")
        .upsert(row, { onConflict: "owner_user_id,source_plan_id,source_plan_item_key", ignoreDuplicates: true })
        .select("id,kind,social_channel,social_format,title,content,content_meta,proposed_publish_at,status,source_plan_item_key,content_version")
        .maybeSingle();
      if (error && error.code !== "23505") throw new Error("draft_create_failed");
      if (data) {
        plannedConcepts.push(content.concept);
        const item = toWorkflowItem(data, { protected: false });
        if (!item) throw new Error("draft_create_failed");
        return item;
      }
      const { data: existing, error: existingError } = await admin.from("mara_drafts")
        .select("id,kind,social_channel,social_format,title,content,content_meta,proposed_publish_at,status,source_plan_item_key,content_version")
        .eq("owner_user_id", context.ownerId).eq("source_plan_id", planId).eq("source_plan_item_key", slot.slotKey).maybeSingle();
      if (existingError || !existing) throw new Error("draft_create_failed");
      const item = toWorkflowItem(existing, { protected: existing.status === "approved" });
      if (!item) throw new Error("draft_create_failed");
      return item;
    },

    async ensureMedia(item) {
      await assertPlanChannelAllowed(admin, context.ownerId, item.channel);
      if (item.channel !== "instagram") return { ok: false, code: "instagram_media_only" };
      if (!mayAutomaticallyGeneratePaidMedia(context.mode, context.trigger)) {
        return { ok: false, code: AUTOMATIC_MEDIA_FORBIDDEN };
      }
      await assertAutonomousWorkAllowed(admin, context.ownerId);
      const { data: draft } = await admin.from("mara_drafts").select("media_brief")
        .eq("owner_user_id", context.ownerId).eq("id", item.draftId).maybeSingle();
      return ensureWorkflowMedia(admin, {
        ownerId: context.ownerId,
        draftId: item.draftId,
        conversationId,
        contentType: item.contentType as ContentType,
        concept: item.concept,
        visualBrief: String(draft?.media_brief ?? item.concept),
        mode: context.mode,
      }, { deps: context.mediaDeps });
    },

    async requestApproval(item) {
      if (item.channel !== "instagram") return;
      // Re-check the authoritative mode, plan entitlement and emergency pause
      // immediately before opening automated approval work. A coordinator run
      // that started before a downgrade or pause must fail closed here.
      await assertAutonomousWorkAllowed(admin, context.ownerId, context.mode, true);
      await ensureApprovalAction(admin, {
        ownerId: context.ownerId, conversationId, item, timeZone: context.timeZone,
      });
    },

    async autoApproveAndSchedule(item) {
      if (item.channel !== "instagram" || context.mode !== "autopilot") {
        return { approved: false, reason: AUTOMATIC_MEDIA_FORBIDDEN };
      }
      // Both synchronous images and late video use the same receipt check.
      // The receipt was created atomically with a new generated draft, never
      // reconstructed from a potentially customer-edited existing draft.
      const { data: current, error } = await admin.from("mara_drafts").select("status")
        .eq("owner_user_id", context.ownerId).eq("id", item.draftId).maybeSingle();
      if (error || !current) throw new Error("draft_read_failed");
      if (current.status === "approved") return { approved: true };
      const { completeAutopilotAfterMediaArrival } = await import("./media-arrival");
      const outcome = await completeAutopilotAfterMediaArrival(admin, context.ownerId, item.draftId, context.now);
      if (outcome === "approved") return { approved: true };
      if (outcome === "no_media") return { approved: false, reason: AUTOPILOT_AWAITING_MEDIA };
      return { approved: false, reason: outcome };
    },

    async savePlanItems(planId, items) {
      const plannedPosts = items.map((item) => {
        const identity = parseWorkflowSlotIdentity(item.slotKey);
        const actionChannel = planActionChannelFor(item.channel, item.format);
        return {
          draftId: item.draftId,
          slotDate: identity?.date ?? item.slotKey,
          slotKey: item.slotKey,
          channelFormat: actionChannel,
          channel: PLAN_CHANNEL_LABELS[item.channel],
          format: item.format,
          contentType: item.contentType,
          title: item.concept,
          content: item.caption,
          proposedPublishAt: item.publishAt,
        };
      });
      const { error } = await admin.from("marketing_plans").update({ planned_posts: plannedPosts })
        .eq("owner_user_id", context.ownerId).eq("id", planId);
      if (error) throw new Error("plan_items_save_failed");
    },

    async claimSlot(planId, slot) {
      // The lease covers the slowest generation this configuration allows; a
      // configuration it cannot cover (or an invalid timeout) starts nothing.
      let leaseSeconds: number | null;
      try {
        leaseSeconds = slotLeaseSeconds({
          requestTimeoutMs: aiRequestTimeoutMs(),
          generationsPerSlot: trendContextEnabled() ? 2 : 1,
        });
      } catch {
        leaseSeconds = null;
      }
      if (leaseSeconds === null) throw new Error("slot_lease_budget_exceeded");
      // Fail closed: without a durable lease no paid generation starts.
      const { data, error } = await admin.rpc("claim_plan_slot_generation", {
        p_owner_user_id: context.ownerId,
        p_plan_id: planId,
        p_slot_key: slot.slotKey,
        p_lease_seconds: leaseSeconds,
      });
      // The function returns a set: one row when claimed, none when held.
      // Anything else is an unknown state and starts no generation.
      if (error || !Array.isArray(data)) throw new Error("slot_lease_unavailable");
      const row = data[0] as { lease_id?: string; fence?: number | string } | undefined;
      if (!row) return { status: "held" };
      if (!row.lease_id) throw new Error("slot_lease_unavailable");
      const leaseId = String(row.lease_id);
      const fence = Number(row.fence);
      const lease = {
        async beginAttempt() {
          const { data: attempt, error: attemptError } = await admin.rpc("begin_plan_slot_attempt", {
            p_owner: context.ownerId, p_plan: planId, p_slot: slot.slotKey, p_lease: leaseId, p_fence: fence,
            p_stage: context.requestedStage,
          });
          if (attemptError || !attempt || typeof attempt !== "object") throw new Error("slot_attempt_unavailable");
          if (attempt.state === "generate" || attempt.state === "retry_wait" || attempt.state === "slot_wait" || attempt.state === "exhausted" || attempt.state === "uncertain") return { state: attempt.state };
          if (attempt.state === "ready" && attempt.content && typeof attempt.content === "object") {
            const { ideaBasis, ...payload } = attempt.content as Record<string, unknown>;
            const parsed = plannedContentSchema.safeParse(payload);
            if (!parsed.success) throw new Error("slot_attempt_invalid");
            const basis = ideaBasis as IdeaBasis | undefined;
            return { state: "ready" as const, content: { ...parsed.data, ...(basis ? { ideaBasis: basis } : {}) } };
          }
          throw new Error("slot_attempt_unavailable");
        },
        async finishAttempt(state: "ready" | "retry_wait" | "slot_wait" | "not_started" | "uncertain", content?: GeneratedContent, retrySeconds?: number) {
          const { data: saved, error: saveError } = await admin.rpc("finish_plan_slot_attempt", {
            p_owner: context.ownerId, p_plan: planId, p_slot: slot.slotKey, p_lease: leaseId, p_fence: fence,
            p_state: state, p_content: content ?? null, p_retry_seconds: retrySeconds ?? null,
          });
          if (saveError || saved !== true) throw new Error("slot_attempt_save_failed");
          if (state === "slot_wait") {
            const {data: receipt, error: readError} = await admin.from("plan_slot_generation_attempts").select("state")
              .eq("owner_user_id", context.ownerId).eq("plan_id", planId).eq("slot_key", slot.slotKey).maybeSingle();
            if (readError || !receipt) throw new Error("slot_attempt_save_failed");
            if (receipt.state === "exhausted") return "exhausted" as const;
          }
        },
        async markPersisted() {
          const { data: marked, error: markError } = await admin.rpc("mark_plan_slot_persisted", {
            p_owner: context.ownerId, p_plan: planId, p_slot: slot.slotKey, p_lease: leaseId, p_fence: fence,
          });
          if (markError || marked !== true) throw new Error("slot_attempt_save_failed");
        },
        async verify() {
          const { data: held, error: heldError } = await admin.rpc("plan_slot_lease_held", {
            p_owner_user_id: context.ownerId, p_plan_id: planId, p_slot_key: slot.slotKey, p_lease_id: leaseId, p_fence: fence,
          });
          if (heldError || held !== true) throw new Error("slot_lease_lost");
        },
        async release() {
          await admin.rpc("release_plan_slot_generation", {
            p_owner_user_id: context.ownerId, p_plan_id: planId, p_slot_key: slot.slotKey, p_lease_id: leaseId,
          });
        },
      };
      // A worker that finished this slot before our claim already persisted
      // it: reuse that draft instead of generating again.
      const existing = await readSlotItem(admin, context.ownerId, planId, slot.slotKey);
      if (existing) {
        // A worker may have created the draft but crashed before closing its
        // ready receipt. Close it now while holding the slot lease.
        const { error: markError } = await admin.rpc("mark_plan_slot_persisted", {
          p_owner: context.ownerId, p_plan: planId, p_slot: slot.slotKey, p_lease: leaseId, p_fence: fence,
        });
        await lease.release().catch(() => undefined);
        if (markError) throw new Error("slot_attempt_save_failed");
        return { status: "exists", item: existing };
      }
      return { status: "claimed", lease };
    },

    async deferRateLimitedSlot(planId, slot) {
      const { data, error } = await admin.rpc("defer_plan_slot_after_rate_limit", {
        p_owner: context.ownerId, p_plan: planId, p_slot: slot.slotKey, p_stage: context.requestedStage,
      });
      if (error || data !== true) throw new Error("slot_defer_failed");
    },

    async queueRequestedSlots(planId, slotKeys) {
      const { error } = await admin.rpc("save_requested_plan_slots", { p_owner: context.ownerId, p_plan: planId, p_slots: slotKeys });
      if (error) throw new Error("plan_request_save_failed");
    },

    async waitingSlotKeys(planId) {
      const { data, error } = await admin.rpc("waiting_requested_plan_slots", { p_owner: context.ownerId, p_plan: planId });
      if (error || !Array.isArray(data)) throw new Error("plan_items_read_failed");
      return data.map(String);
    },

    async awaitSlotItem(planId, slot) {
      const wait = context.slotLeaseWait ?? SLOT_LEASE_WAIT;
      for (let waited = 0; waited <= wait.maxWaitMs; waited += wait.pollMs) {
        const item = await readSlotItem(admin, context.ownerId, planId, slot.slotKey);
        if (item) return item;
        await new Promise((resolve) => setTimeout(resolve, wait.pollMs));
      }
      return null;
    },

    async assertSlotAllowed(slot) {
      await assertPlanChannelAllowed(admin, context.ownerId, slot.channel);
      // Validate local provider configuration before writing a submission receipt.
      if (!context.planningDeps?.provider) createAiProvider();
    },

    async assertStillAuthorized() {
      // Scheduled runs act on the owner's standing authorization, so a pause,
      // downgrade or mode change mid-run stops them. An explicit Replenish is
      // the owner's own request; its paid media and approvals re-check at
      // their own boundaries.
      if (context.trigger !== "scheduled") return;
      await assertAutonomousWorkAllowed(admin, context.ownerId, context.mode, true);
    },
  };
}

async function assertPlanChannelAllowed(admin: AdminClient, ownerId: string, channel: PlanChannel): Promise<void> {
  const { data, error } = await admin.from("businesses").select("automation_plan_channel_opt_outs")
    .eq("owner_user_id", ownerId).maybeSingle();
  if (error || !data) throw new Error("plan_channel_state_unavailable");
  if (normalizeSelectedSocialChannels(data.automation_plan_channel_opt_outs).includes(channel)) throw new Error("plan_channel_opted_out");
}

async function readSlotItem(admin: AdminClient, ownerId: string, planId: string, slotKey: string): Promise<WorkflowItem | null> {
  const { data, error } = await admin.from("mara_drafts")
    .select("id,kind,social_channel,social_format,title,content,content_meta,proposed_publish_at,status,source_plan_item_key,content_version")
    .eq("owner_user_id", ownerId).eq("source_plan_id", planId).eq("source_plan_item_key", slotKey).maybeSingle();
  if (error) throw new Error("plan_items_read_failed");
  return data ? toWorkflowItem(data, { protected: data.status === "approved" }) : null;
}

/** Approves a workflow draft and advances it into Scheduled. */
export async function approveWorkflowItem(
  admin: AdminClient,
  ownerId: string,
  draftId: string,
  approvalOrigin: "user" | "autopilot" = "user",
  expectedContentVersion?: number,
) {
  // approvePostDraft -> syncPostToCalendar -> syncPostToPublishQueue reuses the
  // existing calendar mirror and the existing Instagram publishing queue. No
  // new scheduler exists.
  if (typeof expectedContentVersion !== "number") throw new Error(APPROVAL_CONTENT_CHANGED);
  const view = await approvePostDraft(admin, ownerId, draftId, {
    approvalOrigin,
    expectedContentVersion,
  });
  if (!view) throw new Error("draft_not_found");
  return view;
}

/** Re-syncs an item after an edit without changing its approval state. */
export async function resyncWorkflowItem(admin: AdminClient, ownerId: string, draftId: string) {
  return syncPostToCalendar(admin, ownerId, draftId);
}

async function ensureWorkflowConversation(admin: AdminClient, ownerId: string): Promise<string> {
  const { data: existing } = await admin.from("mara_conversations").select("id")
    .eq("owner_user_id", ownerId).eq("title", WORKFLOW_CONVERSATION_TITLE).limit(1).maybeSingle();
  if (existing?.id) return String(existing.id);
  const { data, error } = await admin.from("mara_conversations")
    .insert({ owner_user_id: ownerId, title: WORKFLOW_CONVERSATION_TITLE }).select("id").single();
  if (error || !data) throw new Error("workflow_conversation_failed");
  return String(data.id);
}

/**
 * Opens the approval card for an item, if one is not already open. Approvals
 * therefore only ever contains items that genuinely still need a decision.
 */
async function ensureApprovalAction(
  admin: AdminClient,
  input: { ownerId: string; conversationId: string; item: WorkflowItem; timeZone: string },
): Promise<void> {
  const { item } = input;
  await ensureWorkflowApprovalCard(admin, input.ownerId, {
    draftId: item.draftId,
    conversationId: input.conversationId,
    concept: item.concept,
    caption: item.caption,
    publishAt: item.publishAt,
    contentType: item.contentType as "post" | "reel" | "story",
    timeZone: input.timeZone,
    approved: item.status === "approved",
  });
}

/**
 * Opens the approval card for one workflow item, if one is not already open.
 * Shared by the rolling workflow and the in-place Marketing Plan actions, so
 * "open a card" has exactly one implementation and re-running anything never
 * creates a second card (stable per-draft idempotency key).
 */
export async function ensureWorkflowApprovalCard(
  admin: AdminClient,
  ownerId: string,
  input: {
    draftId: string;
    conversationId: string;
    concept: string;
    caption: string;
    publishAt: string;
    contentType: "post" | "reel" | "story";
    timeZone: string;
    approved?: boolean;
    productionStatus?: string;
    statusNote?: string;
  },
): Promise<void> {
  // The card shows the draft exactly as stored, read in ONE row read together
  // with its content version, so a confirmation can approve exactly what the
  // owner saw (lib/mara/draft-approval.ts) — never a later edit or media swap.
  const { data: source, error: sourceError } = await admin.from("mara_drafts")
    .select("title,content,proposed_publish_at,content_version")
    .eq("owner_user_id", ownerId).eq("id", input.draftId).maybeSingle();
  if (sourceError || !source) throw new Error("approval_source_unavailable");
  input = {
    ...input,
    concept: String(source.title ?? input.concept),
    caption: String(source.content ?? input.caption),
    publishAt: typeof source.proposed_publish_at === "string" ? source.proposed_publish_at : input.publishAt,
  };
  const contentVersion = Number(source.content_version);
  const { data: open } = await admin.from("mara_pending_actions").select("id,sanitized_arguments,new_value")
    .eq("owner_user_id", ownerId).eq("tool_name", "propose_calendar_item")
    .in("status", ["pending", "failed"]).contains("sanitized_arguments", { sourceDraftId: input.draftId })
    .limit(1).maybeSingle();
  if (open?.id) {
    // Refresh the EXISTING card from the draft source of truth. This makes a
    // retry idempotent and ensures a user never confirms an outdated caption,
    // title or schedule after editing the draft.
    const argumentsValue = (open.sanitized_arguments ?? {}) as Record<string, unknown>;
    const newValue = (open.new_value ?? {}) as Record<string, unknown>;
    const next = {
      ...argumentsValue,
      title: input.concept,
      content: input.caption,
      publishAt: input.publishAt,
      sourceDraftId: input.draftId,
      contentVersion,
    };
    const { error } = await admin.from("mara_pending_actions").update({
      sanitized_arguments: next,
      new_value: { ...newValue, ...next, ...(input.productionStatus ? { productionStatus: input.productionStatus } : {}) },
      status: "pending",
      error_summary: null,
      result_summary: input.statusNote ?? "Draft is ready for your review. Nothing has been scheduled or published.",
      executed_at: null,
    }).eq("id", String(open.id)).eq("owner_user_id", ownerId).in("status", ["pending", "failed"]);
    if (error) throw new Error("approval_refresh_failed");
    return;
  }
  if (input.approved) return;
  const item = {
    draftId: input.draftId,
    concept: input.concept,
    caption: input.caption,
    publishAt: input.publishAt,
    contentType: input.contentType,
  };

  const args = {
    title: item.concept,
    channel: item.contentType === "reel" ? "Reel" : item.contentType === "story" ? "Story" : "Instagram",
    content: item.caption,
    topic: item.concept,
    publishAt: item.publishAt,
    sourceDraftId: item.draftId,
    contentVersion,
    reason: "Part of your rolling Voom content plan.",
  };
  const { error } = await admin.from("mara_pending_actions").insert({
    owner_user_id: ownerId,
    conversation_id: input.conversationId,
    tool_name: "propose_calendar_item",
    sanitized_arguments: args,
    summary: `Approve “${item.concept}” for ${formatLocalTime(item.publishAt, input.timeZone)} on ${localDate(new Date(item.publishAt), input.timeZone)}.`,
    new_value: input.productionStatus ? { ...args, productionStatus: input.productionStatus } : args,
    // Stable per-draft key: re-running the plan never creates a second card.
    idempotency_key: `workflow-approval:${item.draftId}`,
  });
  // A concurrent coordinator/restart may win the same stable key after our
  // read. That is successful idempotent reuse; every other storage failure is
  // surfaced so the run cannot falsely claim an actionable approval exists.
  if (error && error.code !== "23505") throw new Error("approval_create_failed");
}

/** Autopilot parked this item until its generated media exists (rolling-plan holds it without a card). */
export const AUTOPILOT_AWAITING_MEDIA = "autopilot_awaiting_media";

/** True once the draft has its stored image/video. */
export async function draftHasVisual(admin: AdminClient, ownerId: string, draftId: string): Promise<boolean> {
  const { data, error } = await admin.from("post_draft_assets").select("id")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId).eq("status", "uploaded").maybeSingle();
  if (error) throw new Error("workflow_media_read_failed");
  return Boolean(data);
}

/** Records the Autopilot auto-approval in the existing audit trail. */
export async function recordAutoApproval(
  admin: AdminClient,
  input: { ownerId: string; conversationId: string; item: WorkflowItem; checks: string[]; timeZone: string },
): Promise<void> {
  const summary = `Auto-approved by Autopilot after deterministic safety checks and scheduled for ${formatLocalTime(input.item.publishAt, input.timeZone)}.`;
  await admin.from("mara_tool_runs").insert({
    owner_user_id: input.ownerId,
    conversation_id: input.conversationId,
    tool_name: "propose_calendar_item",
    sanitized_arguments: {
      sourceDraftId: input.item.draftId,
      autopilotApproval: { automatic: true, mode: "autopilot", deterministicSafetyChecks: "passed", checks: input.checks },
    },
    status: "succeeded",
    idempotency_key: `workflow-autopilot:${input.item.draftId}`,
    result_summary: summary.slice(0, 1000),
    completed_at: new Date().toISOString(),
  });
  // The locked approval RPC resolves only the snapshots it actually reviewed.
  // Do not bulk-confirm here: a customer may have edited the draft and opened
  // a newer approval card after that transaction committed.
}

/**
 * MARA's content generation for ONE planned slot, isolated from the ports so
 * the planning payload — including the performance context — is directly
 * testable without a network call.
 */
export async function generateWorkflowPlannedContent(input: {
  ownerId?: string;
  businessId?: string;
  business: Record<string, unknown>;
  goal: string;
  cadence: Cadence;
  timeZone: string;
  slot: PlanSlot;
  plannedConcepts: string[];
  performance?: PerformancePlanContext | null;
  /** Verified trend evidence (flag-gated by the caller); null/absent = none. */
  trendOpportunity?: TrendPromptContext | null;
  /** Brand Kit extras (migration 0075); null/absent = prompts unchanged. */
  brandKit?: BrandKitPromptContext | null;
  weeklyNote?: string;
  /** Allows one rewrite when the words do not suit the day they go out. */
  mayRewriteTiming?: boolean;
  /** Set on that rewrite: what was wrong, and the draft to keep. */
  timingCorrection?: { problems: string[]; draft: unknown };
  /** Test seam only; production uses the configured AI provider. */
  provider?: AiProvider;
}): Promise<GeneratedContent> {
  const { slot, business } = input;
  const markets = planMarkets(business);
  if (!isPlanChannelFormat(slot.channel, slot.format)) throw new Error("content_generation_failed");
  const payload = buildPlannedContentPayload({
    business: {
      name: String(business.brand_name ?? "Your business"),
      description: String(business.brand_description ?? "").slice(0, 800),
      industry: String(business.industry ?? ""),
      targetCustomer: arrayText(business.target_customer),
      mainGoal: String(business.main_goal ?? ""),
      brandPersonality: arrayText(business.brand_personality),
    },
    goal: input.goal,
    cadenceLabel: CADENCE_LABELS[input.cadence],
    channel: slot.channel,
    format: slot.format,
    localDate: slot.date,
    localTime: formatLocalTime(slot.publishAt, input.timeZone),
    timezone: input.timeZone,
    publication: { time: publicationTime(slot.publishAt, input.timeZone), seasonalCalendar: seasonalCalendar(slot.date, markets) },
    recentConcepts: input.plannedConcepts,
    performance: input.performance ?? null,
    trendOpportunity: input.trendOpportunity ?? null,
    brandKit: input.brandKit ?? null,
  });
  // One key per generation call: a replacement for a rejected idea, a
  // re-run after a failed save or a trend fallback is a separate paid
  // call and must be recorded, not merged into the slot's first attempt.
  const operationKey = `workflow-plan:${input.businessId ?? input.ownerId}:${slot.channel}:${slot.format}:${slot.publishAt}:${randomUUID()}`;
  try {
    const plan = await (input.provider ?? createAiProvider()).structured({
      messages: [
        { role: "system", content: plannedContentSystemPrompt({ trendEvidence: Boolean(input.trendOpportunity), brandKit: input.brandKit ?? null }) },
        { role: "user", content: JSON.stringify({
          ...payload,
          ...(input.weeklyNote ? { weeklyNote: input.weeklyNote.slice(0, 800) } : {}),
          ...(input.timingCorrection ? { timingCorrection: { instruction: "This draft does not suit scheduledFor. Keep its idea where you can and rewrite only what these problems make untrue.", ...input.timingCorrection } } : {}),
        }) },
      ],
      temperature: 0.7,
      maxTokens: slot.channel === "youtube" && slot.format === "video" ? 2200 : 1500,
      ...(input.ownerId ? { usage: {
        ownerId: input.ownerId,
        businessId: input.businessId ?? null,
        operationKey,
        operationType: "mara_workflow_plan",
        category: "recommendation" as const,
      } } : {}),
      jsonSchema: plannedContentJsonSchema,
      // A transport or 5xx failure can follow provider acceptance. Leave the
      // durable slot attempt uncertain instead of silently submitting again.
      retryUncertain: false,
      parse: (value) => plannedContentSchema.parse(value),
    });
    const timing = {
      date: slot.date, publishAt: slot.publishAt, timeZone: input.timeZone, markets,
      ownerWords: [input.weeklyNote, input.goal, business.brand_name, business.brand_description, business.main_goal, JSON.stringify(input.brandKit ?? "")].filter(Boolean).join(". "),
      ...(input.trendOpportunity ? { confirmedTopic: input.trendOpportunity.topic } : {}),
    };
    plan.hashtags = withoutMistimedTags(plan.hashtags.map((tag) => (tag.startsWith("#") ? tag : `#${tag}`)), timing)
      .map((tag) => (plan.hashtags.includes(tag) ? tag : tag.slice(1)));
    plan.caption = withoutMistimedInlineTags(plan.caption, timing).trim() || plan.caption;
    const script = plan.script.map((line) => line.trim()).filter(Boolean);
    if (slot.channel === "linkedin") {
      if (!plan.caption.trim() || slot.format !== "text" || script.length || plan.description.trim() || plan.visualBrief.trim() || plan.hook.trim()
        || plan.hashtags.length > 3 || composeLinkedInPlanText(plan).length > 3000) throw new ContentRejectedError("linkedin_text_invalid");
    } else if (!plan.visualBrief.trim()) throw new ContentRejectedError("visual_brief_required");
    if (slot.channel === "instagram" && plan.caption.length > 2200) throw new ContentRejectedError("caption_too_long");
    if (slot.channel !== "instagram" && slot.channel !== "linkedin") {
      const minimumBeats = slot.channel === "youtube" && slot.format === "video" ? 4 : 3;
      if (script.length < minimumBeats) throw new ContentRejectedError("native_video_outline_too_thin");
      if (slot.channel === "youtube" && plan.description.trim().length < 20) throw new ContentRejectedError("youtube_description_required");
      if (slot.channel === "youtube" && plan.concept.trim().length > 100) throw new ContentRejectedError("youtube_title_too_long");
      if (slot.channel === "tiktok" && composeSocialVideoCaption({ ...plan, script }).length > 2200) {
        throw new ContentRejectedError("tiktok_caption_too_long");
      }
    }
    if (input.trendOpportunity) {
      const generated = { ...plan, script };
      const { grounded } = checkTrendUsage(generated, input.trendOpportunity);
      const claims = checkTrendGroundedContent(generated, input.trendOpportunity, {
        name: String(business.brand_name ?? "Your business"),
        description: String(business.brand_description ?? ""),
        industry: String(business.industry ?? ""),
        goal: input.goal,
        targetCustomer: Array.isArray(business.target_customer)
          ? business.target_customer.map(String)
          : business.target_customer ? [String(business.target_customer)] : [],
      });
      if (!grounded || !claims.clean) {
        throw new TrendContentRejectedError(
          trendRejectionCode({ topicNamed: grounded, topic: input.trendOpportunity.topic, findings: claims.findings }), operationKey);
      }
    }
    const mistimed = timingProblems([plan.concept, plan.hook, plan.caption, plan.cta, plan.description, ...script, plan.visualBrief], timing);
    const untrue = mistimed.some((item) => item.untrue);
    if (untrue && input.trendOpportunity) {
      throw new TrendContentRejectedError(trendRejectionCode({ topicNamed: true, topic: "", findings: [{ kind: "mistimed", field: "caption" }] }), operationKey);
    }
    if (mistimed.length && input.mayRewriteTiming) {
      try {
        return await generateWorkflowPlannedContent({
          ...input, mayRewriteTiming: false, timingCorrection: { problems: mistimed.map((item) => item.problem), draft: plan },
        });
      } catch (reason) {
        // An awkward greeting is not worth losing a good draft over.
        if (untrue) return rethrow(reason);
      }
    } else if (untrue) throw new ContentRejectedError("mistimed_content");
    return {
      concept: plan.concept,
      hook: plan.hook,
      caption: plan.caption,
      cta: plan.cta,
      hashtags: slot.channel === "instagram" && slot.format === "story" ? [] : plan.hashtags,
      description: plan.description,
      script,
      visualBrief: plan.visualBrief,
    };
  } catch (reason) {
    if (reason instanceof RewriteFailure) throw reason.reason;
    if (reason instanceof AiError && reason.code === "rate_limited") {
      throw Object.assign(new Error("content_rate_limited"), { retryAfterSeconds: reason.retryAfterSeconds });
    }
    if (reason instanceof TrendContentRejectedError) throw reason;
    // Voom's own checks reject an answer that was received: a definite outcome.
    const outcome = reason instanceof AiError ? reason.outcome
      : reason instanceof ContentRejectedError ? "definite" : "uncertain";
    // Preserve the public failure code while retaining safe outcome information
    // for the durable receipt. Unexpected exceptions fail closed as uncertain.
    throw Object.assign(new Error("content_generation_failed"), { outcome });
  }
}

function toWorkflowItem(
  row: Record<string, unknown>,
  options: { protected?: boolean } = {},
): WorkflowItem | null {
  const kind = String(row.kind ?? "");
  const slotKey = String(row.source_plan_item_key ?? "");
  if (!slotKey) return null;
  const keyIdentity = parseWorkflowSlotIdentity(slotKey);
  const kindPair = pairForDraftKind(kind);
  const persistedPair = isPlanChannelFormat(row.social_channel, row.social_format)
    ? { channel: row.social_channel as PlanChannel, format: row.social_format as PlanFormat }
    : null;
  // A composite source key is the immutable assignment. Old date-only keys
  // continue to read the actual persisted pair (or the legacy Instagram kind).
  const pair = keyIdentity?.channel && keyIdentity.format
    ? { channel: keyIdentity.channel, format: keyIdentity.format }
    : persistedPair ?? kindPair;
  if (!pair || !isPlanChannelFormat(pair.channel, pair.format)) return null;
  const contentType: PlannedContentType = pair.channel === "instagram"
    ? pair.format as "post" | "reel" | "story"
    : pair.channel === "linkedin" ? "text" : pair.channel === "youtube" && pair.format === "short" ? "short" : "video";
  return {
    draftId: String(row.id),
    slotKey,
    channel: pair.channel,
    format: pair.format,
    contentType,
    concept: String(row.title ?? ""),
    caption: String(row.content ?? ""),
    publishAt: String(row.proposed_publish_at ?? ""),
    status: String(row.status ?? "draft"),
    protected: options.protected === true,
    ...(row.content_version !== undefined && row.content_version !== null ? { contentVersion: Number(row.content_version) } : {}),
  };
}

function pairForDraftKind(kind: string): { channel: PlanChannel; format: PlanFormat } | null {
  switch (kind) {
    case "instagram_post": return { channel: "instagram", format: "post" };
    case "reel": return { channel: "instagram", format: "reel" };
    case "story": return { channel: "instagram", format: "story" };
    case "tiktok_video": return { channel: "tiktok", format: "video" };
    case "youtube_short": return { channel: "youtube", format: "short" };
    case "youtube_video": return { channel: "youtube", format: "video" };
    case "linkedin_text": return { channel: "linkedin", format: "text" };
    default: return null;
  }
}

function socialDraftKind(channel: PlanChannel, format: PlanFormat): "tiktok_video" | "youtube_short" | "youtube_video" {
  if (channel === "tiktok" && format === "video") return "tiktok_video";
  if (channel === "youtube" && format === "short") return "youtube_short";
  if (channel === "youtube" && format === "video") return "youtube_video";
  throw new Error("social_channel_format_invalid");
}

export function composeSocialVideoCaption(content: GeneratedContent): string {
  const hashtags = content.hashtags.map((tag) => `#${tag.replace(/^#+/, "")}`).join(" ");
  return [content.caption.trim(), content.cta.trim(), hashtags].filter(Boolean).join("\n\n").slice(0, 4000);
}

function arrayText(value: unknown): string {
  return Array.isArray(value) ? value.map(String).join(", ") : String(value ?? "");
}

export type { RollingPlanResult, WorkflowStage };
export type WorkflowAdmin = SupabaseClient;
