import "server-only";

import { randomUUID } from "node:crypto";
import { cache } from "react";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";
import { isUuid, recordAdminAuditEvent, sanitizeAdminAuditEvent, type AdminAuditRow, type AdminAuditWriter } from "./audit";

/**
 * Server-only administrator authorization boundary.
 *
 * Every admin page, server action, route handler, report and drilldown must
 * call this (directly or through `lib/admin/guards.ts`). A layout check alone
 * is not sufficient: each entry point re-authorizes.
 *
 * A request is authorized only when ALL of the following hold, checked in
 * this order, failing closed on any error or ambiguity:
 *
 *   1. A verified Supabase session (`getClaims()` verifies the JWT signature)
 *      for a non-anonymous `authenticated` user with a UUID subject.
 *   2. The session is AAL2 and its AMR proves a second factor was verified
 *      within ADMIN_MFA_MAX_AGE_SECONDS.
 *   3. The Supabase Auth server (`getUser()`) confirms the same user still
 *      exists, is not banned and has at least one verified MFA factor.
 *   4. Exactly one active, unrevoked `admin_memberships` row with an allowed
 *      role exists for that immutable user ID (read with the service-role
 *      client — service-role access is NOT itself admin authorization).
 *   5. The granted access was written to `admin_audit_events`. If the audit
 *      write fails, access is denied.
 *
 * MFA freshness (step 2) uses the AMR entries Supabase Auth signs into every
 * access token: `{ method, timestamp }`, where `timestamp` is when that method
 * last succeeded for this session (the same data `mfa.getAuthenticatorAssuranceLevel()`
 * exposes). Only a custom access-token hook can rewrite AMR into the bare
 * string form; then freshness is unprovable and access fails closed with
 * `mfa_unverifiable` — never silently accepted.
 *
 * MFA enrollment is trust-on-first-use, and an AMR entry does not say WHICH
 * factor was used. So a verified factor only counts when it was enrolled no
 * later than ADMIN_ENROLLMENT_WINDOW_SECONDS after the membership was granted,
 * and ANY verified factor enrolled outside that window blocks access.
 *
 * Enrollment additionally requires a one-time INVITATION (migration 0120):
 * the owner issues a single-use code out of band; the person claims it for
 * their current session; only that session may enroll; and the verified
 * authenticator is then BOUND to the membership (`mfa_factor_id`), checked
 * by the database against Supabase Auth's own factor table. Full access
 * requires that the bound factor is the ONLY verified factor on the account,
 * so every AAL2 session must have used it — membership plus enrollment timing
 * alone never suffices. A lost or replaced authenticator is recovered only by
 * the owner revoking the membership and issuing a new grant and invitation
 * (docs/admin-panel/PROVISIONING.md), never by self-service.
 *
 * `evaluateAdminEnrollmentAccess` is the ONE deliberately weaker gate: it
 * skips step 2 so an administrator can enroll or verify MFA at /admin/mfa.
 * It still requires steps 1, 3 (minus the factor) and 4, and is audited. It
 * returns MFA state only — never platform data.
 *
 * Nothing client-controlled participates: no profile field, plan, email,
 * app/user metadata, query parameter, cookie flag or header.
 */

