import "server-only";

import {
  DEFAULT_ROW_CAP,
  isoOrNull,
  mapAvail,
  recentRows,
  rowsWithin,
  safeCode,
  shortId,
  tally,
  type Avail,
  type FailureItem,
  type ReportWindow,
} from "./common";
import type { AdminReportSource, ReadQuery, ReportTable } from "./source";
import { labelFor, statusCounts, statusesIn, type StatusCount, type StatusGroup, type VocabularyKey } from "./statuses";

/** Due work this long past its scheduled time counts as overdue. */
export const OVERDUE_AFTER_MS = 15 * 60 * 1000;
/** In-flight work untouched this long counts as stuck. */
export const STUCK_AFTER_MS = 30 * 60 * 1000;

export type QueueSpec = {
  key: string;
  label: string;
  table: ReportTable & VocabularyKey;
  statusColumn: string;
  codeColumn: string;
  attemptsColumn: string;
  /** When the item is due; null when the queue has no schedule. */
  scheduledColumn: string | null;
  /** Last time a worker touched an in-flight item. */
  touchedColumn: string;
  /** Provider-reported status (an enum), shown verbatim beside ours. */
  providerStatusColumn: string | null;
  /** Restricts the table (e.g. campaign sends to the email channel). */
  channel?: string;
};

export const PUBLISHING_QUEUES: QueueSpec[] = [
  {
    key: "instagram",
    label: "Instagram",
    table: "instagram_publish_queue",
    statusColumn: "status",
    codeColumn: "failure_code",
    attemptsColumn: "attempts",
    scheduledColumn: "scheduled_at",
    touchedColumn: "claimed_at",
    providerStatusColumn: null,
  },
  {
    key: "instagram_jobs",
    label: "Instagram publish jobs (earlier pipeline)",
    table: "instagram_publish_jobs",
    statusColumn: "status",
    codeColumn: "last_error_code",
    attemptsColumn: "attempt_count",
    scheduledColumn: "publish_at",
    touchedColumn: "started_at",
    providerStatusColumn: null,
  },
  {
    key: "tiktok",
    label: "TikTok",
    table: "tiktok_publish_queue",
    statusColumn: "status",
    codeColumn: "failure_code",
    attemptsColumn: "attempts",
    scheduledColumn: "scheduled_at",
    touchedColumn: "last_attempt_at",
    providerStatusColumn: "provider_status",
  },
  {
    key: "youtube",
    label: "YouTube",
    table: "youtube_publish_queue",
    statusColumn: "status",
    codeColumn: "failure_code",
    attemptsColumn: "attempts",
    scheduledColumn: "scheduled_at",
    touchedColumn: "last_attempt_at",
    providerStatusColumn: "provider_upload_status",
  },
  {
    key: "tiktok_postonce",
    label: "TikTok (PostOnce)",
    table: "postonce_tiktok_publish_queue",
    statusColumn: "status",
    codeColumn: "failure_code",
    attemptsColumn: "attempts",
    scheduledColumn: "scheduled_at",
    touchedColumn: "last_attempt_at",
    providerStatusColumn: null,
  },
  {
    key: "linkedin",
    label: "LinkedIn",
    table: "linkedin_publish_queue",
    statusColumn: "status",
    codeColumn: "failure_code",
    attemptsColumn: "attempts",
    scheduledColumn: "scheduled_at",
    touchedColumn: "claimed_at",
    providerStatusColumn: null,
  },
];

export const EMAIL_QUEUES: QueueSpec[] = [
  {
    key: "email_flows",
    label: "Email automation steps",
    table: "voom_email_flow_step_runs",
    statusColumn: "status",
    codeColumn: "last_error_code",
    attemptsColumn: "attempts",
    scheduledColumn: "scheduled_for",
    touchedColumn: "claimed_at",
    providerStatusColumn: null,
  },
  {
    key: "email_campaigns",
    label: "Email campaign sends",
    table: "campaign_sends",
    statusColumn: "internal_status",
    codeColumn: "last_error_code",
    attemptsColumn: "attempts",
    scheduledColumn: null,
    touchedColumn: "claimed_at",
    providerStatusColumn: null,
    channel: "email",
  },
];

export type QueueRow = {
  ref: string;
  status: string;
  label: string;
  group: StatusGroup;
  providerStatus: string | null;
  attempts: number | null;
  code: string | null;
  scheduledAt: string | null;
  updatedAt: string | null;
};

export type Backlog = { active: number; overdue: number | null; stuck: number; oldestOverdueAt: string | null };

export type QueueReport = {
  key: string;
  label: string;
  window: Avail<StatusCount[]>;
  backlog: Avail<Backlog>;
  recent: Avail<QueueRow[]>;
};

const ACTIVE_GROUPS: StatusGroup[] = ["waiting", "action", "in_flight"];

// The allowlist in source.ts is enforced at runtime; specs name columns as strings.
const cols = (...names: (string | null)[]) => names.filter((name): name is string => Boolean(name)) as never[];

function restrict(spec: QueueSpec) {
  return (query: ReadQuery): ReadQuery => (spec.channel ? query.eq("channel", spec.channel) : query);
}

