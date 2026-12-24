import "server-only";

import { countRows, type Avail, type ReportWindow, type Unavailable } from "./common";
import { creditTotals, monthStart, type CreditTotals } from "./credits";
import type { AdminReportSource } from "./source";

export const PLANS = ["free", "pro", "max"] as const;
export type PlanCounts = { total: number; free: number; pro: number; max: number };

/** Businesses by stored plan — a product entitlement, not a payment record. */
export async function planCounts(source: AdminReportSource): Promise<Avail<PlanCounts>> {
  const [total, ...byPlan] = await Promise.all([
    countRows(source, "businesses", "id"),
    ...PLANS.map((plan) => countRows(source, "businesses", "id", (query) => query.eq("plan", plan))),
  ]);
  if (total.state !== "ok") return total;
  const failed = byPlan.find((entry): entry is Unavailable => entry.state !== "ok");
  if (failed) return failed;
  const values = byPlan.map((entry) => (entry.state === "ok" ? entry.value : 0));
  return { state: "ok", value: { total: total.value, free: values[0], pro: values[1], max: values[2] } };
}

export type CreditPeriod = { key: string; label: string; since: string; until: string; totals: Avail<CreditTotals> };

export type PlansReport = { plans: Avail<PlanCounts>; periods: CreditPeriod[] };

export async function getPlansReport(source: AdminReportSource, window: ReportWindow, nowMs: number): Promise<PlansReport> {
  const thisMonth = monthStart(nowMs);
  const lastMonth = monthStart(nowMs, -1);
  const until = new Date(nowMs).toISOString();
  const periodDefs = [
    { key: "this_month", label: "This month (UTC)", since: thisMonth, until },
    { key: "last_month", label: "Last month (UTC)", since: lastMonth, until: thisMonth },
    { key: `window_${window.key}`, label: window.label, since: window.since, until: window.until },
  ];
  const [plans, ...totals] = await Promise.all([planCounts(source), ...periodDefs.map((period) => creditTotals(source, period.since, period.until))]);
  return { plans, periods: periodDefs.map((period, index) => ({ ...period, totals: totals[index] })) };
}
