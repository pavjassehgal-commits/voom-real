import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSocialChannelReadiness, SOCIAL_CHANNEL_READINESS_ORDER } from "@/lib/social/readiness";

/** An unreadable provider connection is unknown, not a disconnection or opt-out.
 * Do not detach work or decide cadence from an incomplete readiness snapshot. */
export async function requirePlanChannelReadiness(db: SupabaseClient, ownerId: string) {
  const entries = await readSocialChannelReadiness(db, ownerId);
  if (entries.length !== SOCIAL_CHANNEL_READINESS_ORDER.length) throw new Error("plan_channel_readiness_unavailable");
  return entries;
}
