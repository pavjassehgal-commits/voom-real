import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { isPostOnceTikTokAvailable } from "./config.ts";
import type { PostOnceNoticeConnection } from "./connection-notice.ts";
import { hasPostOnceTikTokRelease, readPostOnceTikTokSummary } from "./in-flight.ts";
import { PostOnceAdapterError, type PostOnceTikTokAdapter } from "./tiktok-adapter.ts";
import { postOnceExternalUserId } from "./tenant.ts";
import type { PostOnceDb } from "./tiktok-routing.ts";

/**
 * PostOnce TikTok connection (start + callback) — server-only.
 *
 * PostOnce's OAuth return is UNSIGNED and its redirect URL is matched exactly
 * (no query), so nothing in the callback URL is trusted or even read. Instead:
 *   - start: a 256-bit nonce goes ONLY into an httpOnly cookie scoped to the
 *     callback path; its SHA-256 is stored server-side, bound to the signed-in
 *     owner, single-use, expiring in 10 minutes (postonce_connect_states, 0095);
 *   - callback: the signed-in owner must present that cookie; the hashed nonce
 *     is consumed atomically for THIS owner (replay, another owner's nonce or
 *     an expired one all fail); only then does VOOM ask PostOnce which TikTok
 *     accounts are tagged with this business's opaque external id, refusing
 *     any foreign account, and record the single active one.
 * No token ever reaches VOOM: PostOnce holds the TikTok credentials.
 */

export const POSTONCE_STATE_COOKIE = "voom_postonce_connect_state";
export const POSTONCE_STATE_TTL_SECONDS = 600;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

export const hashPostOnceNonce = (nonce: string) => createHash("sha256").update(nonce).digest("hex");

export type PostOnceConnectStartResult =
  | { ok: true; nonce: string; authorizationUrl: string }
  | { ok: false; code: "business_missing" | "too_many_attempts" | "provider_unavailable" | "state_failed" };

export type PostOnceConnectErrorCode =
  | "invalid_state"
  | "business_missing"
  | "not_connected"
  | "account_ambiguous"
  | "account_in_use"
  | "foreign_account"
  | "provider_unavailable"
  | "save_failed";

export type PostOnceConnectCompleteResult =
  | { ok: true; accountId: string; username: string | null }
  | { ok: false; code: PostOnceConnectErrorCode };

async function businessIdFor(db: PostOnceDb, ownerId: string): Promise<string | null> {
  const { data, error } = await db.from("businesses").select("id").eq("owner_user_id", ownerId).maybeSingle();
  return error || !data?.id ? null : String(data.id);
}

export async function startPostOnceConnect({
  db, adapter, ownerId, redirectUrl, nonce = randomBytes(32).toString("base64url"),
}: {
  db: PostOnceDb; adapter: PostOnceTikTokAdapter; ownerId: string; redirectUrl: string; nonce?: string;
}): Promise<PostOnceConnectStartResult> {
  const businessId = await businessIdFor(db, ownerId);
  if (!businessId) return { ok: false, code: "business_missing" };
  const { error } = await db.rpc("create_postonce_connect_state", {
    p_owner: ownerId, p_state_hash: hashPostOnceNonce(nonce), p_ttl_seconds: POSTONCE_STATE_TTL_SECONDS,
  });
  if (error) {
    const message = String((error as { message?: unknown }).message ?? "");
    return { ok: false, code: message.includes("postonce_connect_state_limit") ? "too_many_attempts" : "state_failed" };
  }
  try {
    const { authorizationUrl } = await adapter.startTikTokConnect({ businessId, redirectUrl });
    return { ok: true, nonce, authorizationUrl };
  } catch {
    // The stored state simply expires; nothing else was created.
    return { ok: false, code: "provider_unavailable" };
  }
}

