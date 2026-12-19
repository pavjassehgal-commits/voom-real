import { addDays, formatLocalDate } from "./timezone.ts";
import { LIBRARY_CALENDAR_HREF } from "./library-view.ts";

export type TodayItem = {
  draftId: string;
  slotDate: string;
  localDate: string;
  status: string;
  connectionIssue?: string | null;
  channelLabel: string;
  contentTypeLabel: string;
  concept: string;
  localTime: string;
  dayLabel?: string;
  statusLabel?: string;
  mediaPreviewUrl?: string | null;
  caption?: string;
  publishingJobKey?: string;
  publishAt?: string;
  calendarItemId?: string | null;
};

export type TodaySnapshotInput<T extends TodayItem = TodayItem> = {
  today: string;
  planValidUntil: string | null;
  items: T[];
};

export type TodaySummaryInput<T extends TodayItem = TodayItem> = {
  needsApproval: T[];
  pendingDecisionCount?: number;
  /** Shared attention model counts (Home, Plan, Approvals, badge and bell agree). */
  problemCount?: number;
  mediaWaitCount?: number;
  needsPreparation?: T[];
  waitingForMedia: T[];
  failed: T[];
  missed: T[];
  next: T | null;
};

export type TodayCoordinatorInput = {
  gaps: { date: string }[];
  needs: { type: string; title: string; description: string }[];
  state?: {
    commitments: {
      id: string;
      sourceId: string;
      channel: string;
      title: string;
      localDate: string;
      localTime: string;
      status: string;
    }[];
  };
} | null;

export type TodayCoverageDay = {
  date: string;
  label: string;
  /** Short weekday ("Mon") and month-day ("Oct 5") for the week strip. */
  weekday: string;
  monthDay: string;
  dayNumber: string;
  items: TodayItem[];
  scheduledItems: TodayItem[];
  covered: boolean;
};

/**
 * Presentation-only projection over the existing workflow/coordinator truth.
 * It never creates a second definition of a commitment or mutates workflow
 * state: a covered day is simply a day with a real shared-snapshot item.
 */
