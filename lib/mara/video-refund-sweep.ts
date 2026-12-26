import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refundCredits } from "@/lib/billing/ledger";
import { ACTIVE_VIDEO_STATES, VIDEO_JOB_TIMEOUT_MINUTES } from "./video-job";

export interface VideoRefundSweep { checked: number; refunded: number; pending: number; available: boolean }

/**
 * Safety net for failed videos whose credits never came back: a crash between
 * the failure and the refund, or a job Voom timed out whose 24-hour recovery
 * window is over, or a post deleted while its video was being made. 0125 names the rows and 0087's refund moves each charge once,
 * so running this twice, or from two workers, returns nothing twice.
 *
 * Without 0125 it does nothing; polling must not depend on it.
 */
export async function refundFailedVideos(admin: SupabaseClient, limit = 25): Promise<VideoRefundSweep> {
  const sweep: VideoRefundSweep = { checked: 0, refunded: 0, pending: 0, available: true };
  await endVideosWithoutAPost(admin);
  let rows: { owner_user_id: string; generation_id: string }[];
  try {
    const { data, error } = await admin.rpc("list_unrefunded_failed_videos", { p_limit: limit });
    if (error || !Array.isArray(data)) return { ...sweep, available: false };
    rows = data;
  } catch {
    return { ...sweep, available: false };
  }
  for (const row of rows) {
    sweep.checked += 1;
    const result = await refundCredits(admin, row.owner_user_id, row.generation_id);
    if (result.refunded) sweep.refunded += 1;
    else if (!result.ok) sweep.pending += 1;
  }
  return sweep;
}

/**
 * Deleting a post keeps its generation row but clears the link, so an accepted
 * job has nowhere to deliver and no worker can finish it. Past the hard timeout
 * it is closed for good, which makes it refundable like any final failure.
 */
async function endVideosWithoutAPost(admin: SupabaseClient): Promise<void> {
  try {
    await admin.from("mara_media_generations")
      .update({ status: "failed", error_code: "post_deleted" })
      .eq("media_type", "video")
      .in("status", ACTIVE_VIDEO_STATES)
      .is("draft_id", null)
      .not("provider_job_id", "is", null)
      .lt("created_at", new Date(Date.now() - VIDEO_JOB_TIMEOUT_MINUTES * 60_000).toISOString());
  } catch {
    // The next run tries again.
  }
}
