import "server-only";

import { createAdminClient } from "@/utils/supabase/admin";
import { isUuid, recordAdminAuditEvent, type AdminAuditWriter } from "./audit";
import type { AdminSession } from "./authorization";
import { displayName } from "./data/directory";
import { recoveryActions, type RecoveryAction } from "./data/account";
import { defaultReportSource, type AdminReportSource } from "./data/source";

/**
 * The ONLY places an operator changes anything, and both are thin callers of
 * database functions that already guard themselves:
 *   - plan and bonus credits: `admin_change_user_billing` (0093), which refuses
 *     a stale plan, applies a request key once and keeps an immutable receipt;
 *   - a stuck paid job: `reconcile_media_attempt` (0114), which re-checks the
 *     job's exact version under lock, settles or refunds once and keeps a record.
 *
 * Nothing here charges money, contacts a provider, publishes, or edits content.
 * Callers must have passed the operator guard; that access is audited before
 * this runs, and the outcome is audited after.
 */

/** Most bonus credits one request may give. Larger gifts stay a deliberate database-owner step. */
export const MAX_CREDITS_PER_REQUEST = 2000;
const LIMIT = { bucket: "admin_operator_change", limit: 20, windowSeconds: 3600 };
const PLANS = ["free", "pro", "max"] as const;
type Plan = (typeof PLANS)[number];

export type OperationError =
  | "not_allowed" | "invalid" | "confirmation" | "nothing_to_change" | "own_account" | "rate_limited"
  | "changed" | "already_used" | "not_onboarded" | "email_not_unique" | "unavailable" | "uncertain";
export type BillingResult = { ok: true; before: string; after: string; credits: number } | { ok: false; error: OperationError };
export type RecoveryResult = { ok: true } | { ok: false; error: OperationError };

