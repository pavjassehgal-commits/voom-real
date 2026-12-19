/**
 * Pure, customer-facing copy helpers for PostOnce TikTok publishing states,
 * failure codes, and verified external post URLs. Safe to import from both
 * server and client components: no env vars, no secrets, no raw provider text.
 */

const ALLOWED_TIKTOK_HOSTS = new Set([
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
]);

/** Plain daily-limit note reflecting Free 1 / Pro 3 / Max 10 (rolling 24h, capped by operator ceiling). */
export const POSTONCE_DAILY_LIMIT_SUMMARY =
  "Daily TikTok limit through PostOnce: up to 1 post per 24 hours on Free, 3 on Pro, and 10 on Max (within your workspace's active safety ceiling).";

const FAILURE_MESSAGES: Record<string, string> = {
  daily_send_limit_reached:
    "Daily TikTok posting limit reached (Free: 1, Pro: 3, Max: 10 posts in a rolling 24-hour window, subject to your workspace's active safety ceiling). Nothing was sent — try again once a 24-hour slot opens or review Plans & billing.",
  daily_send_limit:
    "Daily TikTok posting limit reached (Free: 1, Pro: 3, Max: 10 posts in a rolling 24-hour window, subject to your workspace's active safety ceiling). Nothing was sent — try again once a 24-hour slot opens or review Plans & billing.",
  postonce_tiktok_daily_send_limit:
    "Daily TikTok posting limit reached (Free: 1, Pro: 3, Max: 10 posts in a rolling 24-hour window, subject to your workspace's active safety ceiling). Nothing was sent — try again once a 24-hour slot opens or review Plans & billing.",
  provider_failed:
    "TikTok could not publish this video through PostOnce. Review the video, caption and TikTok account settings, then confirm again to retry.",
  retry_window_expired:
    "The scheduled posting window closed before PostOnce could finish sending this video. Pick a new future time and confirm again.",
  retry_budget_exhausted:
    "PostOnce didn't confirm the video after several checks. Check your TikTok profile before retrying so nothing is posted twice.",
  claim_budget_exhausted:
    "Voom couldn't complete the send after several attempts. Nothing was confirmed published — review and confirm again to retry.",
  send_not_authorized:
    "TikTok publishing is not currently enabled for this workspace. Check Channels or try again later.",
  send_authorization_expired:
    "Your publishing confirmation expired before sending. Open the draft and confirm it again to publish.",
  send_authorization_consumed:
    "This confirmation was already used once so nothing can be posted twice. Check your TikTok profile before confirming again.",
  account_changed_after_send:
    "Your connected TikTok account changed after this video was confirmed. Open the draft and confirm it again under your current TikTok connection.",
  account_changed:
    "Your connected TikTok account changed after this video was queued. Open the draft and confirm it again under your current TikTok connection.",
  reconnect_required:
    "Your TikTok connection through PostOnce needs reconnecting before Voom can send this video.",
  permission_required:
    "Your TikTok connection through PostOnce needs reconnecting before Voom can send this video.",
  automation_paused:
    "Automatic publishing is paused for your workspace. Resume publishing in Automations when you're ready to send.",
  emergency_stop:
    "TikTok publishing through PostOnce is temporarily paused by Voom. Nothing was sent.",
  app_stop:
    "TikTok publishing through PostOnce is temporarily paused by Voom. Nothing was sent.",
  sending_disabled:
    "TikTok publishing through PostOnce is not switched on right now. Nothing was sent.",
  media_expired:
    "Voom's temporary upload link for this video expired before sending. Voom did not publish it — confirm again or replace the video to retry.",
  media_unavailable:
    "Voom could not prepare this video file for PostOnce. Re-upload or replace the video, then confirm again.",
  media_bind_failed:
    "Voom could not prepare this video file for PostOnce. Please retry shortly or re-upload the video.",
  consent_mismatch:
    "This video or its TikTok settings changed after you confirmed them. Review and confirm again in the TikTok editor.",
  consent_invalid:
    "This video needs fresh confirmation in the TikTok editor before it can be sent.",
  rate_limited:
    "PostOnce or TikTok is busy right now. Voom will check again automatically.",
  provider_busy:
    "PostOnce or TikTok is busy right now. Voom will check again automatically.",
  provider_unavailable:
    "Voom could not reach PostOnce at the scheduled time. Voom did not confirm a post — retry shortly.",
  release_revoked:
    "TikTok publishing through PostOnce is not currently active for this workspace. Nothing was sent.",
  pilot_not_allowed:
    "TikTok publishing through PostOnce is not currently active for this workspace. Nothing was sent.",
  send_uncertain:
    "Voom sent this request to PostOnce, but has not received TikTok's confirmation yet. Check your TikTok profile before retrying so nothing is posted twice.",
  unresolved:
    "TikTok has not confirmed whether this video finished publishing. Check your TikTok profile before posting it again.",
};

