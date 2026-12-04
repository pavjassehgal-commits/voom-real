import "server-only";
import type { createAdminClient } from "@/utils/supabase/admin";
import { isPostDraftKind } from "@/lib/post/core";
import { POST_ASSET_BUCKET, POST_ASSET_SIGNED_TTL_SECONDS } from "@/lib/post/server-data";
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
