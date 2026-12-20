import { PlanWorkspace } from "@/components/voom/operating/PlanWorkspace";
import { getOperatingData } from "@/lib/voom/operating-data";
import { marketingPlanSnapshot } from "@/lib/voom/workflow/marketing-plan";
import { readSocialChannelReadiness } from "@/lib/social/readiness";
import { isPostOnceTikTokAvailable } from "@/lib/postonce/config";
import { readPostOnceTikTokSummary } from "@/lib/postonce/in-flight";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";
import { attentionDecisions, attentionPlanFacts } from "@/lib/voom/attention-server";
import { getDiscoveryUsage } from "@/lib/voom/discovery-usage";
import { readPlanWeeklyNote } from "@/lib/voom/workflow/weekly-note-service";
import { planNoteWeek } from "@/lib/voom/workflow/weekly-note";
import { localToUtcIso } from "@/lib/voom/timezone";

export const dynamic = "force-dynamic";

/**
 * The Marketing Plan is a read-only projection over the existing authoritative
 * reads: the shared workflow snapshot (narrowed to the current rolling horizon
 * by the existing `marketingPlanSnapshot`), the coordinator's own uncovered
 * dates and the real per-provider connection rows. No coverage rule, cadence
 * decision or status is recomputed for presentation.
 */
export default async function PlanPage() {
  // Channel readiness is a separate owner-scoped read: it runs concurrently
  // with the shared operating-data read instead of after it.
  const user = await getCurrentUser();
  const admin = user ? createAdminClient() : null;
  const [data, readiness, postOnce, discovery, weeklyNote] = await Promise.all([
    getOperatingData(),
    user && admin ? readSocialChannelReadiness(admin, user.id) : Promise.resolve(null),
    user && admin ? readPostOnceTikTokSummary(admin, user.id, isPostOnceTikTokAvailable()) : Promise.resolve(null),
    getDiscoveryUsage(),
    user && admin ? readPlanWeeklyNote(admin, user.id).catch(() => null) : Promise.resolve(null),
  ]);
  if (!data) return null;

  // The note's client endpoint used to be the first source of its date and
  // content, so the editor appeared tall and then collapsed after hydration.
  // Reuse a week-aligned read in the RSC payload; only retry if midnight split
  // the concurrent workflow and note reads across two account-local weeks.
  let initialWeeklyNote = weeklyNote;
  const expectedNoteWeek = planNoteWeek(data.snapshot.today);
  if (admin && (!initialWeeklyNote || initialWeeklyNote.week !== expectedNoteWeek)) {
    try {
      const localNoon = new Date(localToUtcIso(data.snapshot.today, 12 * 60, data.snapshot.timeZone));
      initialWeeklyNote = await readPlanWeeklyNote(admin, data.user.id, localNoon);
    } catch {
      initialWeeklyNote = null;
    }
  }
  const effectiveReadiness = (readiness ?? []).map((entry) =>
    entry.channel === "tiktok" && !entry.connected && postOnce?.state === "connected" && postOnce.businessId === data.business.id
      ? { ...entry, connected: true }
      : entry,
  );
  const snapshot = marketingPlanSnapshot(data.snapshot);
  const inView = new Set(snapshot.items.map((item) => item.draftId));

  return (
    <PlanWorkspace
      key={data.user.id}
      ownerId={data.user.id}
      initial={snapshot}
      initialWeeklyNote={initialWeeklyNote}
      uncoveredDates={(data.coordinator?.gaps ?? []).map((gap) => gap.date)}
      channelReadiness={effectiveReadiness}
      campaignsInUse={discovery.campaigns}
      attentionDecisions={attentionDecisions(data.actions, data.snapshot)}
      attentionOutsideHorizon={data.snapshot.items.filter((item) => !inView.has(item.draftId)).map(attentionPlanFacts)}
    />
  );
}
