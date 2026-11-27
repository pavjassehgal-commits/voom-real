import type { SocialCalendarItemView } from "@/lib/social/server-drafts";
import type { ScheduledPost } from "./today-schedule";
import type { WorkflowView } from "./workflow/read";
import { requiresApproval } from "./workflow/state";
import { type SavedCalendarEntry, type StandaloneCalendarItem } from "./calendar-standalone-view";

export type CalendarEvent =
  | { type: "workflow"; item: WorkflowView; scheduled?: boolean }
  | { type: "social"; item: SocialCalendarItemView; scheduled?: boolean }
  | { type: "scheduled"; item: ScheduledPost }
  | { type: "standalone"; item: StandaloneCalendarItem; scheduled?: boolean }
  | { type: "saved"; item: SavedCalendarEntry };

/**
 * Join by draft before grouping by local date. A job's execution time wins over a proposed time.
 *
 * Precedence for one draft id: active-plan workflow item, then native social
 * draft, then standalone draft. Saved calendar entries carry their own
 * `calendar:<id>` identity. A standalone item becomes "Scheduled" ONLY when the
 * eligible scheduled-job read returned a job for that same draft.
 */
export function calendarByDate(
  items: WorkflowView[],
  social: SocialCalendarItemView[],
  scheduled: ScheduledPost[],
  filter: string,
  standalone: StandaloneCalendarItem[] = [],
  saved: SavedCalendarEntry[] = [],
) {
  const events = new Map<string, CalendarEvent>();
  for (const item of standalone) events.set(item.draftId, { type: "standalone", item });
  for (const item of social) events.set(item.draftId, { type: "social", item });
  for (const item of items) events.set(item.draftId, { type: "workflow", item });
  for (const entry of saved) if (!events.has(entry.draftId)) events.set(entry.draftId, { type: "saved", item: entry });
  for (const job of scheduled) {
    const existing = events.get(job.draftId);
    const time = { localDate: job.localDate, localTime: job.localTime, dayLabel: job.dayLabel };
    if (existing?.type === "workflow" && existing.item.status === "scheduled") {
      events.set(job.draftId, { ...existing, scheduled: true, item: { ...existing.item, ...time, publishAt: job.publishAt } });
    } else if (existing?.type === "social" && existing.item.queueStatus === "scheduled") {
      events.set(job.draftId, { ...existing, scheduled: true, item: { ...existing.item, ...time, scheduledAt: job.publishAt } });
    } else if (existing?.type === "standalone" && existing.item.state === "queued_unconfirmed") {
      const label = { statusLabel: "Scheduled", chipStatus: "scheduled" };
      events.set(job.draftId, { ...existing, scheduled: true, item: { ...existing.item, ...time, ...label, publishAt: job.publishAt } });
    } else if (!existing) {
      events.set(job.draftId, { type: "scheduled", item: job });
    }
  }
  const dates = new Map<string, CalendarEvent[]>();
  for (const event of events.values()) {
    if (filter !== "All" && event.item.contentTypeLabel !== filter) continue;
    const day = dates.get(event.item.localDate) ?? [];
    day.push(event);
    dates.set(event.item.localDate, day);
  }
  const instant = (event: CalendarEvent) => Date.parse(event.type === "social" ? event.item.scheduledAt : event.item.publishAt);
  for (const day of dates.values()) day.sort((a, b) => instant(a) - instant(b));
  return dates;
}

export function calendarNeedsApproval(event: CalendarEvent) {
  return event.type === "workflow" && requiresApproval(event.item.status);
}

export function calendarSummary(events: CalendarEvent[]) {
  return {
    total: events.length,
    scheduled: events.filter((event) => event.type === "scheduled" || (event.type !== "saved" && event.scheduled)).length,
    approval: events.filter(calendarNeedsApproval).length,
  };
}