export function buildTodayView<T extends TodayItem>(
  snapshot: TodaySnapshotInput<T>,
  summary: TodaySummaryInput<T>,
  coordinator: TodayCoordinatorInput,
  scheduledJobs: TodayItem[] = [],
) {
  const snapshotIds = new Set(snapshot.items.flatMap((item) => [item.draftId, ...(item.calendarItemId ? [item.calendarItemId] : [])]));
  const commitmentItems: TodayItem[] = (coordinator?.state?.commitments ?? [])
    .filter((commitment) => commitment.channel !== "email" && !snapshotIds.has(commitment.sourceId) && !snapshotIds.has(commitment.id))
    .map((commitment) => ({
      draftId: commitment.id || commitment.sourceId,
      slotDate: commitment.localDate,
      localDate: commitment.localDate,
      status: commitment.status,
      channelLabel: channelLabel(commitment.channel),
      contentTypeLabel: formatLabel(commitment.channel),
      concept: commitment.title,
      localTime: commitment.localTime,
      dayLabel: commitment.localDate === snapshot.today ? "Today" : undefined,
      statusLabel: statusLabel(commitment.status),
      mediaPreviewUrl: null,
    }));
  const allCommitments: TodayItem[] = [...snapshot.items, ...commitmentItems];
  const seenJobs = new Set<string>();
  const scheduled = scheduledJobs.filter(item => {
    if (!item.publishingJobKey || item.status !== "scheduled" || seenJobs.has(item.draftId)) return false;
    seenJobs.add(item.draftId);
    return true;
  });
  const days: TodayCoverageDay[] = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(snapshot.today, index);
    const items = allCommitments.filter((item) => item.slotDate === date || item.localDate === date);
    return {
      date,
      label: new Intl.DateTimeFormat("en-AE", { timeZone: "UTC", weekday: "narrow" }).format(new Date(`${date}T12:00:00Z`)),
      weekday: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(new Date(`${date}T12:00:00Z`)),
      monthDay: new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`)),
      dayNumber: String(Number(date.slice(-2))),
      items,
      scheduledItems: scheduled.filter(item => item.localDate === date),
      covered: items.length > 0,
    };
  });

  const openGaps = coordinator?.gaps.length ?? null;
  const coverageEnd = snapshot.planValidUntil ?? days.at(-1)?.date ?? snapshot.today;
  const coverage = allCommitments.length > 0 && openGaps === 0
    ? { state: "covered" as const, title: `Your marketing is covered through ${shortDate(coverageEnd)}.`, detail: "Your rolling plan has no uncovered social slots." }
    : openGaps !== null && openGaps > 0
      ? { state: "gaps" as const, title: `${openGaps} marketing slot${openGaps === 1 ? " needs" : "s need"} coverage.`, detail: "Open Marketing Plan to review the uncovered dates." }
      : allCommitments.length > 0
        ? { state: "active" as const, title: "Your marketing plan is in motion.", detail: `Voom is tracking commitments through ${shortDate(coverageEnd)}.` }
        : { state: "empty" as const, title: "Your marketing plan is ready when you are.", detail: "Choose your channels and build the next seven days." };

  const pendingDecisions = summary.pendingDecisionCount ?? summary.needsApproval.length;
  const problems = summary.problemCount ?? summary.failed.length;
  const mediaWaits = summary.mediaWaitCount ?? summary.waitingForMedia.length;
  const attention = summary.missed.length
    ? { state: "action" as const, title: "A scheduled time was missed", detail: `${summary.missed.length} item${summary.missed.length === 1 ? " needs" : "s need"} to be posted now or rescheduled.`, href: LIBRARY_CALENDAR_HREF }
    : problems
      ? { state: "action" as const, title: "Something needs attention", detail: `${problems} item${problems === 1 ? " stopped" : "s stopped"} safely and can be reviewed.`, href: LIBRARY_CALENDAR_HREF }
      : mediaWaits
        ? { state: "action" as const, title: "Media is not ready", detail: `${mediaWaits} scheduled item${mediaWaits === 1 ? " is" : "s are"} safely held until its visual is ready.`, href: LIBRARY_CALENDAR_HREF }
        : summary.needsPreparation?.some(item => item.connectionIssue === "expired")
          ? { state: "action" as const, title: "Instagram connection expired", detail: "Reconnect Instagram before publishing. Approved content and saved jobs are unchanged; review their time and status after reconnecting.", href: "/app/instagram" }
        : summary.needsPreparation?.length
          ? { state: "action" as const, title: "Content needs preparation", detail: `${summary.needsPreparation.length} item${summary.needsPreparation.length === 1 ? " needs" : "s need"} media, connection or scheduling. Open the plan for the next step.`, href: "/app/plan" }
        : pendingDecisions
          ? { state: "action" as const, title: `${pendingDecisions} item${pendingDecisions === 1 ? " needs" : "s need"} your approval`, detail: "Open Approvals to review the pending decisions.", href: "/app/approvals" }
          : { state: "clear" as const, title: "You’re all caught up.", detail: "Nothing needs your attention right now.", href: "/app/plan" };

  const coordinatorInsight = coordinator?.needs.find((need) => !["nothing_needed", "pending_approval", "content_calendar_gap"].includes(need.type)) ?? null;

  const scheduledNext = scheduled
    .filter((item) => item.localDate >= snapshot.today)
    .sort((a, b) => (a.publishAt ?? `${a.localDate} ${a.localTime}`).localeCompare(b.publishAt ?? `${b.localDate} ${b.localTime}`))[0] ?? null;

  // Facts the shared attention model does not count (owner can still act on
  // them): shown on Home as separate notices, never added to "Needs you".
  const preparation = {
    count: summary.needsPreparation?.length ?? 0,
    connectionExpired: summary.needsPreparation?.some(item => item.connectionIssue === "expired") ?? false,
  };

  return { days, coverage, attention, preparation, next: summary.next?.status === "publishing" ? summary.next : scheduledNext, coordinatorInsight };
}

function shortDate(date: string) {
  return formatLocalDate(date).replace(/\s+\d{4}$/, "");
}

function channelLabel(channel: string) {
  if (channel.startsWith("instagram_")) return "Instagram";
  if (channel.startsWith("tiktok_")) return "TikTok";
  if (channel.startsWith("youtube_")) return "YouTube";
  if (channel.startsWith("linkedin_")) return "LinkedIn";
  return "Social";
}

function formatLabel(channel: string) {
  if (channel === "instagram_post") return "Post";
  if (channel === "instagram_reel") return "Reel";
  if (channel === "instagram_story") return "Story";
  if (channel === "youtube_short") return "Short";
  if (channel === "linkedin_text") return "Post";
  return "Video";
}

function statusLabel(status: string) {
  return status.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}
