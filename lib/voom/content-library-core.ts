/**
 * Pure Content-library vocabulary (no server imports), shared by the server
 * read model and the client library screen, and unit-testable.
 */
import { SOCIAL_PUBLISH_STATE_LABELS } from "../social/publish-state.ts";
import { DEFAULT_TIMEZONE, localDate, localToUtcIso } from "./timezone.ts";

export type ContentBucket = "drafts" | "scheduled" | "published" | "attention" | "rejected";

export interface ContentItem {
  id: string;
  kind: string;
  channel: "instagram" | "tiktok" | "youtube" | "linkedin";
  typeLabel: string;
  title: string;
  excerpt: string;
  hashtags: string[];
  scheduledAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Scheduled time when there is one, otherwise the last edit. */
  sortAt: string;
  /** Canonical publish state (lib/social/publish-state) or "rejected". */
  state: string;
  stateLabel: string;
  bucket: ContentBucket;
  origin: string | null;
  previewUrl: string | null;
  mediaName: string | null;
  mediaReady: boolean;
  failureMessage: string | null;
  /** Verified external TikTok URL when PostOnce returned a published link. */
  platformPostUrl?: string | null;
  /** Measured Instagram results, only where a stored measurement exists. */
  metrics: { views: number | null; likes: number | null; comments: number | null } | null;
  editor: "post" | "social" | "linkedin";
}

/** The Instagram kinds the Post Studio reader may show. */
export function isInstagramPostKind(kind: unknown): kind is "instagram_post" | "reel" | "story" {
  return kind === "instagram_post" || kind === "reel" || kind === "story";
}

/** Instagram and video items: the only ones with a Content detail page. */
export type MediaContentItem = ContentItem & { channel: "instagram" | "tiktok" | "youtube"; editor: "post" | "social" };

/** The LinkedIn rows the Library reads (owner-scoped, text posts only). */
export interface LinkedInLibraryDraft {
  id: string; title: string | null; content: string; status: string; content_version: number;
  proposed_publish_at: string | null; created_at: string; updated_at: string;
}
export interface LinkedInLibraryQueue { status: string; scheduled_at: string | null; approved_content_version: number | null; failure_code: string | null }

const LINKEDIN_DEFAULT_TITLE = "LinkedIn text post";

/**
 * Track A8a: LinkedIn text drafts in the Library, with the truthful state from
 * the durable LinkedIn queue. A queue row counts only for the exact approved
 * content version (an edit after approval withdraws it); a cancelled row is
 * ignored; "uncertain" is never shown as published.
 */
export function fromLinkedIn(draft: LinkedInLibraryDraft, queue: LinkedInLibraryQueue | null): ContentItem {
  const live = queue && queue.status !== "cancelled" && queue.approved_content_version === draft.content_version ? queue : null;
  let state: string;
  let label: string;
  if (draft.status === "rejected") { state = "rejected"; label = "Rejected"; }
  else if (live?.status === "published") { state = "published"; label = SOCIAL_PUBLISH_STATE_LABELS.published; }
  else if (live?.status === "claimed" || live?.status === "submitting") { state = "submitting"; label = SOCIAL_PUBLISH_STATE_LABELS.submitting; }
  else if (live?.status === "scheduled") { state = "scheduled"; label = SOCIAL_PUBLISH_STATE_LABELS.scheduled; }
  else if (live?.status === "failed") { state = "failed"; label = SOCIAL_PUBLISH_STATE_LABELS.failed; }
  else if (live?.status === "permission_required") { state = "connection_required"; label = "Reconnect LinkedIn"; }
  else if (live?.status === "uncertain") { state = "blocked"; label = "Not confirmed by LinkedIn"; }
  else if (draft.status === "approved") { state = "approved"; label = "Approved · no time set"; }
  else { state = "draft"; label = "Draft"; }
  const scheduledAt = live?.scheduled_at ?? draft.proposed_publish_at ?? null;
  const excerpt = String(draft.content ?? "");
  const title = draft.title && draft.title !== LINKEDIN_DEFAULT_TITLE ? draft.title : excerpt.replace(/\s+/g, " ").trim().slice(0, 80) || LINKEDIN_DEFAULT_TITLE;
  return {
    id: draft.id, kind: "linkedin_text", channel: "linkedin", typeLabel: "LinkedIn text post", title, excerpt, hashtags: [],
    scheduledAt, createdAt: draft.created_at, updatedAt: draft.updated_at, sortAt: scheduledAt ?? draft.updated_at,
    state, stateLabel: label, bucket: contentBucket(state), origin: null, previewUrl: null, mediaName: null,
    // Text only: there is no media to wait for.
    mediaReady: true,
    failureMessage: live?.status === "failed" || live?.status === "uncertain" ? "LinkedIn didn't confirm this post. Open it to check before trying again." : live?.status === "permission_required" ? "Reconnect LinkedIn in Channels." : null,
    metrics: null, editor: "linkedin",
  };
}

