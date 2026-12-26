import { runVideoGenerationPoller, VIDEO_GENERATION_POLL_INTERVAL_MINUTES } from "@/lib/mara/video-poller";
import { reconcilePendingCreditTransactions } from "@/lib/billing/ledger";
import { refundFailedVideos } from "@/lib/mara/video-refund-sweep";
import { createAdminClient } from "@/utils/supabase/admin";
import { bearerMatches } from "@/utils/bearer-auth";
import { logWorkerFailure } from "@/utils/worker-diagnostics";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Authoritative server-side video-generation worker.
 *
 * Supabase Cron calls this route with the same CRON_SECRET/Vault pattern as the
 * Instagram publisher. The browser is not involved: every active provider job
 * is resumed from its persisted provider_job_id, at most once per two-minute
 * cadence, until it completes, fails, or reaches Voom's 30-minute timeout.
 *
 * This route never accepts a draft id and never starts a generation. It only
 * polls already-submitted jobs, so a repeated cron invocation cannot create a
 * second paid Seedance request.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "Media generation polling is not configured." }, { status: 503 });
  if (!bearerMatches(request, secret)) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const result = await runVideoGenerationPoller();
    const admin = createAdminClient();
    const videoRefunds = await refundFailedVideos(admin);
    const creditReconciliation = await reconcilePendingCreditTransactions(admin);
    return Response.json(
      { ...result, videoRefunds, creditReconciliation, cadenceMinutes: VIDEO_GENERATION_POLL_INTERVAL_MINUTES },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    logWorkerFailure("media-generation", error);
    return Response.json({ error: "Media generation polling could not complete safely." }, { status: 503 });
  }
}

export const POST = GET;