/** Both read the console; only `operator` may change anything (migration 0122). */
export const ADMIN_ROLES = ["viewer", "operator"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** A second factor must have been verified within this window. */
export const ADMIN_MFA_MAX_AGE_SECONDS = 12 * 60 * 60;
/** Changing a customer's account needs a second factor verified this recently. */
export const ADMIN_OPERATOR_MFA_MAX_AGE_SECONDS = 60 * 60;
/** Factors must be enrolled within this window after the membership grant. */
export const ADMIN_ENROLLMENT_WINDOW_SECONDS = 72 * 60 * 60;
const CLOCK_SKEW_SECONDS = 60;
const MFA_AMR_METHODS = new Set(["totp", "mfa/totp", "mfa/phone", "mfa/webauthn"]);

export type AdminDenialReason =
  | "invalid_request"
  | "no_session"
  | "invalid_session"
  | "mfa_required"
  | "mfa_unverifiable"
  | "mfa_stale"
  | "session_unverified"
  | "session_mismatch"
  | "user_banned"
  | "mfa_factor_missing"
  | "mfa_factor_untrusted"
  | "mfa_not_bound"
  | "membership_lookup_failed"
  | "not_admin"
  | "membership_ambiguous"
  | "operator_required"
  | "operator_mfa_stale"
  | "audit_unavailable";

/** Denials an enrolled or enrolling administrator can resolve at /admin/mfa. */
export const MFA_RESOLVABLE_DENIALS: ReadonlySet<AdminDenialReason> = new Set([
  "mfa_required",
  "mfa_unverifiable",
  "mfa_stale",
  "mfa_factor_missing",
  "mfa_factor_untrusted",
  "mfa_not_bound",
]);

export type AdminSession = {
  userId: string;
  role: AdminRole;
  aal: "aal2";
  sessionId: string;
  mfaVerifiedAt: Date;
  requestId: string;
};

export type AdminAccessDecision =
  | { ok: true; session: AdminSession }
  | { ok: false; reason: AdminDenialReason; requestId: string };

/** A claimed invitation lets one Auth session enroll for this long. */
export const ADMIN_INVITE_CLAIM_SECONDS = 15 * 60;
export const ADMIN_INVITE_MAX_ATTEMPTS = 5;

/**
 * MFA state of an administrator who has NOT necessarily completed MFA.
 *   invite_required   — unbound, a valid invitation exists: enter its code
 *   invite_missing    — unbound, no usable invitation (none, expired or revoked)
 *   invite_locked     — unbound, the invitation was locked after failed codes
 *   enroll            — invitation claimed by THIS session: enroll an authenticator
 *   verify            — bound factor verified, session is AAL1
 *   reverify          — AAL2, but the second factor is older than the freshness window
 *   unverifiable      — AAL2, but Auth issued no AMR timestamp (configuration problem)
 *   unsupported       — bound factor is not TOTP (this console verifies TOTP only)
 *   window_closed     — unbound and the enrollment window after the grant has passed
 *   untrusted         — a verified factor other than the bound one exists
 *   recovery_required — the bound factor no longer exists or is not verified
 *   ready             — full admin access would be granted
 * Every state except invite_required / enroll / verify / reverify is resolved
 * only by the owner (new invitation, or revoke + re-grant + invitation).
 */
export type AdminMfaStatus =
  | "invite_required"
  | "invite_missing"
  | "invite_locked"
  | "enroll"
  | "verify"
  | "reverify"
  | "unverifiable"
  | "unsupported"
  | "window_closed"
  | "untrusted"
  | "recovery_required"
  | "ready";

export type AdminFactorSummary = { id: string; type: string; status: string; createdAt: number | null };

export type AdminEnrollmentContext = {
  userId: string;
  role: AdminRole;
  /** The Auth session this context was evaluated for (invitations are claimed per session). */
  sessionId: string;
  status: AdminMfaStatus;
  /** Verified TOTP factors (ids are the user's own; never another user's). */
  verifiedTotpFactorIds: string[];
  requestId: string;
};

export type AdminEnrollmentDecision =
  | { ok: true; context: AdminEnrollmentContext }
  | { ok: false; reason: AdminDenialReason; requestId: string };

export type AdminAccessRequest = {
  /** Stable audit action code, e.g. `admin.overview.view`. */
  action: string;
  /** True for anything that changes a customer's account: operators only, with a recent second factor. */
  operator?: boolean;
  /** True for pages only operators may read. Nothing is changed, so the ordinary second-factor window applies. */
  operatorOnly?: boolean;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
};

export type AdminMembershipRow = {
  id?: unknown;
  user_id: unknown;
  role: unknown;
  active: unknown;
  revoked_at: unknown;
  granted_at: unknown;
  mfa_factor_id?: unknown;
};

/** Non-secret invitation state (code_hash is not readable by the app). */
export type AdminInvitationRow = {
  expires_at: unknown;
  failed_attempts: unknown;
  claimed_at: unknown;
  claimed_session_id: unknown;
};

export type AuthUserSummary = {
  id: string;
  is_anonymous?: boolean | null;
  banned_until?: string | null;
  factors?: Array<{ id?: string | null; factor_type?: string | null; status?: string | null; created_at?: string | null }> | null;
};

/** Injected collaborators. Production values come from `defaultAdminAuthDeps()`. */
export type AdminAuthDeps = {
  getClaims(): Promise<unknown>;
  getUser(): Promise<AuthUserSummary | null>;
  findActiveMemberships(userId: string): Promise<{ rows: AdminMembershipRow[] } | { error: true }>;
  /** Pending (unredeemed, unrevoked) invitations for the user, newest first. */
  findPendingInvitations(userId: string): Promise<{ rows: AdminInvitationRow[] } | { error: true }>;
  auditWriter(): AdminAuditWriter | null;
  /**
   * Records a DENIAL through `admin_record_denial` (migration 0121), which
   * counts every denial but writes at most a few full audit rows per
   * (user, reason, hour). Grants never go through here.
   */
  recordDenial(row: AdminAuditRow): Promise<void>;
  now(): number;
  requestId(): string;
};

export class AdminAccessDeniedError extends Error {
  readonly reason: AdminDenialReason;
  readonly requestId: string;

  constructor(reason: AdminDenialReason, requestId: string) {
    // The message is deliberately generic; the reason stays server-side.
    super("admin_access_denied");
    this.name = "AdminAccessDeniedError";
    this.reason = reason;
    this.requestId = requestId;
  }
}

type Claims = {
  sub?: unknown;
  role?: unknown;
  aal?: unknown;
  amr?: unknown;
  exp?: unknown;
  session_id?: unknown;
  is_anonymous?: unknown;
};

function latestMfaTimestamp(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    // String-form AMR carries no timestamp, so freshness is unprovable.
    if (!entry || typeof entry !== "object") continue;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if (typeof method !== "string" || !MFA_AMR_METHODS.has(method)) continue;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) continue;
    if (latest === null || timestamp > latest) latest = timestamp;
  }
  return latest;
}

