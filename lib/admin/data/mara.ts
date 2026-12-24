import "server-only";

import { isoOrNull, mapAvail, recentRows, rowsWithin, safeCode, shortId, tally, type Avail, type FailureItem, type ReportWindow } from "./common";
import { creditTotals, type CreditTotals } from "./credits";
import type { AdminReportSource } from "./source";
import { labelFor, statusCounts, statusesIn, type StatusCount, type StatusGroup } from "./statuses";
import { STUCK_AFTER_MS } from "./publishing";

/**
 * MARA monitor: lifecycle metadata only. Prompts, conversations, generated
 * copy, media, storage paths, provider job ids/polling URLs and diagnostics
 * are not in the column allowlist and cannot be read from here.
 */

export type GenerationRow = {
  ref: string;
  mediaType: string;
  provider: string | null;
  status: string;
  label: string;
  group: StatusGroup;
  attempts: number | null;
  code: string | null;
  createdAt: string | null;
  durationSeconds: number | null;
};

export type MaraReport = {
  window: ReportWindow;
  generations: Avail<{
    statuses: StatusCount[];
    totals: { pending: number; completed: number; failed: number; cancelled: number };
    byProvider: Array<{ key: string; count: number }>;
    byMediaType: Array<{ key: string; count: number }>;
    errorCodes: Array<{ key: string; count: number }>;
  }>;
  stale: Avail<{ active: number; stuck: number }>;
  recent: Avail<GenerationRow[]>;
  toolRuns: Avail<{ statuses: StatusCount[]; byTool: Array<{ key: string; count: number }> }>;
  coordinator: Avail<{ byTrigger: Array<{ key: string; count: number }>; byMode: Array<{ key: string; count: number }> }>;
  coordinatorRecent: Avail<Array<{ ref: string; trigger: string; mode: string; at: string | null }>>;
  credits: Avail<CreditTotals>;
};

const ranked = (counts: Record<string, number>, limit = 8) =>
  Object.entries(counts)
    .map(([key, count]) => ({ key: safeCode(key) ?? "unknown", count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);

const sumGroups = (statuses: StatusCount[], groups: StatusGroup[]) =>
  statuses.filter((entry) => groups.includes(entry.group)).reduce((sum, entry) => sum + entry.count, 0);

export async function generationFailures(source: AdminReportSource, window: ReportWindow, limit = 10): Promise<Avail<FailureItem[]>> {
  const rows = await recentRows(
    source,
    "mara_media_generations",
    ["error_code", "updated_at"],
    (query) => query.eq("status", "failed").gte("updated_at", window.since).order("updated_at", { ascending: false }),
    limit,
  );
  return mapAvail(rows, (value) => value.map((row) => ({ source: "MARA media", at: isoOrNull(row.updated_at) ?? window.since, code: safeCode(row.error_code) })));
}

export async function generationActivity(source: AdminReportSource, window: ReportWindow) {
  const rows = await rowsWithin(source, "mara_media_generations", ["status", "provider", "media_type", "error_code"], (query) => query.gte("created_at", window.since));
  return mapAvail(rows, (value) => {
    const statuses = statusCounts("mara_media_generations", tally(value, "status"));
    return {
      statuses,
      totals: {
        pending: sumGroups(statuses, ["waiting", "action", "in_flight"]),
        completed: sumGroups(statuses, ["confirmed"]),
        failed: sumGroups(statuses, ["failed"]),
        cancelled: sumGroups(statuses, ["closed"]),
      },
      byProvider: ranked(tally(value, "provider")),
      byMediaType: ranked(tally(value, "media_type")),
      errorCodes: ranked(tally(value.filter((row) => row.status === "failed" && row.error_code), "error_code")),
    };
  });
}

export async function getMaraReport(source: AdminReportSource, window: ReportWindow, nowMs: number): Promise<MaraReport> {
  const active = statusesIn("mara_media_generations", ["waiting", "in_flight"]);
  const [generations, activeRows, recent, toolRows, coordinatorRows, coordinatorRecent, credits] = await Promise.all([
    generationActivity(source, window),
    rowsWithin(source, "mara_media_generations", ["status", "updated_at"], (query) => query.in("status", active)),
    recentRows(
      source,
      "mara_media_generations",
      ["id", "media_type", "provider", "status", "attempt_count", "error_code", "created_at", "started_at", "completed_at"],
      (query) => query.order("created_at", { ascending: false }),
      25,
    ),
    rowsWithin(source, "mara_tool_runs", ["tool_name", "status"], (query) => query.gte("started_at", window.since)),
    rowsWithin(source, "voom_coordinator_runs", ["trigger", "automation_mode"], (query) => query.gte("created_at", window.since)),
    recentRows(source, "voom_coordinator_runs", ["id", "trigger", "automation_mode", "created_at"], (query) => query.order("created_at", { ascending: false }), 10),
    creditTotals(source, window.since, window.until),
  ]);

  return {
    window,
    generations,
    stale: mapAvail(activeRows, (value) => ({
      active: value.length,
      stuck: value.filter((row) => {
        const at = isoOrNull(row.updated_at);
        return !at || Date.parse(at) < nowMs - STUCK_AFTER_MS;
      }).length,
    })),
    recent: mapAvail(recent, (value) =>
      value.map((row) => {
        const status = String(row.status ?? "");
        const { label, group } = labelFor("mara_media_generations", status);
        const started = isoOrNull(row.started_at) ?? isoOrNull(row.created_at);
        const completed = isoOrNull(row.completed_at);
        return {
          ref: shortId(row.id),
          mediaType: safeCode(row.media_type) ?? "unknown",
          provider: safeCode(row.provider),
          status,
          label,
          group,
          attempts: typeof row.attempt_count === "number" ? row.attempt_count : null,
          code: safeCode(row.error_code),
          createdAt: isoOrNull(row.created_at),
          durationSeconds: started && completed ? Math.max(0, Math.round((Date.parse(completed) - Date.parse(started)) / 1000)) : null,
        };
      }),
    ),
    toolRuns: mapAvail(toolRows, (value) => ({ statuses: statusCounts("mara_tool_runs", tally(value, "status")), byTool: ranked(tally(value, "tool_name")) })),
    coordinator: mapAvail(coordinatorRows, (value) => ({ byTrigger: ranked(tally(value, "trigger")), byMode: ranked(tally(value, "automation_mode")) })),
    coordinatorRecent: mapAvail(coordinatorRecent, (value) =>
      value.map((row) => ({
        ref: shortId(row.id),
        trigger: safeCode(row.trigger) ?? "unknown",
        mode: safeCode(row.automation_mode) ?? "unknown",
        at: isoOrNull(row.created_at),
      })),
    ),
    credits,
  };
}

