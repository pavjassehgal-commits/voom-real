import "server-only";

import { createHmac } from "node:crypto";

/**
 * Tenant identifiers sent to PostOnce.
 *
 * PostOnce scopes connected accounts by a partner-chosen `external_user_id`,
 * and its OAuth return parameters are unsigned. VOOM therefore never sends a
 * raw business id, user id or email: the external id is an HMAC of the
 * business id under a server-only secret. It is deterministic (the same
 * business always maps to the same PostOnce user) and opaque (it cannot be
 * reversed or guessed from a business id without the secret).
 *
 * Draft idempotency keys are bound to ONE business, ONE immutable VOOM draft
 * (`mara_drafts.id`, a uuid) and that draft's exact
 * `approved_content_version` (a bigint the database increments on every
 * content edit and snapshots at approval). Two different drafts can never
 * share a key, even at the same version number. An identical retry of that
 * approved version replays the original PostOnce object; different content
 * under the same approved version is refused by PostOnce with 409
 * `idempotency_key_reused` and must never be retried.
 *
 * SECRET ROTATION: `POSTONCE_EXTERNAL_ID_SECRET` keys every external id.
 * Changing it changes every business's PostOnce identity and orphans their
 * connected accounts and draft keys. It may only change through a controlled
 * account-identity migration (see docs/postonce-tiktok-adapter.md).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_DECIMAL = /^[1-9][0-9]{0,18}$/;
const BIGINT_MAX = BigInt("9223372036854775807");
const BIGINT_ONE = BigInt(1);

export type PostOnceTenantErrorCode = "invalid_business_id" | "invalid_draft_id" | "invalid_approved_content_version";

export class PostOnceTenantError extends Error {
  readonly code: PostOnceTenantErrorCode;
  readonly retryable = false;
  constructor(code: PostOnceTenantErrorCode) {
    super(code);
    this.name = "PostOnceTenantError";
    this.code = code;
  }
}

/** The approved version as VOOM stores it: a Postgres bigint >= 1. */
export type ApprovedContentVersion = number | bigint | string;

/** Canonical decimal form of a positive bigint version, or null if invalid. */
export function canonicalApprovedContentVersion(value: unknown): string | null {
  let parsed: bigint;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) return null;
    parsed = BigInt(value);
  } else if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "string" && POSITIVE_DECIMAL.test(value)) {
    parsed = BigInt(value);
  } else {
    return null;
  }
  return parsed >= BIGINT_ONE && parsed <= BIGINT_MAX ? parsed.toString() : null;
}

function digest(secret: string, purpose: string, ...parts: string[]): string {
  return createHmac("sha256", secret).update([purpose, ...parts].join("\u0000")).digest("base64url").slice(0, 32);
}

export function postOnceExternalUserId(businessId: string, secret: string): string {
  if (typeof businessId !== "string" || !UUID.test(businessId)) throw new PostOnceTenantError("invalid_business_id");
  return `voom-b-${digest(secret, "voom:postonce:external-user:v1", businessId.toLowerCase())}`;
}

export interface PostOnceDraftIdentity {
  businessId: string;
  /** `mara_drafts.id` — immutable. */
  draftId: string;
  /** `mara_drafts.approved_content_version` — the exact approved snapshot. */
  approvedContentVersion: ApprovedContentVersion;
}

export function postOnceDraftIdempotencyKey(identity: PostOnceDraftIdentity, secret: string): string {
  const { businessId, draftId, approvedContentVersion } = identity ?? ({} as PostOnceDraftIdentity);
  if (typeof businessId !== "string" || !UUID.test(businessId)) throw new PostOnceTenantError("invalid_business_id");
  if (typeof draftId !== "string" || !UUID.test(draftId)) throw new PostOnceTenantError("invalid_draft_id");
  const version = canonicalApprovedContentVersion(approvedContentVersion);
  if (!version) throw new PostOnceTenantError("invalid_approved_content_version");
  return `voom-draft-${digest(secret, "voom:postonce:internal-draft:v2", businessId.toLowerCase(), draftId.toLowerCase(), version)}`;
}

/**
 * Idempotency key for ONE PostOnce TikTok post: bound to the business, the
 * immutable draft and its exact approved version, and different from the
 * internal-draft key. Matches migration 0095 (`voom-post-` + 32 characters).
 * Every create-post attempt for that approved version reuses this key.
 */
export function postOncePostIdempotencyKey(identity: PostOnceDraftIdentity, secret: string): string {
  const { businessId, draftId, approvedContentVersion } = identity ?? ({} as PostOnceDraftIdentity);
  if (typeof businessId !== "string" || !UUID.test(businessId)) throw new PostOnceTenantError("invalid_business_id");
  if (typeof draftId !== "string" || !UUID.test(draftId)) throw new PostOnceTenantError("invalid_draft_id");
  const version = canonicalApprovedContentVersion(approvedContentVersion);
  if (!version) throw new PostOnceTenantError("invalid_approved_content_version");
  return `voom-post-${digest(secret, "voom:postonce:tiktok-post:v1", businessId.toLowerCase(), draftId.toLowerCase(), version)}`;
}
