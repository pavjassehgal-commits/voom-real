import "server-only";

import { isoOrNull, latestTimestamp, mapAvail, ok, unavailableFrom, mergeFailures, rowsWithin, type Avail, type FailureItem, type ReportWindow } from "./common";
import { CONNECTIONS, connectionHealth, type ConnectionHealth } from "./connections";
import { generationFailures } from "./mara";
import { EMAIL_QUEUES, PUBLISHING_QUEUES, STUCK_AFTER_MS, queueBacklog, queueFailures, type Backlog, type QueueSpec } from "./publishing";
import type { AdminReportSource, ReadQuery, ReportTable } from "./source";
import { statusesIn } from "./statuses";

/**
 * System health WITHOUT authoritative worker telemetry.
 *
 * Voom does not record worker runs, so this report never says a worker is
 * healthy. It shows EVIDENCE: the newest timestamp a worker wrote as a side
 * effect, the backlog it should be draining, and stale signals (overdue or
 * stuck items). The indicator is one of:
 *   stale            — due work is overdue or in-flight work is stuck
 *   activity_observed — a write was seen within ACTIVITY_RECENT_MS and nothing is stale
 *   no_due_work      — no backlog and no recent activity (consistent with idle, not proof of health)
 *   unknown          — evidence missing, unavailable, or inconclusive
 */
export const ACTIVITY_RECENT_MS = 24 * 60 * 60 * 1000;

export type HealthIndicator = "stale" | "activity_observed" | "no_due_work" | "unknown";

export type WorkerEvidence = {
  key: string;
  label: string;
  evidence: string;
  lastActivityAt: Avail<string | null>;
  backlog: Avail<Backlog> | null;
  indicator: HealthIndicator;
};

type EvidenceSpec = {
  key: string;
  label: string;
  evidence: string;
  table: ReportTable;
  column: string;
  filter?: (query: ReadQuery) => ReadQuery;
  queue?: QueueSpec;
};

const queue = (key: string) => [...PUBLISHING_QUEUES, ...EMAIL_QUEUES].find((spec) => spec.key === key);

const EVIDENCE: EvidenceSpec[] = [
  { key: "instagram_publisher", label: "Instagram publisher", evidence: "Newest claim on the Instagram publish queue", table: "instagram_publish_queue", column: "claimed_at", queue: queue("instagram") },
  { key: "tiktok_publisher", label: "TikTok publisher", evidence: "Newest attempt on the TikTok queue", table: "tiktok_publish_queue", column: "last_attempt_at", queue: queue("tiktok") },
  { key: "tiktok_status", label: "TikTok status reconciliation", evidence: "Newest TikTok status check", table: "tiktok_publish_queue", column: "last_provider_check_at" },
  { key: "youtube_publisher", label: "YouTube publisher", evidence: "Newest attempt on the YouTube queue", table: "youtube_publish_queue", column: "last_attempt_at", queue: queue("youtube") },
  { key: "youtube_status", label: "YouTube processing reconciliation", evidence: "Newest YouTube status check", table: "youtube_publish_queue", column: "last_provider_check_at" },
  { key: "email_flows", label: "Email automation sender", evidence: "Newest claim on an email automation step", table: "voom_email_flow_step_runs", column: "claimed_at", queue: queue("email_flows") },
  {
    key: "email_campaigns",
    label: "Email campaign sender",
    evidence: "Newest claim on an email campaign send",
    table: "campaign_sends",
    column: "claimed_at",
    filter: (query) => query.eq("channel", "email"),
    queue: queue("email_campaigns"),
  },
  { key: "media_jobs", label: "MARA media jobs", evidence: "Newest media generation start", table: "mara_media_generations", column: "started_at" },
  {
    key: "coordinator",
    label: "Scheduled coordinator",
    evidence: "Newest scheduled coordinator run",
    table: "voom_coordinator_runs",
    column: "created_at",
    filter: (query) => query.eq("trigger", "scheduled"),
  },
];

