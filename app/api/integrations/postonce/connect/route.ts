import { cookies } from "next/headers";

import { isPostOnceTikTokAvailable, POSTONCE_CONNECT_CALLBACK_PATH, readPostOnceConnectRedirectUrl } from "@/lib/postonce/config";
import { POSTONCE_STATE_COOKIE, POSTONCE_STATE_TTL_SECONDS, startPostOnceConnect } from "@/lib/postonce/connect";
import { isPostOncePilotOwnerAllowed } from "@/lib/postonce/pilot";
import { createPostOnceTikTokAdapterFromEnv } from "@/lib/postonce/tiktok-adapter";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";

/**
 * Starts connecting a TikTok account THROUGH PostOnce (disabled unless
 * PostOnce routing, the adapter and the exact redirect URL are all configured).
 *
 * The browser receives only TikTok's consent link. The single-use nonce lives
 * in an httpOnly cookie scoped to the callback path; the database keeps only
 * its hash, bound to this owner and expiring in 10 minutes.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return Response.json({ error: "That connection request was not valid." }, { status: 403 });
  const redirectUrl = readPostOnceConnectRedirectUrl();
  const adapter = createPostOnceTikTokAdapterFromEnv();
  const db = createAdminClient();
  if (!isPostOnceTikTokAvailable() || !redirectUrl || !adapter || !await isPostOncePilotOwnerAllowed(db, user.id)) {
    return Response.json({ error: "Connecting TikTok through PostOnce isn't available yet." }, { status: 503 });
  }
  // The nonce cookie is host-only, so the callback must land on the SAME
  // origin that started the connection. Refuse before any state or PostOnce
  // call rather than fail later as an unexplained invalid state.
  if (new URL(redirectUrl).origin !== new URL(request.url).origin) {
    return Response.json(
      { error: `Open Voom at ${new URL(redirectUrl).origin} to connect TikTok through PostOnce.`, code: "postonce_wrong_host" },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  }
  const started = await startPostOnceConnect({ db, adapter, ownerId: user.id, redirectUrl });
  if (!started.ok) {
    const error = started.code === "too_many_attempts"
      ? "Too many connection attempts. Wait a few minutes and try again."
      : started.code === "business_missing"
        ? "Finish setting up your business before connecting TikTok."
        : "PostOnce couldn't start the TikTok connection. Nothing was connected. Please retry.";
    return Response.json({ error }, { status: started.code === "too_many_attempts" ? 429 : 503, headers: { "Cache-Control": "no-store" } });
  }
  (await cookies()).set(POSTONCE_STATE_COOKIE, started.nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: POSTONCE_CONNECT_CALLBACK_PATH,
    maxAge: POSTONCE_STATE_TTL_SECONDS,
  });
  return Response.json({ authorizationUrl: started.authorizationUrl }, { headers: { "Cache-Control": "no-store" } });
}
