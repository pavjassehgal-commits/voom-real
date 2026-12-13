import "server-only";

import type { TikTokCreatorOptions } from "../tiktok/post-settings.ts";
import { PostOnceApiError } from "./client.ts";
import { PostOnceAdapterError, type PostOnceTikTokAdapter } from "./tiktok-adapter.ts";
import { POSTONCE_CONSENT_PREFIX, isProviderOwnedPostOnceRow, type PostOnceDb } from "./tiktok-routing.ts";

/**
 * Creator info for the TikTok post sheet when the owner posts through
 * PostOnce — server-only, read-only at PostOnce.
 *
 * The account is the owner's recorded PostOnce connection, re-verified as THIS
 * business's active TikTok account on every load (the adapter lists the
 * tenant's accounts first). The consent the sheet records names
 * `postonce:<account id>`, which migration 0095 binds to the queue row and
 * re-checks at send time.
 *
 * Public posting through PostOnce is NOT confirmed (docs: compliance item 1),
 * so the sheet treats PostOnce like an unaudited app: private only, whatever
 * options creator-info returns.
 */
export const POSTONCE_PUBLIC_POSTING_CONFIRMED = false;

export const postOnceCreatorOpenId = (accountId: string) => `${POSTONCE_CONSENT_PREFIX}${accountId}`;

export type PostOnceSheetErrorCode =
  | "postonce_not_connected"
  | "postonce_reconnect"
  | "postonce_busy"
  | "postonce_unavailable"
  | "postonce_provider_owned";

export type PostOnceSheetLoad =
  | { ok: true; accountId: string; creatorOpenId: string; creator: TikTokCreatorOptions }
  | { ok: false; code: PostOnceSheetErrorCode };

export async function loadPostOnceTikTokCreator({
  db, adapter, ownerId, draftId,
}: { db: PostOnceDb; adapter: PostOnceTikTokAdapter; ownerId: string; draftId: string }): Promise<PostOnceSheetLoad> {
  const { data: connection, error } = await db.from("postonce_tiktok_connections").select("status,postonce_account_id")
    .eq("owner_user_id", ownerId).maybeSingle();
  if (error) return { ok: false, code: "postonce_unavailable" };
  if (!connection || connection.status === "disconnected") return { ok: false, code: "postonce_not_connected" };
  if (connection.status !== "connected") return { ok: false, code: "postonce_reconnect" };

  const { data: rows, error: rowsError } = await db.from("postonce_tiktok_publish_queue").select("status,first_sent_at,postonce_post_id")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId);
  if (rowsError) return { ok: false, code: "postonce_unavailable" };
  if (((rows ?? []) as Parameters<typeof isProviderOwnedPostOnceRow>[0][]).some(isProviderOwnedPostOnceRow)) {
    return { ok: false, code: "postonce_provider_owned" };
  }

  const { data: business, error: businessError } = await db.from("businesses").select("id").eq("owner_user_id", ownerId).maybeSingle();
  if (businessError || !business?.id) return { ok: false, code: "postonce_unavailable" };
  const accountId = String(connection.postonce_account_id);
  try {
    const caps = await adapter.getTikTokCreatorCapabilities({ businessId: String(business.id), accountId });
    return {
      ok: true,
      accountId,
      creatorOpenId: postOnceCreatorOpenId(accountId),
      creator: {
        nickname: caps.creatorNickname,
        username: caps.creatorUsername,
        avatarUrl: null,
        privacyOptions: caps.privacyOptions,
        // Unknown means "not known to be allowed", exactly as for direct TikTok.
        commentDisabled: caps.commentDisabled !== false,
        duetDisabled: caps.duetDisabled !== false,
        stitchDisabled: caps.stitchDisabled !== false,
        maxVideoPostDurationSec: caps.maxVideoPostDurationSec && caps.maxVideoPostDurationSec > 0 ? caps.maxVideoPostDurationSec : null,
      },
    };
  } catch (err) {
    if (err instanceof PostOnceAdapterError) return { ok: false, code: "postonce_reconnect" };
    if (err instanceof PostOnceApiError && err.kind === "rate_limited") return { ok: false, code: "postonce_busy" };
    return { ok: false, code: "postonce_unavailable" };
  }
}
