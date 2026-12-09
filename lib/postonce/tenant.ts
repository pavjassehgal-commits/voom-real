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
 * Idempotency keys are bound to ONE business and ONE reviewed content
 * version. An identical retry of that version replays the original PostOnce
 * object; different content under the same version is refused by PostOnce
 * with 409 `idempotency_key_reused` and must never be retried.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION_ID = /^[A-Za-z0-9_-]{1,100}$/;

export class PostOnceTenantError extends Error {
  readonly code: "invalid_business_id" | "invalid_version_id";
  readonly retryable = false;
  constructor(code: "invalid_business_id" | "invalid_version_id") {
    super(code);
    this.name = "PostOnceTenantError";
    this.code = code;
  }
}

function digest(secret: string, purpose: string, ...parts: string[]): string {
  return createHmac("sha256", secret).update([purpose, ...parts].join("\u0000")).digest("base64url").slice(0, 32);
}

export function postOnceExternalUserId(businessId: string, secret: string): string {
  if (!UUID.test(businessId)) throw new PostOnceTenantError("invalid_business_id");
  return `voom-b-${digest(secret, "voom:postonce:external-user:v1", businessId.toLowerCase())}`;
}

export function postOnceDraftIdempotencyKey(businessId: string, versionId: string, secret: string): string {
  if (!UUID.test(businessId)) throw new PostOnceTenantError("invalid_business_id");
  if (!VERSION_ID.test(versionId)) throw new PostOnceTenantError("invalid_version_id");
  return `voom-draft-${digest(secret, "voom:postonce:internal-draft:v1", businessId.toLowerCase(), versionId)}`;
}
