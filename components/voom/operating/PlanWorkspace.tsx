"use client";

import { featureVisible } from "@/lib/voom/feature-visibility";
import { OneOffPlanPosts } from "@/components/voom/operating/OneOffPlanPosts";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ModalFoot } from "@/components/voom/ui/Modal";
import { ActionGlyph, type ActionPhase } from "@/components/voom/interaction";
import { useGrowFromCard } from "@/components/voom/interaction/origin";
import { Icon } from "@/components/voom/icons";
import { replenishPlanDescription } from "@/lib/voom/automation";
import { CADENCES, CADENCE_LABELS, DEFAULT_HORIZON_DAYS, type Cadence } from "@/lib/voom/cadence";
import type { PlanRequestProgress, WorkflowSnapshot, WorkflowView } from "@/lib/voom/workflow/read";
import { addDays, formatLocalDate } from "@/lib/voom/timezone";
import { LIBRARY_CALENDAR_HREF } from "@/lib/voom/library-view";
import { WeeklyReview } from "@/components/voom/operating/WeeklyReview";
import { PlanWordsReview, type PlanWordsPrimaryAction } from "@/components/voom/operating/PlanWordsReview";
import { PlanWeeklyNote, type PlanWeeklyNoteStatus } from "@/components/voom/operating/PlanWeeklyNote";
import { planNoteWeek, type PlanWeeklyNote as WeeklyNote } from "@/lib/voom/workflow/weekly-note";
// TEMPORARY: planning-only preview control, dev-flag gated. Remove with
// lib/voom/planning-only-preview.ts when the experiment ends.
import { PlanningOnlyPreviewCard } from "@/components/voom/operating/PlanningOnlyPreview";
import type { PlanReplenishOutcome } from "@/lib/voom/workflow/marketing-plan";
import { QuietState } from "@/components/voom/workspace/ui";
import { PlanAgenda, PlanSummary } from "@/components/voom/operating/PlanAgenda";
import { PlanPostFacts, PlanPostVisual } from "@/components/voom/operating/PlanPostPreview";
import { createPortal } from "react-dom";
import { BTN, ChannelGlyph, PageHeader } from "@/components/voom/redesign/ui";
import { oneOffCreateHref } from "@/lib/voom/create/one-off";
import { channelIdentity } from "@/lib/voom/workflow/presentation";
import { PLAN_GROUPS, isInProgress, planPostGroup, planSummary, zoneName, zoneNameWithOffset, type PlanPostGroup } from "@/lib/voom/plan-view";
import { cx } from "@/lib/voom/cx";
import { createPlanAttentionReader, type PlanAttention } from "@/lib/voom/plan-attention-read";
import { buildAttention, type AttentionDecision, type AttentionPlanItem } from "@/lib/voom/attention";
import { WaitingMessage } from "@/components/voom/feedback/Waiting";
import { isActiveMediaStatus } from "@/lib/voom/workflow/state";
import { DialogBoundary } from "@/lib/voom/dialog-boundary";

/**
 * The preview control is a developer/test-only affordance. It stays available
 * for the current controlled workflow testing, but normal production users
 * never see it unless NEXT_PUBLIC_ENABLE_PLANNING_PREVIEW=1 is set.
 */
const EMPTY_DECISIONS: AttentionDecision[] = [];
const EMPTY_PLAN_FACTS: AttentionPlanItem[] = [];

const SHOW_PLANNING_PREVIEW = process.env.NEXT_PUBLIC_ENABLE_PLANNING_PREVIEW === "1";

/** The truthful readiness of one channel's provider connection, read server-side. */
export interface ChannelReadiness {
  channel: "instagram" | "tiktok" | "youtube" | "linkedin";
  connected: boolean;
  configured: boolean;
}

/**
 * The Marketing Plan is the strategy surface: Voom's plan for the next seven
 * days — which platform, which native format, which concept, what each piece
 * is for, and exactly how far along it is.
 *
 * It renders the real rolling horizon of executable workflow items — the same
 * items Today, Approvals, the Content Calendar and the publishing queue act on.
 * Every value comes from the existing authoritative read models:
 *   - `snapshot` — `marketingPlanSnapshot(loadWorkflowSnapshot(...))`
 *     (only the current rolling horizon is shown, exactly as before),
 *   - `uncoveredDates` — the coordinator's own `gaps[].date` evaluation,
 *   - `channelReadiness` — the existing per-provider connection rows.
 * Nothing here recomputes coverage, cadence, channel assignment or state.
 */
