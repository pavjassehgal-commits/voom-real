import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { getQueueItemForDraft, mayAlreadyBeOnInstagram } from "@/lib/instagram/publish-queue";
import { cancelPostSchedule, deletePostDraft } from "@/lib/post/server-data";
import { postOnceTikTokDraftLocks } from "@/lib/postonce/in-flight";
import { cancelSocialDraftQueueBeforeContentMutation, updateSocialDraft } from "@/lib/social/server-drafts";
import { isTikTokProviderOwnedQueueStatus } from "@/lib/social/publish-state";

type Admin = SupabaseClient;

export type DeleteCampaignResult =
  | { ok: true; kept: number }
  | { ok: false; reason: "not_found" | "sms" | "sent" | "published" | "in_flight" | "generating" };

const SOCIAL_KINDS = new Set(["tiktok_video", "youtube_short", "youtube_video"]);
const YOUTUBE_OWNED = new Set(["uploading", "provider_processing"]);

/**
 * Deletes one campaign the owner no longer wants.
 *
 * Everything is checked before anything is removed. A campaign that sent an
 * email or published a post is a record and is refused, as is one with work in
 * flight. A post that already has a picture or video is never destroyed: it is
 * unscheduled and stays in the Library as a draft. Only empty drafts, unsent
 * emails and the campaign itself go. Credit and generation history is untouched.
 */
export async function deleteCampaign(admin: Admin, ownerId: string, campaignId: string): Promise<DeleteCampaignResult> {
  const must = <T>(result: { data: T; error: unknown }): T => {
    if (result.error) throw new Error("campaign_delete_read_failed");
    return result.data;
  };
  const campaign = must(await admin.from("voom_campaigns").select("id,kind,parent_campaign_id")
    .eq("owner_user_id", ownerId).eq("id", campaignId).maybeSingle()) as { kind: string; parent_campaign_id: string | null } | null;
  if (!campaign || campaign.parent_campaign_id) return { ok: false, reason: "not_found" };
  if (campaign.kind === "sms") return { ok: false, reason: "sms" };

  const actions = (must(await admin.from("voom_campaign_actions").select("draft_id,email_campaign_id")
    .eq("owner_user_id", ownerId).eq("campaign_id", campaignId)) ?? []) as { draft_id: string | null; email_campaign_id: string | null }[];
  const emails = [campaignId, ...actions.flatMap((action) => action.email_campaign_id ?? [])];
  const drafts = actions.flatMap((action) => action.draft_id ?? []);

  // Any send row at all, even a failed one, is delivery history.
  const sends = must(await admin.from("campaign_sends").select("id").eq("owner_user_id", ownerId).in("campaign_id", emails).limit(1));
  if (sends?.length) return { ok: false, reason: "sent" };

  const kinds = new Map<string, string>();
  const media = new Set<string>();
  if (drafts.length) {
    const [rows, assets, tiktok, youtube, generations, postOnce] = await Promise.all([
      admin.from("mara_drafts").select("id,kind,provider_ref").eq("owner_user_id", ownerId).in("id", drafts),
      admin.from("post_draft_assets").select("draft_id").eq("owner_user_id", ownerId).in("draft_id", drafts),
      admin.from("tiktok_publish_queue").select("status").eq("owner_user_id", ownerId).in("draft_id", drafts),
      admin.from("youtube_publish_queue").select("status").eq("owner_user_id", ownerId).in("draft_id", drafts),
      admin.from("mara_media_generations").select("id").eq("owner_user_id", ownerId).in("draft_id", drafts)
        .in("status", ["queued", "generating", "processing"]).limit(1),
      postOnceTikTokDraftLocks(admin, ownerId, drafts),
    ]);
    if (must(generations)?.length) return { ok: false, reason: "generating" };
    const queued = [...(must(tiktok) ?? []), ...(must(youtube) ?? [])].map((row) => String(row.status));
    const instagram = await Promise.all(drafts.map((id) => getQueueItemForDraft(admin, ownerId, id)));
    if (queued.includes("published") || [...postOnce.values()].includes("published")
      || instagram.some((row) => row?.status === "published")
      || (must(rows) ?? []).some((row) => Boolean(row.provider_ref))) return { ok: false, reason: "published" };
    if (postOnce.size || queued.some((status) => YOUTUBE_OWNED.has(status) || isTikTokProviderOwnedQueueStatus(status))
      || instagram.some((row) => row?.status === "publishing" || mayAlreadyBeOnInstagram(row))) return { ok: false, reason: "in_flight" };
    for (const row of must(rows) ?? []) kinds.set(String(row.id), String(row.kind));
    for (const row of must(assets) ?? []) media.add(String(row.draft_id));
  }

  // Publishing is stopped first, post by post. If a worker takes one in this
  // moment the call throws and the campaign, with that post, stays.
  for (const id of drafts) {
    const social = SOCIAL_KINDS.has(kinds.get(id) ?? "");
    if (social) await cancelSocialDraftQueueBeforeContentMutation(admin, ownerId, id);
    if (!media.has(id)) {
      const removed = await deletePostDraft(admin, ownerId, id);
      if (!removed.ok && removed.reason !== "not_found") throw new Error("campaign_delete_blocked");
    } else if (social) {
      if (!await updateSocialDraft(admin, ownerId, id, { decision: "draft" }, { queueCancellationConfirmed: true })) throw new Error("campaign_delete_blocked");
    } else {
      await cancelPostSchedule(admin, ownerId, id);
      const { error } = await admin.from("mara_drafts").update({ status: "draft" })
        .eq("owner_user_id", ownerId).eq("id", id).eq("status", "approved");
      if (error) throw new Error("campaign_delete_blocked");
    }
  }
  const { error } = await admin.from("voom_campaigns").delete().eq("owner_user_id", ownerId).eq("id", campaignId);
  if (error) throw new Error("campaign_delete_failed");
  return { ok: true, kept: media.size };
}
