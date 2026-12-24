import { runPostOnceTikTokPilot } from "@/lib/postonce/pilot";
import { bearerMatches } from "@/utils/bearer-auth";
import { createAdminClient } from "@/utils/supabase/admin";
import { logWorkerFailure } from "@/utils/worker-diagnostics";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

/**
 * PostOnce TikTok publish worker.
 *
 * Scheduled only by the Supabase pg_cron job voom-postonce-tiktok-publish-5m
 * (supabase/ops/schedule-workers.sql), installed as a separate, owner-approved
 * activation step; there is no vercel.json cron entry. Secured with CRON_SECRET
 * like the other workers. Every send gate lives in lib/postonce/pilot.ts and
 * fails closed (application stop, database stop, 0105 business release, plan
 * daily limit, option contract, the privacy release switch, plus the
 * 0098/0103 one-shot authorization when one is live). The response
 * and the single log line carry counts only.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "PostOnce pilot is not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) return Response.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const result = await runPostOnceTikTokPilot({ db: createAdminClient() });
    console.info("postonce_tiktok_pilot", JSON.stringify(result));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logWorkerFailure("postonce-tiktok-publish", error);
    console.error("postonce_tiktok_pilot", JSON.stringify({ error: "postonce_pilot_run_failed" }));
    return Response.json({ error: "PostOnce pilot could not complete safely." }, { status: 503 });
  }
}

export const POST = GET;
