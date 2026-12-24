import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { postOnceTikTokDraftStates } from "@/lib/postonce/in-flight";
import { loadCampaignReviews, type CampaignReview } from "@/lib/voom/updates";
import { deriveActionState, type ActionFacts } from "./status";

type Row = Record<string, unknown>;

const ACTION_COLUMNS = "campaign_id,channel,status,scheduled_for,draft_id,email_campaign_id";
/** One read's row limit. A full page may be cut short, so it is never counted from. */
const PAGE = 1000;

/**
 * Campaigns waiting for the owner, for Home and the bell. The list and its
 * items are read at the same time: one round trip less than asking for the
 * items afterwards, which is what kept Home waiting.
 */
export async function readCampaignReviews(admin: SupabaseClient, ownerId: string): Promise<CampaignReview[]> {
  const early = Promise.resolve(admin.from("voom_campaign_actions").select(ACTION_COLUMNS).eq("owner_user_id", ownerId).limit(PAGE))
    .then(({ data, error }) => (error || !data || data.length >= PAGE ? null : (data as Row[])), () => null);
  return loadCampaignReviews(admin, ownerId, async (ids) => countCampaignItemsToReview(admin, ownerId, ids, await early));
}

/**
 * How many posts and emails wait for the owner in each campaign, using the
 * SAME status rules as the campaign view (`deriveActionState`) but one small
 * batch of reads for all campaigns, so Home and the bell stay fast. The full
 * view also loads every post's picture, which a count never needs.
 * Throws when anything can't be read: a missing number is never shown as 0.
 */
export async function countCampaignItemsToReview(admin: SupabaseClient, ownerId: string, campaignIds: string[], known: Row[] | null = null): Promise<Map<string, number>> {
  const counts = new Map(campaignIds.map((id) => [id, 0]));
  if (campaignIds.length === 0) return counts;
  const rows = async (query: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> => {
    const { data, error } = await query;
    if (error) throw new Error("campaign_review_counts_read_failed");
    return (data ?? []) as Row[];
  };
  const actions = known?.filter((row) => counts.has(String(row.campaign_id))) ?? await rows(admin.from("voom_campaign_actions").select(ACTION_COLUMNS)
    .eq("owner_user_id", ownerId).in("campaign_id", campaignIds));
  const emails = actions.flatMap((action) => action.email_campaign_id ? [String(action.email_campaign_id)] : []);
  const drafts = actions.flatMap((action) => action.draft_id ? [String(action.draft_id)] : []);
  const read = (table: string, columns: string, key: string, ids: string[]) =>
    ids.length ? rows(admin.from(table).select(columns).eq("owner_user_id", ownerId).in(key, ids)) : Promise.resolve<Row[]>([]);
  const [children, sends, posts, instagram, youtube, tiktok, assets, postOnce] = await Promise.all([
    read("voom_campaigns", "id,status", "id", emails),
    read("campaign_sends", "campaign_id,internal_status,updated_at", "campaign_id", emails),
    read("mara_drafts", "id,status", "id", drafts),
    read("instagram_publish_queue", "draft_id,status", "draft_id", drafts),
    read("youtube_publish_queue", "draft_id,status", "draft_id", drafts),
    read("tiktok_publish_queue", "draft_id,status", "draft_id", drafts),
    read("post_draft_assets", "draft_id,status,storage_path", "draft_id", drafts),
    postOnceTikTokDraftStates(admin, ownerId, drafts),
  ]);
  const status = (list: Row[], key: string, value = "status") => new Map(list.map((row) => [String(row[key]), String(row[value])]));
  const childStatus = status(children, "id"), postStatus = status(posts, "id");
  const instagramStatus = status(instagram, "draft_id"), youtubeStatus = status(youtube, "draft_id"), tiktokStatus = status(tiktok, "draft_id");
  for (const [draftId, lock] of postOnce) tiktokStatus.set(draftId, lock);
  // Oldest first, so the newest send is the one kept.
  const sendStatus = status([...sends].sort((a, b) => String(a.updated_at ?? "").localeCompare(String(b.updated_at ?? ""))), "campaign_id", "internal_status");
  // A picture or video counts once it is really stored, as in the post editor.
  const hasMedia = new Set(assets.filter((row) => row.status === "uploaded" && row.storage_path).map((row) => String(row.draft_id)));

  for (const action of actions) {
    const channel = String(action.channel), draftId = String(action.draft_id ?? ""), emailId = String(action.email_campaign_id ?? "");
    const shared = { planStatus: action.status, scheduledFor: action.scheduled_for };
    const facts = channel === "email"
      ? { ...shared, kind: "email", childStatus: childStatus.get(emailId) ?? null, sendStatus: sendStatus.get(emailId) ?? null }
      : channel === "tiktok_video" || channel.startsWith("youtube_")
        ? { ...shared, kind: "social", channel: channel === "tiktok_video" ? "tiktok" : "youtube", draftStatus: postStatus.get(draftId) ?? null,
          hasAsset: hasMedia.has(draftId), queueStatus: (channel === "tiktok_video" ? tiktokStatus : youtubeStatus).get(draftId) ?? null }
        : { ...shared, kind: "instagram", draftStatus: postStatus.get(draftId) ?? null, hasVisual: hasMedia.has(draftId), queueStatus: instagramStatus.get(draftId) ?? null };
    const state = deriveActionState(facts as ActionFacts);
    const id = String(action.campaign_id);
    if (state === "proposed" || state === "needs_approval") counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
