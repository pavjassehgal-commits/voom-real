import "server-only";

/**
 * What the rest of VOOM must know about PostOnce sends in flight — server-only.
 *
 * - Draft screens: a TikTok draft whose PostOnce row PostOnce may have received
 *   (and that is not final) is shown as provider-owned, exactly like the direct
 *   TikTok queue's states, so editors lock and the asset route refuses.
 * - Storage cleanup: a mara-media object referenced by a PostOnce row that is
 *   sending, uncertain, unresolved or processing is never removed.
 *
 * A database without migration 0095 has no PostOnce table: then no PostOnce
 * row can exist, which is reported truthfully as "none". Every other read
 * error is NOT evidence of absence and fails closed.
 */

// Rows that may still need their media: bound before a send, or possibly received.
const MEDIA_HOLD_STATUSES = ["sending", "send_uncertain", "unresolved", "provider_processing"];

interface Db {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
}

/** PostgreSQL / PostgREST "relation does not exist" (the table was never created here). */
export function isMissingRelationError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "42P01" || code === "PGRST205";
}

/** Queue status the draft, plan and campaign screens show for a draft PostOnce may own. */
export type PostOnceDraftLock = "posting" | "send_uncertain" | "unresolved" | "provider_processing" | "published";

/**
 * Maps a PostOnce row that PostOnce may have received onto a provider-owned
 * queue status (every one locks editing; see isTikTokProviderOwnedQueueStatus):
 *   sending (after the gate) -> "posting" (the request is going out now),
 *   send_uncertain -> "send_uncertain" (outcome unknown; only the identical
 *     request is ever retried),
 *   unresolved -> "unresolved" (outcome unknown; never retried, needs a check),
 *   provider_processing -> "provider_processing" (accepted; NOT published),
 *   published -> "published" (target-proven, migration 0096).
 */
export function postOnceDraftLock(row: { status: unknown; first_sent_at: unknown }): PostOnceDraftLock | null {
  if (row.status === "published") return "published";
  if (row.first_sent_at === null || row.first_sent_at === undefined) return null;
  if (row.status === "provider_processing") return "provider_processing";
  if (row.status === "sending") return "posting";
  if (row.status === "send_uncertain") return "send_uncertain";
  if (row.status === "unresolved") return "unresolved";
  return null;
}

export async function postOnceTikTokDraftLocks(db: Db, ownerId: string, draftIds: string[]): Promise<Map<string, PostOnceDraftLock>> {
  const locks = new Map<string, PostOnceDraftLock>();
  if (draftIds.length === 0) return locks;
  const { data, error } = await db.from("postonce_tiktok_publish_queue").select("draft_id,status,first_sent_at")
    .eq("owner_user_id", ownerId).in("draft_id", draftIds);
  if (error) {
    if (isMissingRelationError(error)) return locks;
    throw new Error("postonce_tiktok_queue_read_failed");
  }
  const rank: Record<PostOnceDraftLock, number> = { posting: 1, send_uncertain: 2, unresolved: 3, provider_processing: 4, published: 5 };
  for (const row of (data ?? []) as { draft_id: unknown; status: unknown; first_sent_at: unknown }[]) {
    const lock = postOnceDraftLock(row);
    const id = String(row.draft_id);
    const current = locks.get(id);
    if (lock && (!current || rank[lock] > rank[current])) locks.set(id, lock);
  }
  return locks;
}

/**
 * Drafts with any live (not cancelled) PostOnce row, the way every other
 * publish queue protects its drafts from plan reconciliation. A database
 * without the PostOnce table has none; any other read error throws.
 */
export async function postOnceTikTokQueuedDraftIds(db: Db, ownerId: string, draftIds: string[]): Promise<Set<string>> {
  const ids = new Set<string>();
  if (draftIds.length === 0) return ids;
  const { data, error } = await db.from("postonce_tiktok_publish_queue").select("draft_id,status")
    .eq("owner_user_id", ownerId).in("draft_id", draftIds);
  if (error) {
    if (isMissingRelationError(error)) return ids;
    throw new Error("postonce_tiktok_queue_read_failed");
  }
  for (const row of (data ?? []) as { draft_id: unknown; status: unknown }[]) {
    if (row.status !== "cancelled") ids.add(String(row.draft_id));
  }
  return ids;
}

