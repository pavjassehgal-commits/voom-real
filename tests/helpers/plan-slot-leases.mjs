/**
 * In-memory stand-in for migration 0070's slot generation lease RPCs, for test
 * fakes that are not backed by Postgres. Same contract: one live lease per
 * (owner, plan, slot), takeover only after expiry with a higher fence, and
 * `held` checks lease id + fence + expiry. The real SQL is exercised against
 * PGlite in tests/mara-slot-lease-db.test.mjs.
 *
 * Returns `{ data, error }` for a lease RPC, or null for any other name.
 */
import { randomUUID } from "node:crypto";

export function planSlotLeaseRpc(leases = new Map(), now = () => Date.now()) {
  const attempts = new Map();
  return function handle(name, args = {}) {
    const key = `${args.p_owner_user_id ?? args.p_owner}|${args.p_plan_id ?? args.p_plan}|${args.p_slot_key ?? args.p_slot}`;
    // Migration 0136, exercised for real in tests/weekly-plan-resume.test.mjs.
    if (name === "save_requested_plan_slots") return { data: args.p_slots.length, error: null };
    if (name === "waiting_requested_plan_slots") return { data: [], error: null };
    if (name === "test_retire_ready_slot") {
      if (["ready", "done"].includes(attempts.get(key)?.state)) attempts.delete(key);
      return { data: true, error: null };
    }
    if (name === "mark_plan_slot_persisted") {
      const attempt = attempts.get(key);
      if (attempt?.state !== "ready") return { data: false, error: null };
      attempt.state = "done"; attempt.content = null;
      return { data: true, error: null };
    }
    if (name === "begin_plan_slot_attempt" || name === "finish_plan_slot_attempt") {
      const lease = leases.get(key);
      if (!lease || lease.leaseId !== args.p_lease || lease.fence !== Number(args.p_fence) || lease.leasedUntil <= now()) {
        return { data: null, error: { message: "slot_lease_lost" } };
      }
      let attempt = attempts.get(key);
      if (name === "begin_plan_slot_attempt") {
        const cooldown = [...attempts.entries()].some(([k, a]) => k.startsWith(`${args.p_owner}|`) && a.state === "retry_wait" && a.retryAt > now());
        if (cooldown) return { data: { state: "retry_wait" }, error: null };
        if (!attempt) { attempt = { state: "submitting", lease: args.p_lease, fence: args.p_fence }; attempts.set(key, attempt); }
        if (attempt.state === "ready") return { data: { state: "ready", content: attempt.content }, error: null };
        if (attempt.state === "submitting" && attempt.lease !== args.p_lease) attempt.state = "uncertain";
        if (attempt.state === "uncertain" || attempt.state === "done") return { data: { state: "uncertain" }, error: null };
        attempt.state = "submitting"; attempt.lease = args.p_lease; attempt.fence = args.p_fence;
        return { data: { state: "generate" }, error: null };
      }
      if (!attempt || attempt.state !== "submitting" || attempt.lease !== args.p_lease) return { data: false, error: null };
      attempt.state = args.p_state; attempt.content = args.p_content; attempt.retryAt = now() + (args.p_retry_seconds ?? 0) * 1000;
      return { data: true, error: null };
    }
    if (name === "claim_plan_slot_generation") {
      if (!Number.isInteger(args.p_lease_seconds) || args.p_lease_seconds < 10 || args.p_lease_seconds > 600) {
        return { data: null, error: { message: "invalid_plan_slot_lease" } };
      }
      const current = leases.get(key);
      if (current && current.leasedUntil > now()) return { data: [], error: null };
      const next = { leaseId: randomUUID(), fence: (current?.fence ?? 0) + 1, leasedUntil: now() + args.p_lease_seconds * 1000 };
      leases.set(key, next);
      return { data: [{ lease_id: next.leaseId, fence: next.fence }], error: null };
    }
    if (name === "plan_slot_lease_held") {
      const current = leases.get(key);
      return {
        data: Boolean(current && current.leaseId === args.p_lease_id && current.fence === Number(args.p_fence) && current.leasedUntil > now()),
        error: null,
      };
    }
    if (name === "release_plan_slot_generation") {
      const current = leases.get(key);
      const live = Boolean(current && current.leaseId === args.p_lease_id && current.leasedUntil > now());
      if (live) current.leasedUntil = now();
      return { data: live, error: null };
    }
    return null;
  };
}
