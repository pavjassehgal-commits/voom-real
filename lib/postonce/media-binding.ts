import "server-only";

import type { PostOnceDb } from "./tiktok-routing.ts";

/**
 * Durable PostOnce media reference (migration 0097) — server-only.
 *
 * PostOnce fetches the video from a URL inside the create-post body, and an
 * uncertain send is retried with the same Idempotency-Key and byte-identical
 * body. So the URL is a 72-hour Supabase Storage signed URL for the owner's
 * private object in `mara-media`, created ONCE per publishing attempt (before
 * the first possible send) and stored by bind_postonce_tiktok_media, which
 * re-checks owner, draft, approved version, consent, asset path and byte size
 * under the current claim. After a possible send no URL is ever created again:
 * a retry reads the stored one back (read_postonce_tiktok_media_binding).
 *
 * The URL is a bearer credential for the customer's video. It is never logged,
 * never placed in an error message (errors carry codes only), never returned
 * to a browser, and it lives in its own table that no role can read directly
 * (not on the queue row, so queue errors and claimed rows never carry it).
 * Only a URL on the configured Supabase project's own origin is accepted.
 */

export const POSTONCE_MEDIA_BUCKET = "mara-media";
export const POSTONCE_MEDIA_URL_TTL_SECONDS = 72 * 60 * 60;

export interface PostOnceBoundMedia {
  storagePath: string;
  byteSize: number;
  url: string;
  expiresAt: string;
}

/** Returns a signed URL for `storagePath` in mara-media, or null. Never throws. */
export type PostOnceMediaSigner = (storagePath: string, ttlSeconds: number) => Promise<string | null>;

export type PostOnceMediaBindingCode =
  | "lease_lost"
  | "approval_changed"
  | "consent_changed"
  | "media_changed"
  | "media_path_unsupported"
  | "media_sign_failed"
  | "media_reference_invalid"
  | "media_bind_failed"
  | "media_bind_mismatch"
  | "media_binding_missing"
  | "media_origin_unconfigured";

/** Carries a code only: never the URL, the token or the storage path. */
export class PostOnceMediaBindingError extends Error {
  readonly code: PostOnceMediaBindingCode;
  constructor(code: PostOnceMediaBindingCode) {
    super(`postonce_${code}`);
    this.name = "PostOnceMediaBindingError";
    this.code = code;
  }
}

const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9._/-]{1,400}$/;
const TOKEN = /^[A-Za-z0-9._-]{16,4096}$/;
const SIGN_PREFIX = `/storage/v1/object/sign/${POSTONCE_MEDIA_BUCKET}/`;

/**
 * The https origin of the Supabase project this deployment is configured for
 * (staging or Production); null when it is missing or not https. Signed URLs
 * on any other host are refused.
 */
export function postOnceMediaOrigin(supabaseUrl: string | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL): string | null {
  if (!supabaseUrl) return null;
  try {
    const parsed = new URL(supabaseUrl);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.origin : null;
  } catch {
    return null;
  }
}

function onOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** Mirrors public.postonce_valid_media_path (0097). */
export function postOnceValidMediaPath(path: unknown): path is string {
  return typeof path === "string" && UUID_PREFIX.test(path) && !path.includes("..") && !path.includes("//")
    && !path.endsWith("/") && !/^[0-9a-f-]{36}\/youtube-uploads\//.test(path);
}

/** Mirrors public.postonce_media_url_matches (0097): a mara-media signed URL for exactly this object. */
export function postOnceSignedMediaUrlMatches(url: unknown, path: unknown): url is string {
  if (typeof url !== "string" || url.length > 8192 || !postOnceValidMediaPath(path)) return false;
  const match = /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?(\/.*)$/.exec(url);
  if (!match) return false;
  const marker = `${SIGN_PREFIX}${path}?token=`;
  return match[1].startsWith(marker) && TOKEN.test(match[1].slice(marker.length));
}

/**
 * The expiry Supabase Storage put in the signed token, in epoch ms, after
 * checking the token names exactly this object. Null if it cannot be read:
 * an unverifiable lifetime is never assumed long enough.
 */
