import type { ContentItem } from "./content-library-core";

/** Independent of rolling slots: no invented dates, cadence coverage or approval eligibility. */
export function oneOffPlanItems(items: ContentItem[]): ContentItem[] {
  return items.filter(item => item.bucket !== "published" && item.bucket !== "rejected");
}

export function oneOffTimeLabel(item: Pick<ContentItem, "scheduledAt" | "bucket">, timeZone: string): string {
  if (!item.scheduledAt) return "Unscheduled";
  const instant = new Date(item.scheduledAt);
  if (!Number.isFinite(instant.getTime())) return "Time unavailable";
  const time = new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(instant);
  // A draft's proposed time is not publishing approval or a scheduled queue entry.
  return `${item.bucket === "scheduled" ? "Scheduled" : "Time set"} · ${time}`;
}