function isActiveBan(bannedUntil: unknown, nowMs: number) {
  if (bannedUntil === null || bannedUntil === undefined || bannedUntil === "") return false;
  if (typeof bannedUntil !== "string") return true;
  const until = Date.parse(bannedUntil);
  // An unparseable ban value is treated as banned (fail closed).
  return Number.isNaN(until) || until > nowMs;
}

function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === "string" && (ADMIN_ROLES as readonly string[]).includes(value);
}

type Fail = { fail: AdminDenialReason; actor: string | null };
const fail = (reason: AdminDenialReason, actor: string | null): Fail => ({ fail: reason, actor });
const failed = (value: unknown): value is Fail => typeof value === "object" && value !== null && "fail" in value;

/** One evaluation: request id, clock, audit helpers. Never throws. */
function attempt(request: AdminAccessRequest, deps: AdminAuthDeps) {
  let requestId: string;
  try {
    requestId = deps.requestId();
  } catch {
    requestId = randomUUID();
  }

  const audit = async (
    actorUserId: string,
    result: "granted" | "denied" | "error",
    reason: string | null,
    metadata?: Record<string, unknown>,
  ) => {
    const writer = deps.auditWriter();
    if (!writer) throw new Error("audit_unavailable");
    await recordAdminAuditEvent(writer, {
      actorUserId,
      action: request.action,
      result,
      reason,
      targetType: request.targetType,
      targetId: request.targetId,
      requestId,
      metadata,
    });
  };

  const deny = async ({ fail: reason, actor }: Fail) => {
    // Anonymous / unverifiable callers have no trustworthy actor and are never
    // audited. Identified callers are recorded through the throttled path so
    // repeated attempts cannot grow the append-only log without bound.
    if (actor) {
      try {
        await deps.recordDenial(
          sanitizeAdminAuditEvent({
            actorUserId: actor,
            action: request.action,
            result: reason === "membership_lookup_failed" ? "error" : "denied",
            reason,
            targetType: request.targetType,
            targetId: request.targetId,
            requestId,
          }),
        );
      } catch {
        // Denial auditing is best-effort; the request is denied regardless.
      }
    }
    return { ok: false as const, reason, requestId };
  };

  /** Rejects malformed audit identifiers before touching auth at all. */
  const validRequest = () => {
    try {
      sanitizeAdminAuditEvent({
        actorUserId: null,
        action: request.action,
        result: "granted",
        targetType: request.targetType,
        targetId: request.targetId,
        requestId,
      });
      return true;
    } catch {
      return false;
    }
  };

  const clock = (): number | null => {
    try {
      const now = deps.now();
      return Number.isFinite(now) ? now : null;
    } catch {
      return null;
    }
  };

  return { requestId, audit, deny, validRequest, clock };
}