/**
 * One bucket per state. Published requires provider confirmation (the
 * canonical lifecycle guarantees it); anything the provider is still handling
 * stays Scheduled; problems are never hidden inside another tab.
 */
export function contentBucket(state: string): ContentBucket {
  if (state === "published") return "published";
  if (state === "rejected") return "rejected";
  if (["scheduled", "submitting", "provider_processing"].includes(state)) return "scheduled";
  if (["failed", "blocked", "connection_required"].includes(state)) return "attention";
  return "drafts";
}

export const CONTENT_TABS: { id: "all" | ContentBucket; label: string }[] = [
  { id: "all", label: "All content" },
  { id: "drafts", label: "Drafts" },
  { id: "scheduled", label: "Scheduled" },
  { id: "published", label: "Published" },
  { id: "attention", label: "Needs attention" },
];

export type ContentPeriod = "all" | "7" | "30" | "month";

/** Client filters — every one acts on real item fields. */
export function filterContent(items: ContentItem[], options: {
  tab: "all" | ContentBucket;
  channel: "all" | ContentItem["channel"];
  period: ContentPeriod;
  query: string;
  sort: "newest" | "oldest";
  now: Date;
  /** Business timezone; "This month" starts at local midnight on the 1st. */
  timeZone?: string;
}): ContentItem[] {
  const query = options.query.trim().toLowerCase();
  const start = options.period === "all" ? null
    : options.period === "month" ? localMonthStart(options.now, options.timeZone ?? DEFAULT_TIMEZONE)
      : options.now.getTime() - Number(options.period) * 86_400_000;
  const filtered = items.filter((item) =>
    (options.tab === "all" || item.bucket === options.tab)
    && (options.channel === "all" || item.channel === options.channel)
    && (start === null || Date.parse(item.sortAt) >= start)
    && (!query || `${item.title} ${item.excerpt} ${item.typeLabel}`.toLowerCase().includes(query)));
  return filtered.sort((a, b) => {
    const ta = Date.parse(a.sortAt);
    const tb = Date.parse(b.sortAt);
    const va = Number.isFinite(ta) ? ta : 0;
    const vb = Number.isFinite(tb) ? tb : 0;
    const diff = options.sort === "newest" ? vb - va : va - vb;
    if (diff !== 0) return diff;
    return options.sort === "newest" ? b.sortAt.localeCompare(a.sortAt) : a.sortAt.localeCompare(b.sortAt);
  });
}

/**
 * Track A8b: the UTC instant at which the current month began in the business
 * timezone (local midnight on the 1st), via the shared timezone helpers so
 * DST and month/year boundaries follow the zone. "Last 7/30 days" stay
 * rolling windows, which are the same instant in every zone.
 */
export function localMonthStart(now: Date, timeZone: string = DEFAULT_TIMEZONE): number {
  return Date.parse(localToUtcIso(`${localDate(now, timeZone).slice(0, 7)}-01`, 0, timeZone));
}

/**
 * Picks the record a Content detail page shows. TikTok/YouTube drafts live in
 * mara_drafts beside Instagram posts and the Post Studio reader does not filter
 * by kind, so the kind-checked social reader runs first. A failed social read
 * rejects; it never falls back to the Instagram post editor.
 *
 * Track A8a: with a `kind` reader, the Instagram reader is used only for a
 * stored Instagram kind, so a LinkedIn (or any other) draft is never shown as
 * an Instagram post.
 */
export async function resolveContentDetail<P, S>(
  id: string,
  readers: { social: (id: string) => Promise<S | null>; post: (id: string) => Promise<P | null>; kind?: (id: string) => Promise<string | null> },
): Promise<{ post: P; social: null } | { post: null; social: S } | null> {
  const social = await readers.social(id);
  if (social) return { post: null, social };
  if (readers.kind && !isInstagramPostKind(await readers.kind(id))) return null;
  const post = await readers.post(id);
  return post ? { post, social: null } : null;
}
