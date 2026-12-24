import "server-only";

import type { AdminReportSource, ReadQuery, ReportColumn, ReportRow, ReportTable } from "./source";

/**
 * Shared report primitives.
 *
 * - Reporting windows are a fixed set; a query parameter can only choose one.
 * - Every row read is bounded: `rowsWithin` fetches at most `cap + 1` rows and
 *   reports `capped: true` instead of silently undercounting.
 * - Failures never become zeros. A missing table (a migration not deployed to
 *   this environment) is `not_deployed`; anything else is `error`.
 */

export const REPORT_WINDOWS = {
  "24h": { label: "Last 24 hours", ms: 24 * 60 * 60 * 1000 },
  "7d": { label: "Last 7 days", ms: 7 * 24 * 60 * 60 * 1000 },
  "30d": { label: "Last 30 days", ms: 30 * 24 * 60 * 60 * 1000 },
} as const;
export type ReportWindowKey = keyof typeof REPORT_WINDOWS;
export const DEFAULT_WINDOW: ReportWindowKey = "7d";

export type ReportWindow = { key: ReportWindowKey; label: string; since: string; until: string };

export function parseWindow(value: unknown): ReportWindowKey {
  return typeof value === "string" && Object.hasOwn(REPORT_WINDOWS, value) ? (value as ReportWindowKey) : DEFAULT_WINDOW;
}

export function reportWindow(key: ReportWindowKey, nowMs: number): ReportWindow {
  const { label, ms } = REPORT_WINDOWS[key];
  return { key, label, since: new Date(nowMs - ms).toISOString(), until: new Date(nowMs).toISOString() };
}

export type Unavailable = { state: "unavailable"; reason: "not_deployed" | "error" };
/**
 * `capped`: more rows existed than were read, so counts are lower bounds.
 * `partial`: some contributing sources were unavailable.
 */
export type Avail<T> = { state: "ok"; value: T; capped?: boolean; partial?: boolean } | Unavailable;

export const ok = <T>(value: T, capped = false): Avail<T> => (capped ? { state: "ok", value, capped: true } : { state: "ok", value });

export function unavailableFrom(error: unknown): Unavailable {
  const code = (error as { code?: unknown } | null)?.code;
  // 42P01: undefined table (Postgres); PGRST205: table not in the PostgREST schema cache.
  return { state: "unavailable", reason: code === "42P01" || code === "PGRST205" ? "not_deployed" : "error" };
}

export const DEFAULT_ROW_CAP = 5000;
/** The database service answers with at most this many rows, whatever limit is asked for. */
const SERVICE_PAGE = 1000;

/** Exact row count. */
export async function countRows<T extends ReportTable>(
  source: AdminReportSource,
  table: T,
  column: ReportColumn<T>,
  apply: (query: ReadQuery) => ReadQuery = (query) => query,
): Promise<Avail<number>> {
  try {
    const { error, count } = await apply(source.select(table, [column], { count: "exact", head: true }));
    if (error || typeof count !== "number") return unavailableFrom(error);
    return ok(count);
  } catch (error) {
    return unavailableFrom(error);
  }
}

/** At most `cap` rows; `capped` says when more exist. */
export async function rowsWithin<T extends ReportTable>(
  source: AdminReportSource,
  table: T,
  columns: readonly ReportColumn<T>[],
  apply: (query: ReadQuery) => ReadQuery,
  cap = DEFAULT_ROW_CAP,
): Promise<Avail<ReportRow[]>> {
  try {
    if (cap < SERVICE_PAGE) {
      const { data, error } = await apply(source.select(table, columns)).limit(cap + 1);
      if (error || !Array.isArray(data)) return unavailableFrom(error);
      return data.length > cap ? ok(data.slice(0, cap), true) : ok(data);
    }
    // Asking for more than a page returns one page with no warning, so larger reads are paged in a fixed order.
    const rows: ReportRow[] = [];
    for (let from = 0; from <= cap; from += SERVICE_PAGE) {
      const { data, error } = await apply(source.select(table, columns))
        .order(table === "mara_tool_runs" ? "started_at" : "created_at", { ascending: true }).order("owner_user_id", { ascending: true }).range(from, from + SERVICE_PAGE - 1);
      if (error || !Array.isArray(data)) return unavailableFrom(error);
      rows.push(...data);
      if (data.length < SERVICE_PAGE) break;
    }
    return rows.length > cap ? ok(rows.slice(0, cap), true) : ok(rows);
  } catch (error) {
    return unavailableFrom(error);
  }
}

/** The newest `limit` rows by an explicit order — a fixed-size "recent" list, never a count. */
export async function recentRows<T extends ReportTable>(
  source: AdminReportSource,
  table: T,
  columns: readonly ReportColumn<T>[],
  apply: (query: ReadQuery) => ReadQuery,
  limit: number,
): Promise<Avail<ReportRow[]>> {
  const rows = await rowsWithin(source, table, columns, apply, limit);
  return rows.state === "ok" ? ok(rows.value) : rows;
}

/** Newest non-null value of a timestamp column (ISO), or null when there is none. */
export async function latestTimestamp<T extends ReportTable>(
  source: AdminReportSource,
  table: T,
  column: ReportColumn<T>,
  apply: (query: ReadQuery) => ReadQuery = (query) => query,
): Promise<Avail<string | null>> {
  const rows = await rowsWithin(source, table, [column], (query) => apply(query.not(column, "is", null)).order(column, { ascending: false }), 1);
  if (rows.state !== "ok") return rows;
  const value = rows.value[0]?.[column];
  return ok(typeof value === "string" ? value : null);
}

export function mapAvail<T, U>(value: Avail<T>, fn: (inner: T) => U): Avail<U> {
  if (value.state !== "ok") return value;
  return { state: "ok", value: fn(value.value), ...(value.capped ? { capped: true } : {}), ...(value.partial ? { partial: true } : {}) };
}

export function tally(rows: readonly ReportRow[], key: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows) {
    const value = row[key];
    const bucket = typeof value === "string" && value.length > 0 ? value : "unknown";
    out[bucket] = (out[bucket] ?? 0) + 1;
  }
  return out;
}

const CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

/**
 * Error/status codes are shown only when they look like codes. Anything that
 * could be a raw provider message or free text is replaced, never echoed.
 */
export function safeCode(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return typeof value === "string" && CODE.test(value) ? value : "unrecognized_code";
}

export function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return Number.isNaN(Date.parse(value)) ? null : value;
}

export function shortId(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 8) : "—";
}

/** Bounded concurrency-free helper: run independent reads together. */
export async function all<T extends readonly unknown[]>(tasks: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  return (await Promise.all(tasks)) as unknown as T;
}

export type FailureItem = { source: string; at: string; code: string | null };

/** Merges failure lists, newest first, bounded. */
export function mergeFailures(lists: Avail<FailureItem[]>[], limit: number): Avail<FailureItem[]> {
  const ready = lists.filter((list): list is { state: "ok"; value: FailureItem[]; capped?: boolean } => list.state === "ok");
  if (ready.length === 0) return lists[0] ?? { state: "unavailable", reason: "error" };
  const merged = ready.flatMap((list) => list.value).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { state: "ok", value: merged.slice(0, limit), partial: ready.length < lists.length };
}

/** The request's reference time. One value per request keeps every figure on a page consistent. */
export function requestNow(): number {
  return Date.now();
}