/** Exact count of PostOnce rows that may still need this object; null if unknown. */
export async function countPostOnceMediaHolds(db: Db, ownerId: string, storagePath: string): Promise<number | null> {
  try {
    const { count, error } = await db.from("postonce_tiktok_publish_queue")
      .select("id", { count: "exact", head: true })
      .eq("owner_user_id", ownerId).eq("media_storage_path", storagePath).in("status", MEDIA_HOLD_STATUSES);
    if (error) return isMissingRelationError(error) ? 0 : null;
    return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
  } catch {
    // A thrown read is not evidence of absence: keep the object.
    return null;
  }
}

/** Display state plus sanitized, non-secret execution metadata for a draft's winning PostOnce row. */
export interface PostOnceDraftDetail {
  status: string;
  rawStatus: string;
  failureCode: string | null;
  platformPostRef: string | null;
  platformPostUrl: string | null;
  targetStatus: string | null;
  scheduledAt: string | null;
  publishedAt: string | null;
}

function isUndefinedColumnError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "42703";
}

/** Display state is broader than an editing lock. Only the current content
 * version supplies unsent/terminal states; any provider-owned row still wins.
 * Never mix a stale PostOnce attempt into a newer Direct Post approval.
 */
export async function postOnceTikTokDraftDetails(db: Db, ownerId: string, draftIds: string[]): Promise<Map<string, PostOnceDraftDetail>> {
  const details = new Map<string, PostOnceDraftDetail>();
  if (!draftIds.length) return details;
  let result = await db.from("postonce_tiktok_publish_queue")
    .select("draft_id,status,first_sent_at,approved_content_version,failure_code,platform_post_ref,platform_post_url,postonce_target_status,scheduled_at,published_at")
    .eq("owner_user_id", ownerId).in("draft_id", draftIds);
  if (result.error && isUndefinedColumnError(result.error)) {
    // Pre-0096 schemas lack platform_post_url / postonce_target_status.
    result = await db.from("postonce_tiktok_publish_queue")
      .select("draft_id,status,first_sent_at,approved_content_version,failure_code,platform_post_ref,scheduled_at,published_at")
      .eq("owner_user_id", ownerId).in("draft_id", draftIds);
  }
  const { data, error } = result;
  if (error) {
    if (isMissingRelationError(error)) return details;
    throw new Error("postonce_tiktok_queue_read_failed");
  }
  if (!data?.length) return details;
  const drafts = await db.from("mara_drafts").select("id,content_version")
    .eq("owner_user_id", ownerId).in("id", draftIds);
  if (drafts.error) throw new Error("postonce_tiktok_queue_read_failed");
  const versions = new Map((drafts.data ?? []).map((d: {id: string; content_version: number}) => [String(d.id), Number(d.content_version)]));
  const rank: Record<string, number> = { posting: 1, send_uncertain: 2, unresolved: 3, provider_processing: 4, published: 5 };
  const toDetail = (row: Record<string, unknown>, status: string): PostOnceDraftDetail => ({
    status,
    rawStatus: String(row.status ?? status),
    failureCode: typeof row.failure_code === "string" && row.failure_code ? row.failure_code : null,
    platformPostRef: typeof row.platform_post_ref === "string" && row.platform_post_ref ? row.platform_post_ref : null,
    platformPostUrl: typeof row.platform_post_url === "string" && row.platform_post_url ? row.platform_post_url : null,
    targetStatus: typeof row.postonce_target_status === "string" && row.postonce_target_status ? row.postonce_target_status : null,
    scheduledAt: typeof row.scheduled_at === "string" && row.scheduled_at ? row.scheduled_at : null,
    publishedAt: typeof row.published_at === "string" && row.published_at ? row.published_at : null,
  });
  for (const row of data) {
    const id = String(row.draft_id), lock = postOnceDraftLock(row), current = details.get(id)?.status;
    if (lock) {
      if (!current || (rank[lock] ?? 0) > (rank[current] ?? 0)) details.set(id, toDetail(row, lock));
    } else if (!rank[current ?? ""] && Number(row.approved_content_version) === versions.get(id)) {
      const status = row.status === "sending" ? "scheduled" : row.status === "reconnect_required" ? "permission_required" : row.status;
      if (["scheduled", "waiting_for_media", "needs_declaration", "permission_required", "failed", "cancelled"].includes(status)) {
        details.set(id, toDetail(row, status));
      }
    }
  }
  return details;
}

