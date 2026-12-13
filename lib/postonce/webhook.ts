import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { PostOnceApiError } from "./client.ts";
import { PostOnceAdapterError, type PostOnceTikTokAdapter } from "./tiktok-adapter.ts";
import { reconcilePostOnceTikTokRow, type PostOnceQueueRowRef } from "./tiktok-reconcile.ts";
import type { PostOnceDb } from "./tiktok-routing.ts";
import type { PostOnceTikTokSender } from "./tiktok-sender.ts";

/**
 * PostOnce signed webhook receiver — server-only. NOT registered with PostOnce.
 *
 * Contract (PostOnce docs, read 2026-12-11: docs.postonce.to/guides/webhooks.md,
 * getting-started/data-structures.md, postonce.to/api/openapi.json). Body:
 * `{ id, type, created_at, data }`; `id`/`type` equal the PostOnce-Event-Id /
 * PostOnce-Event-Type headers; `data` is the Post object (id at `data.id`) for
 * post events and the Account object (id at `data.id`) for account events;
 * account statuses `active` | `auth_required` | `disconnected`. Any non-2xx is
 * retried on PostOnce's backoff (~1 m, 5 m, 30 m, 2 h, 6 h, 12 h; 7 attempts),
 * and a 2xx is expected within 10 s. Unconfirmed items stay fail-safe (503).
 *
 * Order of checks (nothing touches the database before step 4):
 *   1. configuration: POSTONCE_WEBHOOK_SECRET (separate from every other
 *      secret) or 503;
 *   2. signature: `PostOnce-Signature: t=<unix seconds>,v1=<hex>`,
 *      HMAC-SHA256 over `<t>.<raw body bytes>`, constant-time comparison,
 *      |now - t| <= 5 minutes; anything missing, malformed, stale or wrong is
 *      401;
 *   3. identity: both event headers are required (else 400). The headers are
 *      not signed, so the SIGNED body's `id` and `type` must be present and
 *      equal to them: disagreement is 400 (never processed); a signed body
 *      whose shape VOOM does not recognise (not a JSON object, no `id`/`type`,
 *      or no parsable reference for a supported event) is a retriable 503 —
 *      provider-contract uncertainty is never acknowledged or rejected for good;
 *   4. de-duplication: claim_postonce_webhook_event (0096) — 'duplicate' is
 *      2xx, 'in_progress' is a retriable 503, 'new'/'retry' carry the only
 *      lease token that can finish the event.
 *
 * Side effects are idempotent and never trust the payload as proof:
 *   - post.published / post.partially_published / post.failed are FINAL
 *     events (PostOnce sends each once). The post is re-read from PostOnce and
 *     reconciled through the target for the queue row's consented account. The
 *     event is finished ONLY when that row is durably published or failed;
 *     a missing row (webhook before VOOM recorded the post id), a refused or
 *     still-pending read (PostOnce's read lagging the event) or a non-final row
 *     leaves it unfinished with 503, retried on PostOnce's backoff (no
 *     immediate loop). After PostOnce's last attempt the scheduled reconciler
 *     is the backstop (docs: required before activation; not scheduled yet);
 *   - account.reconnect_required: the account's ONE current VOOM connection is
 *     found, PostOnce must list the account for THAT business and report it
 *     `auth_required` or `disconnected`, and the same connection (id, owner,
 *     account, verification time, status) is re-checked immediately before it
 *     is marked reconnect_required;
 *   - `ping` is answered 200 without touching the database; every other event
 *     type is acknowledged and recorded as ignored.
 */

export const POSTONCE_SIGNATURE_TOLERANCE_SECONDS = 300;
export const POSTONCE_WEBHOOK_MAX_BODY_BYTES = 256 * 1024;
const MIN_SECRET_LENGTH = 24;
const EVENT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const EVENT_TYPE = /^[a-z][a-z0-9_.]{0,63}$/;
const POST_ID = /^[!-~]{1,200}$/;
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const POST_EVENTS = new Set(["post.published", "post.partially_published", "post.failed"]);
const RECONNECT_EVENT = "account.reconnect_required";
/** Account statuses PostOnce documents as unusable (GET /v1/accounts). */
const ACCOUNT_UNUSABLE = new Set(["auth_required", "disconnected"]);
/** VOOM queue states that are durable final outcomes for a post event. */
const FINAL_ROW_STATES = new Set(["published", "failed"]);
/** Shorter than PostOnce's first retry (~1 min) so it can re-claim an unfinished event. */
const WEBHOOK_LEASE = "45 seconds";

