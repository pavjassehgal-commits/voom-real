"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ApprovalsBoard, type ApprovalDraftFacts, type ApprovalItem } from "@/components/voom/operating/ApprovalsBoard";
import { PageHeader, StatCard } from "@/components/voom/redesign/ui";
import { approvalsSummary, type AttentionPlanItem } from "@/lib/voom/attention";

/**
 * Approvals (Figma "Review what needs your decision", drawn on PDF p.76).
 *
 * One client surface over the existing authoritative feed so the header's
 * counts and the queue's cards can never disagree — both are derived from the
 * SAME `initial` array (`getOperatingData().actions`, already narrowed to the
 * current workflow horizon). `drafts` carries the workflow facts (media,
 * status) of each card's draft from the same shared snapshot.
 *
 * Nothing here publishes, sends, spends or changes Autopilot behaviour: every
 * decision is the existing `/api/mara/actions/{id}` call.
 */
export function ApprovalsWorkspace({ initial, reelTaskCount = 0, drafts = {}, publishesThisWeek = null, timeZone = "Asia/Dubai", attentionPlanItems = [] }: {
  initial: ApprovalItem[];
  /** The current workflow items' attention facts (no captions or media), from the same shared snapshot. */
  attentionPlanItems?: AttentionPlanItem[];
  timeZone?: string;
  reelTaskCount?: number;
  drafts?: Record<string, ApprovalDraftFacts>;
  publishesThisWeek?: { count: number; next: string | null } | null;
}) {
  const [items, setItems] = useState(initial);
  const [previousFeed, setPreviousFeed] = useState(initial);
  if (initial !== previousFeed) {
    setPreviousFeed(initial);
    setItems(initial);
  }
  const router = useRouter();
  const pending = items.filter((item) => item.status === "pending");
  // The shared attention model over the LIVE cards: several cards about one
  // post count once, a problem outranks a pending decision for the same post,
  // and an item reviewed in its own editor counts once too.
  const { waiting, retry: retryable, elsewhere } = approvalsSummary({ cards: items, planItems: attentionPlanItems });
  const open = waiting + retryable;
  const oldest = pending.map((item) => item.created_at).sort()[0] ?? null;

  return (
    <div className="min-w-0">
      <PageHeader
        title="Review what needs your decision."
        subtitle={open === 0
          ? "You’re all caught up. Voom has nothing waiting on you."
          : `${open} thing${open === 1 ? "" : "s"} need${open === 1 ? "s" : ""} your decision. Approve, edit or cancel before it’s scheduled — nothing here publishes on its own.`}
      />
      <div className="mb-5 grid gap-4 sm:grid-cols-3">
        <StatCard icon="clock" value={waiting} label="Waiting on you" tone="coral" note={oldest ? <span className="font-normal text-text-2">Oldest submitted {ago(oldest)}</span> : undefined} />
        <StatCard icon="cal" value={publishesThisWeek?.count ?? "—"} label="Scheduled · next 7 days" tone="brand" note={publishesThisWeek?.next ? <span className="font-normal text-text-2">Next: {publishesThisWeek.next}</span> : undefined} />
        <StatCard icon="warn" value={retryable} label="Retry needed" tone={retryable ? "coral" : "green"} note={reelTaskCount > 0 ? <span className="font-normal text-text-2">{reelTaskCount} Reel production choice{reelTaskCount === 1 ? "" : "s"}</span> : undefined} />
      </div>
      {elsewhere.length > 0 && (
        <section aria-label="Also waiting for your review" className="voom-card mb-5 min-w-0 p-4">
          <h2 className="text-[15px] font-semibold text-text">Also waiting for your review</h2>
          <p className="mt-0.5 text-[12.5px] text-text-2">These are reviewed in Plan or approved in their own editor, not with a card here.</p>
          <ul className="mt-3 space-y-2">
            {elsewhere.map((entry) => (
              <li key={entry.key}>
                <Link href={entry.href} className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-line px-3 py-2.5 hover:border-[var(--brand-line)]">
                  <span className="min-w-0">
                    <b className="block truncate text-[13.5px] font-semibold text-text">{entry.title}</b>
                    <span className="block truncate text-[12px] text-text-2">{entry.reason}</span>
                  </span>
                  <span className="shrink-0 text-[12px] text-text-3">{[entry.dayLabel, entry.localTime].filter(Boolean).join(" · ")}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ApprovalsBoard timeZone={timeZone} items={items} setItems={setItems} drafts={drafts} onDecision={() => router.refresh()} />
    </div>
  );
}

function ago(iso: string) {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return "recently";
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} hours ago`;
  return `${Math.round(minutes / 1440)} days ago`;
}
