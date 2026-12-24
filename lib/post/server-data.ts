import { retryDeadlock } from "@/lib/db/retry-deadlock";
import "server-only";
import { automaticPublishExpired } from "@/lib/voom/schedule-policy";
import { approvalErrorCode, POST_ALREADY_PUBLISHED, POST_MEDIA_UNPUBLISHABLE, POST_PUBLISHING } from "./approval-safety";

import { createHash } from "node:crypto";
import { IngestionFailure, type IngestionStage, logIngestionStage, type IngestionLogContext } from "@/lib/media/ingestion-error";
import type { createAdminClient } from "@/utils/supabase/admin";
import {
  assetOriginFor, buildPostDraftAssetWrite, composePostCaption, decodeDraftFormat,
  encodeDraftChannel, formatForKind, internalPostState, isPostDraftKind, originForAsset, postTypeLabel,
  splitPostCaption, type PostDraftKind, type PostFormat, type PostInternalState, type PostOrigin,
  POST_STATE_LABELS,
} from "./core";
import { persistUploadedPostAsset, PostAssetPersistError } from "./asset-persist";
import { countPostOnceMediaHolds, postOnceTikTokDraftLocks } from "@/lib/postonce/in-flight";
import { brandKitPromptContext, loadBrandContext } from "@/lib/brand/context";
import type { PostBrandContext } from "./prompt";
import { assertPostNotOnInstagram } from "./instagram-lock";
import { cancelPublishItem, enqueuePublishItem, getQueueItemForDraft, mayAlreadyBeOnInstagram } from "@/lib/instagram/publish-queue";
import { isPublishableMime, publishMediaKindForMime, truncateCaption, type PublishMediaKind } from "@/lib/instagram/publishing";

export const POST_ASSET_BUCKET = "mara-media";
/** Short-lived signed previews; storage_path itself never leaves the server. */
export const POST_ASSET_SIGNED_TTL_SECONDS = 600;
export const POST_STUDIO_CONVERSATION_TITLE = "Instagram Post Studio";

const POST_ASSET_TABLE = "post_draft_assets";
const DRAFT_COLUMNS = "id,conversation_id,message_id,kind,channel,title,content,proposed_publish_at,status,created_at,updated_at,content_version,media_brief";
// Production 0021 has no `format` column. Never select it.
const ASSET_COLUMNS = "id,draft_id,display_name,mime_type,byte_size,origin,status,created_at,updated_at,storage_path";

export type AdminClient = ReturnType<typeof createAdminClient>;

export interface PostVisualView {
  displayName: string;
  mimeType: string;
  byteSize: number;
  format: PostFormat;
  origin: PostOrigin;
  /** Short-lived signed URL minted server-side. Null until Voom owns the bytes. */
  previewUrl: string | null;
  updatedAt: string;
}

export interface PostView {
  id: string;
  conversationId: string;
  kind: PostDraftKind;
  typeLabel: string;
  concept: string;
  caption: string;
  cta: string;
  hashtags: string[];
  composedCaption: string;
  format: PostFormat;
  origin: PostOrigin;
  originLabel: string;
  status: "draft" | "approved" | "rejected";
  internalState: PostInternalState;
  internalStateLabel: string;
  scheduledAt: string | null;
  visual: PostVisualView | null;
  /** True only once the bytes are stored privately in Voom. */
  visualReady: boolean;
  calendarItemId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Persisted `What should MARA create?` brief for media generation (Post/Reel/Story). */
  mediaBrief: string;
  /** Database-maintained publishable-content version (migration 0059). An approval covers exactly one. */
  contentVersion: number;
}

export const ORIGIN_LABELS: Record<PostOrigin, string> = {
  mara: "Create with MARA",
  own_asset: "Use my own asset",
  existing_content: "Existing content",
};

/** Creates (once) or reuses the audit conversation Post Studio drafts live in. */
export async function ensureStudioConversation(admin: AdminClient, ownerId: string): Promise<string> {
  const { data: existing } = await admin.from("mara_conversations")
    .select("id").eq("owner_user_id", ownerId).eq("title", POST_STUDIO_CONVERSATION_TITLE).limit(1).maybeSingle();
  if (existing?.id) return String(existing.id);
  const { data: created, error } = await admin.from("mara_conversations")
    .insert({ owner_user_id: ownerId, title: POST_STUDIO_CONVERSATION_TITLE }).select("id").single();
  if (error || !created?.id) throw new Error("post_conversation_failed");
  return String(created.id);
}

export interface CreatePostInput {
  kind: PostDraftKind;
  origin: PostOrigin;
  concept: string;
  caption?: string;
  cta?: string;
  hashtags?: string[];
  format?: PostFormat;
  scheduledAt?: string | null;
  /** Optional id chosen by the browser once per attempt; a retry returns the same draft. */
  id?: string;
}

/**
 * Idempotent create (Track A8a). When an insert with a browser-chosen id hits
 * the primary key, the request is a retry only if THIS owner already holds that
 * id with the same kind; anything else is a conflict and reveals nothing.
 */
export async function existingRequestedDraft(admin: AdminClient, ownerId: string, id: string, kind: string): Promise<string> {
  const { data, error } = await admin.from("mara_drafts").select("id,kind").eq("owner_user_id", ownerId).eq("id", id).maybeSingle();
  if (error) throw new Error("post_create_failed");
  if (!data || data.kind !== kind) throw new Error("post_create_conflict");
  return String(data.id);
}

export async function createPostDraft(admin: AdminClient, ownerId: string, input: CreatePostInput): Promise<string> {
  if (!isPostDraftKind(input.kind)) throw new Error("post_kind_invalid");
  const conversationId = await ensureStudioConversation(admin, ownerId);
  const caption = composePostCaption({ caption: input.caption ?? "", cta: input.cta, hashtags: input.hashtags });
  // Stories are always 9:16; 9:16 never sticks to a feed post.
  const format = formatForKind(input.kind, normalizeFormatInput(input.format));
  const { data, error } = await admin.from("mara_drafts").insert({
    ...(input.id ? { id: input.id } : {}),
    conversation_id: conversationId,
    owner_user_id: ownerId,
    kind: input.kind,
    // The selected format is encoded here so it survives even when no visual
    // exists yet. mara_drafts has no JSON column and no free metadata column.
    channel: encodeDraftChannel(input.kind, format),
    title: input.concept.trim().slice(0, 160),
    // mara_drafts.content is NOT NULL and must be at least one character, so a
    // caption-less post is stored with its concept until the user writes one.
    content: (caption || input.concept.trim()).slice(0, 12000),
    proposed_publish_at: input.scheduledAt ?? null,
    status: "draft",
  }).select("id").single();
  if (input.id && error?.code === "23505") return existingRequestedDraft(admin, ownerId, input.id, input.kind);
  if (error || !data?.id) throw new Error("post_create_failed");
  return String(data.id);
}