export async function queueWindowCounts(source: AdminReportSource, spec: QueueSpec, window: ReportWindow, cap = DEFAULT_ROW_CAP) {
  const rows = await rowsWithin(source, spec.table, cols(spec.statusColumn), (query) => restrict(spec)(query).gte("updated_at", window.since), cap);
  return mapAvail(rows, (value) => statusCounts(spec.table, tally(value, spec.statusColumn)));
}

export async function queueBacklog(source: AdminReportSource, spec: QueueSpec, nowMs: number, cap = DEFAULT_ROW_CAP): Promise<Avail<Backlog>> {
  const active = statusesIn(spec.table, ACTIVE_GROUPS);
  const inFlight = statusesIn(spec.table, ["in_flight"]);
  const due = statusesIn(spec.table, ["waiting"]);
  const rows = await rowsWithin(
    source,
    spec.table,
    cols(spec.statusColumn, spec.scheduledColumn, spec.touchedColumn, "updated_at"),
    (query) => restrict(spec)(query).in(spec.statusColumn, active),
    cap,
  );
  return mapAvail(rows, (value) => {
    let overdue = 0;
    let stuck = 0;
    let oldestOverdueAt: string | null = null;
    for (const row of value) {
      const status = row[spec.statusColumn];
      if (spec.scheduledColumn && due.includes(String(status))) {
        const at = isoOrNull(row[spec.scheduledColumn]);
        if (at && Date.parse(at) < nowMs - OVERDUE_AFTER_MS) {
          overdue += 1;
          if (!oldestOverdueAt || Date.parse(at) < Date.parse(oldestOverdueAt)) oldestOverdueAt = at;
        }
      }
      if (inFlight.includes(String(status))) {
        const touched = isoOrNull(row[spec.touchedColumn]) ?? isoOrNull(row.updated_at);
        if (!touched || Date.parse(touched) < nowMs - STUCK_AFTER_MS) stuck += 1;
      }
    }
    return { active: value.length, overdue: spec.scheduledColumn ? overdue : null, stuck, oldestOverdueAt };
  });
}

export async function queueRecent(source: AdminReportSource, spec: QueueSpec, limit = 10, ownerId: string | null = null): Promise<Avail<QueueRow[]>> {
  const rows = await recentRows(
    source,
    spec.table,
    cols("id", spec.statusColumn, spec.providerStatusColumn, spec.attemptsColumn, spec.codeColumn, spec.scheduledColumn, "updated_at"),
    (query) => (ownerId ? restrict(spec)(query).eq("owner_user_id", ownerId) : restrict(spec)(query)).order("updated_at", { ascending: false }),
    limit,
  );
  return mapAvail(
    rows,
    (value) =>
      value.map((row) => {
        const status = String(row[spec.statusColumn] ?? "");
        const { label, group } = labelFor(spec.table, status);
        const attempts = row[spec.attemptsColumn];
        return {
          ref: shortId(row.id),
          status,
          label,
          group,
          providerStatus: spec.providerStatusColumn ? safeCode(row[spec.providerStatusColumn]) : null,
          attempts: typeof attempts === "number" ? attempts : null,
          code: safeCode(row[spec.codeColumn]),
          scheduledAt: spec.scheduledColumn ? isoOrNull(row[spec.scheduledColumn]) : null,
          updatedAt: isoOrNull(row.updated_at),
        };
      }),
  );
}

export async function queueReport(source: AdminReportSource, spec: QueueSpec, window: ReportWindow, nowMs: number): Promise<QueueReport> {
  const [windowCounts, backlog, recent] = await Promise.all([
    queueWindowCounts(source, spec, window),
    queueBacklog(source, spec, nowMs),
    queueRecent(source, spec),
  ]);
  return { key: spec.key, label: spec.label, window: windowCounts, backlog, recent };
}

/** Latest failures for one queue within the window (codes only). */
export async function queueFailures(source: AdminReportSource, spec: QueueSpec, window: ReportWindow, limit = 10): Promise<Avail<FailureItem[]>> {
  const rows = await recentRows(
    source,
    spec.table,
    cols(spec.codeColumn, "updated_at"),
    (query) => restrict(spec)(query).eq(spec.statusColumn, "failed").gte("updated_at", window.since).order("updated_at", { ascending: false }),
    limit,
  );
  return mapAvail(rows, (value) =>
    value.map((row) => ({ source: spec.label, at: isoOrNull(row.updated_at) ?? window.since, code: safeCode(row[spec.codeColumn]) })),
  );
}

export type EmailFlowsReport = Avail<StatusCount[]>;

export async function emailFlowStatuses(source: AdminReportSource): Promise<EmailFlowsReport> {
  const rows = await rowsWithin(source, "voom_email_flows", ["status"], (query) => query, DEFAULT_ROW_CAP);
  return mapAvail(rows, (value) => statusCounts("voom_email_flows", tally(value, "status")));
}

export type PublishingReport = {
  window: ReportWindow;
  social: QueueReport[];
  email: QueueReport[];
  emailFlows: EmailFlowsReport;
};

export async function getPublishingReport(source: AdminReportSource, window: ReportWindow, nowMs: number): Promise<PublishingReport> {
  const [social, email, emailFlows] = await Promise.all([
    Promise.all(PUBLISHING_QUEUES.map((spec) => queueReport(source, spec, window, nowMs))),
    Promise.all(EMAIL_QUEUES.map((spec) => queueReport(source, spec, window, nowMs))),
    emailFlowStatuses(source),
  ]);
  return { window, social, email, emailFlows };
}