/** Maps a PostOnce queue failure code (and optional queue status) to safe, plain English. */
export function postOnceFailureMessage(code: string | null | undefined, status?: string | null): string | null {
  const st = typeof status === "string" ? status.trim().toLowerCase() : "";
  if (st === "published") return null;
  const normalized = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (normalized && FAILURE_MESSAGES[normalized]) return FAILURE_MESSAGES[normalized];
  if (st === "reconnect_required" || st === "permission_required") return FAILURE_MESSAGES.reconnect_required;
  if (st === "send_uncertain") return FAILURE_MESSAGES.send_uncertain;
  if (st === "unresolved") return FAILURE_MESSAGES.unresolved;
  if (st === "failed" || normalized) {
    return "This TikTok video could not be published through PostOnce. Review the draft and try confirming again.";
  }
  return null;
}

const TARGET_STATUS_LABELS: Record<string, string> = {
  queued: "Queued at PostOnce",
  pending: "Waiting to send",
  processing: "Processing on TikTok",
  provider_processing: "Processing on TikTok",
  publishing: "Processing on TikTok",
  published: "Confirmed published",
  completed: "Confirmed published",
  success: "Confirmed published",
  failed: "Failed on TikTok",
  error: "Failed on TikTok",
  rejected: "Rejected by TikTok",
  cancelled: "Cancelled",
  canceled: "Cancelled",
  expired: "Expired",
  publish_complete: "Confirmed published",
  processing_upload: "Processing upload",
  processing_download: "Processing download",
  send_to_user_inbox: "Sent to TikTok inbox",
};

/** Translates a raw provider/target status token into readable text. */
export function tiktokProviderStatusLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return TARGET_STATUS_LABELS[trimmed.toLowerCase()] ?? trimmed.replaceAll("_", " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
}

/** Translates a TikTok privacy token into a customer-facing label. */
export function tiktokPrivacyLabel(raw: string | null | undefined): string | null {
  switch (raw) {
    case "PUBLIC_TO_EVERYONE": return "Public";
    case "MUTUAL_FOLLOW_FRIENDS": return "Friends (mutual followers)";
    case "FOLLOWER_OF_CREATOR": return "Followers";
    case "SELF_ONLY": return "Only me (private)";
    default: return null;
  }
}

function hasUnsafeUrlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

/** Returns an `https://` TikTok post URL only when it parses cleanly onto an official TikTok host. */
export function safeTikTokPostUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  // Reject control characters, whitespace and backslashes before URL normalization.
  if (hasUnsafeUrlChar(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.port) return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_TIKTOK_HOSTS.has(host)) return null;
    if (parsed.username || parsed.password) return null;
    const path = parsed.pathname;
    if (!path || path === "/" || path.startsWith("//")) return null;
    // Block TikTok's own outbound redirector endpoints (e.g. /link/v2?target=...).
    const lowerPath = path.toLowerCase();
    if (lowerPath === "/link" || lowerPath.startsWith("/link/")) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Validates a PostOnce-returned TikTok OAuth authorization URL before browser navigation. */
export function safeTikTokAuthUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || hasUnsafeUrlChar(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "tiktok.com" && !host.endsWith(".tiktok.com")) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