export interface PostDraftRow extends Record<string, unknown> { id: string }

async function loadAssetRow(admin: AdminClient, ownerId: string, draftId: string) {
  const { data } = await admin.from(POST_ASSET_TABLE).select(ASSET_COLUMNS)
    .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
  return (data as Record<string, unknown> | null) ?? null;
}

/**
 * The stored bytes of the owner's visual for a draft (slice 5b: the vision
 * model's small copy is made from these). Null when there is no stored
 * visual or the download fails; the path itself never leaves the server.
 */
export async function readPostAssetObject(admin: AdminClient, ownerId: string, draftId: string): Promise<Uint8Array | null> {
  const asset = await loadAssetRow(admin, ownerId, draftId);
  if (asset?.status !== "uploaded" || typeof asset.storage_path !== "string") return null;
  try {
    const { data, error } = await admin.storage.from(POST_ASSET_BUCKET).download(asset.storage_path);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  } catch {
    return null;
  }
}

/** Owner-scoped read of one post plus its private visual. */
export async function getPostDraft(admin: AdminClient, ownerId: string, draftId: string): Promise<PostView | null> {
  const { data: draft } = await admin.from("mara_drafts").select(DRAFT_COLUMNS)
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (!draft) return null;
  return toPostView(admin, ownerId, draft as Record<string, unknown>, await loadAssetRow(admin, ownerId, draftId));
}

/** Several posts in three reads instead of three per post. Posts that aren't the owner's are simply absent. */
export async function getPostDrafts(admin: AdminClient, ownerId: string, draftIds: string[]): Promise<Map<string, PostView>> {
  if (draftIds.length === 0) return new Map();
  const [drafts, assets, calendar] = await Promise.all([
    admin.from("mara_drafts").select(DRAFT_COLUMNS).eq("owner_user_id", ownerId).in("id", draftIds),
    admin.from(POST_ASSET_TABLE).select(ASSET_COLUMNS).eq("owner_user_id", ownerId).in("draft_id", draftIds),
    admin.from("content_calendar_items").select("id,source_draft_id").eq("owner_user_id", ownerId).in("source_draft_id", draftIds),
  ]);
  if (drafts.error || assets.error) throw new Error("post_drafts_read_failed");
  const assetByDraft = new Map(((assets.data ?? []) as Record<string, unknown>[]).map((row) => [String(row.draft_id), row]));
  const calendarByDraft = new Map(((calendar.data ?? []) as Record<string, unknown>[]).map((row) => [String(row.source_draft_id), String(row.id)]));
  const views = await Promise.all(((drafts.data ?? []) as Record<string, unknown>[]).map((draft) =>
    toPostView(admin, ownerId, draft, assetByDraft.get(String(draft.id)) ?? null, calendarByDraft.get(String(draft.id)) ?? null).catch(() => null)));
  return new Map(views.flatMap((view) => view ? [[view.id, view] as const] : []));
}

/**
 * Strict owner-scoped read used by ingestion. The ordinary Post Studio reads
 * intentionally keep their existing nullable behavior; an upload needs to
 * distinguish an absent/non-owned draft from a failed database read.
 */
export async function getPostDraftForIngestion(
  admin: AdminClient,
  ownerId: string,
  draftId: string,
  stage: IngestionStage = "draft_read",
): Promise<PostView | { id: string; kind: "youtube_video" | "youtube_short" | "tiktok_video"; contentVersion: number } | null> {
  const { data: draft, error: draftError } = await admin.from("mara_drafts").select(DRAFT_COLUMNS)
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (draftError) throw new IngestionFailure("db_failure", stage);
  if (!draft) return null;

  const { data: asset, error: assetError } = await admin.from(POST_ASSET_TABLE).select(ASSET_COLUMNS)
    .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
  if (assetError) throw new IngestionFailure("db_failure", stage);
  if (draft.kind === "youtube_video" || draft.kind === "youtube_short" || draft.kind === "tiktok_video") {
    return { id: String(draft.id), kind: draft.kind, contentVersion: Number(draft.content_version) };
  }
  return toPostView(admin, ownerId, draft as Record<string, unknown>, (asset as Record<string, unknown> | null) ?? null);
}

/** Owner-scoped list of every Post Studio draft, newest first. */
export async function listPostDrafts(admin: AdminClient, ownerId: string, scope: { standaloneOnly?: boolean } = {}): Promise<PostView[]> {
  let query = admin.from("mara_drafts").select(DRAFT_COLUMNS)
    .eq("owner_user_id", ownerId).in("kind", ["instagram_post", "reel", "story"]);
  if (scope.standaloneOnly) query = query.is("source_plan_id", null);
  const { data: drafts, error } = await query.order("created_at", { ascending: false }).limit(50);
  if (scope.standaloneOnly && error) throw new Error("standalone_posts_read_failed");
  const rows = (drafts ?? []) as Record<string, unknown>[];
  return Promise.all(rows.map(async (row) => toPostView(admin, ownerId, row, await loadAssetRow(admin, ownerId, String(row.id)))));
}

export function normalizeMediaBrief(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, 800);
  if (!trimmed) return null;
  return trimmed;
}

