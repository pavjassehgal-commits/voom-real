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
