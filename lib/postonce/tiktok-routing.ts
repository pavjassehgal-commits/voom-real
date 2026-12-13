import "server-only";

import type { PostOnceRoutingConfig } from "./config.ts";
import { postOncePostIdempotencyKey } from "./tenant.ts";

/**
 * TikTok provider routing (PostOnce vs direct) — server-only, no network.
 *
 * Called ONLY from lib/social/server-drafts.ts, and only when
 * readPostOnceRoutingConfig() returned a config (POSTONCE_TIKTOK_ROUTING_ENABLED
 * is exactly "true"). With routing off nothing here runs.
 *
 * The provider is decided by the owner's own per-post consent: a consent whose
 * creatorOpenId is `postonce:<account id>` was given for that PostOnce account;
 * anything else is a direct TikTok consent. Migration 0095 then enforces that
 * the consent names the CURRENT PostOnce connection, that only one provider
 * ever holds a draft, and every send-time check. This module only moves
 * approved drafts into the right queue and switches providers when the owner
 * re-consents, which is allowed only while the previous provider provably
 * never sent anything.
 */

export const POSTONCE_CONSENT_PREFIX = "postonce:";

export type TikTokProvider = "direct" | "postonce";

/** Minimal service-role client shape (the Supabase admin client satisfies it). */
export interface PostOnceDb {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
}

export function postOnceAccountFromConsent(consent: { creatorOpenId?: unknown } | null | undefined): string | null {
  const id = typeof consent?.creatorOpenId === "string" ? consent.creatorOpenId : "";
  if (!id.startsWith(POSTONCE_CONSENT_PREFIX)) return null;
  const account = id.slice(POSTONCE_CONSENT_PREFIX.length);
  return /^[A-Za-z0-9_-]{1,100}$/.test(account) ? account : null;
}

export function tiktokProviderForConsent(consent: { creatorOpenId?: unknown } | null | undefined): TikTokProvider {
  return postOnceAccountFromConsent(consent) ? "postonce" : "direct";
}

async function businessIdFor(db: PostOnceDb, ownerId: string): Promise<string> {
  const { data, error } = await db.from("businesses").select("id").eq("owner_user_id", ownerId).maybeSingle();
  if (error || !data?.id) throw new Error("postonce_business_read_failed");
  return String(data.id);
}

export async function tiktokDraftProviderHolder(db: PostOnceDb, ownerId: string, draftId: string): Promise<TikTokProvider | null> {
  const { data, error } = await db.from("draft_tiktok_provider_claims").select("provider")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId).maybeSingle();
  if (error) throw new Error("tiktok_provider_claim_read_failed");
  const provider = data?.provider;
  return provider === "direct" || provider === "postonce" ? provider : null;
}

/**
 * Cancels this draft's PostOnce row, which the database allows only while
 * PostOnce has never received it. A row that may have reached PostOnce is
 * provider-owned, exactly like a direct row TikTok already received.
 */
export async function cancelPostOnceTikTokForDraft(db: PostOnceDb, ownerId: string, draftId: string): Promise<void> {
  const { error } = await db.rpc("cancel_postonce_tiktok_publish_queue_item", { p_owner: ownerId, p_draft: draftId });
  if (error) throw new Error("postonce_tiktok_cancel_failed");
  const { data, error: readError } = await db.from("postonce_tiktok_publish_queue").select("status,first_sent_at,postonce_post_id")
    .eq("owner_user_id", ownerId).eq("draft_id", draftId);
  if (readError) throw new Error("postonce_tiktok_queue_read_failed");
  const rows = (data ?? []) as { status: string; first_sent_at: string | null; postonce_post_id: string | null }[];
  if (rows.some(isProviderOwnedPostOnceRow)) throw new Error("social_draft_provider_owned");
  if (rows.some((row) => PRE_SEND.has(row.status))) throw new Error("social_draft_queue_cancel_not_confirmed");
}

const PRE_SEND = new Set(["scheduled", "waiting_for_media", "needs_declaration", "reconnect_required", "sending"]);
const POSSIBLY_RECEIVED = new Set(["sending", "send_uncertain", "unresolved", "provider_processing", "published"]);

/** A row PostOnce may have received and that may still be (or become) a TikTok post. */
export function isProviderOwnedPostOnceRow(row: { status: string; first_sent_at: string | null; postonce_post_id: string | null }): boolean {
  if (row.status === "failed") return row.postonce_post_id !== null;
  return row.first_sent_at !== null && POSSIBLY_RECEIVED.has(row.status);
}

export interface RoutedTikTokDraft {
  ownerId: string;
  draftId: string;
  contentVersion: number;
  scheduledAt: string;
  title: string;
  consent: { creatorOpenId?: unknown } | null;
  fields: Record<string, unknown> | null;
}

/**
 * Routes ONE approved + scheduled TikTok draft. `syncDirect` and `cancelDirect`
 * are the unchanged direct-queue operations from server-drafts.ts.
 */
export async function routeApprovedTikTokDraft(
  db: PostOnceDb,
  draft: RoutedTikTokDraft,
  config: PostOnceRoutingConfig,
  direct: { sync: () => Promise<void>; cancel: () => Promise<void> },
): Promise<TikTokProvider> {
  const target = tiktokProviderForConsent(draft.consent);
  const holder = await tiktokDraftProviderHolder(db, draft.ownerId, draft.draftId);
  if (holder && holder !== target) {
    // The owner re-consented for the other provider: withdraw the old queue row
    // (refused once that provider may have received it), then release the claim.
    if (holder === "direct") await direct.cancel();
    else await cancelPostOnceTikTokForDraft(db, draft.ownerId, draft.draftId);
    const { data, error } = await db.rpc("release_tiktok_draft_provider", { p_owner: draft.ownerId, p_draft: draft.draftId });
    if (error) throw new Error("tiktok_provider_release_failed");
    if (data !== true) throw new Error("tiktok_provider_switch_blocked");
  }
  if (target === "direct") {
    await direct.sync();
    return "direct";
  }
  if (!Number.isSafeInteger(draft.contentVersion) || draft.contentVersion < 1) throw new Error("social_draft_changed");
  const businessId = await businessIdFor(db, draft.ownerId);
  const idempotencyKey = postOncePostIdempotencyKey(
    { businessId, draftId: draft.draftId, approvedContentVersion: draft.contentVersion }, config.externalIdSecret);
  const { data, error } = await db.rpc("sync_approved_postonce_tiktok_draft", {
    p_owner: draft.ownerId, p_draft: draft.draftId, p_version: draft.contentVersion,
    p_scheduled_at: draft.scheduledAt, p_title: draft.title,
    // The request's exact confirmation, as for the direct queue.
    p_fields: { ...draft.fields, consent: draft.consent },
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw new Error("postonce_tiktok_enqueue_failed");
  // Refused: the approval, schedule or consent changed, the consent names a
  // different PostOnce account than the connected one, the account is not
  // connected, or this approved version may already have reached PostOnce.
  if (data !== true) throw new Error("postonce_tiktok_sync_refused");
  return "postonce";
}