export async function toPostView(
  admin: AdminClient, ownerId: string, draft: Record<string, unknown>, asset: Record<string, unknown> | null,
  /** Left out: looked up here. */
  knownCalendarItemId?: string | null,
): Promise<PostView> {
  const kind = isPostDraftKind(draft.kind) ? draft.kind : "instagram_post";
  const hasVisual = asset?.status === "uploaded" && typeof asset.storage_path === "string";
  let previewUrl: string | null = null;
  if (hasVisual) {
    const { data: signed } = await admin.storage.from(POST_ASSET_BUCKET)
      .createSignedUrl(String(asset!.storage_path), POST_ASSET_SIGNED_TTL_SECONDS);
    previewUrl = signed?.signedUrl ?? null;
  }
  const scheduledAt = typeof draft.proposed_publish_at === "string" ? draft.proposed_publish_at : null;
  const parts = splitPostCaption(String(draft.content ?? ""));
  const origin = originForAsset(asset?.origin as string | undefined);
  // The draft is the single source of truth for format. Production
  // post_draft_assets has no format column, so nothing is read back from one.
  const format = decodeDraftFormat(draft.channel as string | undefined);
  const state = internalPostState({ status: String(draft.status ?? "draft"), scheduledAt, hasVisual });
  const calendarItemId = knownCalendarItemId !== undefined ? knownCalendarItemId : await findCalendarItemId(admin, ownerId, String(draft.id));
  const mediaBriefRaw = typeof draft.media_brief === "string" ? draft.media_brief : "";
  return {
    id: String(draft.id),
    conversationId: String(draft.conversation_id ?? ""),
    kind,
    typeLabel: postTypeLabel(kind, (asset?.origin as string | null) ?? null),
    concept: String(draft.title ?? ""),
    caption: parts.caption,
    cta: parts.cta,
    hashtags: parts.hashtags,
    composedCaption: String(draft.content ?? ""),
    format,
    origin,
    originLabel: ORIGIN_LABELS[origin],
    status: (draft.status as PostView["status"]) ?? "draft",
    internalState: state,
    internalStateLabel: POST_STATE_LABELS[state],
    scheduledAt,
    visual: asset
      ? {
          displayName: String(asset.display_name ?? ""),
          mimeType: String(asset.mime_type ?? ""),
          byteSize: Number(asset.byte_size ?? 0),
          format,
          origin,
          previewUrl,
          updatedAt: String(asset.updated_at ?? ""),
        }
      : null,
    visualReady: hasVisual,
    calendarItemId,
    createdAt: String(draft.created_at ?? ""),
    updatedAt: String(draft.updated_at ?? ""),
    mediaBrief: mediaBriefRaw.slice(0, 800),
    contentVersion: Number(draft.content_version ?? 0),
  };
}

async function findCalendarItemId(admin: AdminClient, ownerId: string, draftId: string): Promise<string | null> {
  const { data } = await admin.from("content_calendar_items").select("id")
    .eq("owner_user_id", ownerId).eq("source_draft_id", draftId).maybeSingle();
  return data?.id ? String(data.id) : null;
}

export interface SavePostInput {
  concept?: string;
  caption?: string;
  cta?: string;
  hashtags?: string[];
  format?: PostFormat;
  scheduledAt?: string | null;
  mediaBrief?: string | null;
}

/** Persists an edit and re-syncs the calendar row for approved posts. */
export async function savePostDraft(admin: AdminClient, ownerId: string, draftId: string, input: SavePostInput, expectedContentVersion?: number): Promise<PostView | null> {
  const existing = await getPostDraft(admin, ownerId, draftId);
  if (!existing) return null;
  if (expectedContentVersion !== undefined && existing.contentVersion !== expectedContentVersion) throw new Error(APPROVAL_CONTENT_CHANGED);
  await assertPostNotOnInstagram(admin, ownerId, draftId);
  const concept = input.concept !== undefined ? input.concept.trim().slice(0, 160) : existing.concept;
  if (!concept) throw new Error("post_concept_required");
  const caption = input.caption !== undefined ? input.caption : existing.caption;
  const cta = input.cta !== undefined ? input.cta : existing.cta;
  const hashtags = input.hashtags !== undefined ? input.hashtags : existing.hashtags;
  const composed = composePostCaption({ caption, cta, hashtags });
  const scheduledAt = input.scheduledAt !== undefined ? input.scheduledAt : existing.scheduledAt;
  // Stories stay 9:16; a feed post can never pick up the Story-only format.
  const nextFormat = formatForKind(existing.kind, input.format !== undefined ? normalizeFormatInput(input.format) : existing.format);
  const patch: Record<string, unknown> = {
    title: concept,
    content: (composed || concept).slice(0, 12000),
    proposed_publish_at: scheduledAt,
    // Format is persisted on the draft itself, so it is not lost when the post
    // has no visual. See encodeDraftChannel.
    channel: encodeDraftChannel(existing.kind, nextFormat),
  };
  if (input.mediaBrief !== undefined) {
    const normalized = normalizeMediaBrief(input.mediaBrief);
    patch.media_brief = normalized;
  }
  // Approval integrity (migration 0059): the database revokes an approval when
  // publishable content changes. The owner's OWN reschedule of an approved
  // post is the one change their existing approval already authorizes, so a
  // schedule-only edit goes through the dedicated reschedule function.
  const scheduleOnly = existing.status === "approved"
    && scheduledAt !== existing.scheduledAt
    && patch.title === existing.concept
    && patch.content === existing.composedCaption
    && patch.channel === encodeDraftChannel(existing.kind, existing.format)
    && (input.mediaBrief === undefined || (patch.media_brief ?? "") === existing.mediaBrief);
  if (scheduleOnly) {
    const { error: rescheduleError } = await admin.rpc("reschedule_reviewed_draft", {
      p_owner_user_id: ownerId, p_draft_id: draftId, p_publish_at: scheduledAt, p_content_version: existing.contentVersion,
    });
    if (rescheduleError) throw new Error(approvalErrorCode(rescheduleError.message));
    const view = await syncPostToCalendar(admin, ownerId, draftId);
    if (view) await refreshPendingDraftApproval(admin, ownerId, view);
    return view;
  }
  const writePatch = { ...patch };
  let write = admin.from("mara_drafts").update(writePatch).eq("owner_user_id", ownerId).eq("id", draftId);
  if (expectedContentVersion !== undefined) write = write.eq("content_version", expectedContentVersion);
  const { data, error } = await write.select("id").maybeSingle();
  if (!error && !data && expectedContentVersion !== undefined) throw new Error(APPROVAL_CONTENT_CHANGED);
  if (error || !data) throw new Error("post_update_failed");
  const view = await syncPostToCalendar(admin, ownerId, draftId);
  if (view) await refreshPendingDraftApproval(admin, ownerId, view);
  return view;
}

