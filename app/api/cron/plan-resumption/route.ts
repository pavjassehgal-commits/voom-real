import { LAST_START_MS, finishRequestedPlans, resumeDuePlanSlots } from "@/lib/voom/workflow/plan-resumption";
import { createAdminClient } from "@/utils/supabase/admin";
import { bearerMatches } from "@/utils/bearer-auth";
import { logWorkerFailure } from "@/utils/worker-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Finish weeks customers asked for, and resume durable, due rate-limited slots. No historical job replay. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "Plan recovery is not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const admin = createAdminClient();
    const started = Date.now();
    // Standing automation and requested weeks are separate queues: a fault in
    // one is reported, but never stops the other.
    const [scheduled] = await Promise.allSettled([resumeDuePlanSlots(admin)]);
    const requested = await finishRequestedPlans(admin, { budgetMs: LAST_START_MS - (Date.now() - started) });
    if (scheduled.status === "rejected") throw scheduled.reason;
    return Response.json({ ...scheduled.value, requested }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logWorkerFailure("plan-resumption", error);
    return Response.json({ error: "Plan recovery could not complete safely." }, { status: 503 });
  }
}
export const POST = GET;
