import { DEFERRED_FEATURES_VISIBLE, featureVisible, hasOwnedYouTubeHistory } from "../../../lib/voom/feature-visibility.ts";

/** What the sidebar learned from the four channel status routes. */
export interface ChannelStatuses {
  instagram: boolean;
  tiktok: boolean;
  youtube: boolean;
  linkedin: boolean;
  /** The sanitized YouTube connection view, used only to detect owned history. */
  youTubeConnection: { status?: string; channelId?: string | null; connectedAt?: string | null } | null;
}

/**
 * The sidebar's "x/y channels connected" — the same channels, and the same
 * YouTube visibility rule, as the Channels screen's "x of y social accounts"
 * line: YouTube counts only when it is shown there (selected, owned history,
 * or the build switch), so both screens always agree on the total.
 */
export function sidebarChannelCount(statuses: ChannelStatuses, youTubeSelected: boolean, enabled = DEFERRED_FEATURES_VISIBLE): { connected: number; total: number } {
  const showYouTube = featureVisible("youtube", youTubeSelected || hasOwnedYouTubeHistory(statuses.youTubeConnection), enabled);
  const counted = [statuses.instagram, statuses.tiktok, ...(showYouTube ? [statuses.youtube] : []), statuses.linkedin];
  return { connected: counted.filter(Boolean).length, total: counted.length };
}