/** Keeps an open Assisted approval bound to the current draft revision. */
async function refreshPendingDraftApproval(admin: AdminClient, ownerId: string, view: PostView): Promise<void> {
  const { data: actions, error } = await admin.from("mara_pending_actions")
    .select("id,sanitized_arguments,new_value")
    .eq("owner_user_id", ownerId).eq("tool_name", "propose_calendar_item")
    .in("status", ["pending", "failed"])
    .contains("sanitized_arguments", { sourceDraftId: view.id });
  if (error) throw new Error("post_approval_refresh_failed");
  for (const action of actions ?? []) {
    if (!view.scheduledAt) {
      await admin.from("mara_pending_actions").update({
        status: "cancelled",
        result_summary: "The draft schedule was removed. This approval is no longer valid.",
        executed_at: new Date().toISOString(),
      }).eq("id", action.id).eq("owner_user_id", ownerId).in("status", ["pending", "failed"]);
      await admin.from("mara_tool_runs").update({
        status: "rejected",
        result_summary: "The draft changed and its approval was invalidated.",
        completed_at: new Date().toISOString(),
      }).eq("pending_action_id", action.id).eq("owner_user_id", ownerId);
      continue;
    }
    const argumentsValue = (action.sanitized_arguments ?? {}) as Record<string, unknown>;
    const next = {
      ...argumentsValue,
      title: view.concept,
      content: view.composedCaption,
      publishAt: view.scheduledAt,
      sourceDraftId: view.id,
      contentVersion: view.contentVersion,
    };
    await admin.from("mara_pending_actions").update({
      sanitized_arguments: next,
      new_value: { ...((action.new_value ?? {}) as Record<string, unknown>), ...next },
      status: "pending",
      error_summary: null,
      result_summary: "Draft updated. Review the latest version before confirming.",
      executed_at: null,
    }).eq("id", action.id).eq("owner_user_id", ownerId).in("status", ["pending", "failed"]);
    await admin.from("mara_tool_runs").update({
      sanitized_arguments: next,
      status: "pending_confirmation",
      error_summary: null,
      result_summary: "Draft updated and awaiting explicit user confirmation.",
      completed_at: null,
    }).eq("pending_action_id", action.id).eq("owner_user_id", ownerId);
  }
}

/**
 * A confirmation arrived for an approval whose draft changed underneath it
 * (lib/mara/tools.ts APPROVAL_STALE). Nothing was approved. Re-open the card
 * on the draft's CURRENT caption and schedule so the owner reviews what will
 * actually publish, or close it if the draft was rejected meanwhile.
 */
export async function reopenStaleDraftApproval(admin: AdminClient, ownerId: string, actionId: string, draftId: string): Promise<void> {
  const { error } = await admin.from("mara_pending_actions").update({
    status: "failed",
    error_summary: "The draft changed while you were confirming. Nothing was approved.",
  }).eq("id", actionId).eq("owner_user_id", ownerId).eq("status", "executing");
  if (error) throw new Error("approval_reopen_failed");
  const view = await getPostDraft(admin, ownerId, draftId);
  if (!view || view.status === "rejected") {
    await admin.from("mara_pending_actions").update({
      status: "cancelled",
      result_summary: "The draft was cancelled. This approval is no longer valid.",
      executed_at: new Date().toISOString(),
    }).eq("id", actionId).eq("owner_user_id", ownerId).in("status", ["pending", "failed"]);
    await admin.from("mara_tool_runs").update({
      status: "rejected",
      result_summary: "The draft was cancelled before this approval was applied.",
      completed_at: new Date().toISOString(),
    }).eq("pending_action_id", actionId).eq("owner_user_id", ownerId);
    return;
  }
  await refreshPendingDraftApproval(admin, ownerId, view);
}

function normalizeFormatInput(value: unknown): PostFormat {
  return value === "4:5" || value === "9:16" ? value : "1:1";
}

/** Stops the publishing job, or throws the truthful reason it cannot be stopped. */
async function stopPublishing(admin: AdminClient, ownerId: string, draftId: string): Promise<{ heldSubmission: boolean }> {
  const cancelled = await cancelPublishItem(admin, ownerId, draftId);
  const row = await getQueueItemForDraft(admin, ownerId, draftId);
  if (row?.status === "published" || row?.instagram_media_id) throw new Error(POST_ALREADY_PUBLISHED);
  if (row?.status === "publishing") throw new Error(POST_PUBLISHING);
  if (!cancelled && row && row.status !== "cancelled") throw new Error("post_cancel_unconfirmed");
  return { heldSubmission: mayAlreadyBeOnInstagram(row) };
}

/**
 * Cancels an approved item's schedule. The queue row is stopped FIRST, in one
 * atomic update, so a post the worker already took (or finished) is reported
 * as such and nothing else is touched. Only then is the calendar row removed.
 * `heldSubmission` means publishing is stopped but Instagram may already have
 * the post; its submission id is kept so it can never be sent again.
 * The draft row itself is untouched.
 */
export async function cancelPostSchedule(admin: AdminClient, ownerId: string, draftId: string): Promise<{ heldSubmission: boolean }> {
  const stopped = await stopPublishing(admin, ownerId, draftId);
  const { data: existing } = await admin.from("content_calendar_items").select("id")
    .eq("owner_user_id", ownerId).eq("source_draft_id", draftId).maybeSingle();
  if (existing?.id) await admin.from("content_calendar_items").delete().eq("owner_user_id", ownerId).eq("id", existing.id);
  return stopped;
}

/**
 * Switches an Instagram Post's source between "my own asset" and "existing
 * content" (a photo already shot), which is what unlocks MARA's caption, CTA
 * and timing suggestions. The source lives on the stored visual's row, so with
 * no visual yet there is nothing to write: the editor then sends the chosen
 * source with the next upload. Returns true when a row was updated.
 */
export async function setPostAssetOrigin(
  admin: AdminClient, ownerId: string, draftId: string, origin: "own_asset" | "existing_content",
): Promise<boolean> {
  const existing = await loadAssetRow(admin, ownerId, draftId);
  if (!existing) return false;
  const { error } = await admin.from(POST_ASSET_TABLE)
    .update({ origin: assetOriginFor(origin) })
    .eq("owner_user_id", ownerId).eq("draft_id", draftId);
  if (error) throw new Error("post_source_update_failed");
  return true;
}

export type DeletePostResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "publishing" | "published" | "instagram_unconfirmed" | "tiktok_in_flight" | "tiktok_published" };

/**
 * Permanently deletes a post the user owns. Refuses while Instagram is
 * publishing it, and always for a published one: a provider-confirmed publish
 * is a record Voom never erases. Order matters: the calendar row must go
 * first (its foreign key is `on delete restrict`), the queue row is cancelled
 * (the queue function never touches in-flight or published rows), the stored
 * file and its row are removed, and only then the draft itself. Credit-ledger
 * and media-generation rows keep their history: their links to the draft are
 * `on delete set null`.
 */
