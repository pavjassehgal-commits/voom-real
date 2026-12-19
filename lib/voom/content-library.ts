import "server-only";

import { listPublishQueue, type PublishQueueRow } from "@/lib/instagram/publish-queue";
import type { PerformanceReport } from "@/lib/performance/insights";
import { listPostDrafts, type PostView } from "@/lib/post/server-data";
import { listSocialDrafts, type SocialDraftView } from "@/lib/social/server-drafts";
import { publishStateFromInstagramQueue, SOCIAL_PUBLISH_STATE_LABELS, type SocialPublishState } from "@/lib/social/publish-state";
import type { createAdminClient } from "@/utils/supabase/admin";
import { contentBucket, fromLinkedIn, type ContentItem, type LinkedInLibraryDraft, type LinkedInLibraryQueue, type MediaContentItem } from "./content-library-core";
import { accountTimezone } from "./timezone";

type AdminClient = ReturnType<typeof createAdminClient>;

export type { ContentItem, ContentBucket } from "./content-library-core";

/**
 * The Content library: every Instagram post and TikTok/YouTube draft the
 * owner has, read through the SAME owner-scoped readers the Studio uses
 * (`listPostDrafts`, `listSocialDrafts`), with the publish state taken from
 * the durable queues through the one canonical mapping in
 * lib/social/publish-state. Published means the provider confirmed it.
 * Read-only: nothing here writes.
 */
export async function loadContentLibrary(
  admin: AdminClient,
  ownerId: string,
  performance: PerformanceReport | null,
  scope: { standaloneOnly?: boolean } = {},
): Promise<{ items: ContentItem[]; limited: boolean }> {
  const [posts, social, queue, linkedin] = await Promise.all([
    listPostDrafts(admin, ownerId, scope),
    listSocialDrafts(admin, ownerId, scope),
    listPublishQueue(admin, ownerId, 200),
    listLinkedInLibrary(admin, ownerId, scope),
  ]);
  const queueByDraft = new Map<string, PublishQueueRow>(queue.map((row) => [row.draft_id, row]));
  const metricsByDraft = new Map((performance?.items ?? []).filter((item) => item.draftId).map((item) => [item.draftId as string, item.metrics]));
  const items = [
    ...posts.map((post) => fromPost(post, queueByDraft.get(post.id) ?? null, metricsByDraft.get(post.id) ?? null)),
    ...social.map((draft) => fromSocial(draft)),
    ...linkedin.drafts.map((draft) => fromLinkedIn(draft, linkedin.queue.get(draft.id) ?? null)),
  ].sort((a, b) => b.sortAt.localeCompare(a.sortAt));
  // Each reader returns at most its 50 most recent rows; the screen says so.
  return { items, limited: posts.length >= 50 || social.length >= 50 || linkedin.drafts.length >= 50 };
}

/**
 * Track A8b: the business timezone the Library list shows times in — the same
 * source the Calendar uses (lib/voom/timezone), owner-scoped, and resolved to
 * Voom's documented default when it cannot be read.
 */
export async function loadLibraryTimeZone(admin: AdminClient, ownerId: string): Promise<string> {
  const { data, error } = await admin.from("businesses").select("timezone").eq("owner_user_id", ownerId).maybeSingle();
  return accountTimezone(error ? null : (data as { timezone?: string | null } | null)?.timezone);
}

/** Owner-scoped LinkedIn text drafts and their queue rows (read-only, bounded, fails closed). */
async function listLinkedInLibrary(admin: AdminClient, ownerId: string, scope: { standaloneOnly?: boolean } = {}): Promise<{ drafts: LinkedInLibraryDraft[]; queue: Map<string, LinkedInLibraryQueue> }> {
  let query = admin.from("mara_drafts")
    .select("id,title,content,status,content_version,proposed_publish_at,created_at,updated_at")
    .eq("owner_user_id", ownerId).eq("kind", "linkedin_text");
  if (scope.standaloneOnly) query = query.is("source_plan_id", null);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(50);
  if (error) throw new Error("linkedin_drafts_read_failed");
  const drafts = (data ?? []) as LinkedInLibraryDraft[];
  if (!drafts.length) return { drafts, queue: new Map() };
  const { data: rows, error: queueError } = await admin.from("linkedin_publish_queue")
    .select("draft_id,status,scheduled_at,approved_content_version,failure_code")
    .eq("owner_user_id", ownerId).in("draft_id", drafts.map((draft) => draft.id));
  if (queueError) throw new Error("linkedin_queue_read_failed");
  return { drafts, queue: new Map((rows ?? []).map((row) => [String(row.draft_id), row as LinkedInLibraryQueue])) };
}

