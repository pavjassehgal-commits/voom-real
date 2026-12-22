/** Synthetic provider configuration and connection rows. No real credentials. */
const KEY = "k".repeat(40);
export const SYNTHETIC_CHANNEL_ENV = {
  META_APP_ID: "synthetic", META_APP_SECRET: "synthetic", META_GRAPH_VERSION: "v23.0",
  META_INSTAGRAM_REDIRECT_URI: "https://example.invalid/i", INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY,
  TIKTOK_CLIENT_KEY: "synthetic", TIKTOK_CLIENT_SECRET: "synthetic",
  TIKTOK_REDIRECT_URI: "https://example.invalid/t", TIKTOK_TOKEN_ENCRYPTION_KEY: KEY,
  GOOGLE_CLIENT_ID: "synthetic", GOOGLE_CLIENT_SECRET: "synthetic",
  YOUTUBE_REDIRECT_URI: "https://example.invalid/y", YOUTUBE_TOKEN_ENCRYPTION_KEY: KEY,
  LINKEDIN_CLIENT_ID: "synthetic", LINKEDIN_CLIENT_SECRET: "synthetic",
  LINKEDIN_REDIRECT_URI: "https://example.invalid/api/integrations/linkedin/callback",
  LINKEDIN_TOKEN_ENCRYPTION_KEY: KEY, LINKEDIN_API_VERSION: "202510",
};

const CHANNELS = ["instagram", "tiktok", "youtube", "linkedin"];
const chosen = (preferred) => CHANNELS.filter((channel) => (preferred ?? []).some((value) => {
  const label = String(value).trim().toLowerCase().replace(/[\s-]+/g, "_");
  return label === channel || label.startsWith(`${channel}_`);
}));

/** Existing accounts after migration 0111: every channel not chosen is an opt-out. */
export const migratedOptOuts = (preferred) => CHANNELS.filter((channel) => !chosen(preferred).includes(channel));

/** A Settings change as the 0111 trigger records it: removal opts out, addition opts in. */
export function changePreferredChannels(business, next) {
  const before = chosen(business.preferred_channels), after = chosen(next);
  business.automation_plan_channel_opt_outs = [...new Set([
    ...(business.automation_plan_channel_opt_outs ?? []), ...before.filter((channel) => !after.includes(channel)),
  ])].filter((channel) => !(after.includes(channel) && !before.includes(channel)));
  business.preferred_channels = next;
}

/** Usable connection rows for exactly the named channels. */
export function connectionRows(owner, names) {
  const later = "2099-01-01T00:00:00.000Z";
  const row = (extra) => [{ owner_user_id: owner, status: "connected", ...extra }];
  const connected = chosen(names);
  return {
    instagram_connections: connected.includes("instagram") ? row({ token_expires_at: later, scopes: ["instagram_business_basic", "instagram_business_content_publish"] }) : [],
    tiktok_connections: connected.includes("tiktok") ? row({ scopes: ["video.publish"] }) : [],
    youtube_connections: connected.includes("youtube") ? row({ scopes: ["https://www.googleapis.com/auth/youtube.upload"] }) : [],
    linkedin_connections: connected.includes("linkedin") ? row({ id: "linkedin-connection", token_expires_at: later, scopes: ["w_member_social"], display_name: "Synthetic", member_sub: "synthetic" }) : [],
  };
}
