/**
 * In-memory model of the Voom credit-ledger RPCs the entitlement guard calls
 * (`lib/billing/ledger.ts` -> `reserve_media_credits`, `refund_media_credits`,
 * `settle_media_credits`, `voom_plan_allowance`; migrations 0035 + 0043).
 *
 * It mirrors the SQL contract so the REAL guard + ledger modules can be run
 * end-to-end against a table-backed fake admin, with no database:
 *   - one reservation per (owner, generation_id): a replay answers
 *     `already: true` and reserves nothing (the unique-key idempotency);
 *   - usage is month-scoped: `reserved` + `settled` rows count as used,
 *     `granted` grant/purchase rows add to the allowance;
 *   - the allowance comes from `businesses.plan` exactly like
 *     `voom_plan_allowance` (free 0 / pro 150 / max 500);
 *   - not enough credits fails closed with `insufficient_credits`;
 *   - refund flips reserved|settled -> refunded, settle flips reserved -> settled,
 *     both idempotent (a second call reports refunded/settled: false);
 *   - a refunded id is spent: reserving it again is refused as `invalid` (0087);
 *   - the read-only lookups (0087, 0093) answer from the same rows: an account
 *     is starter-eligible only when it holds a starter receipt, and has no gift.
 *     They change nothing, so they are recorded in `reads`, never in `calls`.
 *
 * Rows live in `tables.get("voom_credit_ledger")`, so `getCreditSummary`'s
 * ordinary table reads through the same fake admin see them too.
 *
 * The real SQL is exercised against PGlite in voom-plans-credits-safety;
 * this fake exists so behavioural suites can prove "exactly one paid job,
 * exactly one reservation" without a database per test file.
 */

export const PLAN_ALLOWANCES = { free: 0, pro: 150, max: 500 };

const LEDGER_RPCS = new Set(["reserve_media_credits", "refund_media_credits", "settle_media_credits", "voom_plan_allowance"]);

export const CREDIT_READ_RPCS = new Set(["starter_credit_state", "admin_credit_state", "media_credit_balance"]);
const NO_GIFT = { eligible: false, granted: 0, used: 0, remaining: 0 };

