import { getCurrentUser } from "@/lib/voom/server-data";
import { loadScheduledPosts } from "@/lib/voom/today-schedule";
import { loadApprovalFeed } from "@/lib/voom/approval-feed";
import { loadWorkflowSnapshot } from "@/lib/voom/workflow/read";
import { attentionFromReads } from "@/lib/voom/attention-server";
import { limitAttention } from "@/lib/voom/attention";
import { listSocialCalendarItems } from "@/lib/social/server-drafts";
import { loadCampaignReviews, loadUpdates } from "@/lib/voom/updates";
import { countCampaignItemsToReview } from "@/lib/campaign/review-counts";
import { createAdminClient } from "@/utils/supabase/admin";
import { loadStandaloneCalendarItems } from "@/lib/voom/calendar-standalone";
import { calendarWindow } from "@/lib/voom/calendar-standalone-view";

export const runtime = "nodejs";

/** Owner-scoped calendar, Studio and shell projections of the workflow. */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  try {
    const admin = createAdminClient();
    const url = new URL(request.url);
    const scope = url.searchParams.get("view");
    if (scope === "updates") {
      // The open bell's extra news, asked for separately so it never slows the
      // badge every page loads. Null means "couldn't be read", never "nothing".
      const [updates, campaignReviews] = await Promise.all([
        loadUpdates(admin, user.id).catch(() => null),
        loadCampaignReviews(admin, user.id, (ids) => countCampaignItemsToReview(admin, user.id, ids)).catch(() => null),
      ]);
      return Response.json({ ownerId: user.id, updates, campaignReviews }, { headers: { "Cache-Control": "no-store" } });
    }
    const [snapshot, socialItems, actions] = await Promise.all([
      loadWorkflowSnapshot(admin, user.id),
      scope === "badges" ? [] : listSocialCalendarItems(admin, user.id),
      // Open and failed decision cards: both can need the owner.
      scope === "badges" ? loadApprovalFeed(admin, user.id) : null,
    ]);
    // One attention model for the badge and the bell. `pendingApprovalCount`
    // stays for older clients and now equals the deduplicated approvals count.
    const attention = actions ? limitAttention(attentionFromReads(snapshot, actions)) : undefined;
    const pendingApprovalCount = attention ? attention.counts.approvals : null;
    if (scope !== "calendar") {
      return Response.json({ ownerId: scope === "badges" ? user.id : undefined, snapshot, socialItems, pendingApprovalCount, attention }, { headers: { "Cache-Control": "no-store" } });
    }
    // Calendar: every date-ranged read is bounded to the visible local window.
    const window = calendarWindow(url.searchParams.get("from"), url.searchParams.get("until"), snapshot.today);
    if (!window.ok) return Response.json({ error: window.error }, { status: 400 });
    const now = new Date();
    const [scheduledPosts, standalone] = await Promise.all([
      loadScheduledPosts(admin, user.id, snapshot.timeZone, now, window),
      loadStandaloneCalendarItems(admin, user.id, snapshot.timeZone, window, now),
    ]);
    return Response.json({
      snapshot, socialItems, pendingApprovalCount, scheduledPosts,
      standaloneItems: standalone.standaloneItems,
      savedEntries: standalone.savedEntries,
      standaloneTruncated: standalone.truncated,
      window: { from: window.from, until: window.until },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (reason) {
    const code = reason instanceof Error ? reason.message : "";
    if (code.endsWith("queue_read_failed")) {
      const channel = code.startsWith("youtube_") ? "YouTube" : "TikTok";
      return Response.json({
        error: `Voom couldn't confirm the durable ${channel} queue state. Its items are not being assumed scheduled or published; refresh to retry.`,
      }, { status: 503 });
    }
    if (code === "calendar_standalone_read_failed") {
      return Response.json({ error: "Voom couldn't load your standalone calendar items. Nothing is being assumed scheduled or published; refresh to retry." }, { status: 503 });
    }
    if (code.startsWith("social_calendar_")) {
      return Response.json({ error: "Voom couldn't load the native-channel calendar details. No queue status or publication is being assumed; refresh to retry." }, { status: 503 });
    }
    return Response.json({ error: "Your schedule couldn't load. Please retry." }, { status: 503 });
  }
}
