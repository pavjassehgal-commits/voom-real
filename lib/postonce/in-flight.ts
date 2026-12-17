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

/** Display state is broader than an editing lock. Only the current content
 * version supplies unsent/terminal states; any provider-owned row still wins.
 * Never mix a stale PostOnce attempt into a newer Direct Post approval.
 */
export async function postOnceTikTokDraftStates(db: Db, ownerId: string, draftIds: string[]): Promise<Map<string, string>> {
  const states = new Map<string, string>();
  if (!draftIds.length) return states;
  const { data, error } = await db.from("postonce_tiktok_publish_queue")
    .select("draft_id,status,first_sent_at,approved_content_version")
    .eq("owner_user_id", ownerId).in("draft_id", draftIds);
  if (error) {
    if (isMissingRelationError(error)) return states;
    throw new Error("postonce_tiktok_queue_read_failed");
  }
  if (!data?.length) return states;
  const drafts = await db.from("mara_drafts").select("id,content_version")
    .eq("owner_user_id", ownerId).in("id", draftIds);
  if (drafts.error) throw new Error("postonce_tiktok_queue_read_failed");
  const versions = new Map((drafts.data ?? []).map((d: {id: string; content_version: number}) => [String(d.id), Number(d.content_version)]));
  const rank: Record<string, number> = { posting: 1, send_uncertain: 2, unresolved: 3, provider_processing: 4, published: 5 };
  for (const row of data) {
    const id = String(row.draft_id), lock = postOnceDraftLock(row), current = states.get(id);
    if (lock) {
      if (!current || (rank[lock] ?? 0) > (rank[current] ?? 0)) states.set(id, lock);
    } else if (!rank[current ?? ""] && Number(row.approved_content_version) === versions.get(id)) {
      const status = row.status === "sending" ? "scheduled" : row.status === "reconnect_required" ? "permission_required" : row.status;
      if (["scheduled", "waiting_for_media", "needs_declaration", "permission_required", "failed", "cancelled"].includes(status)) states.set(id, status);
    }
  }
  return states;
}