export async function postOnceTikTokDraftStates(db: Db, ownerId: string, draftIds: string[]): Promise<Map<string, string>> {
  const details = await postOnceTikTokDraftDetails(db, ownerId, draftIds);
  const states = new Map<string, string>();
  for (const [id, detail] of details) states.set(id, detail.status);
  return states;
}

export { postOnceFailureMessage, safeTikTokPostUrl } from "./failure-copy";

async function resolveOwnerBusinessId(
  db: Db,
  ownerId: string,
  businessId?: string | null,
): Promise<{ status: "ok"; id: string } | { status: "missing" } | { status: "error" }> {
  if (typeof businessId === "string" && businessId) return { status: "ok", id: businessId };
  try {
    const { data, error } = await db
      .from("businesses")
      .select("id")
      .eq("owner_user_id", ownerId)
      .maybeSingle();
    if (error) return { status: "error" };
    return typeof data?.id === "string" && data.id ? { status: "ok", id: data.id } : { status: "missing" };
  } catch {
    return { status: "error" };
  }
}

/**
 * Read-only check for whether a specific workspace has an active (non-revoked)
 * PostOnce TikTok release row (migrations 0105/0106) matching the owner and a
 * valid daily send limit (1–10). Mirrors `readPostOnceBusinessRelease` in
 * `pilot.ts` without importing any sending code, and fails closed.
 */
export async function hasPostOnceTikTokRelease(
  db: Db,
  ownerId: string,
  enabled: boolean,
  businessId?: string | null,
): Promise<boolean> {
  if (!enabled) return false;
  try {
    const biz = await resolveOwnerBusinessId(db, ownerId, businessId);
    if (biz.status !== "ok") return false;
    const { data, error } = await db
      .from("postonce_tiktok_business_releases")
      .select("business_id,owner_user_id,daily_send_limit,revoked_at")
      .eq("business_id", biz.id)
      .eq("owner_user_id", ownerId)
      .is("revoked_at", null)
      .maybeSingle();
    if (error || !data || data.revoked_at !== null) return false;
    if (String(data.owner_user_id) !== ownerId || String(data.business_id) !== biz.id) return false;
    const limit = Number(data.daily_send_limit);
    return Number.isInteger(limit) && limit >= 1 && limit <= 10;
  } catch {
    return false;
  }
}

export type PostOnceConnectionSummary =
  | { state: "unavailable" }
  | { state: "connected"; username: string | null; businessId: string }
  | { state: "reconnect_required"; username: string | null; businessId: string }
  | { state: "inactive"; username: string | null; businessId: string }
  | { state: "not_connected" }
  | { state: "unreadable" };

/**
 * Sanitized owner- and business-scoped PostOnce TikTok connection summary for
 * Channels, Home, Plan and schedule reads. Returns `unavailable` without
 * touching the DB when PostOnce is off, cross-checks the active 0105/0106
 * release (returning `inactive` if a connected row's release is absent or
 * revoked), and never selects credential/account-id columns.
 */
export async function readPostOnceTikTokSummary(
  db: Db,
  ownerId: string,
  enabled: boolean,
  businessId?: string | null,
): Promise<PostOnceConnectionSummary> {
  if (!enabled) return { state: "unavailable" };
  try {
    const biz = await resolveOwnerBusinessId(db, ownerId, businessId);
    if (biz.status === "error") return { state: "unreadable" };
    if (biz.status === "missing") return { state: "unavailable" };
    const { data, error } = await db
      .from("postonce_tiktok_connections")
      .select("business_id,status,username")
      .eq("owner_user_id", ownerId)
      .maybeSingle();
    if (error) return isMissingRelationError(error) ? { state: "not_connected" } : { state: "unreadable" };
    if (!data) return { state: "not_connected" };
    if (typeof data.business_id === "string" && data.business_id !== biz.id) return { state: "not_connected" };
    const status = typeof data.status === "string" ? data.status : "";
    const username = typeof data.username === "string" && data.username.trim() ? data.username.trim().replace(/^@+/, "") : null;
    if (status !== "connected" && status !== "reconnect_required") return { state: "not_connected" };
    // The release decides only what a connection may do, so it is read only for one.
    const released = await hasPostOnceTikTokRelease(db, ownerId, true, biz.id);
    if (status === "connected") {
      return released ? { state: "connected", username, businessId: biz.id } : { state: "inactive", username, businessId: biz.id };
    }
    return released ? { state: "reconnect_required", username, businessId: biz.id } : { state: "inactive", username, businessId: biz.id };
  } catch {
    return { state: "unreadable" };
  }
}