export function postOnceSignedMediaExpiry(url: string, path: string): number | null {
  if (!postOnceSignedMediaUrlMatches(url, path)) return null;
  try {
    const token = url.slice(url.indexOf("?token=") + "?token=".length);
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { url?: unknown; exp?: unknown };
    if (payload.url !== `${POSTONCE_MEDIA_BUCKET}/${path}`) return null;
    return typeof payload.exp === "number" && Number.isSafeInteger(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** The production signer: the server-only Supabase client's private Storage. */
export function supabasePostOnceMediaSigner(db: unknown): PostOnceMediaSigner | null {
  const storage = (db as { storage?: { from(bucket: string): { createSignedUrl(path: string, ttl: number): PromiseLike<{ data: { signedUrl?: unknown } | null; error: unknown }> } } } | null)?.storage;
  if (!storage || typeof storage.from !== "function") return null;
  return async (storagePath, ttlSeconds) => {
    try {
      const { data, error } = await storage.from(POSTONCE_MEDIA_BUCKET).createSignedUrl(storagePath, ttlSeconds);
      return !error && typeof data?.signedUrl === "string" ? data.signedUrl : null;
    } catch {
      return null;
    }
  };
}

const BIND_ERRORS: [string, PostOnceMediaBindingCode][] = [
  ["postonce_tiktok_not_claimed", "lease_lost"],
  ["postonce_tiktok_approval_changed", "approval_changed"],
  ["postonce_tiktok_consent_changed", "consent_changed"],
  ["postonce_tiktok_media_changed", "media_changed"],
  ["postonce_tiktok_media_reference_invalid", "media_reference_invalid"],
  ["postonce_tiktok_media_unbound_after_send", "media_binding_missing"],
];

function fromRow(row: unknown, origin: string): PostOnceBoundMedia | null {
  const r = (Array.isArray(row) ? row[0] : row) as Record<string, unknown> | null | undefined;
  if (!r) return null;
  const byteSize = Number(r.byte_size);
  const { storage_path: storagePath, url, expires_at: expiresAt } = r;
  if (!postOnceSignedMediaUrlMatches(url, storagePath) || !onOrigin(url, origin)
    || !Number.isSafeInteger(byteSize) || byteSize <= 0
    || typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt))) return null;
  return { storagePath: storagePath as string, byteSize, url, expiresAt };
}

function bindingErrorCode(error: unknown): PostOnceMediaBindingCode {
  const message = String((error as { message?: unknown } | null)?.message ?? "");
  const known = BIND_ERRORS.find(([needle]) => message.includes(needle));
  return known ? known[1] : "media_bind_failed";
}

/**
 * The binding stored for a retry, read back under the current claim. Never
 * signs and never creates one: a retry without it sends nothing.
 */
export async function readStoredPostOnceTikTokMedia({
  db, id, ownerId, claimToken, mediaOrigin = postOnceMediaOrigin(),
}: {
  db: PostOnceDb; id: string; ownerId: string; claimToken: string; mediaOrigin?: string | null;
}): Promise<PostOnceBoundMedia> {
  if (!mediaOrigin) throw new PostOnceMediaBindingError("media_origin_unconfigured");
  const { data, error } = await db.rpc("read_postonce_tiktok_media_binding", {
    p_id: id, p_owner: ownerId, p_claim_token: claimToken,
  });
  if (error) throw new PostOnceMediaBindingError(bindingErrorCode(error));
  if (!data || (Array.isArray(data) && data.length === 0)) throw new PostOnceMediaBindingError("media_binding_missing");
  const bound = fromRow(data, mediaOrigin);
  if (!bound) throw new PostOnceMediaBindingError("media_bind_mismatch");
  return bound;
}

/**
 * Creates ONE signed URL and binds it to the claimed, never-sent row. The
 * database returns the binding that is actually stored (an earlier binding
 * made under the same claim wins); only that is ever sent.
 */
export async function bindPostOnceTikTokMedia({
  db, signer, id, ownerId, claimToken, storagePath, byteSize, nowMs, mediaOrigin = postOnceMediaOrigin(),
}: {
  db: PostOnceDb; signer: PostOnceMediaSigner | null; id: string; ownerId: string; claimToken: string;
  storagePath: string; byteSize: number; nowMs: number; mediaOrigin?: string | null;
}): Promise<PostOnceBoundMedia> {
  if (!postOnceValidMediaPath(storagePath) || !storagePath.startsWith(`${ownerId}/`)) {
    throw new PostOnceMediaBindingError("media_path_unsupported");
  }
  if (!mediaOrigin) throw new PostOnceMediaBindingError("media_origin_unconfigured");
  if (!signer) throw new PostOnceMediaBindingError("media_sign_failed");
  const url = await signer(storagePath, POSTONCE_MEDIA_URL_TTL_SECONDS);
  if (!url) throw new PostOnceMediaBindingError("media_sign_failed");
  // Only the configured project's own Storage: never another host.
  if (!onOrigin(url, mediaOrigin)) throw new PostOnceMediaBindingError("media_reference_invalid");
  const tokenExpiry = postOnceSignedMediaExpiry(url, storagePath);
  if (tokenExpiry === null) throw new PostOnceMediaBindingError("media_reference_invalid");
  // Never record a lifetime longer than either clock allows.
  const expiresAt = new Date(Math.min(tokenExpiry, nowMs + POSTONCE_MEDIA_URL_TTL_SECONDS * 1000)).toISOString();
  const { data, error } = await db.rpc("bind_postonce_tiktok_media", {
    p_id: id, p_owner: ownerId, p_claim_token: claimToken,
    p_storage_path: storagePath, p_byte_size: byteSize, p_url: url, p_expires_at: expiresAt,
  });
  if (error) throw new PostOnceMediaBindingError(bindingErrorCode(error));
  const bound = fromRow(data, mediaOrigin);
  if (!bound || bound.storagePath !== storagePath || bound.byteSize !== byteSize) {
    throw new PostOnceMediaBindingError("media_bind_mismatch");
  }
  return bound;
}