/** Step 1: a verified, non-anonymous user session. */
async function identify(deps: AdminAuthDeps, nowSeconds: number): Promise<{ userId: string; claims: Claims & { session_id: string } } | Fail> {
  let claims: Claims;
  try {
    const raw = await deps.getClaims();
    if (!raw || typeof raw !== "object") return fail("no_session", null);
    claims = raw as Claims;
  } catch {
    return fail("no_session", null);
  }
  if (!isUuid(claims.sub)) return fail("invalid_session", null);
  if (claims.role !== "authenticated" || claims.is_anonymous === true) return fail("invalid_session", null);
  if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) return fail("invalid_session", null);
  if (typeof claims.session_id !== "string" || claims.session_id.length === 0) return fail("invalid_session", null);
  return { userId: claims.sub, claims: claims as Claims & { session_id: string } };
}

/** Step 3: the Auth server confirms the same, unbanned, non-anonymous user. */
async function confirmAccount(deps: AdminAuthDeps, userId: string, nowMs: number): Promise<AdminFactorSummary[] | Fail> {
  let user: AuthUserSummary | null;
  try {
    user = await deps.getUser();
  } catch {
    return fail("session_unverified", userId);
  }
  if (!user || typeof user !== "object") return fail("session_unverified", userId);
  if (user.id !== userId) return fail("session_mismatch", userId);
  if (user.is_anonymous === true) return fail("invalid_session", userId);
  if (isActiveBan(user.banned_until, nowMs)) return fail("user_banned", userId);
  return (Array.isArray(user.factors) ? user.factors : []).map((factor) => ({
    id: typeof factor?.id === "string" ? factor.id : "",
    type: typeof factor?.factor_type === "string" ? factor.factor_type : "",
    status: typeof factor?.status === "string" ? factor.status : "",
    createdAt: typeof factor?.created_at === "string" && !Number.isNaN(Date.parse(factor.created_at)) ? Date.parse(factor.created_at) : null,
  }));
}

type Membership = { role: AdminRole; grantedAt: number; boundFactorId: string | null };

/** Step 4: exactly one active, unrevoked membership with an allowed role. */
async function lookupMembership(deps: AdminAuthDeps, userId: string): Promise<Membership | Fail> {
  let rows: AdminMembershipRow[];
  try {
    const result = await deps.findActiveMemberships(userId);
    if (!result || "error" in result || !Array.isArray(result.rows)) return fail("membership_lookup_failed", userId);
    rows = result.rows;
  } catch {
    return fail("membership_lookup_failed", userId);
  }
  const active = rows.filter(
    (row) =>
      row &&
      row.user_id === userId &&
      row.active === true &&
      (row.revoked_at === null || row.revoked_at === undefined) &&
      isAdminRole(row.role),
  );
  if (active.length === 0) return fail("not_admin", userId);
  if (active.length > 1 || rows.length > 1) return fail("membership_ambiguous", userId);
  const grantedAt = typeof active[0].granted_at === "string" ? Date.parse(active[0].granted_at) : Number.NaN;
  if (Number.isNaN(grantedAt)) return fail("membership_lookup_failed", userId);
  const bound = active[0].mfa_factor_id;
  if (bound !== null && bound !== undefined && !isUuid(bound)) return fail("membership_lookup_failed", userId);
  return { role: active[0].role as AdminRole, grantedAt, boundFactorId: isUuid(bound) ? bound : null };
}

