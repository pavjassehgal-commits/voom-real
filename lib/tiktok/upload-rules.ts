/** Decimal MB: deliberately smaller than YouTube's existing 50 MiB default. */
export const TIKTOK_DIRECT_UPLOAD_MAX_BYTES = 50_000_000;
export const TIKTOK_UPLOAD_BUCKET = "mara-media";
export const TIKTOK_UPLOAD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function validTikTokUploadFile(name: unknown, size: unknown): boolean {
  return typeof name === "string" && name.length > 0 && name.length <= 180 && /\.mp4$/i.test(name)
    && Number.isSafeInteger(size) && Number(size) > 0 && Number(size) <= TIKTOK_DIRECT_UPLOAD_MAX_BYTES;
}
export function validTikTokUploadPath(u: {id: string; owner_user_id: string | null; business_id: string | null; draft_id: string | null; storage_path: string}): boolean {
  return [u.id,u.owner_user_id,u.business_id,u.draft_id].every(v => typeof v === "string" && TIKTOK_UPLOAD_UUID.test(v))
    && u.storage_path === `${u.owner_user_id}/tiktok-uploads/${u.business_id}/${u.draft_id}/${u.id}.mp4`;
}