export function createFakeCreditLedger(tables, options = {}) {
  const now = options.now ?? (() => new Date());
  if (!tables.has("voom_credit_ledger")) tables.set("voom_credit_ledger", []);
  const rows = () => tables.get("voom_credit_ledger");
  const calls = [];
  const reads = [];
  let seq = 0;

  const planOf = (ownerId) => {
    const business = (tables.get("businesses") ?? []).find((row) => row.owner_user_id === ownerId);
    return business?.plan === "pro" || business?.plan === "max" ? business.plan : "free";
  };

  const starterId = (ownerId) => `starter_image_trial:v1:${ownerId}`;
  function starter(ownerId) {
    const eligible = rows().some((row) => row.owner_user_id === ownerId && row.generation_id === starterId(ownerId) && row.status === "granted");
    const used = eligible ? rows().filter((row) => row.owner_user_id === ownerId && ["reserved", "settled"].includes(row.status))
      .reduce((sum, row) => sum + Number(row.starter_credits_used ?? 0), 0) : 0;
    return { eligible, used, remaining: eligible ? 15 - used : 0 };
  }

  function balance(ownerId) {
    const { used, allowance, remaining } = usage(ownerId);
    const additional = remaining + used - allowance > 0 ? remaining + used - allowance : 0;
    const trial = starter(ownerId);
    return {
      plan: planOf(ownerId), allowance, additional, used, ordinaryRemaining: remaining,
      starterRemaining: trial.remaining, starterEligible: trial.eligible,
      adminCreditEligible: false, bonusGranted: 0, bonusUsed: 0, bonusRemaining: 0,
      remaining: remaining + trial.remaining, imageRemaining: remaining + trial.remaining,
    };
  }

  function usage(ownerId) {
    const at = now();
    const monthStart = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1);
    let used = 0;
    let additional = 0;
    for (const row of rows()) {
      if (row.owner_user_id !== ownerId || row.generation_id === starterId(ownerId)) continue;
      if (Date.parse(row.created_at) < monthStart) continue;
      if ((row.status === "reserved" || row.status === "settled") && (row.source === "user_request" || row.source === "autopilot")) used += Number(row.credits);
      if (row.status === "granted" && (row.source === "grant" || row.source === "purchase")) additional += Number(row.credits);
    }
    const allowance = PLAN_ALLOWANCES[planOf(ownerId)];
    return { used, allowance, remaining: Math.max(0, allowance + additional - used) };
  }

  function findLive(ownerId, generationId, statuses) {
    return rows().find((row) => row.owner_user_id === ownerId && row.generation_id === generationId && statuses.includes(row.status)) ?? null;
  }

  /** Answers a Supabase-shaped `rpc(name, args)`; returns null for non-ledger RPCs. */
  async function rpc(name, args) {
    if (CREDIT_READ_RPCS.has(name)) {
      reads.push({ name, args });
      const ownerId = args.p_owner_user_id;
      return { data: name === "starter_credit_state" ? starter(ownerId) : name === "admin_credit_state" ? { ...NO_GIFT } : balance(ownerId), error: null };
    }
    if (!LEDGER_RPCS.has(name)) return null;
    calls.push({ name, args });
    if (name === "reserve_media_credits") {
      const ownerId = args.p_owner_user_id;
      const generationId = args.p_generation_id;
      const prior = rows().find((row) => row.generation_id === generationId);
      if (prior) {
        if (prior.owner_user_id !== ownerId || prior.media_type !== args.p_media_type || prior.source !== args.p_source
          || Number(prior.credits) !== Number(args.p_credits) || !["reserved", "settled"].includes(prior.status)) {
          return { data: { ok: false, reason: "invalid" }, error: null };
        }
        return { data: { ok: true, already: true, starterFunded: false, ...usage(ownerId) }, error: null };
      }
      const before = usage(ownerId);
      if (before.remaining < Number(args.p_credits)) {
        return { data: { ok: false, reason: "insufficient_credits", ...before }, error: null };
      }
      const stamp = now().toISOString();
      rows().push({
        id: `ledger-${++seq}`, owner_user_id: ownerId, generation_id: generationId, media_type: args.p_media_type,
        credits: Number(args.p_credits), source: args.p_source, status: "reserved", created_at: stamp, updated_at: stamp,
      });
      return { data: { ok: true, starterFunded: false, ...usage(ownerId) }, error: null };
    }
    if (name === "refund_media_credits") {
      const row = findLive(args.p_owner_user_id, args.p_generation_id, ["reserved", "settled"]);
      if (row) { row.status = "refunded"; row.updated_at = now().toISOString(); }
      return { data: { ok: true, refunded: Boolean(row) }, error: null };
    }
    if (name === "settle_media_credits") {
      const row = findLive(args.p_owner_user_id, args.p_generation_id, ["reserved"]);
      if (row) { row.status = "settled"; row.updated_at = now().toISOString(); }
      return { data: { ok: true, settled: Boolean(row) }, error: null };
    }
    return { data: PLAN_ALLOWANCES[planOf(args.p_owner_user_id)], error: null };
  }

  return {
    rpc,
    calls,
    reads,
    rows,
    usage,
    /** Ledger rows that still count against the owner's month (reserved or settled). */
    live: (ownerId) => rows().filter((row) => row.owner_user_id === ownerId && (row.status === "reserved" || row.status === "settled")),
  };
}

/**
 * Bounded wait for an asynchronous condition. Polls `condition` every
 * `intervalMs` and fails with a useful assertion error after `timeoutMs`
 * instead of spinning forever — a test must never be able to hang the suite.
 */
export async function waitFor(condition, { timeoutMs = 2_000, intervalMs = 5, message = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await condition()) return;
    if (Date.now() >= deadline) {
      const error = new Error(`Timed out after ${timeoutMs}ms waiting for: ${message}`);
      error.code = "ERR_ASSERTION";
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