export type PostOnceWebhookReader = Pick<PostOnceTikTokSender, "getPost">;
export type PostOnceWebhookAccounts = Pick<PostOnceTikTokAdapter, "getTikTokAccountStatus">;

export interface PostOnceWebhookDeps {
  /** Null when POSTONCE_WEBHOOK_SECRET is absent or invalid: every request is refused. */
  secret: string | null;
  /** Lazily created so a refused request never constructs a database client. */
  db: () => PostOnceDb;
  /** Read-only re-read of a post from PostOnce; null when the adapter/routing is not configured (post events then 503). */
  reader: PostOnceWebhookReader | null;
  /** Tenant-scoped account status at PostOnce; null when the adapter is not configured. */
  accounts: PostOnceWebhookAccounts | null;
  /** Unix milliseconds. */
  now?: () => number;
}

export interface PostOnceWebhookResponse {
  status: number;
  body: { ok: boolean; code: string };
  headers?: Record<string, string>;
}

const reply = (status: number, code: string, headers?: Record<string, string>): PostOnceWebhookResponse =>
  ({ status, body: { ok: status < 300, code }, ...(headers ? { headers } : {}) });
const retryLater = (code: string) => reply(503, code, { "Retry-After": "120" });

export function readPostOnceWebhookSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = String(env.POSTONCE_WEBHOOK_SECRET ?? "").trim();
  if (secret.length < MIN_SECRET_LENGTH) return null;
  // Must be a separate secret: never the partner key or the external-id secret.
  if (secret === String(env.POSTONCE_API_KEY ?? "").trim() || secret === String(env.POSTONCE_EXTERNAL_ID_SECRET ?? "").trim()) return null;
  return secret;
}

export type PostOnceSignatureCheck =
  | { ok: true; timestamp: number }
  | { ok: false; code: "signature_missing" | "signature_malformed" | "signature_stale" | "signature_invalid" };

/** Verifies `t=<unix seconds>,v1=<hex>` over `<t>.<raw body>`; several v1 values are allowed (secret rotation). */
export function verifyPostOnceSignature(header: string | null, rawBody: Uint8Array, secret: string, nowMs: number): PostOnceSignatureCheck {
  if (!header) return { ok: false, code: "signature_missing" };
  if (header.length > 1024) return { ok: false, code: "signature_malformed" };
  let timestamp: string | null = null;
  const candidates: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) return { ok: false, code: "signature_malformed" };
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      if (timestamp !== null || !/^\d{1,12}$/.test(value)) return { ok: false, code: "signature_malformed" };
      timestamp = value;
    } else if (key === "v1") {
      if (!/^[0-9a-fA-F]{64}$/.test(value)) return { ok: false, code: "signature_malformed" };
      candidates.push(value.toLowerCase());
    }
  }
  if (timestamp === null || candidates.length === 0 || candidates.length > 5) return { ok: false, code: "signature_malformed" };
  const seconds = Number(timestamp);
  if (Math.abs(nowMs / 1000 - seconds) > POSTONCE_SIGNATURE_TOLERANCE_SECONDS) return { ok: false, code: "signature_stale" };
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  let match = false;
  for (const candidate of candidates) {
    // Constant-time; every candidate is compared so timing does not reveal which matched.
    if (timingSafeEqual(expected, Buffer.from(candidate, "hex"))) match = true;
  }
  return match ? { ok: true, timestamp: seconds } : { ok: false, code: "signature_invalid" };
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : null);
const strAt = (value: unknown, re: RegExp) => (typeof value === "string" && re.test(value) ? value : null);
/** The documented reference: `data.id` (Post id for post events, Account id for account events). Identifier only, never proof. */
const dataId = (body: Json, re: RegExp) => strAt(obj(body.data)?.id, re);
const first = <T>(data: unknown): T | null => (Array.isArray(data) ? (data[0] as T) ?? null : (data as T) ?? null);
const errorText = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? "");

class Transient extends Error {}
/** The event's outcome is not yet durably recorded in VOOM: keep it unfinished. */
class NotYetFinal extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

interface Processed { outcome: string; owner?: string | null; postId?: string | null; accountId?: string | null }

