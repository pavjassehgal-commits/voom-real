import "server-only";

import { countRows, isoOrNull, mapAvail, rowsWithin, type Avail, type ReportWindow, type Unavailable } from "./common";
import { getCostReport, type CostReport } from "./costs";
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

/** Credits held for work that hasn't finished, across every account. */
export type OpenHolds = { count: number; credits: number; oldestAt: string | null; olderThanHour: number };
export type RepairQueue = { waiting: number; failing: number };

async function openHolds(source: AdminReportSource, nowMs: number): Promise<Avail<OpenHolds>> {
  const rows = await rowsWithin(source, "voom_credit_ledger", ["credits", "created_at"], (query) => query.eq("status", "reserved").order("created_at", { ascending: true }));
  return mapAvail(rows, (value) => ({
    count: value.length, credits: value.reduce((sum, row) => sum + (typeof row.credits === "number" ? row.credits : 0), 0), oldestAt: isoOrNull(value[0]?.created_at),
    olderThanHour: value.filter((row) => Date.parse(String(row.created_at)) < nowMs - 3_600_000).length,
  }));
}

/** Credit settlements and refunds Voom still has to finish by itself. */
async function repairQueue(source: AdminReportSource): Promise<Avail<RepairQueue>> {
  const rows = await rowsWithin(source, "credit_reconciliation_tasks", ["status", "last_error_code"], (query) => query.in("status", ["pending"]));
  return mapAvail(rows, (value) => ({ waiting: value.length, failing: value.filter((row) => row.last_error_code).length }));
}

export type PlansReport = { plans: Avail<PlanCounts>; periods: CreditPeriod[]; holds: Avail<OpenHolds>; repairs: Avail<RepairQueue>; costs: CostReport };

export async function getPlansReport(source: AdminReportSource, window: ReportWindow, nowMs: number): Promise<PlansReport> {
  const thisMonth = monthStart(nowMs);
  const lastMonth = monthStart(nowMs, -1);
  const until = new Date(nowMs).toISOString();
  const periodDefs = [
    { key: "this_month", label: "This month (UTC)", since: thisMonth, until },
    { key: "last_month", label: "Last month (UTC)", since: lastMonth, until: thisMonth },
    { key: `window_${window.key}`, label: window.label, since: window.since, until: window.until },
  ];
  const [plans, holds, repairs, costs, ...totals] = await Promise.all([
    planCounts(source), openHolds(source, nowMs), repairQueue(source), getCostReport(source, window),
    ...periodDefs.map((period) => creditTotals(source, period.since, period.until)),
  ]);
  return { plans, holds, repairs, costs, periods: periodDefs.map((period, index) => ({ ...period, totals: totals[index] })) };
}
