import "server-only";
import type { AdminClient } from "@/lib/post/server-data";
import { CADENCE_LABELS, type Cadence } from "@/lib/voom/cadence";
import { PLAN_CHANNEL_LABELS, type PlanChannel } from "./channels";

/** Reuse the rolling planner's header creation without generating any content. */
export async function ensureWorkflowPlanHeader(admin: AdminClient, context: {
  ownerId: string; businessId: string; timeZone: string;
}, input: {validFrom: string; validUntil: string; cadence: Cadence; goal: string; selectedChannels: PlanChannel[]; createOnly?: boolean}): Promise<string> {
  const {validFrom, validUntil, cadence, goal, selectedChannels} = input;
  const channelLabels = selectedChannels.map((channel) => PLAN_CHANNEL_LABELS[channel]);
  const { data: existing, error: readError } = await admin.from("marketing_plans").select("id")
    .eq("owner_user_id", context.ownerId).eq("status", "active")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (readError) throw new Error("plan_read_failed");
  if (existing?.id) {
    if (input.createOnly) return String(existing.id);
    const { error } = await admin.from("marketing_plans")
      .update({
        valid_from: validFrom,
        valid_until: validUntil,
        content_frequency: CADENCE_LABELS[cadence],
        selected_channels: channelLabels,
      })
      .eq("owner_user_id", context.ownerId).eq("id", existing.id);
    if (error) throw new Error("plan_update_failed");
    return String(existing.id);
  }
  const channelSummary = channelLabels.length ? channelLabels.join(", ") : "no selected social channels";
  const { data: created, error } = await admin.from("marketing_plans").insert({
    owner_user_id: context.ownerId,
    business_id: context.businessId,
    status: "active",
    business_goal: goal.slice(0, 1000) || "Grow awareness",
    weekly_strategy: `Rolling ${CADENCE_LABELS[cadence]} social plan for ${channelSummary}, starting ${validFrom}.`,
    selected_channels: channelLabels,
    content_frequency: CADENCE_LABELS[cadence],
    planned_posts: [],
    planned_campaigns: [],
    recommendations: [],
    source_summary: { engine: "rolling_plan_v3", timezone: context.timeZone },
    valid_from: validFrom,
    valid_until: validUntil,
  }).select("id").single();
  if (error?.code === "23505") {
    // A concurrent run (double click, or cron + Build) created the one
    // active plan first; reuse it instead of failing this run.
    const { data: winner } = await admin.from("marketing_plans").select("id")
      .eq("owner_user_id", context.ownerId).eq("status", "active").limit(1).maybeSingle();
    if (winner?.id) return String(winner.id);
  }
  if (error || !created) throw new Error("plan_store_failed");
  return String(created.id);
}
