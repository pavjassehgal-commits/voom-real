import "server-only";
import type { InstagramConnectionView } from "@/lib/instagram/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSocialChannelReadiness, SOCIAL_CHANNEL_READINESS_ORDER } from "@/lib/social/readiness";
import { isPostOnceTikTokAvailable } from "@/lib/postonce/config";
import { readPostOnceTikTokSummary } from "@/lib/postonce/in-flight";

/** An unreadable provider connection is unknown, not a disconnection or opt-out.
 * Do not detach work or decide cadence from an incomplete readiness snapshot.
 *
 * TikTok is plannable through either route: the native connection, or a
 * connected PostOnce account whose business holds an active release. This is
 * planning eligibility only. Approval, consent, plan limits and every PostOnce
 * send gate are decided at their own boundaries and are not read here. */
export async function requirePlanChannelReadiness(db: SupabaseClient, ownerId: string, options: { instagramConnection?: Promise<InstagramConnectionView>; businessId?: string | null } = {}) {
  const [entries, postOnce] = await Promise.all([
    readSocialChannelReadiness(db, ownerId, options),
    readPostOnceTikTokSummary(db, ownerId, isPostOnceTikTokAvailable(), options.businessId),
  ]);
  if (entries.length !== SOCIAL_CHANNEL_READINESS_ORDER.length) throw new Error("plan_channel_readiness_unavailable");
  const tiktok = entries.find((entry) => entry.channel === "tiktok");
  if (tiktok?.connected && tiktok.configured) return entries;
  if (postOnce.state === "unreadable") throw new Error("plan_channel_readiness_unavailable");
  if (postOnce.state !== "connected") return entries;
  return entries.map((entry) => entry.channel === "tiktok" ? { ...entry, connected: true, configured: true } : entry);
}
