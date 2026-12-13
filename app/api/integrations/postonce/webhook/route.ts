import { createPostOnceTikTokAdapterFromEnv } from "@/lib/postonce/tiktok-adapter";
import { createPostOnceTikTokPostReaderFromEnv } from "@/lib/postonce/tiktok-sender";
import { handlePostOnceWebhook, POSTONCE_WEBHOOK_MAX_BODY_BYTES, readPostOnceWebhookSecret } from "@/lib/postonce/webhook";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PostOnce signed webhook receiver. NOT registered with PostOnce; inert unless
 * POSTONCE_WEBHOOK_SECRET is provisioned. Signature, tolerance, headers and
 * body are verified before any database client is created
 * (lib/postonce/webhook.ts). Responses never echo the payload or secrets.
 */
export async function POST(request: Request) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > POSTONCE_WEBHOOK_MAX_BODY_BYTES) {
    return respond({ status: 413, body: { ok: false, code: "payload_too_large" } });
  }
  let rawBody: Uint8Array;
  try {
    rawBody = new Uint8Array(await request.arrayBuffer());
  } catch {
    return respond({ status: 400, body: { ok: false, code: "body_unreadable" } });
  }
  const result = await handlePostOnceWebhook({ headers: request.headers, rawBody }, {
    secret: readPostOnceWebhookSecret(),
    db: () => createAdminClient(),
    reader: createPostOnceTikTokPostReaderFromEnv(),
    accounts: createPostOnceTikTokAdapterFromEnv(),
  });
  return respond(result);
}

function respond({ status, body, headers }: { status: number; body: { ok: boolean; code: string }; headers?: Record<string, string> }) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...(headers ?? {}) } });
}
