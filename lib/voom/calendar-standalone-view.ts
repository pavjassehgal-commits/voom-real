/**
 * Read-only Calendar views for dated content that lives OUTSIDE the active
 * Marketing Plan: standalone Instagram Posts, Reels and Stories, and saved
 * `content_calendar_items` records with no source draft.
 *
 * These views only describe stored state. They never make anything eligible to
 * publish, never count as an approval request, and never claim "Scheduled" or
 * "Published" on their own:
 *   - "Scheduled" is granted only by `calendarByDate`, and only when the
 *     existing eligible scheduled-job read (`loadScheduledPosts`) returned a job
 *     for the same draft. Until then a queued item is labelled as held.
 *   - "Published" requires Meta's media id on the publish queue row.
 *
 * Pure and client-safe (no I/O, no server-only imports).
 */
import { addDays, daysBetween, formatLocalTime, isoToLocalDate, relativeDayLabel } from "./timezone";

export type StandaloneState =
  | "draft"
  | "approved_unscheduled"
  | "queued_unconfirmed"
  | "held_media"
  | "held_permission"
  | "publishing"
  | "published"
  | "published_unconfirmed"
  | "failed"
  | "cancelled";

export interface StandaloneCalendarItem {
  /** The draft id; also the dedupe identity shared with every other Calendar source. */
  draftId: string;
  kind: "instagram_post" | "reel" | "story";
  channel: "instagram";
  channelLabel: string;
  contentTypeLabel: string;
  sourceLabel: string;
  concept: string;
  state: StandaloneState;
  statusLabel: string;
  /** Styling key understood by the shared status tone mapping. Never used as truth. */
  chipStatus: string;
  /** Raw publish-queue status, if a queue row exists. */
  queueStatus: string | null;
  instagramMediaId: string | null;
  failureMessage: string | null;
  hasMedia: boolean;
  mediaDisplayName: string | null;
  mediaMimeType: string | null;
  publishAt: string;
  localDate: string;
  localTime: string;
  dayLabel: string;
}

export interface SavedCalendarEntry {
  /** `calendar:<id>` so it can never collide with a draft id. */
  draftId: string;
  calendarItemId: string;
  channel: string;
  channelLabel: string;
  contentTypeLabel: string;
  sourceLabel: string;
  concept: string;
  statusLabel: string;
  chipStatus: string;
  publishAt: string;
  localDate: string;
  localTime: string;
  dayLabel: string;
}

const KIND_LABELS: Record<StandaloneCalendarItem["kind"], string> = {
  instagram_post: "Instagram Post",
  reel: "Reel",
  story: "Instagram Story",
};

export const STANDALONE_KINDS = Object.keys(KIND_LABELS) as StandaloneCalendarItem["kind"][];

const STATE_LABELS: Record<StandaloneState, { label: string; chip: string }> = {
  draft: { label: "Draft · not scheduled", chip: "planned" },
  approved_unscheduled: { label: "Approved · not scheduled", chip: "approved" },
  queued_unconfirmed: { label: "Held · not eligible to publish", chip: "waiting_for_media" },
  held_media: { label: "Held · waiting for media", chip: "waiting_for_media" },
  held_permission: { label: "Held · reconnect Instagram", chip: "waiting_for_media" },
  publishing: { label: "Publishing", chip: "publishing" },
  published: { label: "Published · Meta-confirmed", chip: "published" },
  published_unconfirmed: { label: "Publish result unconfirmed", chip: "approved" },
  failed: { label: "Failed · nothing published", chip: "failed" },
  cancelled: { label: "Cancelled · will not publish", chip: "planned" },
};

export function standaloneStateLabel(state: StandaloneState) {
  return STATE_LABELS[state];
}

/**
 * The stored state of one standalone draft. A `scheduled` queue row is NOT
 * treated as scheduled here: eligibility belongs to `loadScheduledPosts`.
 */
export function deriveStandaloneState(
  draftStatus: string,
  queue: { status: string; instagram_media_id?: string | null } | null,
): StandaloneState | null {
  if (draftStatus === "rejected") return null;
  if (queue) {
    switch (queue.status) {
      case "published": return queue.instagram_media_id ? "published" : "published_unconfirmed";
      case "publishing": return "publishing";
      case "failed": return "failed";
      case "cancelled": return "cancelled";
      case "waiting_for_media": return "held_media";
      case "permission_required": return "held_permission";
      case "scheduled": return "queued_unconfirmed";
      default: return "queued_unconfirmed";
    }
  }
  return draftStatus === "approved" ? "approved_unscheduled" : "draft";
}

const CALENDAR_CHANNELS: Record<string, { channel: string; label: string; type: string }> = {
  Instagram: { channel: "instagram", label: "Instagram", type: "Instagram Post" },
  Feed: { channel: "instagram", label: "Instagram", type: "Instagram Post" },
  Reel: { channel: "instagram", label: "Instagram", type: "Reel" },
  Email: { channel: "email", label: "Email", type: "Email" },
  SMS: { channel: "sms", label: "SMS", type: "SMS" },
};

