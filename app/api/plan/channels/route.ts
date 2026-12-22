import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";
import { requirePlanChannelReadiness } from "@/lib/voom/workflow/channel-readiness";
import { resolvePlanChannels } from "@/lib/voom/workflow/channel-defaults";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Read-only defaults for the signed-in owner's planning preferences. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  if (request.headers.has("X-VOOM-Owner") && request.headers.get("X-VOOM-Owner") !== user.id) {
    return Response.json({ error: "Your account changed. Refresh Settings." }, { status: 409 });
  }
  const admin = createAdminClient();
  const { data, error } = await admin.from("businesses").select("preferred_channels,automation_plan_channel_opt_outs")
    .eq("owner_user_id", user.id).maybeSingle();
  if (error || !data) return Response.json({ error: "Channel settings could not be loaded." }, { status: 503 });
  let readiness;
  try { readiness = await requirePlanChannelReadiness(admin, user.id); }
  catch { return Response.json({ error: "Channel settings could not be loaded." }, { status: 503 }); }
  return Response.json({
    channels: resolvePlanChannels(data.preferred_channels, data.automation_plan_channel_opt_outs, readiness),
    preferred: data.preferred_channels,
    optOuts: data.automation_plan_channel_opt_outs,
  }, { headers: { "Cache-Control": "no-store" } });
}
