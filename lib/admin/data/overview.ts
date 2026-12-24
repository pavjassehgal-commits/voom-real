import "server-only";

import { countRows, mergeFailures, type Avail, type FailureItem, type ReportWindow } from "./common";
import { CONNECTIONS, connectedCount } from "./connections";
import { generationActivity, generationFailures } from "./mara";
import { planCounts, type PlanCounts } from "./plans";
import { EMAIL_QUEUES, PUBLISHING_QUEUES, queueBacklog, queueFailures, queueWindowCounts, type Backlog } from "./publishing";
import type { AdminReportSource } from "./source";
import type { StatusCount } from "./statuses";

export type QueueSummary = { key: string; label: string; window: Avail<StatusCount[]>; backlog: Avail<Backlog> };

export type OverviewReport = {
  window: ReportWindow;
  users: Avail<number>;
  /** Businesses created inside the window: people who registered AND started setting up. */
  newBusinesses: Avail<number>;
  posts: Avail<number>;
  plans: Avail<PlanCounts>;
  connections: Array<{ key: string; label: string; connected: Avail<number> }>;
  media: Awaited<ReturnType<typeof generationActivity>>;
  queues: QueueSummary[];
  failures: Avail<FailureItem[]>;
};

async function totalUsers(source: AdminReportSource): Promise<Avail<number>> {
  try {
    const total = await source.auth.totalUsers();
    return typeof total === "number" ? { state: "ok", value: total } : { state: "unavailable", reason: "error" };
  } catch {
    return { state: "unavailable", reason: "error" };
  }
}

export async function getOverviewReport(source: AdminReportSource, window: ReportWindow, nowMs: number): Promise<OverviewReport> {
  const queues = [...PUBLISHING_QUEUES, ...EMAIL_QUEUES];
  const [users, plans, connections, media, summaries, failures, newBusinesses, posts] = await Promise.all([
    totalUsers(source),
    planCounts(source),
    Promise.all(CONNECTIONS.map(async (spec) => ({ key: spec.key, label: spec.label, connected: await connectedCount(source, spec) }))),
    generationActivity(source, window),
    Promise.all(
      queues.map(async (spec) => {
        const [windowCounts, backlog] = await Promise.all([queueWindowCounts(source, spec, window), queueBacklog(source, spec, nowMs)]);
        return { key: spec.key, label: spec.label, window: windowCounts, backlog };
      }),
    ),
    Promise.all([generationFailures(source, window, 10), ...queues.map((spec) => queueFailures(source, spec, window, 10))]),
    countRows(source, "businesses", "id", (query) => query.gte("created_at", window.since).lt("created_at", window.until)),
    countRows(source, "mara_drafts", "owner_user_id", (query) => query.gte("created_at", window.since).lt("created_at", window.until)),
  ]);
  return { window, users, newBusinesses, posts, plans, connections, media, queues: summaries, failures: mergeFailures(failures, 10) };
}