const SAVED_STATUS_LABELS: Record<string, string> = {
  proposed: "Proposed · saved calendar entry",
  draft: "Draft · saved calendar entry",
  approved: "Approved in Voom · not publishing",
  // A saved entry's own 'scheduled' status is a Voom planning note. Only a
  // publish queue job can schedule anything, so it is never shown as Scheduled.
  scheduled: "Planned in Voom · not publishing",
};

export function savedCalendarEntryView(
  row: { id: string; title: string; channel: string; status: string; publish_at: string },
  timeZone: string,
  now: Date,
): SavedCalendarEntry {
  const channel = CALENDAR_CHANNELS[row.channel] ?? { channel: "other", label: "Calendar", type: "Calendar entry" };
  const when = timeFields(row.publish_at, timeZone, now);
  return {
    draftId: `calendar:${row.id}`,
    calendarItemId: String(row.id),
    channel: channel.channel,
    channelLabel: channel.label,
    contentTypeLabel: channel.type,
    sourceLabel: "Saved calendar entry",
    concept: String(row.title ?? ""),
    statusLabel: SAVED_STATUS_LABELS[row.status] ?? "Saved calendar entry · not publishing",
    chipStatus: "planned",
    publishAt: row.publish_at,
    ...when,
  };
}

export function standaloneItemView(
  draft: { id: string; kind: string; title: string | null; status: string; proposed_publish_at: string },
  queue: { status: string; instagram_media_id?: string | null; failure_message?: string | null; scheduled_at?: string | null } | null,
  asset: { status?: string | null; storage_path?: string | null; display_name?: string | null; mime_type?: string | null } | null,
  ownerId: string,
  timeZone: string,
  now: Date,
): StandaloneCalendarItem | null {
  const kind = draft.kind as StandaloneCalendarItem["kind"];
  if (!(kind in KIND_LABELS)) return null;
  const state = deriveStandaloneState(String(draft.status), queue);
  if (!state) return null;
  // A live queue row's execution time wins over the draft's proposed time.
  const publishAt = queue?.scheduled_at && Number.isFinite(Date.parse(queue.scheduled_at))
    ? queue.scheduled_at : draft.proposed_publish_at;
  const hasMedia = Boolean(asset && asset.status === "uploaded" && typeof asset.storage_path === "string"
    && asset.storage_path.startsWith(`${ownerId}/`));
  const { label, chip } = STATE_LABELS[state];
  return {
    draftId: String(draft.id),
    kind,
    channel: "instagram",
    channelLabel: "Instagram",
    contentTypeLabel: KIND_LABELS[kind],
    sourceLabel: "Your content",
    concept: String(draft.title ?? ""),
    state,
    statusLabel: label,
    chipStatus: chip,
    queueStatus: queue?.status ?? null,
    instagramMediaId: queue?.instagram_media_id ?? null,
    failureMessage: state === "failed" ? queue?.failure_message ?? null : null,
    hasMedia,
    mediaDisplayName: hasMedia ? asset?.display_name ?? null : null,
    mediaMimeType: hasMedia ? asset?.mime_type ?? null : null,
    publishAt,
    ...timeFields(publishAt, timeZone, now),
  };
}

function timeFields(iso: string, timeZone: string, now: Date) {
  const localDate = isoToLocalDate(iso, timeZone);
  return { localDate, localTime: formatLocalTime(iso, timeZone), dayLabel: relativeDayLabel(localDate, now, timeZone) };
}

/** Largest Calendar read window, in local days (a month grid plus margins). */
export const CALENDAR_WINDOW_MAX_DAYS = 62;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validLocalDate(value: string) {
  if (!LOCAL_DATE.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

/**
 * The bounded local-date window for one Calendar read: [from, until).
 * Missing values default to the current local month grid (with a week of
 * margin); invalid or oversized windows are rejected, never widened.
 */
export function calendarWindow(from: string | null, until: string | null, today: string):
  { ok: true; from: string; until: string } | { ok: false; error: string } {
  if (!from && !until) {
    const monthStart = `${today.slice(0, 8)}01`;
    return { ok: true, from: addDays(monthStart, -7), until: addDays(monthStart, 49) };
  }
  if (!from || !until || !validLocalDate(from) || !validLocalDate(until)) {
    return { ok: false, error: "Choose a valid calendar date range." };
  }
  const span = daysBetween(from, until);
  if (span <= 0 || span > CALENDAR_WINDOW_MAX_DAYS) {
    return { ok: false, error: `Calendar ranges are limited to ${CALENDAR_WINDOW_MAX_DAYS} days.` };
  }
  return { ok: true, from, until };
}
