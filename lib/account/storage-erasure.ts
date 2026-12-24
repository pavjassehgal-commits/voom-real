import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

type Job = { owner_user_id: string; claim: string };
type StoredObject = { bucket_id: string; name: string };
const BATCH = 100;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

async function rpc<T>(db: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error("account_storage_unavailable");
  return data as T;
}

/**
 * Removes the stored files of deleted accounts (migration 0117).
 *
 * Safe to interrupt anywhere: the job stays leased for ten minutes, then the next
 * run lists what is still there and carries on. Whether an account is finished is
 * decided by the database looking for remaining files, not by this worker.
 */
export async function eraseDeletedAccountStorage(db: SupabaseClient, { budgetMs = 200_000, now = Date.now } = {}) {
  const deadline = now() + budgetMs;
  const jobs = (await rpc<Job[] | null>(db, "claim_account_storage_erasures", { p_limit: 5 })) ?? [];
  const summary = { accounts: jobs.length, removed: 0, done: 0, waiting: 0, failed: 0 };
  for (const { owner_user_id: owner, claim } of jobs) {
    let removed = 0, failure: string | null = null;
    try {
      let previous = "";
      while (now() < deadline) {
        const objects = (await rpc<StoredObject[] | null>(db, "account_storage_erasure_objects", { p_owner: owner, p_claim: claim, p_limit: BATCH })) ?? [];
        if (!objects.length) break;
        // Second, independent check of the tenant boundary before anything irreversible.
        if (!UUID.test(owner) || objects.some(({ name }) => !name.startsWith(`${owner}/`) || name.split("/").includes(".."))) {
          failure = "path_outside_owner"; break;
        }
        const listing = JSON.stringify(objects);
        // Storage can answer "fine" and remove nothing; asking again would loop for ever.
        if (listing === previous) { failure = "not_removed"; break; }
        previous = listing;
        for (const bucket of new Set(objects.map((object) => object.bucket_id))) {
          const names = objects.filter((object) => object.bucket_id === bucket).map((object) => object.name);
          const result = await db.storage.from(bucket).remove(names);
          if (result.error) { failure = "storage_refused"; break; }
          removed += result.data?.length ?? 0;
        }
        if (failure) break;
      }
    } catch { failure = "storage_unavailable"; }
    summary.removed += removed;
    // If this write is lost too, the lease expires and the next run resumes.
    const outcome = await rpc<string>(db, "finish_account_storage_erasure", { p_owner: owner, p_claim: claim, p_removed: removed, p_error: failure }).catch(() => "unrecorded");
    if (failure || outcome === "unrecorded" || outcome === "claim_lost") summary.failed++;
    else if (outcome === "done") summary.done++;
    else summary.waiting++;
  }
  return summary;
}