/**
 * Trusted = the membership's BOUND factor, verified, enrolled inside the
 * window. Every other verified factor is untrusted (AMR cannot say which
 * factor a session used, so any extra verified factor blocks access).
 */
function factorTrust(factors: AdminFactorSummary[], membership: Membership) {
  const verified = factors.filter((factor) => factor.status === "verified");
  const windowEnd = membership.grantedAt + ADMIN_ENROLLMENT_WINDOW_SECONDS * 1000;
  const isTrusted = (factor: AdminFactorSummary) =>
    membership.boundFactorId !== null && factor.id === membership.boundFactorId && factor.createdAt !== null && factor.createdAt <= windowEnd;
  const bound = verified.find(isTrusted) ?? null;
  const untrusted = verified.filter((factor) => !isTrusted(factor));
  return { verified, untrusted, bound, windowEnd };
}

/** Step 2 inputs: AAL and the freshest provable second-factor timestamp. */
function mfaEvidence(claims: Claims, nowSeconds: number): { level: "aal2-fresh"; at: number } | { level: "aal1" | "unverifiable" | "stale" } {
  if (claims.aal !== "aal2") return { level: "aal1" };
  const at = latestMfaTimestamp(claims.amr);
  if (at === null) return { level: "unverifiable" };
  if (at > nowSeconds + CLOCK_SKEW_SECONDS || nowSeconds - at > ADMIN_MFA_MAX_AGE_SECONDS) return { level: "stale" };
  return { level: "aal2-fresh", at };
}

/** Enrollment state of an unbound membership, from its pending invitation. */
async function invitationStatus(
  deps: AdminAuthDeps,
  userId: string,
  sessionId: string,
  nowMs: number,
): Promise<"invite_required" | "invite_missing" | "invite_locked" | "enroll" | Fail> {
  let rows: AdminInvitationRow[];
  try {
    const result = await deps.findPendingInvitations(userId);
    if (!result || "error" in result || !Array.isArray(result.rows)) return fail("membership_lookup_failed", userId);
    rows = result.rows;
  } catch {
    return fail("membership_lookup_failed", userId);
  }
  const invitation = rows[0];
  if (!invitation) return "invite_missing";
  const expiresAt = typeof invitation.expires_at === "string" ? Date.parse(invitation.expires_at) : Number.NaN;
  const attempts = typeof invitation.failed_attempts === "number" ? invitation.failed_attempts : Number.NaN;
  if (Number.isNaN(expiresAt) || Number.isNaN(attempts)) return fail("membership_lookup_failed", userId);
  if (attempts >= ADMIN_INVITE_MAX_ATTEMPTS) return "invite_locked";
  const claimedAt = typeof invitation.claimed_at === "string" ? Date.parse(invitation.claimed_at) : Number.NaN;
  const claimValid =
    invitation.claimed_session_id === sessionId && !Number.isNaN(claimedAt) && nowMs < claimedAt + ADMIN_INVITE_CLAIM_SECONDS * 1000;
  // A claim may finish inside its 15 minutes even if the invitation expires meanwhile (mirrors admin_bind_invitation).
  if (claimValid && nowMs < expiresAt + ADMIN_INVITE_CLAIM_SECONDS * 1000) return "enroll";
  if (nowMs >= expiresAt) return "invite_missing";
  return "invite_required";
}

/**
 * Evaluates one admin access attempt. Never throws: every unexpected failure
 * becomes a denial. Denials for an identified user are audited best-effort;
 * a grant is only returned after its audit row is written.
 */
