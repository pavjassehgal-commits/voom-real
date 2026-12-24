import { POST_ASSET_MAX_BYTES } from "./asset.ts";

/** Below the host's 4.5 MB request limit, with room for the form around the file. */
export const POST_ASSET_FORM_BYTES = 4 * 1024 * 1024;

const TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mov: "video/quicktime",
};
const refusal = (error: string, status: number) => Response.json({ error }, { status });

/**
 * Attaches one file to an Instagram post. Always resolves to the upload route's
 * own JSON answer, whichever way the bytes travelled. The storage type is only
 * a label: the server decides what the file is from its contents.
 */
export async function uploadPostAsset(draftId: string, file: File, origin: "own_asset" | "existing_content", request: typeof fetch = fetch): Promise<Response> {
  const base = `/api/posts/${encodeURIComponent(draftId)}/asset`;
  if (file.size > POST_ASSET_MAX_BYTES) return refusal(`That file is ${Math.ceil(file.size / 1024 / 1024)} MB. Choose one file up to 20 MB.`, 413);
  if (file.size <= POST_ASSET_FORM_BYTES) {
    const form = new FormData();
    form.set("file", file);
    form.set("origin", origin);
    return request(base, { method: "POST", body: form });
  }
  const type = TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""];
  if (!type) return refusal("Use JPEG, PNG, WebP, MP4, or MOV only.", 400);
  const post = (body: unknown) => request(`${base}/upload`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const started = await post({ action: "start", size: file.size });
  if (!started.ok) return started;
  const { uploadId, url } = await started.json() as { uploadId: string; url: string };
  const sent = await request(url, { method: "PUT", headers: { "Content-Type": type, "x-upsert": "false" }, body: file });
  if (!sent.ok) return refusal("The upload didn't finish. Nothing changed. Please try again.", 502);
  return post({ action: "complete", uploadId, name: file.name.slice(-255), origin });
}