export function fromPost(post: PostView, queue: PublishQueueRow | null, metrics: Partial<Record<string, number>> | null): MediaContentItem {
  let state: SocialPublishState | "rejected";
  let label: string;
  if (post.status === "rejected") {
    state = "rejected"; label = "Rejected";
  } else if (post.status !== "approved") {
    state = "draft"; label = "Draft";
  } else {
    const fromQueue = queue ? publishStateFromInstagramQueue(queue.status) : null;
    if (fromQueue && fromQueue !== "draft") {
      state = fromQueue;
      label = queue?.status === "waiting_for_media" ? "Waiting for media" : SOCIAL_PUBLISH_STATE_LABELS[fromQueue];
    } else if (queue?.status === "cancelled") {
      state = "approved"; label = "Approved · not queued";
    } else if (post.scheduledAt) {
      state = "scheduled"; label = post.internalStateLabel;
    } else {
      state = "approved"; label = "Approved · no time set";
    }
  }
  return {
    id: post.id,
    kind: post.kind,
    channel: "instagram",
    typeLabel: post.typeLabel,
    title: post.concept || "Untitled post",
    excerpt: post.caption,
    hashtags: post.hashtags,
    scheduledAt: queue?.scheduled_at ?? post.scheduledAt,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    sortAt: queue?.scheduled_at ?? post.scheduledAt ?? post.updatedAt,
    state,
    stateLabel: label,
    bucket: contentBucket(state),
    origin: post.origin,
    previewUrl: post.visual?.previewUrl && !post.visual.mimeType.startsWith("video") ? post.visual.previewUrl : null,
    mediaName: post.visual?.displayName || null,
    mediaReady: post.visualReady,
    failureMessage: queue?.failure_message ?? null,
    metrics: metrics ? { views: metrics.views ?? metrics.plays ?? null, likes: metrics.likes ?? null, comments: metrics.comments ?? null } : null,
    editor: "post",
  };
}

export function fromSocial(draft: SocialDraftView): MediaContentItem {
  const rejected = draft.status === "rejected";
  const state = rejected ? "rejected" : (draft.publishState as SocialPublishState);
  return {
    id: draft.id,
    kind: draft.kind,
    channel: draft.channel,
    typeLabel: draft.typeLabel,
    title: draft.title || draft.concept || "Untitled video",
    excerpt: draft.caption || draft.description || "",
    hashtags: [],
    scheduledAt: draft.scheduledAt,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    sortAt: draft.scheduledAt ?? draft.updatedAt,
    state,
    stateLabel: rejected ? "Rejected" : draft.publishStateLabel,
    bucket: contentBucket(state),
    origin: null,
    previewUrl: null,
    mediaName: draft.asset?.displayName ?? null,
    mediaReady: Boolean(draft.asset),
    failureMessage: draft.queueFailureMessage,
    platformPostUrl: draft.platformPostUrl ?? null,
    metrics: null,
    editor: "social",
  };
}

/** The stored kind of one owner-scoped draft (null when absent); a failed read rejects. */
export async function readDraftKind(admin: AdminClient, ownerId: string, id: string): Promise<string | null> {
  const { data, error } = await admin.from("mara_drafts").select("kind").eq("owner_user_id", ownerId).eq("id", id).maybeSingle();
  if (error) throw new Error("draft_kind_read_failed");
  return data ? String(data.kind) : null;
}

/** One owner-scoped LinkedIn text draft for its detail page, with its truthful queue state. */
export async function loadLinkedInDetail(admin: AdminClient, ownerId: string, id: string): Promise<ContentItem | null> {
  const { data, error } = await admin.from("mara_drafts")
    .select("id,title,content,status,content_version,proposed_publish_at,created_at,updated_at")
    .eq("owner_user_id", ownerId).eq("id", id).eq("kind", "linkedin_text").maybeSingle();
  if (error) throw new Error("linkedin_draft_read_failed");
  if (!data) return null;
  const { data: queue, error: queueError } = await admin.from("linkedin_publish_queue")
    .select("status,scheduled_at,approved_content_version,failure_code")
    .eq("owner_user_id", ownerId).eq("draft_id", id).maybeSingle();
  if (queueError) throw new Error("linkedin_queue_read_failed");
  return fromLinkedIn(data as LinkedInLibraryDraft, (queue as LinkedInLibraryQueue | null) ?? null);
}
