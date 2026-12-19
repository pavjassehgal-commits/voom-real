import "server-only";
import { accountTimezone } from "./timezone";

import { getPostDraft } from "@/lib/post/server-data";
import { isPostOnceTikTokAvailable } from "@/lib/postonce/config";
import { tikTokConnectionNotice, type TikTokConnectionNotice } from "@/lib/postonce/connection-notice";
import { hasPostOnceTikTokRelease, readPostOnceTikTokSummary } from "@/lib/postonce/in-flight";
import { readSocialChannelReadiness } from "@/lib/social/readiness";
import { getSocialDraft } from "@/lib/social/server-drafts";
import type { createAdminClient } from "@/utils/supabase/admin";
import { resolveContentDetail } from "./content-library-core";
import { readDraftKind } from "./content-library";
import type { CreateDraft } from "./create-readiness";

type AdminClient = ReturnType<typeof createAdminClient>;

/** Loads one owner-scoped draft for the Create flow through the existing readers. */
export async function loadCreateDraft(admin: AdminClient, ownerId: string, id: string): Promise<{ draft: CreateDraft; connected: boolean | null; tikTokNotice: TikTokConnectionNotice | null } | null> {
  // Social drafts first: the post reader would show a TikTok/YouTube draft as an Instagram post.
  const found = await resolveContentDetail(id, {
    social: (draftId) => getSocialDraft(admin, ownerId, draftId),
    post: (draftId) => getPostDraft(admin, ownerId, draftId),
    // LinkedIn has no Create preview: never show it as an Instagram post.
    kind: (draftId) => readDraftKind(admin, ownerId, draftId),
  }).catch(() => null);
  if (!found) return null;
  const { post, social } = found;
  const { data: business, error: timezoneError } = await admin.from("businesses").select("id,timezone").eq("owner_user_id", ownerId).maybeSingle();
  if (timezoneError || !business) throw new Error("business_timezone_unavailable");
  const timeZone = accountTimezone(business.timezone);
  const readiness = await readSocialChannelReadiness(admin, ownerId).catch(() => []);
  const channel = post ? "instagram" : social!.channel;
  const connection = readiness.find((entry) => entry.channel === channel);
  const draft: CreateDraft = post ? {
    timeZone, id: post.id, contentVersion: post.contentVersion, editor: "post", kind: post.kind, channel: "instagram", typeLabel: post.typeLabel,
    title: post.concept, caption: post.caption, description: null, hashtags: post.hashtags, format: post.format,
    previewUrl: post.visual?.previewUrl ?? null, mimeType: post.visual?.mimeType ?? null, mediaName: post.visual?.displayName || null,
    mediaReady: post.visualReady, status: post.status, scheduledAt: post.scheduledAt,
    privacy: null, madeForKids: null, tiktokPrivacy: null, tiktokConsent: false,
  } : {
    timeZone, id: social!.id, contentVersion: social!.contentVersion, editor: "social", kind: social!.kind, channel: social!.channel, typeLabel: social!.typeLabel,
    title: social!.title, caption: social!.caption, description: social!.description, hashtags: [], format: social!.format,
    previewUrl: null, mimeType: social!.asset?.mimeType ?? null, mediaName: social!.asset?.displayName ?? null,
    mediaReady: Boolean(social!.asset), status: social!.status, scheduledAt: social!.scheduledAt,
    privacy: social!.privacy, madeForKids: social!.madeForKids, tiktokPrivacy: social!.tiktokPrivacy, tiktokConsent: Boolean(social!.tiktokPost),
  };
  const connected = connection ? connection.connected : null;
  const directConfigured = connection ? connection.configured : null;
  // PostOnce is read only when it could change the message: a TikTok draft
  // whose direct connection is known to be missing.
  let tikTokNotice: TikTokConnectionNotice | null = null;
  if (channel === "tiktok") {
    if (connected === false) {
      const postOnceAvailable = isPostOnceTikTokAvailable();
      const [postOnce, postOnceReleased] = await Promise.all([
        readPostOnceTikTokSummary(admin, ownerId, postOnceAvailable, business.id),
        hasPostOnceTikTokRelease(admin, ownerId, postOnceAvailable, business.id),
      ]);
      tikTokNotice = tikTokConnectionNotice({
        directConnected: false,
        directConfigured,
        postOnce,
        postOnceAvailable,
        postOnceReleased,
      });
    } else {
      tikTokNotice = tikTokConnectionNotice({ directConnected: connected, directConfigured, postOnce: null });
    }
  }
  return { draft, connected, tikTokNotice };
}
