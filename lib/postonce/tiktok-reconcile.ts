import "server-only";

import type { PostOnceDb } from "./tiktok-routing.ts";
import type { PostOnceTikTokPostTarget, PostOnceTikTokSender } from "./tiktok-sender.ts";

/**
 * PostOnce TikTok status reconciliation — server-only, NOT scheduled anywhere.
 * Requires migration 0096 (record_postonce_tiktok_target_outcome).
 *
 * Proof of publication is the status of OUR TikTok target — the one target for
 * the exact PostOnce account the owner consented to for this row
 * (postonce_account_id, bound at queue time to the connected account) — never
 * the overall post status and never "the first target". If PostOnce returns no
 * target for that account, or more than one, the row is left untouched and the
 * refusal is reported. The raw target status is handed to the database, which
 * alone decides its meaning from PostOnce's confirmed vocabulary
 * (pending/scheduled/processing/submitted -> still processing; published ->
 * published, including private posts with no TikTok id or URL;
 * failed/skipped/cancelled -> failed). Anything else changes nothing.
 *
 * Two bounded passes:
 *   1. accepted posts still provider_processing;
 *   2. recently published non-private posts with no TikTok reference yet, so a
 *      public id/URL that arrives later (PostOnce: up to ~24h) is attached once.
 *      The database validates it and refuses a different one.
 *
 * 'unresolved' and every other status are not touched. Ownership, approval
 * version, cancellation, Pause all and cross-provider exclusivity stay
 * enforced by the database functions this calls.
 */

export type PostOnceReconcileRefusal = "post_mismatch" | "target_missing" | "target_ambiguous";

export interface PostOnceReconcileResult {
  ran: boolean;
  reason?: "sending_disabled";
  checked: number;
  /** Row id -> status returned by the database. */
  states: Record<string, string>;
  /** Row id -> why the provider answer was not applied (row unchanged). */
  refused: Record<string, PostOnceReconcileRefusal>;
  errors: number;
}

export type PostOnceQueueRowRef = { id: string; owner_user_id: string; postonce_account_id: string; postonce_post_id: string };

const POST_ID = /^[!-~]{1,200}$/;
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const RAW = /^[A-Za-z0-9_.:-]{1,64}$/;
/** PostOnce says a public reference can follow publication by up to ~24h. */
export const POSTONCE_LATE_REFERENCE_WINDOW_MS = 26 * 60 * 60 * 1000;
const COLUMNS = "id,owner_user_id,postonce_account_id,postonce_post_id";
const NON_PRIVATE = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR"];

const str = (value: unknown, re?: RegExp) =>
  typeof value === "string" && (!re || re.test(value)) ? value : null;

/** The single target for this row's consented account, or why there is none. */
export function selectPostOnceTarget(
  targets: unknown,
  accountId: string,
): { target: PostOnceTikTokPostTarget } | { refusal: "target_missing" | "target_ambiguous" } {
  if (!Array.isArray(targets)) return { refusal: "target_missing" };
  const matches = targets.filter((t) => t && typeof t === "object" && (t as { accountId?: unknown }).accountId === accountId);
  if (matches.length === 0) return { refusal: "target_missing" };
  if (matches.length > 1) return { refusal: "target_ambiguous" };
  return { target: matches[0] as PostOnceTikTokPostTarget };
}

export type PostOnceRowReconcileResult =
  | { state: string }
  | { refusal: PostOnceReconcileRefusal }
  | { error: "provider_unavailable" | "record_failed" };

/**
 * Reconciles ONE queue row from a fresh read of its PostOnce post (also used by
 * the signed webhook, which never trusts its own payload as proof). Applies
 * only the target for the row's consented account; never throws.
 */
export async function reconcilePostOnceTikTokRow({
  db, reader, row,
}: { db: PostOnceDb; reader: Pick<PostOnceTikTokSender, "getPost">; row: PostOnceQueueRowRef }): Promise<PostOnceRowReconcileResult> {
  let status;
  try {
    status = await reader.getPost({ accountId: row.postonce_account_id, postId: row.postonce_post_id });
  } catch {
    return { error: "provider_unavailable" };
  }
  // A response about any other post is ignored, never applied to this row.
  if (!status || status.postId !== row.postonce_post_id || !POST_ID.test(status.postId)) return { refusal: "post_mismatch" };
  if (!ACCOUNT_ID.test(row.postonce_account_id)) return { refusal: "target_missing" };
  const picked = selectPostOnceTarget(status.targets, row.postonce_account_id);
  if ("refusal" in picked) return { refusal: picked.refusal };
  const { target } = picked;
  try {
    const { data: next, error } = await db.rpc("record_postonce_tiktok_target_outcome", {
      p_id: row.id, p_owner: row.owner_user_id, p_post_id: row.postonce_post_id,
      p_target_account_id: target.accountId,
      p_target_status: str(target.status, RAW),
      p_post_status: str(status.rawStatus, RAW),
      p_platform_post_id: str(target.platformPostId),
      p_platform_post_url: str(target.platformPostUrl),
      p_failure_code: null,
    });
    if (error) return { error: "record_failed" };
    return { state: String(next) };
  } catch {
    return { error: "record_failed" };
  }
}

export async function reconcilePostOnceTikTokPosts({
  db, sender, limit = 20, now = new Date(),
}: { db: PostOnceDb; sender: PostOnceTikTokSender | null; limit?: number; now?: Date }): Promise<PostOnceReconcileResult> {
  const empty = { checked: 0, states: {}, refused: {}, errors: 0 };
  if (!sender) return { ran: false, reason: "sending_disabled", ...empty };
  const bound = Math.min(Math.max(1, Math.floor(limit)), 100);

  const processing = await db.from("postonce_tiktok_publish_queue").select(COLUMNS)
    .eq("status", "provider_processing")
    .order("last_provider_check_at", { ascending: true })
    .limit(bound);
  if (processing.error) throw new Error("postonce_tiktok_reconcile_read_failed");
  const late = await db.from("postonce_tiktok_publish_queue").select(COLUMNS)
    .eq("status", "published")
    .is("platform_ref_recorded_at", null)
    .in("privacy_level", NON_PRIVATE)
    .gte("published_at", new Date(now.getTime() - POSTONCE_LATE_REFERENCE_WINDOW_MS).toISOString())
    .order("published_at", { ascending: true })
    .limit(bound);
  if (late.error) throw new Error("postonce_tiktok_reconcile_read_failed");

  const rows = [...((processing.data ?? []) as PostOnceQueueRowRef[]), ...((late.data ?? []) as PostOnceQueueRowRef[])];
  const states: Record<string, string> = {};
  const refused: Record<string, PostOnceReconcileRefusal> = {};
  let errors = 0;
  for (const row of rows) {
    const result = await reconcilePostOnceTikTokRow({ db, reader: sender, row });
    if ("state" in result) states[row.id] = result.state;
    else { errors++; if ("refusal" in result) refused[row.id] = result.refusal; }
  }
  return { ran: true, checked: rows.length, states, refused, errors };
}