export function indicatorFor(lastActivity: Avail<string | null>, backlog: Avail<Backlog> | null, nowMs: number): HealthIndicator {
  if (lastActivity.state !== "ok" || (backlog && backlog.state !== "ok")) return "unknown";
  if (backlog?.state === "ok" && ((backlog.value.overdue ?? 0) > 0 || backlog.value.stuck > 0)) return "stale";
  const recent = lastActivity.value !== null && Date.parse(lastActivity.value) >= nowMs - ACTIVITY_RECENT_MS;
  if (recent) return "activity_observed";
  if (backlog?.state === "ok" && backlog.value.active === 0) return "no_due_work";
  return "unknown";
}

async function mediaBacklog(source: AdminReportSource, nowMs: number): Promise<Avail<Backlog>> {
  const active = statusesIn("mara_media_generations", ["waiting", "in_flight"]);
  const rows = await rowsWithin(source, "mara_media_generations", ["status", "updated_at"], (query) => query.in("status", active));
  return mapAvail(rows, (value) => ({
    active: value.length,
    overdue: null,
    stuck: value.filter((row) => typeof row.updated_at !== "string" || Date.parse(row.updated_at) < nowMs - STUCK_AFTER_MS).length,
    oldestOverdueAt: null,
  }));
}

/** From the scheduler's own log: that a call was MADE. What the work then did is shown as evidence above. */
export type ScheduleRun = { job: string; schedule: string; active: boolean; runs: number; failures: number; lastStartedAt: string | null; lastStatus: string | null };
const HISTORY_HOURS = 24;

async function scheduleHistory(source: AdminReportSource): Promise<Avail<ScheduleRun[]>> {
  if (!source.functions) return { state: "unavailable", reason: "error" };
  try {
    const { data, error } = await source.functions.workerHistory(HISTORY_HOURS);
    if (error || !data) return unavailableFrom(error);
    return ok(data.map((row) => ({
      job: String(row.job ?? "unknown").slice(0, 80), schedule: String(row.schedule ?? "").slice(0, 40), active: row.active === true, runs: Number(row.runs) || 0, failures: Number(row.failures) || 0,
      lastStartedAt: isoOrNull(row.last_started_at), lastStatus: typeof row.last_status === "string" ? row.last_status.slice(0, 20) : null,
    })));
  } catch { return { state: "unavailable", reason: "error" }; }
}

export type HealthReport = {
  schedule: Avail<ScheduleRun[]>;
  window: ReportWindow;
  workers: WorkerEvidence[];
  connections: ConnectionHealth[];
  failures: Avail<FailureItem[]>;
};

export async function getHealthReport(source: AdminReportSource, window: ReportWindow, nowMs: number): Promise<HealthReport> {
  const queues = [...PUBLISHING_QUEUES, ...EMAIL_QUEUES];
  const [workers, connections, failures, schedule] = await Promise.all([
    Promise.all(
      EVIDENCE.map(async (spec) => {
        const [lastActivityAt, backlog] = await Promise.all([
          latestTimestamp(source, spec.table, spec.column as never, spec.filter),
          spec.queue ? queueBacklog(source, spec.queue, nowMs) : spec.key === "media_jobs" ? mediaBacklog(source, nowMs) : Promise.resolve(null),
        ]);
        return {
          key: spec.key,
          label: spec.label,
          evidence: spec.evidence,
          lastActivityAt,
          backlog,
          indicator: indicatorFor(lastActivityAt, backlog, nowMs),
        } satisfies WorkerEvidence;
      }),
    ),
    Promise.all(CONNECTIONS.map((spec) => connectionHealth(source, spec, nowMs))),
    Promise.all([generationFailures(source, window, 25), ...queues.map((spec) => queueFailures(source, spec, window, 25))]),
    scheduleHistory(source),
  ]);
  return { schedule, window, workers, connections, failures: mergeFailures(failures, 25) };
}