export async function evaluateAdminAccess(request: AdminAccessRequest, deps: AdminAuthDeps): Promise<AdminAccessDecision> {
  const run = attempt(request, deps);
  if (!run.validRequest()) return { ok: false, reason: "invalid_request", requestId: run.requestId };
  const nowMs = run.clock();
  if (nowMs === null) return run.deny(fail("invalid_request", null));
  const nowSeconds = nowMs / 1000;

  const who = await identify(deps, nowSeconds);
  if (failed(who)) return run.deny(who);
  const { userId, claims } = who;

  // MFA is proven before the Auth server or membership is consulted, so an
  // ordinary user's denial reveals nothing about who is an administrator.
  const mfa = mfaEvidence(claims, nowSeconds);
  if (mfa.level !== "aal2-fresh") {
    const reason = mfa.level === "aal1" ? "mfa_required" : mfa.level === "unverifiable" ? "mfa_unverifiable" : "mfa_stale";
    return run.deny(fail(reason, userId));
  }

  const factors = await confirmAccount(deps, userId, nowMs);
  if (failed(factors)) return run.deny(factors);
  if (!factors.some((factor) => factor.status === "verified")) return run.deny(fail("mfa_factor_missing", userId));

  const membership = await lookupMembership(deps, userId);
  if (failed(membership)) return run.deny(membership);
  const { role } = membership;
  if (membership.boundFactorId === null) return run.deny(fail("mfa_not_bound", userId));
  const trust = factorTrust(factors, membership);
  if (trust.untrusted.length > 0) return run.deny(fail("mfa_factor_untrusted", userId));
  if (!trust.bound) return run.deny(fail("mfa_factor_missing", userId));

  if (request.operatorOnly && role !== "operator") return run.deny(fail("operator_required", userId));
  if (request.operator) {
    if (role !== "operator") return run.deny(fail("operator_required", userId));
    if (nowSeconds - mfa.at > ADMIN_OPERATOR_MFA_MAX_AGE_SECONDS) return run.deny(fail("operator_mfa_stale", userId));
  }

  try {
    await run.audit(userId, "granted", null, { ...request.metadata, role, aal: "aal2" });
  } catch {
    return { ok: false, reason: "audit_unavailable", requestId: run.requestId };
  }

  return {
    ok: true,
    session: { userId, role, aal: "aal2", sessionId: claims.session_id, mfaVerifiedAt: new Date(mfa.at * 1000), requestId: run.requestId },
  };
}

/**
 * The /admin/mfa gate: a verified session for a confirmed account with an
 * active admin membership, WITHOUT requiring MFA. Grants nothing but the MFA
 * state needed to enroll or verify. Audited like any other access.
 */
export async function evaluateAdminEnrollmentAccess(
  request: AdminAccessRequest,
  deps: AdminAuthDeps,
): Promise<AdminEnrollmentDecision> {
  const run = attempt(request, deps);
  if (!run.validRequest()) return { ok: false, reason: "invalid_request", requestId: run.requestId };
  const nowMs = run.clock();
  if (nowMs === null) return run.deny(fail("invalid_request", null));
  const nowSeconds = nowMs / 1000;

  const who = await identify(deps, nowSeconds);
  if (failed(who)) return run.deny(who);
  const { userId, claims } = who;

  const factors = await confirmAccount(deps, userId, nowMs);
  if (failed(factors)) return run.deny(factors);

  const membership = await lookupMembership(deps, userId);
  if (failed(membership)) return run.deny(membership);
  const { role } = membership;

  const { untrusted, bound, windowEnd } = factorTrust(factors, membership);
  const verifiedTotpFactorIds = bound && bound.type === "totp" && isUuid(bound.id) ? [bound.id] : [];
  const mfa = mfaEvidence(claims, nowSeconds);

  let status: AdminMfaStatus;
  if (untrusted.length > 0) status = "untrusted";
  else if (membership.boundFactorId !== null) {
    if (!bound) status = "recovery_required";
    else if (mfa.level === "aal2-fresh") status = "ready";
    else if (mfa.level === "unverifiable") status = "unverifiable";
    else if (verifiedTotpFactorIds.length === 0) status = "unsupported";
    else status = mfa.level === "stale" ? "reverify" : "verify";
  } else if (nowMs > windowEnd) status = "window_closed";
  else {
    const invitation = await invitationStatus(deps, userId, claims.session_id, nowMs);
    if (failed(invitation)) return run.deny(invitation);
    status = invitation;
  }

  try {
    await run.audit(userId, "granted", null, { ...request.metadata, role, aal: claims.aal === "aal2" ? "aal2" : "aal1" });
  } catch {
    return { ok: false, reason: "audit_unavailable", requestId: run.requestId };
  }

  return { ok: true, context: { userId, role, sessionId: claims.session_id, status, verifiedTotpFactorIds, requestId: run.requestId } };
}

