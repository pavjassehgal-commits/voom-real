import { isPostOnceTikTokAvailable } from "@/lib/postonce/config";
import { getPostOnceConnectionStatus } from "@/lib/postonce/connect";
import { isPostOncePilotOwnerAllowed } from "@/lib/postonce/pilot";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";

/** Whether the signed-in owner can post to TikTok through PostOnce. No account id or token is returned. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const headers = { "Cache-Control": "no-store" };
  const db = createAdminClient();
  if (!isPostOnceTikTokAvailable() || !await isPostOncePilotOwnerAllowed(db, user.id)) {
    return Response.json({ available: false, connected: false, status: null, username: null }, { headers });
  }
  try {
    const status = await getPostOnceConnectionStatus(db, user.id);
    return Response.json({ available: true, ...status }, { headers });
  } catch {
    return Response.json({ error: "Voom couldn't check your PostOnce connection. Please retry." }, { status: 503, headers });
  }
}
