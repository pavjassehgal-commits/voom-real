import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getCurrentUser } from "@/lib/voom/server-data";
import { POST_ASSET_MAX_BYTES } from "@/lib/post/asset";
import { isPostDraftKind } from "@/lib/post/core";
import { POST_ASSET_BUCKET, getPostDraft } from "@/lib/post/server-data";
import { ingestionError, requestIdFrom } from "@/lib/media/ingestion-error";
import { createAdminClient } from "@/utils/supabase/admin";
import { POST as storeAsset } from "../route";

/**
 * Files over the host's 4.5 MB request limit (most phone Reels) can't reach the
 * upload route. They go straight to private storage with a one-time link made
 * here, then the SAME upload route validates and stores them. The temporary
 * copy is always removed; nothing is attached until that route accepts it.
 */
export const runtime = "nodejs";
export const maxDuration = 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEFTOVER_MS = 2 * 60 * 60_000; // Signed upload links last two hours.
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), size: z.number().int().positive() }).strict(),
  z.object({ action: z.literal("complete"), uploadId: z.string().uuid(), name: z.string().min(1).max(255), origin: z.enum(["own_asset", "existing_content"]) }).strict(),
]);

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const requestId = requestIdFrom(request, randomUUID());
  const user = await getCurrentUser();
  if (!user) return ingestionError("not_authenticated", "Please log in again.", 401, requestId);
  const { id } = await params;
  if (!UUID_RE.test(id)) return ingestionError("not_found", "That post was not found.", 404, requestId);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return ingestionError("invalid_file", "Choose one valid file.", 400, requestId);
  const input = parsed.data;

  const folder = `${user.id}/post-uploads`;
  try {
    const admin = createAdminClient();
    const files = admin.storage.from(POST_ASSET_BUCKET);
    const post = await getPostDraft(admin, user.id, id);
    if (!post) return ingestionError("not_found", "That post was not found.", 404, requestId);
    if (!isPostDraftKind(post.kind)) return ingestionError("action_required", "Use this post's own video upload.", 409, requestId);

    if (input.action === "start") {
      if (input.size > POST_ASSET_MAX_BYTES) return ingestionError("file_too_large", "That file is too large. Choose one file up to 20 MB.", 413, requestId);
      // Uploads abandoned before "complete" are swept by the owner's next one.
      const { data: old } = await files.list(folder, { limit: 100 });
      const stale = (old ?? []).filter((file) => file.created_at && Date.now() - Date.parse(file.created_at) > LEFTOVER_MS);
      if (stale.length) await files.remove(stale.map((file) => `${folder}/${file.name}`));
      const uploadId = randomUUID();
      const { data, error } = await files.createSignedUploadUrl(`${folder}/${uploadId}`);
      if (error || !data) throw new Error("upload_link_failed");
      return Response.json({ uploadId, url: data.signedUrl }, { headers: { "Cache-Control": "no-store" } });
    }

    // The owner comes from the session, so an id can only ever name their own file.
    const path = `${folder}/${input.uploadId}`;
    const { data: blob, error } = await files.download(path);
    if (error || !blob) return ingestionError("storage_failure", "The upload didn't finish. Nothing changed. Please choose the file again.", 409, requestId);
    try {
      const form = new FormData();
      form.set("file", new File([blob], input.name));
      form.set("origin", input.origin);
      return await storeAsset(new Request(request.url, { method: "POST", body: form, headers: { "x-request-id": requestId } }), { params: Promise.resolve({ id }) });
    } finally {
      await files.remove([path]).catch(() => undefined);
    }
  } catch {
    return ingestionError("storage_failure", "Voom couldn't store that file safely. Nothing changed. Please retry.", 503, requestId);
  }
}
