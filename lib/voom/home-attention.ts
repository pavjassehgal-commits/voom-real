import type { AttentionEntry, AttentionSummary } from "./attention";

export type HomeNeedsYouEntry = Pick<AttentionEntry,
  "key" | "category" | "title" | "statusLabel" | "reason" | "href" | "dayLabel" | "localTime"> & { reviewWords: boolean };

export interface HomeNeedsYou {
  /** Exactly the shared model's needsYou: the number the Plan badge and the bell show. */
  count: number;
  /** The first few entries (problems first, then decisions), each with its existing workflow link. */
  entries: HomeNeedsYouEntry[];
  /** Media still being prepared. Never part of the count: nothing is needed from the owner. */
  mediaWaits: number;
}

/**
 * Home's "Needs you" list, read from the ONE attention model (no second
 * definition). The count always comes from the full model; only the visible
 * list is shortened. Entries carry no captions, media or decision arguments.
 */
export function homeNeedsYou(attention: AttentionSummary, limit = 5): HomeNeedsYou {
  const entries = [...attention.problems, ...attention.approvals]
    .slice(0, Math.max(0, limit))
    .map((entry): HomeNeedsYouEntry => ({
      key: entry.key, category: entry.category, title: entry.title, statusLabel: entry.statusLabel,
      reason: entry.reason, href: entry.href, dayLabel: entry.dayLabel, localTime: entry.localTime,
      reviewWords: entry.reviewWords === true,
    }));
  return { count: attention.counts.needsYou, entries, mediaWaits: attention.counts.mediaWaits };
}
