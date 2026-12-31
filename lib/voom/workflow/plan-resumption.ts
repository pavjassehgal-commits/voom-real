import "server-only";
import type { AdminClient } from "@/lib/post/server-data";
import { runOwnerWorkflow } from "./service";
import { parseWorkflowSlotIdentity } from "./channel-planner";

type DueRow = { owner_user_id: string; plan_id: string; slot_key: string; resume_stage: "planning_only" | "full" };

/**
 * Only rows durably deferred by a recent 429 are eligible. This worker never
 * scans historical failures, starts uncertain attempts, or runs the fleet
 * coordinator (and therefore cannot start email or unrelated campaigns).
 */
export async function resumeDuePlanSlots(
  admin: AdminClient,
  options: { now?: Date; run?: typeof runOwnerWorkflow } = {},
): Promise<{ plans: number; failed: number }> {
  const reconciled = await admin.rpc("reconcile_plan_slot_receipts");
  if (reconciled.error) throw new Error("plan_resumption_read_failed");
  const { data, error } = await admin.rpc("due_plan_slot_attempts", { p_limit: 100 });
  if (error || !Array.isArray(data)) throw new Error("plan_resumption_read_failed");
  const groups = new Map<string, { ownerId: string; planId: string; stage: "planning_only" | "full"; dates: Set<string>; slots: Set<string> }>();
  for (const row of data as DueRow[]) {
    const date = typeof row.slot_key === "string" ? parseWorkflowSlotIdentity(row.slot_key)?.date : null;
    if (!date || typeof row.owner_user_id !== "string" || typeof row.plan_id !== "string"
      || (row.resume_stage !== "planning_only" && row.resume_stage !== "full")) continue;
    const key = `${row.owner_user_id}:${row.plan_id}:${row.resume_stage}`;
    const group = groups.get(key) ?? { ownerId: row.owner_user_id, planId: row.plan_id, stage: row.resume_stage, dates: new Set<string>(), slots: new Set<string>() };
    group.dates.add(date);
    group.slots.add(row.slot_key);
    groups.set(key, group);
  }
  let failed = 0;
  for (const group of groups.values()) {
    try {
      const result = await (options.run ?? runOwnerWorkflow)(admin, {
        ownerId: group.ownerId, expectedPlanId: group.planId, now: options.now,
        trigger: "scheduled", targetDates: [...group.dates], targetSlotKeys: [...group.slots], stage: group.stage,
      });
      if (result.failures.length) failed += 1;
    } catch {
      // No owner data or provider payload is included in the worker response.
      failed += 1;
    }
  }
  return { plans: groups.size, failed };
}

type RequestedRow = { owner_user_id: string; plan_id: string; slot_key: string; wait_ms: number | string };

/** No date starts after this, leaving time for the slowest one inside the 300-second limit. */
export const LAST_START_MS = 150_000;

/**
 * Finishes the weeks customers asked for (migration 0136), whatever their plan:
 * text drafts only, one date per customer per turn. When the AI provider asks
 * for a pause the whole queue waits; anything left is kept for the next run.
 */
export async function finishRequestedPlans(
  admin: AdminClient,
  options: {
    now?: () => Date; run?: typeof runOwnerWorkflow; budgetMs?: number;
    clock?: () => number; sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ added: number; dropped: number; failed: number }> {
  const clock = options.clock ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const lastStart = clock() + (options.budgetMs ?? LAST_START_MS);
  const result = { added: 0, dropped: 0, failed: 0 };
  while (clock() < lastStart) {
    const { data, error } = await admin.rpc("next_requested_plan_slots", { p_limit: 50 });
    if (error || !Array.isArray(data)) throw new Error("plan_resumption_read_failed");
    const rows = data as RequestedRow[];
    if (!rows.length) return result;
    const due = rows.filter((row) => Number(row.wait_ms) <= 0);
    if (!due.length) {
      const wait = Math.max(250, Math.min(...rows.map((row) => Number(row.wait_ms))));
      if (!Number.isFinite(wait) || clock() + wait >= lastStart) return result;
      await sleep(wait);
      continue;
    }
    for (const row of due) {
      if (clock() >= lastStart) return result;
      const slot = { p_owner: row.owner_user_id, p_plan: row.plan_id, p_slot: row.slot_key };
      const date = parseWorkflowSlotIdentity(row.slot_key)?.date;
      let limited = false;
      try {
        const run = date ? await (options.run ?? runOwnerWorkflow)(admin, {
          ownerId: row.owner_user_id, expectedPlanId: row.plan_id, now: options.now?.(),
          finishingRequest: true, targetDates: [date], targetSlotKeys: [row.slot_key],
        }) : null;
        if (!run || run.slots === 0) {
          // Another post took this date, or its channel was removed.
          const { error: dropError } = await admin.rpc("drop_requested_plan_slot", slot);
          if (dropError) throw new Error("plan_request_drop_failed");
          result.dropped += 1;
          continue;
        }
        result.added += run.created;
        if (!run.failures.length) continue;
        limited = run.failures.some((failure) => failure.code === "content_rate_limited");
      } catch {
        // No owner data or provider payload is included in the worker response.
      }
      if (limited) break; // the provider's pause covers everyone: read the queue again
      result.failed += 1;
      // Only affects a date that would otherwise be tried again immediately.
      const { error: postponeError } = await admin.rpc("postpone_requested_plan_slot", { ...slot, p_seconds: 300 });
      if (postponeError) throw new Error("plan_resumption_read_failed");
    }
  }
  return result;
}