export async function handlePostOnceWebhook(
  input: { headers: Headers; rawBody: Uint8Array },
  deps: PostOnceWebhookDeps,
): Promise<PostOnceWebhookResponse> {
  const now = deps.now ?? Date.now;
  if (!deps.secret) return reply(503, "webhook_unconfigured");
  if (input.rawBody.byteLength > POSTONCE_WEBHOOK_MAX_BODY_BYTES) return reply(413, "payload_too_large");

  const signature = verifyPostOnceSignature(input.headers.get("postonce-signature"), input.rawBody, deps.secret, now());
  if (!signature.ok) return reply(401, signature.code);

  const eventId = strAt(input.headers.get("postonce-event-id"), EVENT_ID);
  const eventType = strAt(input.headers.get("postonce-event-type"), EVENT_TYPE);
  if (!eventId || !eventType) return reply(400, "event_headers_invalid");
  // Test pings are sent once and never retried; their body is undocumented. Nothing is stored.
  if (eventType === "ping") return reply(200, "pong");
  let body: Json | null;
  try { body = obj(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.rawBody))); } catch { body = null; }
  // Signed by PostOnce but not the documented shape: contract uncertainty, retried, never final.
  if (!body || typeof body.id !== "string" || typeof body.type !== "string") return retryLater("payload_unrecognized");
  // The headers are not signed; the signed body's identity must equal them exactly.
  if (body.id !== eventId || body.type !== eventType) return reply(400, "event_identity_mismatch");

  let postId: string | null = null;
  let accountId: string | null = null;
  if (POST_EVENTS.has(eventType)) {
    postId = dataId(body, POST_ID);
    if (!postId) return retryLater("payload_unrecognized");
    if (!deps.reader) return retryLater("post_reader_unavailable");
  } else if (eventType === RECONNECT_EVENT) {
    accountId = dataId(body, ACCOUNT_ID);
    if (!accountId) return retryLater("payload_unrecognized");
    if (!deps.accounts) return retryLater("account_verifier_unavailable");
  }

  const db = deps.db();
  let leaseToken: string | null;
  try {
    const { data, error } = await db.rpc("claim_postonce_webhook_event", {
      p_event_id: eventId, p_event_type: eventType, p_signed_at: new Date(signature.timestamp * 1000).toISOString(),
      p_lease: WEBHOOK_LEASE,
    });
    if (error) {
      const message = errorText(error);
      if (message.includes("postonce_webhook_signature_stale")) return reply(401, "signature_stale");
      if (message.includes("postonce_webhook_event_type_mismatch")) return reply(400, "event_type_mismatch");
      return retryLater("claim_failed");
    }
    const claim = first<{ result: string; lease_token: string | null }>(data);
    if (claim?.result === "duplicate") return reply(200, "duplicate");
    if (claim?.result === "in_progress") return retryLater("in_progress");
    if ((claim?.result !== "new" && claim?.result !== "retry") || !claim.lease_token) return retryLater("claim_failed");
    leaseToken = claim.lease_token;
  } catch {
    return retryLater("claim_failed");
  }

  let processed: Processed;
  try {
    if (postId) processed = await processPostEvent(db, deps.reader!, postId);
    else if (accountId) processed = await processReconnectEvent(db, deps.accounts!, accountId);
    else processed = { outcome: "ignored_event_type" };
  } catch (err) {
    // Unfinished: PostOnce's next scheduled retry re-claims it after the lease.
    return retryLater(err instanceof NotYetFinal ? err.code : "processing_failed");
  }
  return finish(db, eventId, leaseToken, processed);
}

async function finish(db: PostOnceDb, eventId: string, leaseToken: string, p: Processed): Promise<PostOnceWebhookResponse> {
  const call = (owner: string | null, post: string | null, account: string | null, outcome: string) => db.rpc("finish_postonce_webhook_event", {
    p_event_id: eventId, p_lease_token: leaseToken, p_outcome: outcome, p_owner: owner, p_post_id: post, p_account_id: account,
  });
  try {
    let { error } = await call(p.owner ?? null, p.postId ?? null, p.accountId ?? null, p.outcome);
    // Attribution refused (e.g. the account changed hands meanwhile): record the outcome unattributed.
    if (error && errorText(error).includes("postonce_webhook_owner_mismatch")) {
      ({ error } = await call(null, null, null, `${p.outcome}`.slice(0, 50) + "_unattributed"));
    }
    if (!error) return reply(200, p.outcome);
    const message = errorText(error);
    if (message.includes("postonce_webhook_already_processed")) return reply(200, "duplicate");
    // Lease taken over (slow worker) or a database error: the effects above are
    // idempotent; the current holder or a later retry records the outcome.
    return retryLater(message.includes("postonce_webhook_claim_stale") ? "lease_lost" : "finish_failed");
  } catch {
    return retryLater("finish_failed");
  }
}

