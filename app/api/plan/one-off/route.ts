import { getCurrentUser } from "@/lib/voom/server-data";
import { loadContentLibrary } from "@/lib/voom/content-library";
import { oneOffPlanItems } from "@/lib/voom/plan-one-off";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";

/** Read-only projection; never assigns slots, schedules or approval to a standalone draft. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  const headers = { "Cache-Control": "no-store" };
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401, headers });
  if (request.headers.get("X-VOOM-Owner") !== user.id) return Response.json({ error: "Your account changed. Reload Plan." }, { status: 409, headers });
  try {
    const library = await loadContentLibrary(createAdminClient(), user.id, null, { standaloneOnly: true });
    return Response.json({ ownerId: user.id, items: oneOffPlanItems(library.items), limited: library.limited }, { headers });
  } catch {
    return Response.json({ error: "Individual posts could not load. Try again." }, { status: 503, headers });
  }
}
