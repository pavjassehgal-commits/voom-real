import type { SupabaseClient } from "@supabase/supabase-js";
import { MONTHLY_CREDIT_ALLOWANCES, type PlanId, getPlanConfig } from "./plans";
import { creditCostForMedia, type CreditMediaType } from "./credits";

export type CreditSource = "user_request" | "autopilot";
export type LedgerSource = CreditSource | "grant" | "purchase" | "refund";
export type LedgerStatus = "reserved" | "settled" | "refunded" | "granted";
export type LedgerMediaType = "image" | "video";

export interface LedgerEntry {
  id: string;
  owner_user_id: string;
  business_id?: string | null;
  generation_id: string | null;
  media_type: LedgerMediaType | null;
  credits: number;
  source: LedgerSource;
  status: LedgerStatus;
  created_at: string;
  updated_at: string;
}

export interface CreditSummary {
  plan: PlanId;
  allowance: number;
  additional: number;
  used: number;
  remaining: number;
  resetAt: string;
  periodStart: string;
  label: string;
  starterRemaining?: number;
  starterEligible?: boolean;
  ordinaryRemaining?: number;
  imageRemaining?: number;
  adminCreditEligible?: boolean;
  bonusGranted?: number;
  bonusUsed?: number;
  bonusRemaining?: number;
}

export interface ReserveInput {
  ownerId: string;
  generationId: string;
  mediaType: CreditMediaType;
  credits?: number;
  source: CreditSource;
  planId?: PlanId;
  now?: Date;
}

export type ReserveResult =
  | { ok: true; already?: boolean; remaining: number; allowance: number; used: number; reservationId?: string; starterFunded?: boolean; bonusFunded?: boolean; adminCreditEligible?: boolean }
  | { ok: false; reason: "insufficient_credits" | "plan_not_allowed" | "invalid"; remaining: number; allowance: number; used: number; message: string };


type ReserveCreditsRpcResult =
  | { ok: true; already?: boolean; remaining: number; allowance: number; used: number; starterFunded?: boolean; bonusFunded?: boolean; adminCreditEligible?: boolean }
  | { ok: false; reason?: string; remaining?: number | null; allowance?: number | null; used?: number | null };

interface RefundCreditsRpcResult {
  refunded?: unknown;
}

interface SettleCreditsRpcResult {
  settled?: unknown;
}

type ReconciliationAction = "settle" | "refund";

interface CreditReconciliationRow {
  id: string;
  owner_user_id: string;
  generation_id: string;
  action: ReconciliationAction;
  attempt_count: number;
}

async function recordReconciliationFailure(
  admin: SupabaseClient,
  ownerId: string,
  generationId: string,
  action: ReconciliationAction,
  errorCode: string,
): Promise<void> {
  try {
    await admin.from("credit_reconciliation_tasks").upsert({
      owner_user_id: ownerId,
      generation_id: generationId,
      action,
      status: "pending",
      last_error_code: errorCode,
      next_attempt_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "owner_user_id,generation_id,action" });
  } catch {
    // The failed settlement remains visible in server logs even if the
    // reconciliation table itself is temporarily unavailable.
    console.error("credit_reconciliation_enqueue_failed", { action, generationId });
  }
}

async function resolveReconciliationTask(
  admin: SupabaseClient,
  ownerId: string,
  generationId: string,
  action: ReconciliationAction,
): Promise<void> {
  try {
    await admin.from("credit_reconciliation_tasks").update({
      status: "resolved",
      resolved_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      last_error_code: null,
    }).eq("owner_user_id", ownerId).eq("generation_id", generationId).eq("action", action);
  } catch {
    // Resolution bookkeeping can be retried; the idempotent ledger RPC is
    // authoritative and prevents a duplicate charge/refund.
  }
}

async function runCreditAction(admin: SupabaseClient, action: ReconciliationAction, ownerId: string, generationId: string) {
  const rpcName = action === "settle" ? "settle_media_credits" : "refund_media_credits";
  const { data, error } = await admin.rpc(rpcName, { p_owner_user_id: ownerId, p_generation_id: generationId });
  if (error) throw error;
  const applied = action === "settle"
    ? Boolean((data as SettleCreditsRpcResult | null)?.settled)
    : Boolean((data as RefundCreditsRpcResult | null)?.refunded);
  return applied;
}

function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function nextMonthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

