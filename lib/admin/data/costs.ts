import "server-only";

import { isoOrNull, mapAvail, rowsWithin, type Avail, type ReportWindow } from "./common";
import type { AdminReportSource } from "./source";

/**
 * What the AI providers cost Voom, from the usage log (migration 0061).
 *
 * Every operation has exactly one basis:
 *   actual      — the provider stated what it charged (or a bill was checked);
 *   estimated   — no actual amount, but Voom estimated one when the work ran;
 *   unavailable — neither. Unknown, never zero, and never priced afterwards.
 * An amount is null when nothing stands behind it. Actual and estimated
 * amounts cover different operations and are never added together. This is
 * cost, not revenue: Voom records none.
 */
export type CostLine = {
  key: string; operations: number; failed: number;
  actual: number | null; actualOperations: number;
  estimated: number | null; estimatedOperations: number;
  unavailable: number;
};
export type CostDay = CostLine;
/** Work with no cost, by model: what was recorded about it instead. */
export type UnpricedLine = { provider: string; model: string; operations: number; withTokens: number; inputTokens: number; outputTokens: number };
export type CostReport = { window: ReportWindow; total: Avail<CostLine>; byCategory: Avail<CostLine[]>; byProvider: Avail<CostLine[]>; days: Avail<CostDay[]>; unpriced: Avail<UnpricedLine[]> };

const CAP = 10000;
/** PostgREST returns numeric columns as numbers or strings; null means "not recorded". */
const amountOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
};
const line = (key: string): CostLine => ({ key, operations: 0, failed: 0, actual: null, actualOperations: 0, estimated: null, estimatedOperations: 0, unavailable: 0 });
const nameOf = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}$/.test(value) ? value : "unknown");

export async function getCostReport(source: AdminReportSource, window: ReportWindow): Promise<CostReport> {
  const rows = await rowsWithin(source, "ai_usage_operations",
    ["category", "provider", "model", "status", "input_tokens", "output_tokens", "estimated_cost_usd", "observed_cost_usd", "confirmed_provider_charge_usd", "created_at"],
    (query) => query.gte("created_at", window.since).lt("created_at", window.until), CAP);
  const report = mapAvail(rows, (value) => {
    const total = line("All AI work"), categories = new Map<string, CostLine>(), providers = new Map<string, CostLine>(), days = new Map<string, CostDay>(), unpriced = new Map<string, UnpricedLine>();
    const pick = (map: Map<string, CostLine>, key: string) => { const found = map.get(key) ?? line(key); map.set(key, found); return found; };
    for (const row of value) {
      // A checked bill outranks the amount the provider stated with its answer.
      const actual = amountOf(row.confirmed_provider_charge_usd) ?? amountOf(row.observed_cost_usd), estimated = amountOf(row.estimated_cost_usd);
      const day = isoOrNull(row.created_at)?.slice(0, 10);
      for (const entry of [total, pick(categories, String(row.category ?? "unknown")), pick(providers, nameOf(row.provider)), ...(day ? [pick(days, day)] : [])]) {
        entry.operations += 1;
        if (row.status === "failed") entry.failed += 1;
        if (actual !== null) { entry.actual = (entry.actual ?? 0) + actual; entry.actualOperations += 1; }
        else if (estimated !== null) { entry.estimated = (entry.estimated ?? 0) + estimated; entry.estimatedOperations += 1; }
        else entry.unavailable += 1;
      }
      if (actual === null && estimated === null) {
        const provider = nameOf(row.provider), model = nameOf(row.model), key = `${provider} ${model}`;
        const entry = unpriced.get(key) ?? { provider, model, operations: 0, withTokens: 0, inputTokens: 0, outputTokens: 0 };
        const input = amountOf(row.input_tokens), output = amountOf(row.output_tokens);
        entry.operations += 1;
        if (input !== null && output !== null) { entry.withTokens += 1; entry.inputTokens += input; entry.outputTokens += output; }
        unpriced.set(key, entry);
      }
    }
    const spend = (entry: CostLine) => (entry.actual ?? 0) + (entry.estimated ?? 0);
    const sorted = (map: Map<string, CostLine>) => [...map.values()].sort((a, b) => spend(b) - spend(a) || b.operations - a.operations);
    return { total, byCategory: sorted(categories), byProvider: sorted(providers), days: [...days.values()].sort((a, b) => a.key.localeCompare(b.key)), unpriced: [...unpriced.values()].sort((a, b) => b.operations - a.operations) };
  });
  return {
    window, total: mapAvail(report, (r) => r.total), byCategory: mapAvail(report, (r) => r.byCategory), byProvider: mapAvail(report, (r) => r.byProvider),
    days: mapAvail(report, (r) => r.days), unpriced: mapAvail(report, (r) => r.unpriced),
  };
}
