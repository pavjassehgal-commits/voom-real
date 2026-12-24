import "server-only";

import { createHash } from "node:crypto";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";
import { isUuid, recordAdminAuditEvent, type AdminAuditWriter } from "./audit";
import type { AdminEnrollmentContext } from "./authorization";

/**
 * Administrator TOTP enrollment and verification for /admin/mfa.
 *
 * Uses the user's OWN Supabase session (the same cookie client as the rest of
 * the app) and Supabase Auth's MFA API — nothing custom, no service-role auth
 * calls. Every operation first passes `evaluateAdminEnrollmentAccess` (via the
 * caller-supplied context) and is rate limited and audited.
 *
 * Never logged or audited: the TOTP secret, the otpauth URI, the QR code,
 * the submitted TOTP code and the invitation code (only its SHA-256 hash
 * leaves this module, and only to the claim function).
 *
 * Flow (migration 0120): claim invitation → enroll → verify → bind.
 */

export type AdminMfaFactor = { id: string; factorType: string; status: string };

/** Minimal surface over `supabase.auth.mfa`, injectable for tests. */
export type AdminMfaClient = {
  listFactors(): Promise<AdminMfaFactor[] | null>;
  enrollTotp(friendlyName: string): Promise<{ id: string; qrCode: string; secret: string } | null>;
  unenroll(factorId: string): Promise<boolean>;
  challengeAndVerify(factorId: string, code: string): Promise<boolean>;
};

export type AdminMfaDeps = {
  mfa(): Promise<AdminMfaClient>;
  /** `admin_claim_invitation` result code. */
  claimInvitation(userId: string, codeHash: string, sessionId: string): Promise<string>;
  /** `admin_bind_invitation` result code. */
  bindInvitation(userId: string, sessionId: string, factorId: string): Promise<string>;
  /** True when the attempt is allowed. MUST fail closed. */
  consumeRateLimit(userId: string, bucket: AdminMfaBucket): Promise<boolean>;
  auditWriter(): AdminAuditWriter | null;
  now(): number;
};

export const ADMIN_MFA_RATE_LIMITS = {
  admin_invite_claim: { limit: 5, windowSeconds: 3600 },
  admin_mfa_enroll: { limit: 5, windowSeconds: 3600 },
  admin_mfa_verify: { limit: 10, windowSeconds: 900 },
} as const;
export type AdminMfaBucket = keyof typeof ADMIN_MFA_RATE_LIMITS;

export type EnrollResult =
  | { ok: true; factorId: string; qrCode: string | null; secret: string }
  | { ok: false; error: "not_allowed" | "rate_limited" | "unavailable" };

export type VerifyResult =
  | { ok: true }
  | { ok: false; error: "invalid_code" | "rejected" | "not_allowed" | "rate_limited" | "unavailable" | "binding_failed" };

export type ClaimResult =
  | { ok: true }
  | {
      ok: false;
      error: "invalid_invitation_format" | "invalid_invitation" | "invitation_expired" | "invitation_locked" | "invitation_missing" | "not_allowed" | "rate_limited" | "unavailable";
    };

/** Invitation codes are 64 hex characters; spaces, dashes and case are ignored. */
export function normalizeInvitationCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  const code = value.toLowerCase().replace(/[\s-]+/g, "");
  return /^[0-9a-f]{64}$/.test(code) ? code : null;
}

export function hashInvitationCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

const TOTP_CODE = /^\d{6}$/;

const CLAIM_RESULTS: Record<string, ClaimResult> = {
  claimed: { ok: true },
  invalid_code: { ok: false, error: "invalid_invitation" },
  expired: { ok: false, error: "invitation_expired" },
  locked: { ok: false, error: "invitation_locked" },
  no_invitation: { ok: false, error: "invitation_missing" },
  not_eligible: { ok: false, error: "not_allowed" },
};

/**
 * Claims the administrator's pending invitation for the CURRENT Auth session.
 * Only after this may the session enroll an authenticator. Wrong codes are
 * counted in the database; the invitation locks after five.
 */