/*
 * Production collaborators.
 *
 * Inside one React server render (layout + page of the same request) the
 * session, Auth-server and membership reads are memoized with `cache()`, so
 * re-authorizing at every entry point costs one round trip, not several.
 * Outside a render — Server Actions and Route Handlers, where cookies can
 * change mid-request — `cache()` is a pass-through and every call is fresh.
 * Audit writes are never cached: every entry point records its own event.
 */
const sessionClient = cache(async () => createClient());

const serviceClient = cache((): ReturnType<typeof createAdminClient> | null => {
  try {
    return createAdminClient();
  } catch {
    return null;
  }
});

const readClaims = cache(async (): Promise<unknown> => {
  const { data, error } = await (await sessionClient()).auth.getClaims();
  if (error || !data?.claims) return null;
  return data.claims;
});

const readUser = cache(async (): Promise<AuthUserSummary | null> => {
  const { data, error } = await (await sessionClient()).auth.getUser();
  if (error || !data?.user) return null;
  const { id, is_anonymous, banned_until, factors } = data.user as AuthUserSummary;
  return {
    id,
    is_anonymous,
    banned_until,
    factors:
      factors?.map((f) => ({ id: f?.id ?? null, factor_type: f?.factor_type ?? null, status: f?.status ?? null, created_at: f?.created_at ?? null })) ?? [],
  };
});

const readMemberships = cache(async (userId: string): Promise<{ rows: AdminMembershipRow[] } | { error: true }> => {
  const client = serviceClient();
  if (!client) return { error: true };
  const { data, error } = await client
    .from("admin_memberships")
    .select("id, user_id, role, active, revoked_at, granted_at, mfa_factor_id")
    .eq("user_id", userId)
    .eq("active", true)
    .is("revoked_at", null)
    .limit(2);
  if (error || !Array.isArray(data)) return { error: true };
  return { rows: data as AdminMembershipRow[] };
});

const readPendingInvitations = cache(async (userId: string): Promise<{ rows: AdminInvitationRow[] } | { error: true }> => {
  const client = serviceClient();
  if (!client) return { error: true };
  const { data, error } = await client
    .from("admin_invitations")
    .select("expires_at, failed_attempts, claimed_at, claimed_session_id")
    .eq("user_id", userId)
    .is("redeemed_at", null)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error || !Array.isArray(data)) return { error: true };
  return { rows: data as AdminInvitationRow[] };
});

export function defaultAdminAuthDeps(): AdminAuthDeps {
  return {
    getClaims: readClaims,
    getUser: readUser,
    findActiveMemberships: readMemberships,
    findPendingInvitations: readPendingInvitations,
    auditWriter: () => serviceClient() as AdminAuditWriter | null,
    async recordDenial(row) {
      const client = serviceClient();
      if (!client) throw new Error("audit_unavailable");
      const { error } = await client.rpc("admin_record_denial", {
        p_actor_user_id: row.actor_user_id,
        p_action: row.action,
        p_result: row.result,
        p_reason: row.reason,
        p_target_type: row.target_type,
        p_target_id: row.target_id,
        p_request_id: row.request_id,
      });
      if (error) throw new Error("audit_unavailable");
    },
    now: () => Date.now(),
    requestId: () => randomUUID(),
  };
}

/**
 * Authorizes the current request as an administrator or throws
 * `AdminAccessDeniedError`. Prefer the guards in `lib/admin/guards.ts`, which
 * translate a denial into a uniform not-found response.
 */
export async function requireAdminSession(
  request: AdminAccessRequest,
  deps: AdminAuthDeps = defaultAdminAuthDeps(),
): Promise<AdminSession> {
  const decision = await evaluateAdminAccess(request, deps);
  if (!decision.ok) throw new AdminAccessDeniedError(decision.reason, decision.requestId);
  return decision.session;
}