export async function deletePostDraft(admin: AdminClient, ownerId: string, draftId: string): Promise<DeletePostResult> {
  const { data: draft } = await admin.from("mara_drafts").select("id")
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (!draft) return { ok: false, reason: "not_found" };
  const queued = await getQueueItemForDraft(admin, ownerId, draftId);
  if (queued?.status === "publishing") return { ok: false, reason: "publishing" };
  if (queued?.status === "published") return { ok: false, reason: "published" };
  // Still being confirmed with Instagram: its record must outlive the answer.
  if (queued?.status === "scheduled" && mayAlreadyBeOnInstagram(queued)) return { ok: false, reason: "instagram_unconfirmed" };
  // A PostOnce send that may have reached TikTok (migration 0097) keeps the
  // whole post: refused BEFORE the calendar row or anything else is touched
  // (the database would refuse the draft delete anyway, but only after the
  // calendar entry was gone). An uncertain read throws: nothing is removed.
  const postOnce = (await postOnceTikTokDraftLocks(admin, ownerId, [draftId])).get(draftId);
  if (postOnce === "published") return { ok: false, reason: "tiktok_published" };
  if (postOnce) return { ok: false, reason: "tiktok_in_flight" };
  const { data: calendar } = await admin.from("content_calendar_items").select("id")
    .eq("owner_user_id", ownerId).eq("source_draft_id", draftId).maybeSingle();
  if (calendar?.id) await admin.from("content_calendar_items").delete().eq("owner_user_id", ownerId).eq("id", calendar.id);
  // Throws if the worker took the post meanwhile: the draft then stays.
  if (queued) await stopPublishing(admin, ownerId, draftId);
  const storagePath = await deletePostAsset(admin, ownerId, draftId);
  if (storagePath) await removePostAssetObject(admin, ownerId, storagePath);
  const { error } = await admin.from("mara_drafts").delete().eq("owner_user_id", ownerId).eq("id", draftId);
  if (error) throw new Error("post_delete_failed");
  return { ok: true };
}

/**
 * Instagram refused the previous media outright (container_error), so that
 * submission can never become a post. Its id is cleared, otherwise the owner's
 * replacement picture could never be approved.
 */
async function clearRejectedSubmission(admin: AdminClient, ownerId: string, draftId: string): Promise<void> {
  const row = await getQueueItemForDraft(admin, ownerId, draftId);
  if (row?.status === "failed" && row.container_id && !mayAlreadyBeOnInstagram(row)) await cancelPublishItem(admin, ownerId, draftId);
}

/** Approves a post. Approval saves state only; nothing is published. */
export async function approvePostDraft(admin: AdminClient, ownerId: string, draftId: string, options: {
  approvalOrigin?: "user" | "autopilot";
  /**
   * The content version the approver saw. Required for every approval: a
   * compare-and-swap: a draft that changed since (caption, media, schedule,
   * metadata) is NOT approved and APPROVAL_CONTENT_CHANGED is thrown.
   */
  expectedContentVersion: number;
  actionId?: string;
  campaignActionId?: string;
  weeklyReview?: { fingerprint: string; words: unknown[] };
}): Promise<PostView | null> {
  const expected = options?.expectedContentVersion;
  if (!Number.isSafeInteger(expected) || Number(expected) < 1) throw new Error(APPROVAL_CONTENT_CHANGED);
  if (options.approvalOrigin !== "autopilot") {
    // Instagram accepts JPEG, PNG and MP4 only. Approving anything else used to
    // succeed and then never publish.
    const asset = await loadAssetRow(admin, ownerId, draftId);
    if (typeof asset?.mime_type === "string" && asset.mime_type && !isPublishableMime(asset.mime_type)) throw new Error(POST_MEDIA_UNPUBLISHABLE);
    await clearRejectedSubmission(admin, ownerId, draftId);
  }
  const { error } = options.approvalOrigin === "autopilot" ? await admin.rpc("approve_autopilot_media_post", {
    p_owner: ownerId, p_draft: draftId, p_version: expected,
  }) : options.weeklyReview ? await admin.rpc("approve_weekly_reviewed_post", {
    p_owner_user_id: ownerId, p_draft_id: draftId, p_content_version: expected,
    p_fingerprint: options.weeklyReview.fingerprint, p_words: options.weeklyReview.words,
  }) : await admin.rpc("approve_reviewed_post", {
    p_owner_user_id: ownerId, p_draft_id: draftId, p_content_version: expected,
    p_origin: options?.approvalOrigin ?? "user", p_action_id: options?.actionId ?? null,
    p_campaign_action_id: options?.campaignActionId ?? null,
  });
  if (error) {
    const code = approvalErrorCode(error.message);
    // Name the real reason when it is that Instagram has, or may have, the post.
    if (code === "approval_invalid_state") await assertPostNotOnInstagram(admin, ownerId, draftId);
    throw new Error(code);
  }
  // Idempotent synchronization is safe to retry at the SAME reviewed version.
  const view = await syncPostToCalendar(admin, ownerId, draftId);
  if (!view || view.status !== "approved" || view.contentVersion !== expected) throw new Error(APPROVAL_CONTENT_CHANGED);
  return view;
}

/** Thrown by approvePostDraft when the draft no longer matches the version that was approved. */
export const APPROVAL_CONTENT_CHANGED = "approval_content_changed";

/** Rejects one owned draft and closes its matching approval without deleting it. */
export async function rejectPostDraft(admin: AdminClient, ownerId: string, draftId: string, actionId?: string): Promise<PostView | null> {
  const { data, error } = await admin.rpc("reject_reviewed_post", {
    p_owner_user_id: ownerId, p_draft_id: draftId, p_action_id: actionId ?? null,
  });
  if (error) throw new Error(approvalErrorCode(error.message));
  if (!data) return null;
  return getPostDraft(admin, ownerId, draftId);
}


