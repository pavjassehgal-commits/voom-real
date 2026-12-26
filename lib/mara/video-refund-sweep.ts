import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refundCredits } from "@/lib/billing/ledger";

export interface VideoRefundSweep { checked: number; refunded: number; pending: number; available: boolean }

/**
 * Safety net for failed videos whose credits never came back: a crash between
 * the failure and the refund, or a job Voom timed out whose 24-hour recovery
 * window is over. 0125 names the rows and 0087's refund moves each charge once,
 * so running this twice, or from two workers, returns nothing twice.
 *
 * Without 0125 it does nothing; polling must not depend on it.
 */
export async function refundFailedVideos(admin: SupabaseClient, limit = 25): Promise<VideoRefundSweep> {
  const sweep: VideoRefundSweep = { checked: 0, refunded: 0, pending: 0, available: true };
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