export async function getCreditSummary(
  admin: SupabaseClient,
  ownerId: string,
  planId: PlanId,
  now: Date = new Date(),
  options: { strict?: boolean } = {},
): Promise<CreditSummary> {
  const allowance = MONTHLY_CREDIT_ALLOWANCES[planId] ?? 0;
  const periodStart = monthStartUtc(now);
  const resetAt = nextMonthStartUtc(now);

  try {
    const {data,error}=await admin.rpc('media_credit_balance',{p_owner_user_id:ownerId,p_now:now.toISOString()});
    // Zero defaults support old summaries during migration-first rollout when no admin grant exists.
    const bonusGranted=data?.bonusGranted??0, bonusUsed=data?.bonusUsed??0, bonusRemaining=data?.bonusRemaining??0;
    const adminCreditEligible=data?.adminCreditEligible??false;
    if(error || !data || typeof data.starterEligible!=='boolean'
      || typeof adminCreditEligible!=='boolean' || adminCreditEligible!==(bonusGranted>0)
      || ![bonusGranted,bonusUsed,bonusRemaining].every(n=>Number.isSafeInteger(n)&&n>=0)
      || bonusUsed+bonusRemaining!==bonusGranted
      || !['allowance','additional','used','remaining','ordinaryRemaining','starterRemaining','imageRemaining'].every(key=>Number.isSafeInteger(data[key])&&data[key]>=0)
      || data.starterRemaining>15 || (!data.starterEligible&&data.starterRemaining!==0)
      || data.remaining!==data.ordinaryRemaining+data.starterRemaining+bonusRemaining) throw new Error('credit_summary_unavailable');
    const label = data.starterEligible
      ? `${data.starterRemaining} starter image credits · ${data.ordinaryRemaining} monthly credits remaining`
      : `${data.ordinaryRemaining} / ${data.allowance+data.additional} remaining this month`;
    return {...data,adminCreditEligible,bonusGranted,bonusUsed,bonusRemaining,plan:planId,resetAt:resetAt.toISOString(),periodStart:periodStart.toISOString(),label:adminCreditEligible?`${label} · ${bonusRemaining} gifted credits (no expiry)`:label};
  } catch(reason) {
    if(options.strict) throw reason;
    return {plan:planId,allowance,additional:0,used:0,remaining:0,ordinaryRemaining:0,starterRemaining:0,starterEligible:false,imageRemaining:0,adminCreditEligible:false,bonusGranted:0,bonusUsed:0,bonusRemaining:0,
      resetAt:resetAt.toISOString(),periodStart:periodStart.toISOString(),label:'Credits unavailable — retry to refresh'};
  }
}

export async function reserveCredits(admin: SupabaseClient, input: ReserveInput): Promise<ReserveResult> {
  const now = input.now ?? new Date();
  const planId = input.planId ?? "free";
  const config = getPlanConfig(planId);
  const credits = input.credits ?? creditCostForMedia({ mediaType: input.mediaType });

  // Explicit plan/starter/admin-gift authorization is enforced by the same
  // atomic SQL reservation; a Free gift must not be rejected as a paid plan here.
  if (input.source === "autopilot" && !config.allowsAutomaticMedia) {
    return { ok: false, reason: "plan_not_allowed", remaining: 0, allowance: config.monthlyCredits, used: 0, message: `Automatic media generation is available on Max plan only.` };
  }

  try {
    const { data, error } = await admin.rpc("reserve_media_credits", {
      p_owner_user_id: input.ownerId,
      p_generation_id: input.generationId,
      p_media_type: input.mediaType,
      p_credits: credits,
      p_source: input.source,
    });
    if (error) throw error;
    if (data) {
      const result = data as ReserveCreditsRpcResult;
      if (result.ok) {
        if(!['remaining','allowance','used'].every(key=>Number.isSafeInteger((result as unknown as Record<string,unknown>)[key])&&Number((result as unknown as Record<string,unknown>)[key])>=0)
          || typeof result.starterFunded!=='boolean'
          || (planId==='free'&&result.starterFunded!==true&&!(result.bonusFunded===true&&result.adminCreditEligible===true))) throw new Error('credit_provenance_unavailable');
        if (result.already) {
          const summary = await getCreditSummary(admin, input.ownerId, planId, now);
          return { ok: true, already: true, remaining: summary.remaining, allowance: summary.allowance, used: summary.used, starterFunded: result.starterFunded };
        }
        return { ok: true, remaining: result.remaining, allowance: result.allowance, used: result.used, starterFunded: result.starterFunded };
      } else if (result.reason === "plan_not_allowed") {
        return {ok:false,reason:"plan_not_allowed",remaining:0,allowance:config.monthlyCredits,used:0,message:"Your plan or starter image allocation does not permit this request."};
      } else if (result.reason === "insufficient_credits") {
        return {
          ok: false,
          reason: "insufficient_credits",
          remaining: result.remaining ?? 0,
          allowance: result.allowance ?? config.monthlyCredits,
          used: result.used ?? 0,
          message: `You need ${credits} credits. You have ${result.remaining ?? 0} remaining.`,
        };
      }
    }
  } catch {
    // Failing closed on credit accounting
    const summary = await getCreditSummary(admin, input.ownerId, planId, now);
    return {
      ok: false,
      reason: "invalid",
      remaining: summary.remaining,
      allowance: summary.allowance,
      used: summary.used,
      message: `Could not process credit transaction. Please try again.`,
    };
  }

  const summary = await getCreditSummary(admin, input.ownerId, planId, now);
  return { ok: false, reason: "invalid", remaining: summary.remaining, allowance: summary.allowance, used: summary.used, message: `Unknown credit error.` };
}

