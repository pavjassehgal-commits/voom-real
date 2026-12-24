import { resumeDuePlanSlots } from "@/lib/voom/workflow/plan-resumption";
import { createAdminClient } from "@/utils/supabase/admin";
import { bearerMatches } from "@/utils/bearer-auth";
import { logWorkerFailure } from "@/utils/worker-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Resume only durable, due rate-limited plan slots. No historical job replay. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "Plan recovery is not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  try {
    return Response.json(await resumeDuePlanSlots(createAdminClient()), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logWorkerFailure("plan-resumption", error);
    return Response.json({ error: "Plan recovery could not complete safely." }, { status: 503 });
  }
}
export const POST = GET;
