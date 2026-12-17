import { cookies } from "next/headers";

import { isPostOnceTikTokAvailable, readPostOnceRoutingConfig } from "@/lib/postonce/config";
import { completePostOnceConnect, POSTONCE_STATE_COOKIE } from "@/lib/postonce/connect";
import { isPostOncePilotOwnerAllowed } from "@/lib/postonce/pilot";
import { createPostOnceTikTokAdapterFromEnv } from "@/lib/postonce/tiktok-adapter";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";

/**
 * Where PostOnce returns the browser after TikTok consent.
 *
 * PostOnce's return parameters are unsigned, so NONE of them is read: an
 * attacker-crafted link cannot name an account, an owner or a status. The
 * connection is accepted only for the signed-in owner holding the httpOnly
 * nonce issued by /connect (single-use, unexpired, bound to that owner), and
 * only for the one active TikTok account PostOnce lists for this business.
 */
export async function GET(request: Request) {
  const back = new URL("/app/tiktok", request.url);
  const user = await getCurrentUser();
  if (!user) return redirect(new URL("/login", request.url));
  const cookieStore = await cookies();
  const nonce = cookieStore.get(POSTONCE_STATE_COOKIE)?.value ?? null;
  cookieStore.delete(POSTONCE_STATE_COOKIE);
  const routing = readPostOnceRoutingConfig();
  const adapter = createPostOnceTikTokAdapterFromEnv();
  const db = createAdminClient();
  if (!isPostOnceTikTokAvailable() || !routing || !adapter || !await isPostOncePilotOwnerAllowed(db, user.id)) {
    return redirectWith(back, "unavailable");
  }
  try {
    const result = await completePostOnceConnect({
      db, adapter, ownerId: user.id, cookieNonce: nonce, externalIdSecret: routing.externalIdSecret,
    });
    if (!result.ok) return redirectWith(back, result.code);
    back.searchParams.set("postonce", "connected");
    return redirect(back);
  } catch {
    return redirectWith(back, "save_failed");
  }
}

function redirect(url: URL) {
  return new Response(null, { status: 303, headers: { Location: url.href, "Cache-Control": "no-store" } });
}

function redirectWith(url: URL, code: string) {
  url.searchParams.set("postonce_error", code);
  return redirect(url);
}