export async function refundCredits(admin: SupabaseClient, ownerId: string, generationId: string): Promise<{ ok: boolean; refunded: boolean }> {
  try {
    const refunded = await runCreditAction(admin, "refund", ownerId, generationId);
    await resolveReconciliationTask(admin, ownerId, generationId, "refund");
    return { ok: true, refunded };
  } catch (error) {
    await recordReconciliationFailure(admin, ownerId, generationId, "refund", safeCreditErrorCode(error));
  }
  return { ok: false, refunded: false };
}

export async function settleCredits(admin: SupabaseClient, ownerId: string, generationId: string): Promise<{ ok: boolean; settled: boolean }> {
  try {
    const settled = await runCreditAction(admin, "settle", ownerId, generationId);
    await resolveReconciliationTask(admin, ownerId, generationId, "settle");
    return { ok: true, settled };
  } catch (error) {
    await recordReconciliationFailure(admin, ownerId, generationId, "settle", safeCreditErrorCode(error));
  }
  return { ok: false, settled: false };
}

export async function reconcilePendingCreditTransactions(
  admin: SupabaseClient,
  limit = 25,
): Promise<{ checked: number; resolved: number; pending: number }> {
  const now = new Date();
  const { data, error } = await admin.from("credit_reconciliation_tasks")
    .select("id,owner_user_id,generation_id,action,attempt_count")
    .eq("status", "pending")
    .lte("next_attempt_at", now.toISOString())
    .order("created_at", { ascending: true })
    .limit(Math.min(Math.max(limit, 1), 100));
  if (error) throw error;

  const rows = (data ?? []) as CreditReconciliationRow[];
  let resolved = 0;
  for (const row of rows) {
    try {
      const applied = await runCreditAction(admin, row.action, row.owner_user_id, row.generation_id);
      // "Not applied" is only success when the owner's ledger entry is already
      // in the target state (an earlier attempt landed). A missing entry or a
      // conflicting state (e.g. settling a refunded entry) stays pending and
      // flagged with backoff instead of being silently resolved.
      if (!applied) await assertLedgerAlreadyReconciled(admin, row.action, row.owner_user_id, row.generation_id);
      await admin.from("credit_reconciliation_tasks").update({
        status: "resolved",
        attempt_count: row.attempt_count + 1,
        last_error_code: null,
        resolved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", row.id).eq("status", "pending");
      resolved += 1;
    } catch (actionError) {
      const attemptCount = row.attempt_count + 1;
      const delayMinutes = Math.min(2 ** Math.min(attemptCount, 8), 360);
      await admin.from("credit_reconciliation_tasks").update({
        attempt_count: attemptCount,
        last_error_code: safeCreditErrorCode(actionError),
        next_attempt_at: new Date(Date.now() + delayMinutes * 60_000).toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", row.id).eq("status", "pending");
    }
  }
  return { checked: rows.length, resolved, pending: rows.length - resolved };
}

async function assertLedgerAlreadyReconciled(
  admin: SupabaseClient,
  action: ReconciliationAction,
  ownerId: string,
  generationId: string,
): Promise<void> {
  const { data, error } = await admin.from("voom_credit_ledger").select("status")
    .eq("owner_user_id", ownerId).eq("generation_id", generationId).maybeSingle();
  if (error) throw error;
  if (!data) throw { code: "ledger_entry_missing" };
  const target = action === "settle" ? "settled" : "refunded";
  if ((data as { status?: unknown }).status !== target) throw { code: "ledger_state_conflict" };
}

function safeCreditErrorCode(error: unknown): string {
  if (typeof error === "object" && error && "code" in error && typeof error.code === "string") {
    return error.code.slice(0, 80);
  }
  return "credit_rpc_failed";
}

export function __clearLocks() {
  // Unused now
}