export async function syncPostToCalendar(admin: AdminClient, ownerId: string, draftId: string): Promise<PostView | null> {
  const view = await getPostDraft(admin, ownerId, draftId);
  if (!view) return null;
  const publishAt = view.scheduledAt ?? new Date().toISOString();
  if (view.internalState === "draft") {
    const { data: existing } = await admin.from("content_calendar_items").select("id")
      .eq("owner_user_id", ownerId).eq("source_draft_id", draftId).maybeSingle();
    if (existing?.id) await admin.from("content_calendar_items").delete().eq("owner_user_id", ownerId).eq("id", existing.id);
    // Un-approving must also stop auto-publishing. Published/in-flight items
    // are never cancelled by this.
    await cancelPublishItem(admin, ownerId, draftId).catch(() => false);
    // Media can arrive after a card opened: keep any open approval card on the
    // draft's current version so the owner confirms the complete post (media
    // included) instead of hitting a stale-version conflict.
    await refreshPendingDraftApproval(admin, ownerId, view).catch(() => undefined);
    return getPostDraft(admin, ownerId, draftId);
  }
  const { error: mirrorError } = await admin.rpc("sync_reviewed_post_calendar", {
    p_owner_user_id: ownerId, p_draft_id: draftId, p_content_version: view.contentVersion,
  });
  if (mirrorError) throw new Error(approvalErrorCode(mirrorError.message));
  await syncPostToPublishQueue(admin, ownerId, draftId, view, publishAt);
  return getPostDraft(admin, ownerId, draftId);
}

/**
 * Mirrors an approved+scheduled post into the durable Instagram publish queue,
 * so the cron worker can auto-publish it. Idempotent by (owner, draft), so
 * repeated saves/approvals never create a second publish identity, and a
 * published item is never re-queued.
 *
 * A post with no schedule, or an unpublishable file type is NOT queued — Voom
 * would rather show nothing than promise a publish it cannot perform.
 *
 * A post whose visual is STILL GENERATING is held truthfully in
 * 'waiting_for_media': the schedule stays real, and when the visual is stored
 * the next sync flips the row to 'scheduled' and the worker publishes it. It
 * is never silently cancelled — that was the root cause of the production
 * 6:30 PM incident where an item stayed "Scheduled" in the UI while no queue
 * row existed or the row had been withdrawn.
 */
export async function syncPostToPublishQueue(
  admin: AdminClient, ownerId: string, draftId: string, view: PostView, publishAt: string,
): Promise<void> {
  if (!view.scheduledAt) {
    await cancelPublishItem(admin, ownerId, draftId).catch(() => false);
    return;
  }
  // No stored visual yet: hold the schedule truthfully instead of dropping it.
  if (!view.visualReady || !view.visual) {
    // The schedule is already dead (well past its time with no media): never
    // re-arm it — the item derives Missed and the user decides.
    if (isLateSchedule(view.scheduledAt)) {
      await admin.rpc("expire_instagram_publish_jobs", { p_now: new Date().toISOString(), p_owner_user_id: ownerId, p_draft_id: draftId });
      return;
    }
    const mediaKind = queueMediaKindForDraft(view);
    if (!mediaKind) {
      // No publishable route for this draft kind at all — cancelling is the
      // truthful state here (nothing could ever publish it).
      await cancelPublishItem(admin, ownerId, draftId).catch(() => false);
      return;
    }
    await enqueuePublishItem(admin, {
      ownerId,
      draftId,
      calendarItemId: await findCalendarItemId(admin, ownerId, draftId),
      mediaKind,
      caption: mediaKind === "story" ? "" : truncateCaption(view.composedCaption),
      scheduledAt: view.scheduledAt ?? publishAt,
      waitingForMedia: true,
      contentVersion: view.contentVersion,
    }).catch(() => null);
    return;
  }
  if (!isPublishableMime(view.visual.mimeType)) return;
  const mediaKind = publishMediaKindForMime(view.visual.mimeType, view.kind);
  if (!mediaKind) return;
  // Bounded late-media grace: a visual finishing minutes after its scheduled
  // time still publishes (the existing late-arriving-visual policy); a visual
  // arriving HOURS late never auto-publishes — the queue row is withdrawn and
  // the item derives Missed so the user explicitly chooses Post now.
  if (isLateSchedule(view.scheduledAt)) {
    await admin.rpc("expire_instagram_publish_jobs", { p_now: new Date().toISOString(), p_owner_user_id: ownerId, p_draft_id: draftId });
    return;
  }
  const calendarItemId = await findCalendarItemId(admin, ownerId, draftId);
  await enqueuePublishItem(admin, {
    ownerId,
    draftId,
    calendarItemId,
    mediaKind,
    // Stories are enqueued without caption text: Meta's Story container has no
    // caption parameter, so Voom never promises or sends one.
    caption: mediaKind === "story" ? "" : truncateCaption(view.composedCaption),
    scheduledAt: view.scheduledAt ?? publishAt,
    contentVersion: view.contentVersion,
  }).catch(() => null);
}

/**
 * True when a schedule is so far past its time that publishing it would be an
 * hours-late silent publish. The grace matches the missed-derivation window.
 */
function isLateSchedule(scheduledAt: string | null): boolean {
  if (!scheduledAt) return false;
  const value = Date.parse(scheduledAt);
  return Number.isFinite(value) && automaticPublishExpired(scheduledAt);
}

/** The publish media kind a draft will use once its visual exists. */
function queueMediaKindForDraft(view: PostView): PublishMediaKind | null {
  if (view.kind === "story") return "story";
  if (view.kind === "reel") return "reel";
  // Feed posts depend on the mime type; image-only. The visual will decide —
  // until then a feed post has no reserved kind, so nothing is queued.
  return null;
}

/**
 * Stores the visual privately and links it to the draft. The row is written
 * only after the upload succeeds, so a post can never show a visual Voom does
 * not own. Returns the previous storage path so the caller can delete it.
 */
export interface PostAssetIngestionDiagnostics extends IngestionLogContext {
  detectedKind: "image" | "video";
  detectedMime: string;
}

function logPostAssetStage(stage: IngestionStage, diagnostics?: PostAssetIngestionDiagnostics, code?: IngestionLogContext["code"]): void {
  if (!diagnostics) return;
  logIngestionStage(stage, {
    ...diagnostics,
    kind: diagnostics.detectedKind,
    mimeType: diagnostics.detectedMime,
    code,
  });
}

