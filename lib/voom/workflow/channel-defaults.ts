import { normalizeSelectedSocialChannels } from "./channel-planner.ts";
import { PLAN_CHANNELS, type PlanChannel } from "./channels.ts";

/** A selected channel remains available for planning when disconnected; only
 * a connected, operational channel is added automatically. An explicit opt-out
 * wins over both paths. Readiness is never publishing authorization. */
export function resolvePlanChannels(
  preferred: unknown,
  optOuts: unknown,
  readiness: readonly { channel: PlanChannel; connected: boolean; configured: boolean }[],
): PlanChannel[] {
  const selected = new Set(normalizeSelectedSocialChannels(preferred));
  const excluded = new Set(normalizeSelectedSocialChannels(optOuts));
  for (const entry of readiness) {
    if (entry.connected && entry.configured && (PLAN_CHANNELS as readonly string[]).includes(entry.channel)) selected.add(entry.channel);
  }
  return PLAN_CHANNELS.filter((channel) => selected.has(channel) && !excluded.has(channel));
}

/** Only operational connected channels enter an automated plan. Stored
 * preferences remain intact and manual/history views may still display them. */
export function resolveAutomatedPlanChannels(
  preferred: unknown,
  optOuts: unknown,
  readiness: readonly { channel: PlanChannel; connected: boolean; configured: boolean }[],
): PlanChannel[] {
  return resolvePlanChannels(preferred, optOuts, readiness)
    .filter((channel) => readiness.some((entry) => entry.channel === channel && entry.connected && entry.configured));
}