export async function completePostOnceConnect({
  db, adapter, ownerId, cookieNonce, externalIdSecret,
}: {
  db: PostOnceDb; adapter: PostOnceTikTokAdapter; ownerId: string; cookieNonce: string | null | undefined; externalIdSecret: string;
}): Promise<PostOnceConnectCompleteResult> {
  if (!cookieNonce || !NONCE.test(cookieNonce)) return { ok: false, code: "invalid_state" };
  const { data: consumed, error: consumeError } = await db.rpc("consume_postonce_connect_state", {
    p_owner: ownerId, p_state_hash: hashPostOnceNonce(cookieNonce),
  });
  if (consumeError || consumed !== true) return { ok: false, code: "invalid_state" };

  const businessId = await businessIdFor(db, ownerId);
  if (!businessId) return { ok: false, code: "business_missing" };
  let accounts;
  try {
    accounts = await adapter.listTikTokAccounts({ businessId });
  } catch (err) {
    return { ok: false, code: err instanceof PostOnceAdapterError ? "foreign_account" : "provider_unavailable" };
  }
  if (accounts.length === 0) return { ok: false, code: "not_connected" };
  // PostOnce does not say which account the owner just authorized. With more
  // than one active account VOOM refuses rather than guess.
  if (accounts.length > 1) return { ok: false, code: "account_ambiguous" };
  const [account] = accounts;
  const { error } = await db.rpc("record_postonce_tiktok_connection", {
    p_owner: ownerId, p_business: businessId,
    p_external_user_id: postOnceExternalUserId(businessId, externalIdSecret),
    p_account_id: account.accountId,
    p_username: account.username ? account.username.slice(0, 100) : null,
    p_nickname: null,
  });
  if (error) {
    const message = String((error as { message?: unknown }).message ?? "");
    return { ok: false, code: /duplicate key|unique/i.test(message) ? "account_in_use" : "save_failed" };
  }
  return { ok: true, accountId: account.accountId, username: account.username };
}

export interface PostOnceConnectionStatus {
  connected: boolean;
  status: "connected" | "reconnect_required" | "disconnected" | null;
  username: string | null;
}

export async function getPostOnceConnectionStatus(db: PostOnceDb, ownerId: string): Promise<PostOnceConnectionStatus> {
  const { data, error } = await db.from("postonce_tiktok_connections").select("status,username")
    .eq("owner_user_id", ownerId).maybeSingle();
  if (error) throw new Error("postonce_connection_read_failed");
  const status = data?.status === "connected" || data?.status === "reconnect_required" || data?.status === "disconnected" ? data.status : null;
  return { connected: status === "connected", status, username: typeof data?.username === "string" ? data.username : null };
}

/**
 * The owner's PostOnce connection for the draft screens' TikTok message.
 * Owner- and business-scoped DB read via `readPostOnceTikTokSummary` and
 * `hasPostOnceTikTokRelease` (no PostOnce API call, no credentials). Fails
 * closed to "unavailable" when adapter/routing is disabled, "inactive" when a
 * connection row has no active release (missing or revoked), and "unreadable"
 * on read failure.
 */
export async function readPostOnceTikTokConnectionForNotice(
  db: PostOnceDb,
  ownerId: string,
  env: Record<string, string | undefined> = process.env,
  businessId?: string | null,
): Promise<PostOnceNoticeConnection> {
  const enabled = isPostOnceTikTokAvailable(env);
  if (!enabled) return { state: "unavailable" };
  const [summary, released] = await Promise.all([
    readPostOnceTikTokSummary(db, ownerId, enabled, businessId),
    hasPostOnceTikTokRelease(db, ownerId, enabled, businessId),
  ]);
  if (summary.state === "connected") {
    return released ? { state: "connected", username: summary.username } : { state: "inactive", username: summary.username };
  }
  if (summary.state === "reconnect_required") {
    return released ? { state: "reconnect_required", username: summary.username } : { state: "inactive", username: summary.username };
  }
  if (summary.state === "inactive") return { state: "inactive", username: summary.username };
  return { state: summary.state };
}