export function PlanWorkspace({
  initial,
  initialWeeklyNote = null,
  ownerId = "",
  uncoveredDates = [],
  channelReadiness = [],
  attentionDecisions = EMPTY_DECISIONS,
  attentionOutsideHorizon = EMPTY_PLAN_FACTS,
  campaignsInUse = false,
}: {
  initial: WorkflowSnapshot;
  initialWeeklyNote?: WeeklyNote | null;
  ownerId?: string;
  /** Open/failed decision cards (no content), from the shared attention read. */
  attentionDecisions?: AttentionDecision[];
  /** Current workflow items outside this 7-day view, so counts match every other surface. */
  attentionOutsideHorizon?: AttentionPlanItem[];
  /** The coordinator's authoritative uncovered local dates inside the horizon. */
  uncoveredDates?: string[];
  /** Existing connection truth per selected social channel (never assumed). */
  channelReadiness?: ChannelReadiness[];
  /** This owner already has campaign records (discovery only; see discovery-usage.ts). */
  campaignsInUse?: boolean;
}) {
  const [workspace, setWorkspace] = useState<{ ownerId: string; snapshot: WorkflowSnapshot; counts: PlanAttention["counts"] | null }>({ ownerId, snapshot: initial, counts: null });
  const snapshot = workspace.ownerId === ownerId ? workspace.snapshot : initial;
  const [attentionPending, setAttentionPending] = useState(false);
  const [attentionError, setAttentionError] = useState("");
  const reader = useMemo(() => createPlanAttentionReader(ownerId, data => setWorkspace({ ...data, ownerId }), (pending, message) => {
    setAttentionPending(pending); setAttentionError(message);
  }, fetch), [ownerId]);
  const previousProps = useRef({ initial, attentionDecisions, attentionOutsideHorizon });
  useEffect(() => { reader.activate(); return () => reader.dispose(); }, [reader]);
  useEffect(() => {
    const previous = previousProps.current;
    previousProps.current = { initial, attentionDecisions, attentionOutsideHorizon };
    // A late RSC render is a signal to READ again, never a payload to apply.
    if (previous.initial !== initial || previous.attentionDecisions !== attentionDecisions || previous.attentionOutsideHorizon !== attentionOutsideHorizon) void reader.refresh();
  }, [initial, attentionDecisions, attentionOutsideHorizon, reader]);
  useEffect(() => {
    const changed = () => { void reader.refresh(); };
    window.addEventListener("voom:data-changed", changed);
    return () => window.removeEventListener("voom:data-changed", changed);
  }, [reader]);
  const [cadence, setCadence] = useState<Cadence>(initial.cadence);
  const [busy, setBusy] = useState(false);
  const [noteState, setNoteState] = useState<{ownerId: string; week: string | null} | null>(null);
  const noteReady = noteState?.ownerId === ownerId ? noteState.week : null;
  const setNoteReady = useCallback((week: string | null) => setNoteState({ownerId, week}), [ownerId]);
  const noteWeek = planNoteWeek(snapshot.today);
  const [noteStatusState, setNoteStatusState] = useState<{ownerId: string; week: string; status: PlanWeeklyNoteStatus} | null>(null);
  const noteStatus = noteStatusState?.ownerId === ownerId && noteStatusState.week === noteWeek ? noteStatusState.status : "loading";
  const setNoteStatus = useCallback((status: PlanWeeklyNoteStatus) => setNoteStatusState({ownerId, week: noteWeek, status}), [noteWeek, ownerId]);
  const [error, setError] = useState("");
  const [retryExhaustedAvailable, setRetryExhaustedAvailable] = useState(false);
  // AI Media Spend Control: the truthful reason a run left items waiting for
  // media (automatic generation off, or the month's budget reached).
  const [spendNotice, setSpendNotice] = useState("");
  const [outcome, setOutcome] = useState<PlanReplenishOutcome | null>(null);

  const refresh = useCallback((_next?: WorkflowSnapshot, passive = false) => { void reader.refresh(passive); }, [reader]);

  async function build(next: Cadence, retryExhausted = false) {
    if (!noteReady || noteReady !== noteWeek) return;
    reader.invalidate();
    setBusy(true); setError(""); setSpendNotice(""); setOutcome(null);
    try {
      const response = await fetch("/api/plan", {
        method: "POST", headers: { "Content-Type": "application/json", "X-VOOM-Owner": ownerId }, body: JSON.stringify({ cadence: next, stage: "planning_only", weeklyNoteWeek: noteReady, ...(retryExhausted ? { retryExhausted: true } : {}) }),
      });
      const body = await response.json() as {
        snapshot?: WorkflowSnapshot;
        outcome?: PlanReplenishOutcome;
        error?: string;
        mediaSpendNotice?: string | null;
        retryExhaustedAvailable?: boolean;
      };
      if (!reader.alive()) return;
      const authoritativeOutcome = body.outcome ?? {
        state: "failed", added: 0, horizonStart: null, horizonEnd: null, addedChannelFormats: [],
      } satisfies PlanReplenishOutcome;
      setOutcome(authoritativeOutcome);
      setRetryExhaustedAvailable(body.retryExhaustedAvailable === true);
      if (response.ok && body.snapshot && authoritativeOutcome.state !== "failed") {
        refresh();
        setCadence(body.snapshot.cadence);
        setSpendNotice(body.mediaSpendNotice ?? "");
        window.dispatchEvent(new Event("voom:data-changed"));
      } else if (authoritativeOutcome.state === "failed") {
        // A partially saved run returns the authoritative snapshot: show the
        // items that were kept alongside the truthful error.
        if (body.snapshot) refresh();
        setError(body.error ?? "Your existing plan hasn't been changed. Try again.");
      }
    } catch {
      if (!reader.alive()) return;
      setOutcome({ state: "failed", added: 0, horizonStart: null, horizonEnd: null, addedChannelFormats: [] });
      setError("Your existing plan hasn't been changed. Try again.");
    } finally {
      if (reader.alive()) { setBusy(false); void reader.refresh(); }
    }
  }

  // MARA finishes a requested week by herself; follow along while this tab is open.
  const planning = snapshot.planning;
  const planningNow = Boolean(planning && planning.remaining > 0);
  useEffect(() => {
    if (!planningNow || busy) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void reader.refresh(true); }, 15_000);
    return () => clearInterval(timer);
  }, [planningNow, busy, reader]);
  // Each new post also updates the open days and the other counts on the page.
  const remaining = planning?.remaining ?? 0;
  const lastRemaining = useRef(remaining);
  useEffect(() => {
    if (remaining < lastRemaining.current) window.dispatchEvent(new Event("voom:data-changed"));
    lastRemaining.current = remaining;
  }, [remaining]);

  const byDay = useMemo(() => groupByDay(snapshot.items), [snapshot.items]);
  const itemsPerDay = useMemo(() => new Map(byDay.map(([day, items]) => [day, items])), [byDay]);
  const uncovered = useMemo(() => new Set(uncoveredDates), [uncoveredDates]);
  const horizon = useMemo(() => horizonDates(snapshot.today, uncovered, itemsPerDay), [snapshot.today, uncovered, itemsPerDay]);
  const mix = useMemo(() => mixCounts(snapshot.items), [snapshot.items]);
  // The shared attention model (same definitions as Home, Approvals, the badge
  // and the bell), recomputed from the live plan items after in-place changes.
  const attentionModel = useMemo(() => {
    const live = new Set(snapshot.items.map((item) => item.draftId));
    return buildAttention({
      planItems: [...attentionOutsideHorizon.filter((item) => !live.has(item.draftId)), ...snapshot.items],
      decisions: attentionDecisions,
    });
  }, [snapshot.items, attentionDecisions, attentionOutsideHorizon]);
  const counts = (workspace.ownerId === ownerId ? workspace.counts : null) ?? attentionModel.counts;
  // An approval card for a post whose visual is still being made asks nothing of
  // the owner yet, so the headline counts it with the visuals MARA is preparing.
  const approvalsReady = useMemo(() => {
    const making = new Set(snapshot.items.filter(isInProgress).map((item) => item.draftId));
    return attentionModel.approvals.filter((entry) => !entry.draftId || !making.has(entry.draftId));
  }, [attentionModel, snapshot.items]);
  const notReadyYet = attentionModel.approvals.length - approvalsReady.length;
  const waitingOnYou = Math.max(0, counts.approvals - notReadyYet);
  const needAttention = counts.problems;
  const mediaWaits = counts.mediaWaits + notReadyYet;
  const horizonLabel = `${shortDate(snapshot.today)} – ${shortDate(addDays(snapshot.today, DEFAULT_HORIZON_DAYS - 1))}`;
  const uncoveredInHorizon = horizon.filter((day) => day.uncovered && day.date >= snapshot.today);

  const [channelFilter, setChannelFilter] = useState("all");
  const [groupFilter, setGroupFilter] = useState<PlanPostGroup | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const router = useRouter();
  // Whether a post needs the owner comes only from the shared attention model.
  const needsYou = useMemo(() => new Set([...approvalsReady, ...attentionModel.problems].flatMap((entry) => entry.draftId ? [entry.draftId] : [])), [approvalsReady, attentionModel]);
  const summary = useMemo(() => planSummary(snapshot.items, needsYou), [snapshot.items, needsYou]);
  // A filter whose posts have all moved on stops applying by itself.
  const activeGroup = groupFilter && summary[groupFilter] > 0 ? groupFilter : null;
  const filtered = channelFilter !== "all" || activeGroup !== null;
  const visiblePerDay = new Map([...itemsPerDay].map(([day, items]) => [day, items.filter((item) =>
    (channelFilter === "all" || item.channel === channelFilter)
    && (activeGroup === null || planPostGroup(item, needsYou) === activeGroup))] as const));
  const selected = openId ? snapshot.items.find((item) => item.draftId === openId) ?? null : null;
  const closePlanItem = useCallback(() => setOpenId(null), [setOpenId]);
  const planProgress = derivePlanProgress({
    selectedChannels: snapshot.selectedChannels.length,
    plannedItems: snapshot.items.length,
    attention: needAttention,
    review: waitingOnYou,
    openDays: uncoveredInHorizon.length,
    mediaWaits,
  });
  // After a run reports dates that used every attempt, the one primary action
  // becomes the owner's explicit retry of exactly those dates.
  const planChannels = [...new Set([...snapshot.selectedChannels, ...snapshot.items.map((item) => item.channel)])];
  const retryAvailable = retryExhaustedAvailable || Boolean(planning && planning.retry > 0 && !planning.remaining);
  const progress = planningNow && (planProgress.action === "build" || planProgress.action === "replenish")
    ? { state: "planning", action: "view" as const, description: "MARA is writing the rest of your week." }
    : retryAvailable && planProgress.action !== "settings"
    ? { state: "retry", action: "replenish" as const, description: "Some dates could not be planned after several attempts. Retry them when you're ready." }
    : planProgress;
  const primaryPlans = progress.action === "build" || progress.action === "replenish";
  // Posts that need the owner never block filling the rest of the week: when the
  // main button is about them, Replenish stays available beside it.
  const replenishBeside = !primaryPlans && progress.action !== "settings" && !planningNow
    && (uncoveredInHorizon.length > (planning?.unconfirmed ?? 0) || cadence !== snapshot.cadence);
  const needsSavedNote = primaryPlans || replenishBeside;
  const primaryLabel = busy
    ? "Building…"
    : primaryPlans && noteReady !== noteWeek && noteStatus === "loading"
      ? "Checking note…"
      : progress.action === "settings"
        ? "Choose channels"
        : progress.action === "build"
          ? "Build plan"
          : progress.action === "attention"
            ? "Review issues"
            : progress.action === "review"
              ? "Review posts"
              : progress.action === "view"
                ? "View your week"
                : retryAvailable ? "Retry unplanned dates" : "Replenish plan";
  const noteBlockedHint = !needsSavedNote || noteReady === noteWeek
    ? ""
    : noteStatus === "loading"
      ? "Checking this week’s note…"
      : noteStatus === "error"
        ? "Reload the weekly note before building or replenishing."
        : "Save the weekly note before building or replenishing.";
  // The one way this page starts planning, whichever button is showing.
  const replenish = () => { void build(cadence, retryAvailable); };
  function runPrimaryAction() {
    if (progress.action === "build" || progress.action === "replenish") { replenish(); return; }
    if (progress.action === "settings") { router.push("/app/settings"); return; }
    const entry = progress.action === "attention" ? attentionModel.problems[0]
      : progress.action === "review" ? approvalsReady[0]
        : null;
    if (entry?.draftId && snapshot.items.some((item) => item.draftId === entry.draftId)) {
      setOpenId(entry.draftId);
      return;
    }
    if (entry?.href && entry.href !== "/app/plan") { router.push(entry.href); return; }
    const target = document.getElementById(progress.action === "review" ? "weekly-review" : "plan-week")
      ?? document.getElementById("plan-week");
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
    target?.focus({ preventScroll: true });
  }
  // Track A8a: "Create post" leads to the one Create screen (a post outside the plan).
  const openPost = useCallback((id: string) => setOpenId(id), [setOpenId]);
  const addContent = () => router.push(oneOffCreateHref());

  return (
    <div className="min-w-0" data-plan-progress={progress.state}>
      {attentionError && <p role="alert">{attentionError} <button type="button" onClick={() => void reader.refresh()} className="underline">Retry attention</button></p>}
      {attentionPending && !planningNow && <p role="status" className="text-sm text-text-2">Updating Plan attention…</p>}
      {snapshot.legacySuggestedMode && <div role="status" className="mb-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm text-text">
        Your older setup suggests {snapshot.legacySuggestedMode === "assisted" ? "Assisted" : "Manual"}. Scheduled planning stays off until you confirm a mode. {" "}
        <Link href="/app/automations" className="font-semibold underline">Review automation mode</Link>
      </div>}
      {busy ? <WaitingMessage set="plan" className="mt-1 mb-1" /> : null}
      <PageHeader
        title="Plan"
        subtitle={<><span data-plan-range="" className="block">{horizonLabel} · {zoneName(snapshot.timeZone)}</span><span className="block text-[14px]">{progress.description}</span></>}
        actions={<div className="flex w-full min-w-0 flex-col gap-2 lg:w-auto">
          <div className="flex w-full min-w-0 flex-wrap gap-2 lg:justify-end">
            {progress.action === "settings"
              ? <Link href="/app/settings" data-plan-primary="" className={cx(BTN.primary, "flex-1 whitespace-nowrap sm:flex-none")}><Icon name="settings" size={14} />Choose channels</Link>
              : <button type="button" data-plan-primary="" className={cx(BTN.primary, "flex-1 whitespace-nowrap sm:flex-none")} disabled={busy || (primaryPlans && noteReady !== noteWeek)} aria-describedby={primaryPlans && noteBlockedHint ? "plan-build-hint" : undefined} onClick={runPrimaryAction}><Icon name={progress.action === "build" || progress.action === "replenish" ? "sparkle" : progress.action === "review" || progress.action === "attention" ? "eye" : "cal"} size={14} />{primaryLabel}</button>}
            {replenishBeside && <button type="button" data-plan-replenish="" className={cx(BTN.outline, "flex-1 whitespace-nowrap !px-4 sm:flex-none")} disabled={busy || noteReady !== noteWeek} aria-describedby={noteBlockedHint ? "plan-build-hint" : undefined} onClick={replenish}><Icon name="sparkle" size={14} />Replenish plan</button>}
            <button type="button" data-plan-add="" onClick={addContent} className={cx(BTN.outline, "shrink-0 whitespace-nowrap !px-4")}><Icon name="plus" size={14} />Add post</button>
          </div>
          {noteBlockedHint && <p id="plan-build-hint" role={noteStatus === "error" ? "alert" : "status"} className="text-xs leading-relaxed text-text-2 lg:text-right">{noteBlockedHint}</p>}
        </div>}
      />

      {snapshot.channelReadinessUnavailable && <p role="alert" className="mb-4 rounded-xl border border-amber/35 bg-amber/10 p-4 text-sm">Channel readiness is temporarily unavailable. Your existing plan is still here; new planning will wait until connections can be checked.</p>}

      {/* TEMPORARY: planning-only preview control — dev-flag gated. */}
      {snapshot.selectedChannels.includes("linkedin") && channelReadiness.find((entry) => entry.channel === "linkedin")?.connected === false && (
        <p role="status" className="mb-4 rounded-xl border border-line bg-surface-2 p-4 text-sm text-text-2">
          {snapshot.mode === "manual" ? "LinkedIn ideas can be planned while disconnected." : "Your LinkedIn posts stay in the plan. New ones are added automatically once LinkedIn is connected."} <Link href="/app/linkedin" className="font-semibold underline">Connect LinkedIn</Link> before approving and publishing any LinkedIn text post.
        </p>
      )}

      {SHOW_PLANNING_PREVIEW && <PlanningOnlyPreviewCard className="mb-4" />}

      {/* Every outcome is shown, including "no social channel selected" (2026-10-17
          truthfulness fix): the notice names the channel to connect when the real
          connection rows show one missing. */}
      {planning && planning.remaining > 0 && !busy && <PlanningProgress planning={planning} ready={snapshot.items.length} />}
      {planning && planning.unconfirmed > 0 && !planning.remaining && !busy && <p role="status" data-planning-unconfirmed="" className="mb-4 rounded-2xl border border-line bg-surface px-4 py-3 text-[14px] text-text-2">
        {planning.unconfirmed === 1 ? "One date is" : `${planning.unconfirmed} dates are`} still empty: MARA&rsquo;s answer was lost on the way, and Voom doesn&rsquo;t ask twice by itself. Add your own post, or contact support to have {planning.unconfirmed === 1 ? "it" : "them"} written.
      </p>}
      {outcome && outcome.state !== "in_progress" && !remaining && <div className="relative z-10"><PlanOutcomeNotice outcome={outcome} error={error} readiness={channelReadiness} /></div>}
      {error && !outcome && !remaining && <p role="alert" className="mb-4 rounded-[16px] border border-[var(--red)]/30 bg-[var(--red-soft)] px-4 py-3 text-[14px] text-[var(--red)]">{error}</p>}
      {/* A blocked automatic generation is not an error: the plan and its drafts
          were created, and only the media waits for the owner's decision. */}
      {spendNotice && <p role="status" className="mb-4 rounded-[16px] border border-[var(--amber)]/30 bg-[var(--amber-soft)] px-4 py-3 text-[14px] text-[var(--amber)]">{spendNotice}</p>}

      {snapshot.items.length > 0 && <PlanSummary counts={summary} selected={activeGroup} onSelect={setGroupFilter} />}

      <section id="plan-week" tabIndex={-1} className="voom-card min-w-0 scroll-mt-20 p-3.5 outline-none sm:p-5" aria-labelledby="plan-title">
        <div className="mb-3 flex min-w-0 items-center justify-between gap-3">
          <h2 id="plan-title" className="min-w-0 text-[16px] font-semibold text-text">{activeGroup ? PLAN_GROUPS.find((group) => group.id === activeGroup)!.label : "Next 7 days"}</h2>
          {planChannels.length > 1 && <>
            <label className="sr-only" htmlFor="plan-channel">Channels</label>
            <select id="plan-channel" value={channelFilter} onChange={(event) => setChannelFilter(event.target.value)} className={cx(BTN.field, "min-w-0 max-w-[60%] rounded-full")}>
              <option value="all">All channels</option>
              {planChannels.map((channel) => <option key={channel} value={channel}>{channelIdentity(channel).label}</option>)}
            </select>
          </>}
        </div>
        {!snapshot.items.length ? (
          <QuietState icon="spark" title="Your week will appear here">
            <p>Build your plan to see each day’s posts.</p>
          </QuietState>
        ) : <PlanAgenda days={horizon} itemsPerDay={visiblePerDay} needsYou={needsYou} timeZone={snapshot.timeZone} filtered={filtered} onOpen={openPost} onAdd={addContent} />}
        {uncoveredInHorizon.length > 0 && !filtered && (
          <p className="mt-3 border-t border-line pt-3 text-[13px] leading-relaxed text-text-2">
            {uncoveredInHorizon.length} open day{uncoveredInHorizon.length === 1 ? "" : "s"}: {uncoveredInHorizon.map((day) => day.label).join(", ")}. {planningNow ? "MARA is writing the rest of your week." : <>Replenish lets MARA fill {uncoveredInHorizon.length === 1 ? "it" : "them"}, or add your own post.</>}
          </p>
        )}
      </section>

      {snapshot.selectedChannels.length > 0 && <PlanWeeklyNote key={`${ownerId}:${noteWeek}`} ownerId={ownerId} week={noteWeek} initial={initialWeeklyNote} onReady={setNoteReady} onStatusChange={setNoteStatus} />}
      <WeeklyReview key={ownerId} ownerId={ownerId} snapshot={snapshot} onOpen={openPost} onChanged={() => refresh()} />

      <details className="mt-3 rounded-[16px] border border-line bg-surface px-4 py-3">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-bg"><span>Channels, frequency and plan details</span><Icon name="chevD" size={14} /></summary>
        <div className="mt-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 lg:grid-cols-2">
        <section className="voom-card p-5 sm:p-6" aria-labelledby="plan-mix">
          <h2 id="plan-mix" className="text-[16px] font-semibold text-text">This week’s mix</h2>
          <Link href="/app/settings" className="text-sm font-semibold text-brand underline">Update channel preferences</Link>
          <p className="mt-1 text-[13.5px] text-text-2">{CADENCE_LABELS[snapshot.cadence]} · {describeMix(mix)}</p>
          <ul className="mt-4 space-y-3">
            {(snapshot.selectedChannels.length ? snapshot.selectedChannels : [...new Set(snapshot.items.map((item) => item.channel))]).map((channel) => {
              const count = snapshot.items.filter((item) => item.channel === channel).length;
              const readiness = channelReadiness.find((entry) => entry.channel === channel);
              return (
                <li key={channel} className="flex items-center gap-3 text-[14px]">
                  <ChannelGlyph channel={channel} size={20} />
                  <span className="w-24 shrink-0 text-text">{channelIdentity(channel).label}</span>
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-surface-3"><span className="block h-full rounded-full bg-[linear-gradient(90deg,#8f5cfb,#d062f1)]" style={{ width: `${snapshot.items.length ? (count / snapshot.items.length) * 100 : 0}%` }} /></span>
                  <span className="w-8 text-right font-semibold text-text">{count}</span>
                  {readiness && <span className={cx("w-28 text-right text-[12px]", readiness.connected ? "text-[var(--green)]" : "text-text-3")}>{readiness.connected ? "connected" : readiness.configured ? "not connected" : "not configured"}</span>}
                </li>
              );
            })}
          </ul>
          {channelReadiness.length > 0 && <ReadinessNote readiness={channelReadiness} />}
        </section>

        <section className="voom-card p-5 sm:p-6" aria-labelledby="plan-frequency-title">
          <h2 id="plan-frequency-title" className="text-[16px] font-semibold text-text">Posting frequency</h2>
          <p className="mt-1 text-[13.5px] leading-relaxed text-text-2">{replenishPlanDescription(snapshot.mode)}</p>
          <div id="plan-frequency" className="mt-4 flex flex-wrap gap-2">
            {CADENCES.map((value) => (
              <button key={value} type="button" disabled={busy} onClick={() => setCadence(value)} aria-pressed={value === cadence}
                className={cx("rounded-full border px-3.5 py-1.5 text-[13.5px] font-semibold transition disabled:opacity-50",
                  value === cadence ? "border-transparent voom-create-btn text-white" : "border-line bg-surface text-text-2 hover:border-[var(--brand-line)] hover:text-text")}>
                {CADENCE_LABELS[value]}
              </button>
            ))}
          </div>
          <p className="mt-3 text-[12.5px] leading-relaxed text-text-3">Choose a rhythm, then use the main action above to apply it. It sets how many posts Voom keeps ready for the next seven days; posts already planned for a date are kept, never duplicated.</p>
          {snapshot.planGoal && <p className="mt-3 text-[13px] text-text-2"><b className="font-semibold text-text">Goal:</b> {snapshot.planGoal}</p>}
        </section>
        </div>
        <p className="mt-4 text-sm leading-relaxed text-text-2">
          Times use {zoneNameWithOffset(snapshot.timeZone, null)} ({snapshot.timeZone.replaceAll("_", " ")}). Plan posts also appear in{" "}
          <Link href="/app/today" className="font-semibold underline">Today</Link>,{" "}
          <Link href="/app/approvals" className="font-semibold underline">Approvals</Link> and the{" "}
          <Link href={LIBRARY_CALENDAR_HREF} className="font-semibold underline">Content Calendar</Link>.
        </p>
        {featureVisible("campaigns", campaignsInUse) && <p className="mt-2 text-sm leading-relaxed text-text-2">Email keeps its own cadence in{" "}
          <Link href="/app/campaigns" className="font-semibold underline">Campaigns</Link> and{" "}
          <Link href="/app/automations" className="font-semibold underline">Email Flows</Link>; it never fills a social slot.
        </p>}
      </details>

      <OneOffPlanPosts key={`one-off:${ownerId}`} ownerId={ownerId} timeZone={snapshot.timeZone} />

      {selected && <PlanItemDialog key={`${ownerId}:${selected.draftId}`} item={selected} needsYou={needsYou} ownerId={ownerId} mode={snapshot.mode} timeZone={snapshot.timeZone} onClose={closePlanItem} onChanged={refresh} />}
    </div>
  );
}

type PlanProgressAction = "settings" | "build" | "attention" | "review" | "view" | "replenish";

function derivePlanProgress(input: {
  selectedChannels: number;
  plannedItems: number;
  attention: number;
  review: number;
  openDays: number;
  mediaWaits: number;
}): { state: string; action: PlanProgressAction; description: string } {
  if (!input.selectedChannels) return { state: "setup", action: "settings", description: "Choose where you want to post to get started." };
  if (!input.plannedItems) return { state: "start", action: "build", description: "Add optional context for this week, then build your first plan." };
  if (input.attention) return { state: "attention", action: "attention", description: `${input.attention} post${input.attention === 1 ? "" : "s"} hit a problem. Open ${input.attention === 1 ? "it" : "one"} to choose what to do next.` };
  if (input.review) return { state: "review", action: "review", description: `${input.review} post${input.review === 1 ? " is" : "s are"} ready for your review.` };
  if (input.openDays) return { state: "gaps", action: "replenish", description: `${input.openDays} day${input.openDays === 1 ? " is" : "s are"} open in your plan. Replenish to fill your week.` };
  if (input.mediaWaits) return { state: "media", action: "view", description: `MARA is preparing ${input.mediaWaits === 1 ? "a visual" : `${input.mediaWaits} visuals`}. Your plan stays safe while it works.` };
  return { state: "ready", action: "replenish", description: "Your next seven days are planned. Replenish when you want to add more." };
}

function PlanItemDialog({item,needsYou,ownerId,mode,timeZone,onClose,onChanged}: {
  item:WorkflowView; needsYou:ReadonlySet<string>; ownerId:string; mode:WorkflowSnapshot['mode']; timeZone:string;
  onClose:()=>void; onChanged:(snapshot:WorkflowSnapshot,passive?:boolean)=>void;
}) {
  const titleId=useId();
  const dialogRef=useRef<HTMLDivElement>(null);
  const panelRef=useRef<HTMLDivElement>(null);
  useGrowFromCard(panelRef);
  const keepEditingRef=useRef<HTMLButtonElement>(null);
  const [dirty,setDirty]=useState(false);
  const [confirmClose,setConfirmClose]=useState(false);
  const [primaryAction,setPrimaryAction]=useState<PlanWordsPrimaryAction>(null);
  const setDirtyState=useCallback((value:boolean)=>setDirty(value),[]);
  const setPrimaryActionState=useCallback((value:PlanWordsPrimaryAction)=>setPrimaryAction(value),[]);
  const requestClose=useCallback(()=>{
    if(dirty){setConfirmClose(true);return;}
    onClose();
  },[dirty,onClose]);
  // The sticky footer exists only while it holds a decision, so a short screen
  // keeps its room for the post itself. The close button is always in the header.
  const footer=confirmClose||dirty||primaryAction!==null;
  const primaryPhase:ActionPhase=primaryAction?.label==="Approved"?"done":primaryAction?.label.endsWith("…")?"busy":"idle";
  const sideBySide=item.format!=="text"&&(item.mediaPreviewUrl!==null||isActiveMediaStatus(item.mediaStatus));
  useEffect(()=>{if(confirmClose)keepEditingRef.current?.focus({preventScroll:true});},[confirmClose]);

  // Portalled to the page root: inside the workspace column the dialog sat
  // underneath the phone's bottom navigation, which covered its buttons.
  return createPortal(<DialogBoundary
    rootRef={dialogRef}
    ariaLabelledBy={titleId}
    onRequestClose={requestClose}
    className="voom-portal fixed inset-0 z-[95] grid items-end justify-items-center bg-[rgba(26,31,48,0.35)] pt-6 backdrop-blur-[3px] sm:place-items-center sm:p-4"
  >
    <div ref={panelRef} tabIndex={-1} data-page-scroll-lock-scrollable="" className="max-h-[calc(var(--voom-visual-viewport-height,100dvh)-1.5rem-env(safe-area-inset-top))] w-full min-w-0 max-w-[720px] overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-[22px] border border-line bg-[var(--surface-solid)] text-text shadow-[var(--shadow-lg)] outline-none sm:max-h-[calc(var(--voom-visual-viewport-height,100dvh)-2rem)] sm:rounded-[22px] lg:max-w-[880px]">
      <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line/60 bg-[var(--surface-solid)] px-4 py-3 sm:px-6 sm:py-4">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[12.5px] text-text-2"><ChannelGlyph channel={item.channel} size={16} />{item.contentTypeLabel}</p>
          <h2 id={titleId} tabIndex={-1} className="mt-0.5 line-clamp-2 min-w-0 break-words font-display text-[17px] font-semibold leading-snug tracking-tight text-text">{item.concept}</h2>
        </div>
        <button type="button" onClick={requestClose} aria-label="Close post" data-plan-dialog-close="" className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line bg-surface-2 text-text-2 transition hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"><Icon name="x" size={14} /></button>
      </div>
      <div className={cx("min-w-0 px-4 pt-4 sm:px-6", footer ? "pb-5" : "pb-[calc(1.25rem+env(safe-area-inset-bottom))]")}>
        {confirmClose&&<p role="alert" className="mb-3 rounded-xl border border-[var(--amber)]/35 bg-[var(--amber-soft)] px-3.5 py-2.5 text-sm text-text">Unsaved word changes will be discarded if you close this item. Save them first, or keep editing.</p>}
        <div className={cx("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4", sideBySide && "lg:grid-cols-[300px_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-6")}>
          <div className={cx("min-w-0", sideBySide && "lg:row-span-2")}><PlanPostVisual item={item} onChanged={onChanged} /></div>
          <div className={cx("min-w-0", !sideBySide && "order-first")}><PlanPostFacts item={item} needsYou={needsYou} timeZone={timeZone} /></div>
          <ul className="min-w-0">
            <PlanWordsReview key={`${ownerId}:${item.draftId}`} ownerId={ownerId} item={item} mode={mode} timeZone={timeZone} onChanged={onChanged} onDirtyChange={setDirtyState} onPrimaryAction={setPrimaryActionState} />
          </ul>
        </div>
      </div>
      {footer && <ModalFoot className="gap-2 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:justify-between sm:px-6 sm:pb-3">
        <p className="text-[13px] leading-snug text-text-2">{dirty?'You have unsaved changes.':primaryAction?.label==='Confirm words only'?'This confirms the words. You approve the post later.':primaryAction?.label==='Approved'?'Approved. Updating your plan…':item.approvalGranted?'Approved. It still needs to go on the schedule.':'Nothing is posted until you approve it.'}</p>
        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row">
          {confirmClose?<>
            <button ref={keepEditingRef} type="button" className={cx(BTN.quiet,'w-full sm:w-auto')} onClick={()=>setConfirmClose(false)}>Keep editing</button>
            <button type="button" className="voom-plan-item-discard inline-flex min-h-11 w-full items-center justify-center rounded-full border px-5 text-sm font-semibold transition hover:brightness-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-bg sm:w-auto" onClick={onClose}>Discard changes</button>
          </>:primaryAction&&<button type="button" className={cx(BTN.primary,'w-full sm:w-auto')} disabled={primaryAction.disabled} aria-busy={primaryPhase==="busy"||undefined} onClick={primaryAction.onClick}><ActionGlyph phase={primaryPhase}/>{primaryAction.label}</button>}
        </div>
      </ModalFoot>}
    </div>
  </DialogBoundary>, document.body);
}

function ReadinessNote({ readiness }: { readiness: ChannelReadiness[] }) {
  const gaps = readiness.filter((entry) => !entry.connected);
  if (gaps.length === 0) return <p className="mt-2 text-[11.5px] leading-relaxed text-text-3">Every planned social channel has a live provider connection, so approved items can publish.</p>;
  return <p className="mt-2 text-[11.5px] leading-relaxed text-text-3">
    {gaps.map((entry) => channelIdentity(entry.channel).label).join(", ")} {gaps.length === 1 ? "is" : "are"} not connected, so {gaps.length === 1 ? "its" : "their"} items keep planning here but cannot publish until you connect {gaps.length === 1 ? "it" : "them"} in{" "}
    <Link href="/app/connections" className="font-semibold text-brand hover:underline">Connections</Link>. Approved items are never queued for a provider that is not connected.
  </p>;
}

/**
 * The truthful result of one "Build plan" click. Exported so it can be
 * rendered on its own in tests; the workspace renders it with the server's
 * authoritative outcome and the real per-channel connection readiness.
 */
/** The truthful middle of a requested week: what is saved, and what MARA is still writing. */
export function PlanningProgress({ planning, ready }: { planning: PlanRequestProgress; ready: number }) {
  const total = ready + planning.remaining;
  return <div role="status" data-planning-progress="" className="mb-4 rounded-2xl border border-line bg-surface px-4 py-3 text-[14px] text-text-2">
    <p className="font-semibold text-text">MARA is planning your week</p>
    <p className="mt-0.5">{ready} of {total} posts ready. The rest usually take a few minutes, longer when MARA is busy. You can leave this page.</p>
    <div role="progressbar" aria-label="Posts ready" aria-valuemin={0} aria-valuemax={total} aria-valuenow={ready} className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
      <span className="block h-full rounded-full bg-brand transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(ready / total) * 100}%` }} />
    </div>
  </div>;
}

export function PlanOutcomeNotice({ outcome, error, readiness = [] }: { outcome: PlanReplenishOutcome; error: string; readiness?: ChannelReadiness[] }) {
  if (outcome.state === "failed") return <div role="alert" className="mb-3.5 rounded-2xl border border-red/35 bg-red/10 px-4 py-3 text-[13px] text-red">
    <p className="font-semibold">{"We couldn't replenish your plan"}</p>
    <p>{error || "Your existing plan hasn't been changed. Try again."}</p>
  </div>;
  if (outcome.state === "no_supported_social_channels_selected") {
    // The server planned nothing because no social channel is selected. Say
    // so, and name the next step — including the channel that still needs
    // connecting, read from the real connection rows, never assumed.
    const unconnected = readiness.find((entry) => !entry.connected);
    return <div role="alert" className="mb-3.5 rounded-2xl border border-amber/35 bg-amber/10 px-4 py-3 text-[13px] text-amber">
      <p className="font-semibold">Nothing was planned: no social channel is selected</p>
      <p className="text-text-2">
        Choose Instagram, TikTok or YouTube in{" "}
        <Link href="/app/settings" className="font-semibold underline">Settings</Link>, then build the plan again.
        {unconnected && <> Connect {channelIdentity(unconnected.channel).label} first in{" "}
          <Link href="/app/connections" className="font-semibold underline">Connections</Link> so approved posts can publish.</>}
      </p>
    </div>;
  }
  if (outcome.state === "no_connected_social_channels") return <div role="alert" className="mb-3.5 rounded-2xl border border-amber/35 bg-amber/10 px-4 py-3 text-[13px] text-amber">
    <p className="font-semibold">Nothing new was planned: none of your channels is connected</p>
    <p className="text-text-2">
      Any posts already in your plan are still here. Connect a channel in{" "}
      <Link href="/app/connections" className="font-semibold underline">Connections</Link>, then build the plan again.
    </p>
  </div>;
  if (outcome.state === "already_up_to_date") return <div role="status" className="mb-3.5 rounded-2xl border border-green/35 bg-green/10 px-4 py-3 text-[13px] text-green">
    <p className="font-semibold">Your marketing plan is already up to date</p>
    <p>You have complete marketing coverage{outcome.horizonEnd ? ` through ${formatLocalDate(outcome.horizonEnd)}` : " for the next 7 days"}. {"Voom will add more content when it's needed."}</p>
  </div>;
  if (outcome.state === "added") return <div role="status" className="mb-3.5 rounded-2xl border border-green/35 bg-green/10 px-4 py-3 text-[13px] text-green">
    <p className="font-semibold">Your plan is ready ✓</p>
    <p>Added {outcome.added} recommendation{outcome.added === 1 ? "" : "s"} for the next 7 days.</p>
    {outcome.addedChannelFormats.length > 0 && <p className="mt-1 text-xs">{outcome.addedChannelFormats.join(" · ")}</p>}
  </div>;
  return null;
}

/** The real dates of the rolling horizon, annotated from authoritative reads only. */
function horizonDates(today: string, uncovered: Set<string>, itemsPerDay: Map<string, WorkflowView[]>) {
  const horizon = Array.from({ length: DEFAULT_HORIZON_DAYS }, (_, index) => addDays(today, index));
  // A post rescheduled outside the seven days stays visible under its own date.
  return [...new Set([...horizon, ...itemsPerDay.keys()])].filter(Boolean).sort().map((date) => {
    return {
      date,
      label: shortDate(date),
      weekday: new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" }).format(new Date(`${date}T12:00:00Z`)),
      isToday: date === today,
      uncovered: uncovered.has(date),
    };
  });
}

function groupByDay(items: WorkflowView[]): [string, WorkflowView[]][] {
  const map = new Map<string, WorkflowView[]>();
  for (const item of items) {
    const key = item.localDate || item.slotDate;
    map.set(key, [...(map.get(key) ?? []), item]);
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** The native mix of the plan — one entry per real channel/format pair. */
function mixCounts(items: WorkflowView[]): { key: string; channel: string; format: string; count: number }[] {
  const map = new Map<string, { key: string; channel: string; format: string; count: number }>();
  for (const item of items) {
    const key = `${item.channel}:${item.format}`;
    const existing = map.get(key);
    map.set(key, existing ? { ...existing, count: existing.count + 1 } : { key, channel: item.channel, format: item.format, count: 1 });
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

function describeMix(mix: { count: number; channel: string; format: string }[]): string {
  if (!mix.length) return "no content yet";
  return mix.map((entry) => `${entry.count} ${channelIdentity(entry.channel).label} ${formatWord(entry.format)}${entry.count === 1 ? "" : "s"}`).join(" · ");
}

function formatWord(format: string): string {
  if (format === "text") return "Text Post";
  if (format === "post") return "Post";
  if (format === "reel") return "Reel";
  if (format === "story") return "Story";
  if (format === "short") return "Short";
  return "Video";
}

function shortDate(date: string): string {
  return formatLocalDate(date).replace(/\s+\d{4}$/, "");
}
