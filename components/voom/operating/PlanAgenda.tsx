"use client";

import { Icon } from "@/components/voom/icons";
import { ChannelGlyph, StatusChip } from "@/components/voom/redesign/ui";
import { PlanThumb } from "@/components/voom/operating/PlanMedia";
import { cx } from "@/lib/voom/cx";
import { rememberOrigin } from "@/components/voom/interaction/origin";
import { PLAN_GROUPS, planPostGroup, planPostLabel, planPostTone, zoneName, type PlanPostGroup } from "@/lib/voom/plan-view";
import type { WorkflowView } from "@/lib/voom/workflow/read";

export type AgendaDay = { date: string; label: string; weekday: string; isToday: boolean; uncovered: boolean };

const DOT: Record<PlanPostGroup, string> = {
  needs: "bg-[var(--amber)]", progress: "bg-[var(--brand)]", scheduled: "bg-[var(--blue)]", published: "bg-[var(--green)]", open: "bg-text-3",
};

/** What the week adds up to. Each count is also a filter for the list below it. */
export function PlanSummary({ counts, selected, onSelect }: {
  counts: Record<PlanPostGroup, number>; selected: PlanPostGroup | null; onSelect: (group: PlanPostGroup | null) => void;
}) {
  return (
    <div role="group" aria-label="Posts this week by status" data-plan-summary="" className="mb-4 flex min-w-0 flex-wrap gap-1.5 sm:gap-2">
      {PLAN_GROUPS.filter((group) => counts[group.id] > 0).map((group) => (
        <button key={group.id} type="button" data-plan-count={group.id} aria-pressed={selected === group.id}
          onClick={() => onSelect(selected === group.id ? null : group.id)}
          className={cx("flex min-h-14 min-w-[66px] flex-1 flex-col items-center justify-center rounded-[14px] border px-0.5 text-[11.5px] font-medium sm:min-h-11 sm:flex-none sm:flex-row sm:gap-2 sm:rounded-full sm:px-3.5 sm:text-[13.5px] text-text transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
            selected === group.id ? "border-[var(--brand)] bg-[var(--brand-soft)]" : "border-line bg-surface hover:border-[var(--brand-line)]")}>
          <span className="inline-flex items-center gap-1.5 text-[16px] font-bold leading-tight sm:gap-2 sm:text-[13.5px]"><span aria-hidden="true" className={cx("h-2 w-2 shrink-0 rounded-full", DOT[group.id])} />{counts[group.id]}</span>{" "}
          <span className="whitespace-nowrap">{group.label}</span>
        </button>
      ))}
    </div>
  );
}

/** The next seven days as one short list: a line per empty day, a compact card per post. */
export function PlanAgenda({ days, itemsPerDay, needsYou, timeZone, filtered, onOpen, onAdd }: {
  days: AgendaDay[]; itemsPerDay: Map<string, WorkflowView[]>; needsYou: ReadonlySet<string>; timeZone: string;
  /** True while a filter hides posts, so an emptied day is not called empty. */
  filtered: boolean;
  onOpen: (draftId: string) => void; onAdd: () => void;
}) {
  const shown = days.filter((day) => !filtered || (itemsPerDay.get(day.date)?.length ?? 0) > 0);
  if (!shown.length) return <p role="status" className="py-6 text-center text-sm text-text-2">No posts match this filter.</p>;
  return (
    <ol className="min-w-0 divide-y divide-line" aria-label="Your plan by day">
      {shown.map((day) => {
        const items = itemsPerDay.get(day.date) ?? [];
        return (
          <li key={day.date} data-plan-day={day.date} className="min-w-0 py-3 first:pt-0 last:pb-0 lg:grid lg:grid-cols-[132px_minmax(0,1fr)] lg:gap-4">
            <div className={cx("flex min-w-0 items-center justify-between gap-3", items.length > 0 && "mb-2 lg:mb-0 lg:items-start lg:pt-3")}>
              <h3 className="text-[14px] font-semibold text-text">{day.isToday ? "Today" : day.weekday}<span className="ml-1.5 font-normal text-text-2">{day.label}</span></h3>
              {items.length === 0 && <AddToDay className="lg:hidden" day={day} onAdd={onAdd} />}
            </div>
            {items.length === 0
              ? <div className="hidden items-center justify-between gap-3 lg:flex"><span className="text-[13.5px] text-text-3">Nothing planned</span><AddToDay day={day} onAdd={onAdd} /></div>
              : <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 md:grid-cols-2 xl:grid-cols-3">
                {items.map((item) => <li key={item.draftId} className="min-w-0"><PostCard item={item} needsYou={needsYou} timeZone={timeZone} onOpen={() => onOpen(item.draftId)} /></li>)}
              </ul>}
          </li>
        );
      })}
    </ol>
  );
}

function AddToDay({ day, onAdd, className }: { day: AgendaDay; onAdd: () => void; className?: string }) {
  return <button type="button" data-plan-empty-day="" onClick={onAdd} aria-label={`Nothing planned on ${day.weekday} ${day.label}. Add a post`}
    className={cx("inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-soft-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand", className)}>
    <Icon name="plus" size={12} />Add
  </button>;
}

function PostCard({ item, needsYou, timeZone, onOpen }: { item: WorkflowView; needsYou: ReadonlySet<string>; timeZone: string; onOpen: () => void }) {
  const group = planPostGroup(item, needsYou);
  return (
    <button type="button" data-plan-post={item.draftId} onClick={(event) => { rememberOrigin(event.currentTarget); onOpen(); }}
      className="flex w-full min-w-0 items-center gap-3 rounded-[16px] border border-line bg-surface p-2.5 text-left transition hover:border-[var(--brand-line)] hover:shadow-[var(--shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
      <PlanThumb item={item} className="h-[76px] w-[60px]" />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-[14px] font-semibold leading-snug text-text">{item.concept}</span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[12.5px] text-text-2">
          <ChannelGlyph channel={item.channel} size={16} />
          <span className="min-w-0">{item.localTime ? <><span className="whitespace-nowrap">{item.localTime}</span> <span className="whitespace-nowrap text-text-3">{zoneName(timeZone)}</span></> : "No time set"}</span>
        </span>
        <span className="mt-1.5 flex"><StatusChip status={planPostTone(item, group)} label={planPostLabel(item, needsYou)} small /></span>
      </span>
      <Icon name="chevR" size={14} className="hidden shrink-0 text-text-3 sm:block" />
    </button>
  );
}
