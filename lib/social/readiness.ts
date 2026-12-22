import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { InstagramConnectionView } from "@/lib/instagram/types";
import { getInstagramConnection } from "@/lib/instagram/data";
import { instagramPublishReadiness } from "@/lib/instagram/publish-readiness";
import { readInstagramConfig } from "@/lib/instagram/config";
import { getTikTokConnection } from "@/lib/tiktok/data";
import { readTikTokConfig } from "@/lib/tiktok/config";
import { getYouTubeConnection } from "@/lib/youtube/data";
import { readYouTubeConfig } from "@/lib/youtube/config";
import { getLinkedInConnection } from "@/lib/linkedin/data";
import { readLinkedInConfig } from "@/lib/linkedin/config";

/**
 * Provider-connection readiness for the workspace surfaces.
 *
 * Read-only, and deliberately the SAME rule the Connections page already
 * states: a channel is "connected" only when its own provider row says so AND
 * the publish scope that channel needs was really granted (TikTok
 * `video.publish`, YouTube `youtube.upload`; Instagram requires valid authorization and publishing permission). Nothing here guesses a capability
 * from billing, configuration or a selected channel — an unconfigured
 * deployment reports `configured: false` instead of pretending.
 *
 * A channel whose row cannot be read is omitted rather than reported as
 * "not connected": a failed read is not evidence of a missing connection.
 */
export interface SocialChannelReadiness {
  channel: "instagram" | "tiktok" | "youtube" | "linkedin";
  connected: boolean;
  configured: boolean;
}

export const SOCIAL_CHANNEL_READINESS_ORDER: readonly SocialChannelReadiness["channel"][] = ["instagram", "tiktok", "youtube", "linkedin"];

export async function readSocialChannelReadiness(
  db: SupabaseClient,
  ownerId: string,
  options: { instagramConnection?: Promise<InstagramConnectionView> } = {},
): Promise<SocialChannelReadiness[]> {
  const youTubeConfig = readYouTubeConfig();
  const tikTokConfig = readTikTokConfig();
  const instagramConfig = readInstagramConfig();
  const linkedinConfig = readLinkedInConfig();

  const [instagram, tikTok, youTube, linkedin] = await Promise.all([
    (options.instagramConnection ?? getInstagramConnection(db, ownerId, Boolean(instagramConfig)))
      .then((row) => ({ connected: instagramPublishReadiness(row) === "ready", configured: Boolean(instagramConfig) }))
      .catch(() => null),
    getTikTokConnection(db, ownerId, Boolean(tikTokConfig), tikTokConfig?.appAudited === true)
      .then((row) => ({ connected: Boolean(row?.connected) && Boolean(row?.scopes.includes("video.publish")), configured: Boolean(tikTokConfig) }))
      .catch(() => null),
    getYouTubeConnection(db, ownerId, Boolean(youTubeConfig), youTubeConfig?.projectAudited === true)
      .then((row) => ({ connected: Boolean(row?.connected) && Boolean(row?.scopes.includes("https://www.googleapis.com/auth/youtube.upload")), configured: Boolean(youTubeConfig) }))
      .catch(() => null),
    getLinkedInConnection(db, ownerId, Boolean(linkedinConfig))
      .then((row) => ({ connected: row.connected, configured: row.configured })).catch(() => null),
  ]);

  const entries: (SocialChannelReadiness | null)[] = [
    instagram ? { channel: "instagram", ...instagram } : null,
    tikTok ? { channel: "tiktok", ...tikTok } : null,
    youTube ? { channel: "youtube", ...youTube } : null,
    linkedin ? { channel: "linkedin", ...linkedin } : null,
  ];
  return entries.filter((entry): entry is SocialChannelReadiness => entry !== null);
}