export async function claimAdminInvitation(context: AdminEnrollmentContext, input: { code: unknown }, deps: AdminMfaDeps): Promise<ClaimResult> {
  const code = normalizeInvitationCode(input.code);
  if (!code) return { ok: false, error: "invalid_invitation_format" };
  if (context.status !== "invite_required") {
    await audit(deps, context, "admin.invitation.claim_outcome", "denied", "not_claimable");
    return { ok: false, error: "not_allowed" };
  }
  let allowed = false;
  try {
    allowed = await deps.consumeRateLimit(context.userId, "admin_invite_claim");
  } catch {
    allowed = false;
  }
  if (!allowed) {
    await audit(deps, context, "admin.invitation.claim_outcome", "denied", "rate_limited");
    return { ok: false, error: "rate_limited" };
  }
  let outcome: string;
  try {
    outcome = await deps.claimInvitation(context.userId, hashInvitationCode(code), context.sessionId);
  } catch {
    await audit(deps, context, "admin.invitation.claim_outcome", "error", "provider_error");
    return { ok: false, error: "unavailable" };
  }
  const result = CLAIM_RESULTS[outcome] ?? { ok: false, error: "unavailable" };
  await audit(deps, context, "admin.invitation.claim_outcome", result.ok ? "granted" : "denied", /^[a-z_]{1,40}$/.test(outcome) ? outcome : "unexpected");
  return result;
}
const SVG_DATA_URI = /^data:image\/svg\+xml[;,]/;

async function audit(deps: AdminMfaDeps, context: AdminEnrollmentContext, action: string, result: "granted" | "denied" | "error", reason: string | null) {
  try {
    const writer = deps.auditWriter();
    if (!writer) return;
    await recordAdminAuditEvent(writer, { actorUserId: context.userId, action, result, reason, requestId: context.requestId });
  } catch {
    // Outcome auditing is best-effort; access itself was audited by the gate.
  }
}

/**
 * Starts TOTP enrollment for an administrator with no verified factor, inside
 * the enrollment window. Removes the caller's own stale UNVERIFIED TOTP
 * factors first (abandoned attempts); verified factors are never touched.
 */
export async function startAdminTotpEnrollment(context: AdminEnrollmentContext, deps: AdminMfaDeps): Promise<EnrollResult> {
  if (context.status !== "enroll") {
    await audit(deps, context, "admin.mfa.enroll_outcome", "denied", "not_enrollable");
    return { ok: false, error: "not_allowed" };
  }
  let allowed = false;
  try {
    allowed = await deps.consumeRateLimit(context.userId, "admin_mfa_enroll");
  } catch {
    allowed = false;
  }
  if (!allowed) {
    await audit(deps, context, "admin.mfa.enroll_outcome", "denied", "rate_limited");
    return { ok: false, error: "rate_limited" };
  }

  try {
    const mfa = await deps.mfa();
    const factors = await mfa.listFactors();
    if (!factors) return { ok: false, error: "unavailable" };
    if (factors.some((factor) => factor.status === "verified")) {
      await audit(deps, context, "admin.mfa.enroll_outcome", "denied", "already_enrolled");
      return { ok: false, error: "not_allowed" };
    }
    for (const factor of factors) {
      if (factor.factorType === "totp" && factor.status === "unverified" && isUuid(factor.id)) {
        await mfa.unenroll(factor.id);
      }
    }
    const stamp = new Date(deps.now()).toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const enrolled = await mfa.enrollTotp(`Voom admin ${stamp}`);
    if (!enrolled || !isUuid(enrolled.id) || typeof enrolled.secret !== "string" || enrolled.secret.length === 0) {
      await audit(deps, context, "admin.mfa.enroll_outcome", "error", "provider_error");
      return { ok: false, error: "unavailable" };
    }
    await audit(deps, context, "admin.mfa.enroll_outcome", "granted", null);
    return {
      ok: true,
      factorId: enrolled.id,
      qrCode: typeof enrolled.qrCode === "string" && SVG_DATA_URI.test(enrolled.qrCode) ? enrolled.qrCode : null,
      secret: enrolled.secret,
    };
  } catch {
    await audit(deps, context, "admin.mfa.enroll_outcome", "error", "provider_error");
    return { ok: false, error: "unavailable" };
  }
}

/**
 * Verifies a TOTP code for one of the caller's OWN factors. Used both to
 * finish enrollment (the factor is still unverified) and to step a session up
 * to AAL2 / refresh MFA freshness (the factor is verified). On success
 * Supabase issues an AAL2 session, which the cookie client persists.
 */