export async function putPostAsset(
  admin: AdminClient,
  ownerId: string,
  draftId: string,
  input: { bytes: Uint8Array; mimeType: string; extension: string; displayName: string; origin: PostOrigin; contentVersion?: number; maraGeneratedVideo?: boolean },
  diagnostics?: PostAssetIngestionDiagnostics,
): Promise<{ storagePath: string; previousStoragePath: string | null }> {
  // Ownership only. Uploading never depends on a format DB column — production
  // 0021 has none. mara_drafts.channel remains the source of truth for 1:1 / 4:5.
  const { data: draftRow, error: draftError } = await admin.from("mara_drafts").select("id,kind")
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (draftError) {
    logPostAssetStage("draft_read", diagnostics, "db_failure");
    throw new IngestionFailure("db_failure", "draft_read");
  }
  if (!draftRow) {
    logPostAssetStage("draft_read", diagnostics, "ownership_failure");
    throw new IngestionFailure("ownership_failure", "draft_read");
  }
  logPostAssetStage("draft_read", diagnostics);

  const digest = createHash("sha256").update(input.bytes).digest("hex").slice(0, 16);
  // A separate server-controlled namespace lets the DB grant MARA's validated
  // MP4s the full generated-video limit without widening ordinary uploads.
  const isMaraGeneratedVideo = input.maraGeneratedVideo === true
    && input.origin === "mara"
    && input.mimeType === "video/mp4"
    && input.extension === "mp4";
  const storagePath = isMaraGeneratedVideo
    ? `${ownerId}/mara-generated-videos/${digest}-${draftId}.mp4`
    : `${ownerId}/post-assets/${digest}-${draftId}.${input.extension}`;
  // The path is derived from the content digest and the draft, so re-uploading
  // the identical file resolves to the same object. upsert keeps that a no-op
  // instead of a failure; callers compare paths before deleting anything.
  const row = buildPostDraftAssetWrite({
    ownerUserId: ownerId,
    draftId,
    storagePath,
    displayName: input.displayName,
    mimeType: input.mimeType,
    byteSize: input.bytes.length,
    origin: input.origin,
    kind: typeof draftRow.kind === "string" ? draftRow.kind : undefined,
  });

  try {
    const linked = await persistUploadedPostAsset({
      upload: async () => {
        const { error: uploadError } = await admin.storage.from(POST_ASSET_BUCKET)
          .upload(storagePath, input.bytes, { contentType: input.mimeType, upsert: true });
        if (uploadError) throw new Error("upload");
        logPostAssetStage("storage_upload", diagnostics);
      },
      loadPreviousPath: async () => {
        const { data: previous, error: previousError } = await admin.from(POST_ASSET_TABLE).select(ASSET_COLUMNS)
          .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
        if (previousError) throw new Error("previous");
        return typeof previous?.storage_path === "string" ? previous.storage_path : null;
      },
      upsert: async (assetRow) => {
        if (draftRow.kind === "youtube_video" || draftRow.kind === "youtube_short" || draftRow.kind === "tiktok_video") {
          const { data, error } = await admin.rpc(draftRow.kind === "tiktok_video" ? "attach_tiktok_uploaded_video" : "attach_youtube_uploaded_video", {
            p_owner: ownerId, p_draft: draftId, p_version: input.contentVersion,
            p_path: assetRow.storage_path, p_name: assetRow.display_name, p_bytes: assetRow.byte_size,
          });
          if (error || data !== true) throw new Error("youtube_asset_link_failed");
          logPostAssetStage("db_upsert", diagnostics);
          return;
        }
        const { error } = await retryDeadlock(() => admin.from(POST_ASSET_TABLE).upsert(assetRow, { onConflict: "owner_user_id,draft_id" }));
        if (error) throw new Error("upsert");
        logPostAssetStage("db_upsert", diagnostics);
      },
      removeUploaded: async () => {
        // A failed write/read can hide an existing or committed attachment.
        // Remove a genuine orphan only after successful reference checks.
        await removePostAssetObject(admin, ownerId, storagePath);
      },
      row,
    });
    return { storagePath, previousStoragePath: linked.previousStoragePath };
  } catch (reason) {
    if (reason instanceof PostAssetPersistError && reason.code === "storage_failure") {
      logPostAssetStage("storage_upload", diagnostics, "storage_failure");
      // Historical internal label retained for backwards-compatible diagnostics:
      // throw new Error("post_asset_upload_failed");
      throw new IngestionFailure("storage_failure", "storage_upload");
    }
    logPostAssetStage("db_upsert", diagnostics, "db_failure");
    throw new IngestionFailure("db_failure", "db_upsert");
  }
}

/** Upload a generation-specific image object; attaching it is a separate atomic RPC. */
export async function putWorkflowImageObject(
  admin: AdminClient, ownerId: string, draftId: string, generationId: string,
  input: { bytes: Uint8Array; mimeType: string; extension: "jpg" | "png" | "webp" },
): Promise<string> {
  const digest = createHash("sha256").update(input.bytes).digest("hex");
  const key = createHash("sha256").update(`${generationId}:${digest}`).digest("hex").slice(0, 16);
  const path = `${ownerId}/post-assets/${key}-${draftId}.${input.extension}`;
  const { error } = await admin.storage.from(POST_ASSET_BUCKET)
    .upload(path, input.bytes, { contentType: input.mimeType, upsert: true });
  if (error) throw new IngestionFailure("storage_failure", "storage_upload");
  return path;
}

/**
 * Uploads a validated standard MARA MP4 without linking its metadata row yet.
 * The caller completes the asset-row and generation-row writes together via
 * complete_mara_video_generation, so a lost database acknowledgement cannot
 * leave a visible asset paired with a refunded/failed generation.
 */
export async function putMaraGeneratedVideoObject(
  admin: AdminClient,
  ownerId: string,
  draftId: string,
  generationId: string,
  input: { bytes: Uint8Array; mimeType: "video/mp4"; displayName: string },
): Promise<{ storagePath: string; previousStoragePath: string | null }> {
  const { data: draft, error: draftError } = await admin.from("mara_drafts").select("id,kind")
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (draftError) throw new IngestionFailure("db_failure", "draft_read");
  if (!draft || (draft.kind !== "reel" && draft.kind !== "story")) throw new IngestionFailure("ownership_failure", "draft_read");

  const { data: previous, error: previousError } = await admin.from(POST_ASSET_TABLE).select("storage_path")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
  if (previousError) throw new IngestionFailure("db_failure", "db_upsert");
  const previousStoragePath = typeof previous?.storage_path === "string" ? previous.storage_path : null;
  // Bind the object key to both this generation and its immutable output. A
  // replacement job can never share an unreferenced key with an older worker,
  // while a retry of the same provider result safely reuses the same object.
  const digest = createHash("sha256").update(input.bytes).digest("hex");
  const objectKey = createHash("sha256").update(`${generationId}:${digest}`).digest("hex").slice(0, 16);
  const storagePath = `${ownerId}/mara-generated-videos/${objectKey}-${draftId}.mp4`;
  const { error: uploadError } = await admin.storage.from(POST_ASSET_BUCKET)
    .upload(storagePath, input.bytes, { contentType: "video/mp4", upsert: true });
  if (uploadError) throw new IngestionFailure("storage_failure", "storage_upload");
  return { storagePath, previousStoragePath };
}

