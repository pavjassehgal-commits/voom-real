/**
 * Wave 2.3 — the version strip ("v1 v2 v3", blueprint section 1).
 *
 * Pure and browser-safe. Builds the ordered list of picture versions for one
 * post from the owner's stored records. Storage paths are used only to work
 * out which version is current and are never part of the result.
 *
 * Sources of truth:
 * - Every completed MARA picture generation for the draft keeps its stored
 *   object (orphan cleanup refuses paths a generation still references).
 * - The post's current picture is the post_draft_assets row. An uploaded
 *   photo that replaced an earlier upload is not kept, so only the CURRENT
 *   upload can appear.
 */

export const MAX_PICTURE_VERSIONS = 12;

export interface GenerationVersionRow {
  id: string;
  storage_path: string | null;
  mime_type: string | null;
  status: string;
  media_type: string;
  created_at: string;
  completed_at: string | null;
}

export interface CurrentAssetRow {
  storage_path: string | null;
  mime_type: string | null;
  status: string | null;
  origin: string | null;
  updated_at: string | null;
}

export interface PictureVersion {
  /** Generation id, or "current-upload" for the owner's own current photo. */
  id: string;
  label: string;
  source: "mara" | "upload";
  createdAt: string;
  current: boolean;
  mimeType: string;
}

/** Internal shape: the server signs `storagePath` and then drops it. */
export interface PictureVersionWithPath extends PictureVersion {
  storagePath: string;
}

const IMAGE_MIME = /^image\/(png|jpeg|webp)$/;

export function buildPictureVersions(
  generations: readonly GenerationVersionRow[],
  current: CurrentAssetRow | null,
): PictureVersionWithPath[] {
  const currentPath = current?.status === "uploaded" && typeof current.storage_path === "string" ? current.storage_path : null;
  const seen = new Set<string>();
  const usable = generations
    .filter((row) => row.media_type === "image" && row.status === "completed" && typeof row.storage_path === "string" && row.storage_path
      && IMAGE_MIME.test(row.mime_type ?? ""))
    .sort((a, b) => (a.completed_at ?? a.created_at).localeCompare(b.completed_at ?? b.created_at) || a.id.localeCompare(b.id))
    // The same stored picture is one version, however many records point at it.
    .filter((row) => (seen.has(row.storage_path!) ? false : (seen.add(row.storage_path!), true)));

  const versions: Omit<PictureVersionWithPath, "label">[] = usable.map((row) => ({
    id: row.id,
    source: "mara",
    createdAt: row.completed_at ?? row.created_at,
    current: row.storage_path === currentPath,
    mimeType: row.mime_type!,
    storagePath: row.storage_path!,
  }));
  if (currentPath && !seen.has(currentPath) && IMAGE_MIME.test(current?.mime_type ?? "")) {
    versions.push({
      id: "current-upload",
      source: "upload",
      createdAt: current?.updated_at ?? "",
      current: true,
      mimeType: current!.mime_type!,
      storagePath: currentPath,
    });
  }
  // Bounded: keep the newest versions, always including the current one.
  let bounded = versions.slice(-MAX_PICTURE_VERSIONS);
  const currentVersion = versions.find((version) => version.current);
  if (currentVersion && !bounded.includes(currentVersion)) bounded = [currentVersion, ...bounded.slice(-(MAX_PICTURE_VERSIONS - 1))];
  // Labels follow the full history, so v3 stays v3 when older ones are hidden.
  return bounded.map((version) => ({ ...version, label: `v${versions.indexOf(version) + 1}` }));
}

/** Strips anything that must not reach the browser. */
export function publicPictureVersion(version: PictureVersionWithPath, previewUrl: string | null): PictureVersion & { previewUrl: string | null } {
  return { id: version.id, label: version.label, source: version.source, createdAt: version.createdAt, current: version.current, mimeType: version.mimeType, previewUrl };
}