export type OperationDeps = {
  source: AdminReportSource;
  email(ownerId: string): Promise<string | null>;
  rpc(name: "admin_change_user_billing" | "reconcile_media_attempt" | "consume_rate_limit", args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
  auditWriter: AdminAuditWriter;
  now(): number;
};

export function defaultOperationDeps(): OperationDeps {
  const client = createAdminClient();
  return {
    source: defaultReportSource(),
    async email(ownerId) {
      const { data, error } = await client.auth.admin.getUserById(ownerId);
      return !error && typeof data?.user?.email === "string" && data.user.email ? data.user.email : null;
    },
    rpc: (name, args) => client.rpc(name, args),
    auditWriter: client as unknown as AdminAuditWriter,
    now: () => Date.now(),
  };
}

const text = (value: unknown, min: number, max: number): string | null => {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length >= min && cleaned.length <= max ? cleaned : null;
};

async function target(deps: OperationDeps, businessId: unknown): Promise<{ ownerId: string; name: string; plan: string } | null | "unavailable"> {
  if (!isUuid(businessId)) return null;
  const { data, error } = await deps.source.select("businesses", ["id", "owner_user_id", "brand_name", "plan"]).eq("id", businessId).limit(1);
  if (error || !Array.isArray(data)) return "unavailable";
  const row = data[0];
  return row && isUuid(row.owner_user_id) ? { ownerId: row.owner_user_id, name: displayName(row.brand_name), plan: String(row.plan) } : null;
}

/** False on a refusal AND on a limiter that can't answer: changes fail closed. */
async function withinLimit(deps: OperationDeps, userId: string): Promise<boolean> {
  try {
    const { data, error } = await deps.rpc("consume_rate_limit", { p_owner_user_id: userId, p_bucket: LIMIT.bucket, p_limit: LIMIT.limit, p_window_seconds: LIMIT.windowSeconds });
    return !error && data === true;
  } catch { return false; }
}

/** The database's own receipt is the authority, so a missed outcome event never hides or undoes a change. */
async function outcome(deps: OperationDeps, session: AdminSession, action: string, businessId: string, error: OperationError | null, metadata: Record<string, unknown>) {
  await recordAdminAuditEvent(deps.auditWriter, {
    actorUserId: session.userId, action, result: error === null ? "granted" : error === "unavailable" || error === "uncertain" ? "error" : "denied",
    reason: error, targetType: "business", targetId: businessId, requestId: session.requestId, metadata: { ...metadata, stage: "outcome" },
  }).catch(() => undefined);
}

const BILLING_ERRORS: Array<[string, OperationError]> = [
  ["admin_plan_changed_refresh_before_retry", "changed"], ["admin_target_changed_refresh_before_retry", "changed"],
  ["admin_request_key_payload_mismatch", "already_used"], ["admin_request_already_applied_use_same_receipt", "already_used"],
  ["admin_target_must_complete_onboarding", "not_onboarded"], ["admin_target_not_unique_or_missing", "email_not_unique"],
];

export async function changeBilling(session: AdminSession, input: Record<string, unknown>, deps: OperationDeps): Promise<BillingResult> {
  if (session.role !== "operator") return { ok: false, error: "not_allowed" };
  const businessId = input.businessId, reason = text(input.reason, 10, 300), credits = input.credits;
  const newPlan = input.newPlan === null || PLANS.includes(input.newPlan as Plan) ? input.newPlan as Plan | null : undefined;
  if (!isUuid(businessId) || !isUuid(input.requestKey) || !reason || newPlan === undefined || !PLANS.includes(input.expectedPlan as Plan)
    || typeof credits !== "number" || !Number.isInteger(credits) || credits < 0 || credits > MAX_CREDITS_PER_REQUEST) return { ok: false, error: "invalid" };
  const plan = newPlan === input.expectedPlan ? null : newPlan;
  const done = async (result: BillingResult): Promise<BillingResult> => {
    await outcome(deps, session, "admin.account.billing", businessId, result.ok ? null : result.error,
      result.ok ? { plan_before: result.before, plan_after: result.after, credits: result.credits } : { credits });
    return result;
  };
  if (plan === null && credits === 0) return done({ ok: false, error: "nothing_to_change" });
  try {
    if (!(await withinLimit(deps, session.userId))) return done({ ok: false, error: "rate_limited" });
    const found = await target(deps, businessId);
    if (found === "unavailable") return done({ ok: false, error: "unavailable" });
    if (!found) return done({ ok: false, error: "invalid" });
    if (found.ownerId === session.userId) return done({ ok: false, error: "own_account" });
    if (input.confirmation !== found.name) return done({ ok: false, error: "confirmation" });
    const email = await deps.email(found.ownerId);
    if (!email) return done({ ok: false, error: "unavailable" });
    let answer: { data: unknown; error: { message?: string } | null };
    try {
      answer = await deps.rpc("admin_change_user_billing", {
        p_request_key: `admin-console:${input.requestKey.toLowerCase()}`, p_target_email: email, p_reason: reason, p_operator_label: `admin:${session.userId}`,
        p_new_plan: plan, p_expected_plan: plan === null ? null : input.expectedPlan, p_bonus_credits: credits,
      });
    } catch { return done({ ok: false, error: "uncertain" }); }
    if (answer.error) {
      const known = BILLING_ERRORS.find(([code]) => answer.error?.message?.includes(code));
      return done({ ok: false, error: known ? known[1] : "uncertain" });
    }
    const receipt = (Array.isArray(answer.data) ? answer.data[0] : answer.data) as Record<string, unknown> | null;
    // The function finds the account by email; the receipt must name the account on screen.
    if (!receipt || receipt.target_user_id !== found.ownerId) return done({ ok: false, error: "uncertain" });
    return done({ ok: true, before: String(receipt.plan_before), after: String(receipt.plan_after), credits: Number(receipt.bonus_credits) });
  } catch { return done({ ok: false, error: "unavailable" }); }
}

const RECOVERIES: readonly RecoveryAction[] = ["cancel_video_preparation", "confirmed_video_rejected", "refund_undelivered_image", "refund_orphan_reservation"];

export async function recoverJob(session: AdminSession, input: Record<string, unknown>, deps: OperationDeps): Promise<RecoveryResult> {
  if (session.role !== "operator") return { ok: false, error: "not_allowed" };
  const { businessId, generationId } = input, evidence = text(input.evidence, 12, 240), action = input.action as RecoveryAction;
  const version = input.expectedUpdatedAt === null || (typeof input.expectedUpdatedAt === "string" && !Number.isNaN(Date.parse(input.expectedUpdatedAt))) ? input.expectedUpdatedAt : undefined;
  if (!isUuid(businessId) || !isUuid(generationId) || !evidence || !RECOVERIES.includes(action) || version === undefined) return { ok: false, error: "invalid" };
  const done = async (result: RecoveryResult): Promise<RecoveryResult> => {
    await outcome(deps, session, "admin.account.recover", businessId, result.ok ? null : result.error, { recovery: action });
    return result;
  };
  try {
    if (!(await withinLimit(deps, session.userId))) return done({ ok: false, error: "rate_limited" });
    const found = await target(deps, businessId);
    if (found === "unavailable") return done({ ok: false, error: "unavailable" });
    if (!found) return done({ ok: false, error: "invalid" });
    if (found.ownerId === session.userId) return done({ ok: false, error: "own_account" });
    if (input.confirmation !== found.name) return done({ ok: false, error: "confirmation" });
    const [held, jobs] = await Promise.all([
      deps.source.select("voom_credit_ledger", ["media_type", "created_at"]).eq("owner_user_id", found.ownerId).eq("generation_id", generationId).eq("status", "reserved").limit(1),
      deps.source.select("mara_media_generations", ["id", "status", "provider_status", "workflow_atomic_attachment", "updated_at"]).eq("owner_user_id", found.ownerId).eq("id", generationId).limit(1),
    ]);
    if (held.error || jobs.error || !Array.isArray(held.data) || !Array.isArray(jobs.data)) return done({ ok: false, error: "unavailable" });
    const hold = held.data[0], job = jobs.data[0] ?? null;
    // The database has no minimum age for these; the console adds one, so running work is never cancelled.
    if (!hold || !recoveryActions(job, String(hold.media_type), String(hold.created_at), deps.now()).includes(action)) return done({ ok: false, error: "changed" });
    let answer: { data: unknown; error: { message?: string } | null };
    try {
      answer = await deps.rpc("reconcile_media_attempt", {
        p_owner: found.ownerId, p_generation: generationId, p_expected_updated_at: version, p_action: action,
        p_operator_ref: `admin:${session.userId}`, p_evidence_ref: evidence, p_provider: null, p_provider_job_id: null,
      });
    } catch { return done({ ok: false, error: "uncertain" }); }
    if (answer.error) return done({ ok: false, error: "uncertain" });
    return done(answer.data === true ? { ok: true } : { ok: false, error: "changed" });
  } catch { return done({ ok: false, error: "unavailable" }); }
}