async function processPostEvent(db: PostOnceDb, reader: PostOnceWebhookReader, postId: string): Promise<Processed> {
  const { data, error } = await db.from("postonce_tiktok_publish_queue")
    .select("id,owner_user_id,postonce_account_id,postonce_post_id")
    .eq("postonce_post_id", postId).limit(2);
  if (error) throw new Transient("queue_read_failed");
  const rows = (data ?? []) as PostOnceQueueRowRef[];
  // No row yet: the webhook can arrive before VOOM recorded the post id (create
  // response in flight, lost, or not yet committed). Never acknowledged as final.
  if (rows.length !== 1) throw new NotYetFinal(rows.length === 0 ? "post_not_recorded_yet" : "post_ambiguous");
  const row = rows[0];
  const result = await reconcilePostOnceTikTokRow({ db, reader, row });
  if ("error" in result) throw new Transient(result.error);
  // Missing/ambiguous target or a mismatched read: PostOnce's read may lag the event.
  if ("refusal" in result) throw new NotYetFinal(`refused_${result.refusal}`);
  // Finished only once VOOM durably holds a final outcome for this row.
  if (!FINAL_ROW_STATES.has(result.state)) throw new NotYetFinal("awaiting_final_status");
  return { outcome: `reconciled_${result.state}`, owner: row.owner_user_id, postId: row.postonce_post_id, accountId: row.postonce_account_id };
}

interface ConnectionRow { id: string; owner_user_id: string; business_id: string; postonce_account_id: string; status: string; verified_at: string | null }

async function currentConnection(db: PostOnceDb, accountId: string): Promise<ConnectionRow[]> {
  const { data, error } = await db.from("postonce_tiktok_connections")
    .select("id,owner_user_id,business_id,postonce_account_id,status,verified_at")
    .eq("postonce_account_id", accountId)
    .in("status", ["connected", "reconnect_required"])
    .limit(2);
  if (error) throw new Transient("connection_read_failed");
  return (data ?? []) as ConnectionRow[];
}

async function processReconnectEvent(db: PostOnceDb, accounts: PostOnceWebhookAccounts, accountId: string): Promise<Processed> {
  const live = await currentConnection(db, accountId);
  // No current owner (never connected, or disconnected) or ambiguity: attribute to nobody.
  if (live.length !== 1) return { outcome: "account_not_connected", accountId };
  const conn = live[0];
  const bound = { owner: conn.owner_user_id, accountId };
  let atPostOnce;
  try {
    atPostOnce = await accounts.getTikTokAccountStatus({ businessId: conn.business_id, accountId });
  } catch (err) {
    if (err instanceof PostOnceAdapterError) return { outcome: "ownership_unverified", accountId };
    // PostOnceApiError (timeout, 5xx, 429, ...) or anything unexpected: retry later.
    throw new Transient(err instanceof PostOnceApiError ? `account_verify_${err.kind}` : "account_verify_unavailable");
  }
  // PostOnce does not list this account for this business: never act on it.
  if (!atPostOnce) return { outcome: "ownership_unverified", accountId };
  // The payload is not proof: PostOnce itself must report the account as unusable.
  if (atPostOnce.status === "active") return { outcome: "account_active_no_change", ...bound };
  // A status PostOnce does not document: contract uncertainty, retried, never final.
  if (!ACCOUNT_UNUSABLE.has(atPostOnce.status)) throw new NotYetFinal("account_status_unrecognized");
  if (conn.status === "reconnect_required") return { outcome: "already_reconnect_required", ...bound };
  // Re-check immediately before the change: the SAME connection, owner and
  // account, still connected, and not re-verified since it was read (a
  // reconnect in between refreshes verified_at). A reconnect landing between
  // this read and the update below can still be overtaken; closing that needs
  // an account-fenced database operation (documented residual).
  const again = await currentConnection(db, accountId);
  const same = again.length === 1 && again[0].id === conn.id && again[0].owner_user_id === conn.owner_user_id
    && again[0].postonce_account_id === accountId && again[0].status === "connected"
    && again[0].verified_at !== null && again[0].verified_at === conn.verified_at;
  if (!same) return { outcome: "connection_changed", accountId };
  const { data, error } = await db.rpc("set_postonce_tiktok_connection_status", { p_owner: conn.owner_user_id, p_status: "reconnect_required" });
  if (error) throw new Transient("connection_update_failed");
  return { outcome: data === true ? "connection_reconnect_required" : "connection_unchanged", ...bound };
}
