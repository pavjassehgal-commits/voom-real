import "server-only";

/**
 * PostOnce Partner API configuration: server-only and DISABLED BY DEFAULT.
 *
 * The adapter exists only when ALL of these hold:
 *   - POSTONCE_TIKTOK_ADAPTER_ENABLED is exactly "true",
 *   - POSTONCE_API_KEY is a `po_live_` partner key,
 *   - POSTONCE_EXTERNAL_ID_SECRET is at least 32 characters (it keys the
 *     opaque per-business external_user_id and idempotency keys).
 *
 * Anything else yields `null`, and every caller must treat `null` as "PostOnce
 * is not available". None of these variables is set in any VOOM environment,
 * so this module is inert until the owner explicitly provisions it. There is
 * deliberately no NEXT_PUBLIC_ variant: nothing here can reach the browser.
 *
 * The API base URL is a constant, not configuration, so a misconfigured
 * environment can never redirect the partner key to another host.
 */
export const POSTONCE_API_BASE = "https://postonce.to/api/public";

const API_KEY_FORMAT = /^po_live_[A-Za-z0-9_-]{8,}$/;
const MIN_EXTERNAL_ID_SECRET_LENGTH = 32;

export interface PostOnceConfig {
  apiKey: string;
  externalIdSecret: string;
}

type EnvLike = Record<string, string | undefined>;

export function readPostOnceConfig(env: EnvLike = process.env): PostOnceConfig | null {
  if (String(env.POSTONCE_TIKTOK_ADAPTER_ENABLED ?? "").trim() !== "true") return null;
  const apiKey = String(env.POSTONCE_API_KEY ?? "").trim();
  const externalIdSecret = String(env.POSTONCE_EXTERNAL_ID_SECRET ?? "").trim();
  if (!API_KEY_FORMAT.test(apiKey)) return null;
  if (externalIdSecret.length < MIN_EXTERNAL_ID_SECRET_LENGTH) return null;
  if (externalIdSecret === apiKey) return null;
  return { apiKey, externalIdSecret };
}

export function isPostOnceAdapterEnabled(env: EnvLike = process.env): boolean {
  return readPostOnceConfig(env) !== null;
}

/**
 * TikTok provider ROUTING (queueing only, never sending): DISABLED BY DEFAULT.
 *
 * When POSTONCE_TIKTOK_ROUTING_ENABLED is exactly "true" and the external-id
 * secret is present, an approved TikTok draft whose owner consented to a
 * PostOnce account is queued in postonce_tiktok_publish_queue (migration 0095)
 * instead of the direct TikTok queue. Routing performs no network call and
 * requires migration 0095. With routing off, the direct TikTok path is
 * byte-for-byte unchanged and no PostOnce table or function is touched.
 */
export interface PostOnceRoutingConfig {
  externalIdSecret: string;
}

export function readPostOnceRoutingConfig(env: EnvLike = process.env): PostOnceRoutingConfig | null {
  if (String(env.POSTONCE_TIKTOK_ROUTING_ENABLED ?? "").trim() !== "true") return null;
  const externalIdSecret = String(env.POSTONCE_EXTERNAL_ID_SECRET ?? "").trim();
  if (externalIdSecret.length < MIN_EXTERNAL_ID_SECRET_LENGTH) return null;
  return { externalIdSecret };
}

/**
 * REAL sending to PostOnce: a SEPARATE switch, DISABLED BY DEFAULT, and
 * meaningful only together with routing and a full adapter configuration.
 * Even when on, the environment sender factory (createPostOnceTikTokSenderFromEnv
 * in lib/postonce/tiktok-sender.ts) still REFUSES: general multi-customer
 * sending is not authorized. The real sender itself exists and has published
 * exactly one owner-authorized private test post from isolated staging.
 */
export function isPostOnceRealSendingEnabled(env: EnvLike = process.env): boolean {
  return String(env.POSTONCE_TIKTOK_REAL_SENDING_ENABLED ?? "").trim() === "true"
    && readPostOnceRoutingConfig(env) !== null
    && readPostOnceConfig(env) !== null;
}

/** The PostOnce connect callback path. PostOnce matches redirect URLs exactly (no query). */
export const POSTONCE_CONNECT_CALLBACK_PATH = "/api/integrations/postonce/callback";

/**
 * The exact redirect URL registered with PostOnce (POSTONCE_CONNECT_REDIRECT_URL).
 * Must be https (http only for localhost development), point at the callback
 * path, and carry no query, fragment or credentials. Anything else is null.
 */
export function readPostOnceConnectRedirectUrl(env: EnvLike = process.env): string | null {
  const raw = String(env.POSTONCE_CONNECT_REDIRECT_URL ?? "").trim();
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.pathname !== POSTONCE_CONNECT_CALLBACK_PATH || url.search || url.hash || url.username || url.password) return null;
  return url.href;
}

/** Connecting and posting through PostOnce needs routing, the adapter and a valid redirect URL. */
export function isPostOnceTikTokAvailable(env: EnvLike = process.env): boolean {
  return readPostOnceRoutingConfig(env) !== null && readPostOnceConfig(env) !== null && readPostOnceConnectRedirectUrl(env) !== null;
}