export async function verifyAdminTotp(
  context: AdminEnrollmentContext,
  input: { factorId: unknown; code: unknown },
  deps: AdminMfaDeps,
): Promise<VerifyResult> {
  const code = typeof input.code === "string" ? input.code.replace(/\s+/g, "") : "";
  const factorId = typeof input.factorId === "string" ? input.factorId : "";
  if (!TOTP_CODE.test(code) || !isUuid(factorId)) return { ok: false, error: "invalid_code" };
  if (!["enroll", "verify", "reverify"].includes(context.status)) {
    await audit(deps, context, "admin.mfa.verify_outcome", "denied", "not_verifiable");
    return { ok: false, error: "not_allowed" };
  }

  let allowed = false;
  try {
    allowed = await deps.consumeRateLimit(context.userId, "admin_mfa_verify");
  } catch {
    allowed = false;
  }
  if (!allowed) {
    await audit(deps, context, "admin.mfa.verify_outcome", "denied", "rate_limited");
    return { ok: false, error: "rate_limited" };
  }

  try {
    const mfa = await deps.mfa();
    const factors = await mfa.listFactors();
    if (!factors) return { ok: false, error: "unavailable" };
    // The factor must be the caller's own TOTP factor, in the state this step expects.
    const factor = factors.find((candidate) => candidate.id === factorId && candidate.factorType === "totp");
    const expected = context.status === "enroll" ? "unverified" : "verified";
    if (!factor || factor.status !== expected) {
      await audit(deps, context, "admin.mfa.verify_outcome", "denied", "unknown_factor");
      return { ok: false, error: "not_allowed" };
    }
    const verified = await mfa.challengeAndVerify(factorId, code);
    if (!verified) {
      await audit(deps, context, "admin.mfa.verify_outcome", "denied", "code_rejected");
      return { ok: false, error: "rejected" };
    }
    if (context.status === "enroll") {
      // Bind THIS factor to the membership under the claimed invitation. The
      // database re-checks the factor in auth.mfa_factors. If binding fails
      // the factor is unbound, so authorization keeps refusing it; remove it
      // so it cannot linger (best effort — the owner's recovery covers the rest).
      let bound = "error";
      try {
        bound = await deps.bindInvitation(context.userId, context.sessionId, factorId);
      } catch {
        bound = "error";
      }
      if (bound !== "bound") {
        await audit(deps, context, "admin.mfa.verify_outcome", "error", /^[a-z_]{1,40}$/.test(bound) ? `bind_${bound}`.slice(0, 64) : "bind_unexpected");
        await mfa.unenroll(factorId).catch(() => false);
        return { ok: false, error: "binding_failed" };
      }
    }
    await audit(deps, context, "admin.mfa.verify_outcome", "granted", context.status === "enroll" ? "enrolled_and_bound" : "verified");
    return { ok: true };
  } catch {
    await audit(deps, context, "admin.mfa.verify_outcome", "error", "provider_error");
    return { ok: false, error: "unavailable" };
  }
}

/** Production collaborators: the caller's cookie session + the 0051 limiter. */
export function defaultAdminMfaDeps(): AdminMfaDeps {
  let service: ReturnType<typeof createAdminClient> | null | undefined;
  const serviceClient = () => {
    if (service === undefined) {
      try {
        service = createAdminClient();
      } catch {
        service = null;
      }
    }
    return service;
  };

  return {
    async mfa() {
      const supabase = await createClient();
      return {
        async listFactors() {
          const { data, error } = await supabase.auth.mfa.listFactors();
          if (error || !data) return null;
          return data.all.map((factor) => ({ id: factor.id, factorType: factor.factor_type, status: factor.status }));
        },
        async enrollTotp(friendlyName) {
          const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName, issuer: "Voom Admin" });
          if (error || !data || data.type !== "totp") return null;
          return { id: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
        },
        async unenroll(factorId) {
          const { error } = await supabase.auth.mfa.unenroll({ factorId });
          return !error;
        },
        async challengeAndVerify(factorId, code) {
          const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
          return !error && Boolean(data);
        },
      };
    },
    async claimInvitation(userId, codeHash, sessionId) {
      const client = serviceClient();
      if (!client) throw new Error("unavailable");
      const { data, error } = await client.rpc("admin_claim_invitation", { p_user_id: userId, p_code_hash: codeHash, p_session_id: sessionId });
      if (error || typeof data !== "string") throw new Error("unavailable");
      return data;
    },
    async bindInvitation(userId, sessionId, factorId) {
      const client = serviceClient();
      if (!client) throw new Error("unavailable");
      const { data, error } = await client.rpc("admin_bind_invitation", { p_user_id: userId, p_session_id: sessionId, p_factor_id: factorId });
      if (error || typeof data !== "string") throw new Error("unavailable");
      return data;
    },
    async consumeRateLimit(userId, bucket) {
      const client = serviceClient();
      if (!client) return false;
      const { limit, windowSeconds } = ADMIN_MFA_RATE_LIMITS[bucket];
      const { data, error } = await client.rpc("consume_rate_limit", {
        p_owner_user_id: userId,
        p_bucket: bucket,
        p_limit: limit,
        p_window_seconds: windowSeconds,
      });
      // Unlike the AI limiter, MFA attempts fail CLOSED when the limiter is unavailable.
      return !error && data === true;
    },
    auditWriter: () => serviceClient() as AdminAuditWriter | null,
    now: () => Date.now(),
  };
}
