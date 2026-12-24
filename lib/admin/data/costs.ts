import "server-only";

import { isoOrNull, mapAvail, rowsWithin, type Avail, type ReportWindow } from "./common";
import type { AdminReportSource } from "./source";

/**
 * What the AI providers cost Voom, from the usage log (migration 0061).
 * Estimates, provider-reported amounts and confirmed charges are three
 * different facts and are never added together. Work with no recorded amount is
 * counted, not treated as free. This is cost, not revenue: Voom records none.
 */
export type CostLine = { key: string; operations: number; failed: number; estimated: number; observed: number; confirmed: number; unpriced: number };
export type CostDay = { day: string; operations: number; estimated: number };
export type CostReport = { window: ReportWindow; total: Avail<CostLine>; byCategory: Avail<CostLine[]>; byProvider: Avail<CostLine[]>; days: Avail<CostDay[]> };

const CAP = 10000;
/** PostgREST returns numeric columns as numbers or strings; null means "not recorded". */
const usd = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
};
const line = (key: string): CostLine => ({ key, operations: 0, failed: 0, estimated: 0, observed: 0, confirmed: 0, unpriced: 0 });

export async function getCostReport(source: AdminReportSource, window: ReportWindow): Promise<CostReport> {
  const rows = await rowsWithin(source, "ai_usage_operations",
    ["category", "provider", "status", "estimated_cost_usd", "observed_cost_usd", "confirmed_provider_charge_usd", "created_at"],
    (query) => query.gte("created_at", window.since).lt("created_at", window.until), CAP);
  const report = mapAvail(rows, (value) => {
    const total = line("All AI work"), categories = new Map<string, CostLine>(), providers = new Map<string, CostLine>(), days = new Map<string, CostDay>();
    for (const row of value) {
      const estimated = usd(row.estimated_cost_usd), observed = usd(row.observed_cost_usd), confirmed = usd(row.confirmed_provider_charge_usd);
      const pick = (map: Map<string, CostLine>, key: string) => { const found = map.get(key) ?? line(key); map.set(key, found); return found; };
      for (const entry of [total, pick(categories, String(row.category ?? "unknown")), pick(providers, String(row.provider ?? "unknown").slice(0, 40))]) {
        entry.operations += 1;
        if (row.status === "failed") entry.failed += 1;
        entry.estimated += estimated ?? 0;
        entry.observed += observed ?? 0;
        entry.confirmed += confirmed ?? 0;
        if (estimated === null && observed === null && confirmed === null) entry.unpriced += 1;
      }
      const day = isoOrNull(row.created_at)?.slice(0, 10);
      if (day) {
        const entry = days.get(day) ?? { day, operations: 0, estimated: 0 };
        entry.operations += 1; entry.estimated += estimated ?? 0; days.set(day, entry);
      }
    }
    const sorted = (map: Map<string, CostLine>) => [...map.values()].sort((a, b) => b.estimated - a.estimated || b.operations - a.operations);
    return { total, byCategory: sorted(categories), byProvider: sorted(providers), days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)) };
  });
  return { window, total: mapAvail(report, (r) => r.total), byCategory: mapAvail(report, (r) => r.byCategory), byProvider: mapAvail(report, (r) => r.byProvider), days: mapAvail(report, (r) => r.days) };
}
