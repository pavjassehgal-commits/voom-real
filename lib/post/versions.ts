import "server-only";
import type { createAdminClient } from "@/utils/supabase/admin";
import { buildPostDraftAssetWrite, isPostDraftKind } from "@/lib/post/core";
import { POST_ASSET_BUCKET, POST_ASSET_SIGNED_TTL_SECONDS, syncPostToCalendar, type PostView } from "@/lib/post/server-data";
import {
  buildPictureVersions, publicPictureVersion, MAX_PICTURE_VERSIONS,
  type CurrentAssetRow, type GenerationVersionRow, type PictureVersion,
} from "@/lib/voom/editor/versions-core";

type AdminClient = ReturnType<typeof createAdminClient>;

/** Records read per draft. Bounded so a long history cannot grow the response. */
const GENERATION_READ_LIMIT = MAX_PICTURE_VERSIONS * 4;

export class PictureVersionReadError extends Error {
  constructor() { super("picture_versions_unavailable"); }
}

/**
 * Read-only picture history for ONE of the owner's Instagram drafts.
 * Every query is scoped by owner_user_id; another account's draft id returns
 * null exactly like a missing one. Prompts, storage paths, provider data and
 * costs are never selected for the response.
 */
export async function listPictureVersions(
  admin: AdminClient, ownerId: string, draftId: string,
): Promise<{ versions: (PictureVersion & { previewUrl: string | null })[] } | null> {
  const { data: draft, error: draftError } = await admin.from("mara_drafts").select("id,kind")
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (draftError) throw new PictureVersionReadError();
  if (!draft || !isPostDraftKind(draft.kind)) return null;

  const [generations, asset] = await Promise.all([
    admin.from("mara_media_generations")
      .select("id,storage_path,mime_type,status,media_type,created_at,completed_at")
      .eq("owner_user_id", ownerId).eq("draft_id", draftId)
      .eq("media_type", "image").eq("status", "completed")
      .order("created_at", { ascending: false }).limit(GENERATION_READ_LIMIT),
    admin.from("post_draft_assets").select("storage_path,mime_type,status,origin,updated_at")
      .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle(),
  ]);
  if (generations.error || asset.error) throw new PictureVersionReadError();

  const versions = buildPictureVersions((generations.data ?? []) as GenerationVersionRow[], (asset.data ?? null) as CurrentAssetRow | null);
  // Defence in depth: only this owner's own objects are ever signed.
  const ownPaths = versions.filter((version) => version.storagePath.startsWith(`${ownerId}/`));
  const signed = ownPaths.length
    ? await admin.storage.from(POST_ASSET_BUCKET).createSignedUrls(ownPaths.map((version) => version.storagePath), POST_ASSET_SIGNED_TTL_SECONDS)
    : { data: [], error: null };
  const urls = new Map<string, string>();
  if (!signed.error) {
    for (const entry of signed.data ?? []) {
      if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
    }
  }
  return { versions: ownPaths.map((version) => publicPictureVersion(version, urls.get(version.storagePath) ?? null)) };
}

export type RestorePictureResult =
  | { ok: true; post: PostView; approvalWithdrawn: boolean; label: string }
  | { ok: false; reason: "not_found" | "unsupported" | "stale" | "in_flight" | "version_not_found" | "already_current" };

const IMAGE_MIME = /^image\/(png|jpeg|webp)$/;
const IN_FLIGHT_STATUSES = new Set(["publishing", "published"]);

/**
 * "Go back to a version": makes one of the owner's completed MARA pictures
 * the post's picture again.
 *
 * - Exact version check: refused unless the draft is still at the content
 *   version the owner was looking at.
 * - Re-review: the picture is publishable content. The 0059 media trigger
 *   bumps the content version, withdraws any approval and cancels unclaimed
 *   publishing jobs, so a restored post is never published without a new yes.
 * - Refused while Instagram is publishing the post or after it is published.
 * - No provider call, no credit, no copy change. The previous picture object
 *   is not deleted (uploads are not part of kept history, but an owner's own
 *   file is never discarded by a restore).
 */
export async function restorePictureVersion(
  admin: AdminClient, ownerId: string, draftId: string,
  input: { versionId: string; expectedContentVersion: number },
  /** Test seam only; production always uses the real calendar/queue sync. */
  deps: { sync?: typeof syncPostToCalendar } = {},
): Promise<RestorePictureResult> {
  const sync = deps.sync ?? syncPostToCalendar;
  const { data: draft, error: draftError } = await admin.from("mara_drafts").select("id,kind,status,content_version")
    .eq("owner_user_id", ownerId).eq("id", draftId).maybeSingle();
  if (draftError) throw new PictureVersionReadError();
  if (!draft) return { ok: false, reason: "not_found" };
  if (draft.kind !== "instagram_post") return { ok: false, reason: "unsupported" };
  if (Number(draft.content_version) !== input.expectedContentVersion) return { ok: false, reason: "stale" };

  const { data: queue, error: queueError } = await admin.from("instagram_publish_queue").select("status,container_id")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
  if (queueError) throw new PictureVersionReadError();
  if (queue && (IN_FLIGHT_STATUSES.has(String(queue.status)) || queue.container_id)) return { ok: false, reason: "in_flight" };

  const [generationRead, assetRead] = await Promise.all([
    admin.from("mara_media_generations").select("id,storage_path,mime_type,byte_size,status,media_type")
      .eq("owner_user_id", ownerId).eq("draft_id", draftId).eq("id", input.versionId).maybeSingle(),
    admin.from("post_draft_assets").select("storage_path")
      .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle(),
  ]);
  if (generationRead.error || assetRead.error) throw new PictureVersionReadError();
  const generation = generationRead.data;
  if (!generation || generation.status !== "completed" || generation.media_type !== "image"
    || typeof generation.storage_path !== "string" || !generation.storage_path.startsWith(`${ownerId}/`)
    || !IMAGE_MIME.test(String(generation.mime_type ?? "")) || !(Number(generation.byte_size) > 0)) {
    return { ok: false, reason: "version_not_found" };
  }
  if (assetRead.data?.storage_path === generation.storage_path) return { ok: false, reason: "already_current" };

  // Label from the same history the strip shows, so the message matches.
  const listed = await listPictureVersions(admin, ownerId, draftId);
  const label = listed?.versions.find((version) => version.id === generation.id)?.label ?? "That version";

  const row = buildPostDraftAssetWrite({
    ownerUserId: ownerId, draftId, storagePath: generation.storage_path,
    displayName: `MARA visual · ${label}`, mimeType: String(generation.mime_type), byteSize: Number(generation.byte_size),
    origin: "mara", kind: "instagram_post",
  });
  const { error: writeError } = await admin.from("post_draft_assets").upsert(row, { onConflict: "owner_user_id,draft_id" });
  if (writeError) throw new Error("picture_restore_failed");

  const post = await sync(admin, ownerId, draftId);
  // The media trigger must have produced a newer version; anything else is
  // not a verified restore.
  if (!post || post.contentVersion <= input.expectedContentVersion) throw new Error("picture_restore_unverified");
  return { ok: true, post, approvalWithdrawn: draft.status === "approved", label };
}
