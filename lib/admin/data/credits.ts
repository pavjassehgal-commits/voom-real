import "server-only";

import { mapAvail, rowsWithin, type Avail } from "./common";
import type { AdminReportSource } from "./source";

/**
 * Credit-ledger totals for a fixed period. The ledger is the product's own
 * accounting of generation credits — it is NOT payment, billing or revenue.
 *
 * Ledger semantics (migrations 0035 / 0043): a generation first RESERVES
 * credits; the reservation is later SETTLED (consumed) or REFUNDED. GRANTED
 * rows add allowance (sources `grant` / `purchase`).
 */
export const LEDGER_ROW_CAP = 20000;

export type CreditTotals = {
  entries: number;
  /** Reservations still open (status reserved). */
  reservedOpen: number;
  settled: number;
  refunded: number;
  granted: number;
  /** Credits used: open reservations + settlements from user_request / autopilot. */
  consumed: number;
  bySource: Array<{ key: string; credits: number }>;
  byMediaType: Array<{ key: string; credits: number }>;
};

const USAGE_SOURCES = new Set(["user_request", "autopilot"]);

export async function creditTotals(source: AdminReportSource, since: string, until: string): Promise<Avail<CreditTotals>> {
  const rows = await rowsWithin(
    source,
    "voom_credit_ledger",
    ["status", "source", "credits", "media_type"],
    (query) => query.gte("created_at", since).lt("created_at", until),
    LEDGER_ROW_CAP,
  );
  return mapAvail(rows, (value) => {
    const totals: CreditTotals = { entries: value.length, reservedOpen: 0, settled: 0, refunded: 0, granted: 0, consumed: 0, bySource: [], byMediaType: [] };
    const bySource = new Map<string, number>();
    const byMedia = new Map<string, number>();
    for (const row of value) {
      const credits = typeof row.credits === "number" && Number.isFinite(row.credits) ? row.credits : 0;
      const status = String(row.status ?? "");
      const src = String(row.source ?? "unknown");
      if (status === "reserved") totals.reservedOpen += credits;
      else if (status === "settled") totals.settled += credits;
      else if (status === "refunded") totals.refunded += credits;
      else if (status === "granted") totals.granted += credits;
      if ((status === "reserved" || status === "settled") && USAGE_SOURCES.has(src)) {
        totals.consumed += credits;
        const media = String(row.media_type ?? "unknown");
        byMedia.set(media, (byMedia.get(media) ?? 0) + credits);
      }
      bySource.set(`${src}:${status}`, (bySource.get(`${src}:${status}`) ?? 0) + credits);
    }
    totals.bySource = [...bySource].map(([key, credits]) => ({ key, credits })).sort((a, b) => b.credits - a.credits);
    totals.byMediaType = [...byMedia].map(([key, credits]) => ({ key, credits })).sort((a, b) => b.credits - a.credits);
    return totals;
  });
}

export function monthStart(nowMs: number, offsetMonths = 0): string {
  const now = new Date(nowMs);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offsetMonths, 1)).toISOString();
}