/** Confirms the owner-scoped metadata row still points at the just-uploaded object. */
export async function verifyPostAssetStored(
  admin: AdminClient,
  ownerId: string,
  draftId: string,
  storagePath: string,
  diagnostics?: PostAssetIngestionDiagnostics,
): Promise<void> {
  const { data, error } = await admin.from(POST_ASSET_TABLE).select("storage_path,status")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
  if (error || !data || data.status !== "uploaded" || data.storage_path !== storagePath) {
    logPostAssetStage("stored", diagnostics, "db_failure");
    throw new IngestionFailure("db_failure", "stored");
  }
  logPostAssetStage("stored", diagnostics);
}

/**
 * Deletes only an owner-scoped object proven unreferenced by every media
 * registry. A failed/unknown count is not evidence that the object is unused.
 * Publishing jobs resolve their media through these asset/generation records.
 */
export async function removePostAssetObject(admin: AdminClient, ownerId: string, storagePath: string): Promise<void> {
  // Direct-upload capabilities can outlive cancellation. Only the durable
  // YouTube upload cleaner may delete these immutable paths after its grace.
  if (/^[a-f0-9-]{36}\/youtube-uploads\/[a-f0-9-]{36}\.mp4$/.test(storagePath)) return;
  if (!ownerId || !storagePath.startsWith(`${ownerId}/`) || storagePath.split("/").some(part => part === "." || part === "..")) return;
  for (const table of ["mara_media_generations", POST_ASSET_TABLE, "reel_draft_assets", "instagram_media_assets"]) {
    const { count, error } = await admin.from(table)
      .select("id", { count: "exact", head: true }).eq("owner_user_id", ownerId).eq("storage_path", storagePath);
    // Require an explicit successful, exact zero; null, missing or malformed
    // counts (including timeouts/transport errors) must retain the object.
    if (error !== null || count !== 0) return;
  }
  // A PostOnce send may still fetch this object through its bound URL (0097).
  if (await countPostOnceMediaHolds(admin, ownerId, storagePath) !== 0) return;
  await admin.storage.from(POST_ASSET_BUCKET).remove([storagePath]);
}

export async function deletePostAsset(admin: AdminClient, ownerId: string, draftId: string): Promise<string | null> {
  const existing = await loadAssetRow(admin, ownerId, draftId);
  if (!existing) return null;
  const { error } = await admin.from(POST_ASSET_TABLE).delete().eq("owner_user_id", ownerId).eq("draft_id", draftId);
  if (error) throw new Error("post_asset_delete_failed");
  return typeof existing.storage_path === "string" ? existing.storage_path : null;
}

/**
 * Reads the brand context Post Studio prompts with: the core `businesses`
 * fields plus the Brand Kit extras (`lib/brand/context.ts`, migration 0075).
 * Array fields are joined with ", " exactly as before.
 */
export async function loadPostBrandContext(admin: AdminClient, ownerId: string): Promise<PostBrandContext | null> {
  const context = await loadBrandContext(admin, ownerId);
  if (!context) return null;
  return {
    brandName: context.brandName,
    brandDescription: context.brandDescription,
    industry: context.industry,
    targetCustomer: context.targetCustomer.join(","),
    mainGoal: context.mainGoal,
    brandPersonality: context.brandPersonality.join(","),
    contentFrequency: context.contentFrequency,
    brandKit: brandKitPromptContext(context.kit),
  };
}

/** Reads the active marketing plan, if the user has one. */
export async function loadPostPlanContext(admin: AdminClient, ownerId: string) {
  const { data } = await admin.from("marketing_plans")
    .select("business_goal,weekly_strategy,planned_posts,valid_until")
    .eq("owner_user_id", ownerId).eq("status", "active").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const posts = Array.isArray(data.planned_posts) ? data.planned_posts : [];
  const topics = posts
    .map((post) => (post && typeof post === "object" && "topic" in post ? String((post as { topic?: unknown }).topic ?? "") : ""))
    .filter(Boolean);
  return {
    businessGoal: String(data.business_goal ?? ""),
    weeklyStrategy: String(data.weekly_strategy ?? ""),
    topics,
    validUntil: typeof data.valid_until === "string" ? data.valid_until : null,
  };
}


/**
 * Batch-resolves how Content Calendar entries should be labelled, using the
 * drafts they came from and where each draft's visual originated. Entries that
 * did not come from Post Studio are simply absent from the returned map, so
 * existing calendar entries keep their current appearance.
 */
export async function resolveCalendarContentTypes(
  admin: AdminClient, ownerId: string, sourceDraftIds: (string | null | undefined)[],
): Promise<Map<string, string>> {
  const ids = [...new Set(sourceDraftIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
  const labels = new Map<string, string>();
  if (!ids.length) return labels;

  const [{ data: drafts }, { data: assets }] = await Promise.all([
    admin.from("mara_drafts").select("id,kind").eq("owner_user_id", ownerId).in("id", ids),
    admin.from(POST_ASSET_TABLE).select("draft_id,origin").eq("owner_user_id", ownerId).in("draft_id", ids),
  ]);

  const originByDraft = new Map<string, string | null>(
    ((assets ?? []) as Record<string, unknown>[]).map((row) => [String(row.draft_id), (row.origin as string | null) ?? null]),
  );
  for (const row of (drafts ?? []) as Record<string, unknown>[]) {
    const draftId = String(row.id);
    if (!isPostDraftKind(row.kind)) continue;
    labels.set(draftId, postTypeLabel(String(row.kind), originByDraft.get(draftId) ?? null));
  }
  return labels;
}

/** Single-entry convenience wrapper around resolveCalendarContentTypes. */
export async function resolveCalendarContentType(
  admin: AdminClient, ownerId: string, sourceDraftId: string | null | undefined,
): Promise<string | null> {
  const labels = await resolveCalendarContentTypes(admin, ownerId, [sourceDraftId]);
  return (typeof sourceDraftId === "string" ? labels.get(sourceDraftId) : null) ?? null;
}

export type { PostDraftKind, PostFormat, PostInternalState, PostOrigin };
