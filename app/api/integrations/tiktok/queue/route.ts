import { isPostOnceTikTokAvailable } from "@/lib/postonce/config";
import { postOnceFailureMessage, safeTikTokPostUrl } from "@/lib/postonce/failure-copy";
import { hasPostOnceTikTokRelease, isMissingRelationError, postOnceDraftLock } from "@/lib/postonce/in-flight";
import { listTikTokPublishQueue } from "@/lib/tiktok/publish-queue";
import { TIKTOK_PUBLISH_STATE_LABELS, tiktokPublishStatusTone, type TikTokPublishState } from "@/lib/tiktok/publishing";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createAdminClient } from "@/utils/supabase/admin";

export const runtime = "nodejs";

const POSTONCE_STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  posting: "Sending to TikTok",
  sending: "Scheduled",
  send_uncertain: "Confirming with TikTok",
  unresolved: "Not confirmed by TikTok — Voom is checking",
  provider_processing: "TikTok is processing the video",
  published: "Published",
  failed: "Failed",
  cancelled: "Cancelled",
  reconnect_required: "Reconnect needed",
  permission_required: "Reconnect needed",
};

function postOnceTone(status: string): "green" | "amber" | "red" | "grey" {
  if (status === "published") return "green";
  if (status === "failed" || status === "reconnect_required" || status === "permission_required") return "red";
  if (status === "posting" || status === "send_uncertain" || status === "unresolved" || status === "provider_processing" || status === "scheduled") return "amber";
  return "grey";
}

type PostOnceQueueRow = {
  id: string;
  draft_id: string;
  title?: string | null;
  status: string;
  first_sent_at?: string | null;
  scheduled_at: string;
  privacy_level?: string | null;
  postonce_target_status?: string | null;
  postonce_raw_status?: string | null;
  platform_post_ref?: string | null;
  platform_post_url?: string | null;
  failure_code?: string | null;
  published_at?: string | null;
  attempts?: number | null;
  updated_at?: string | null;
};

/**
 * The owner's TikTok publish queue (direct + PostOnce) — sanitized for display.
 *
 * Truthfulness rules:
 *   - statuses are the durable queue's own; nothing is smoothed over. An
 *     item is only `published` when TikTok's OWN post-status endpoint
 *     returned PUBLISH_COMPLETE (the database enforces this).
 *   - the privacy shown is the privacy the creator REQUESTED, alongside the
 *     provider's own status answer — so an unaudited-project private lock
 *     or a later rejection is visible, never hidden.
 *   - no token, account id, idempotency key, claim token or internal column
 *     leaves the server.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  try {
    const admin = createAdminClient();
    const postOnceEnabled = isPostOnceTikTokAvailable();
    const [directRows, postOnceRows, postOnceReleased] = await Promise.all([
      listTikTokPublishQueue(admin, user.id, 100),
      postOnceEnabled ? (async () => {
        const { data, error } = await admin.from("postonce_tiktok_publish_queue")
          .select("id,draft_id,title,status,first_sent_at,scheduled_at,privacy_level,postonce_target_status,postonce_raw_status,platform_post_ref,platform_post_url,failure_code,published_at,attempts,updated_at")
          .eq("owner_user_id", user.id)
          .order("scheduled_at", { ascending: false })
          .limit(100);
        if (error) {
          if (isMissingRelationError(error)) return [] as PostOnceQueueRow[];
          throw new Error("postonce_tiktok_queue_read_failed");
        }
        return (data ?? []) as PostOnceQueueRow[];
      })() : Promise.resolve([] as PostOnceQueueRow[]),
      hasPostOnceTikTokRelease(admin, user.id, postOnceEnabled),
    ]);

    const directItems = directRows.map((row) => ({
      id: `direct:${row.id}`,
      draftId: row.draft_id,
      provider: "direct" as const,
      title: row.title,
      status: row.status,
      statusLabel: TIKTOK_PUBLISH_STATE_LABELS[row.status as TikTokPublishState] ?? row.status,
      statusTone: tiktokPublishStatusTone(row.status),
      scheduledAt: row.scheduled_at,
      requestedPrivacy: row.privacy_level,
      providerStatus: row.provider_status,
      providerPostId: row.provider_post_id,
      platformPostUrl: null as string | null,
      providerNote: row.provider_note,
      failureCode: row.failure_code,
      failureMessage: row.failure_message,
      publishedAt: row.published_at,
      attempts: row.attempts,
    }));

    const postOnceItems = postOnceRows.map((row) => {
      const lock = postOnceDraftLock({ status: row.status, first_sent_at: row.first_sent_at ?? null });
      const displayStatus = lock ?? (row.status === "sending" ? "scheduled" : row.status);
      const failureMessage = postOnceFailureMessage(row.failure_code ?? null, row.status);
      return {
        id: `postonce:${row.id}`,
        draftId: row.draft_id,
        provider: "postonce" as const,
        title: row.title || "TikTok video",
        status: displayStatus,
        statusLabel: POSTONCE_STATUS_LABELS[displayStatus] ?? TIKTOK_PUBLISH_STATE_LABELS[displayStatus as TikTokPublishState] ?? displayStatus,
        statusTone: postOnceTone(displayStatus),
        scheduledAt: row.scheduled_at,
        requestedPrivacy: row.privacy_level ?? null,
        providerStatus: row.postonce_target_status ?? row.postonce_raw_status ?? null,
        providerPostId: row.platform_post_ref ?? null,
        platformPostUrl: safeTikTokPostUrl(row.platform_post_url ?? null),
        providerNote: displayStatus === "send_uncertain" || displayStatus === "unresolved"
          ? "Check your TikTok profile before posting this video again so it is not duplicated."
          : displayStatus === "scheduled" && !postOnceReleased
            ? "TikTok publishing through PostOnce is not currently active for this workspace, so this video will not be sent automatically."
            : null,
        failureCode: row.failure_code ?? null,
        failureMessage,
        publishedAt: row.published_at ?? null,
        attempts: typeof row.attempts === "number" ? row.attempts : 0,
      };
    });

    const items = [...directItems, ...postOnceItems].sort((a, b) => {
      const ta = Date.parse(a.publishedAt ?? a.scheduledAt ?? "") || 0;
      const tb = Date.parse(b.publishedAt ?? b.scheduledAt ?? "") || 0;
      return tb - ta;
    });

    return Response.json({ items }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "The TikTok queue is temporarily unavailable." }, { status: 503 });
  }
}
