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
