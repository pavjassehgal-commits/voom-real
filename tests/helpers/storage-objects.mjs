/** Supabase Storage over a real `storage.objects` table, as the hosted service keeps it. */
export const STORAGE_OBJECTS = `create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text not null,name text not null,unique(bucket_id,name));`;
export function objectStorage(q, hooks = {}) {
  return { from: (bucket) => ({
    async remove(names) {
      const verdict = await hooks.beforeRemove?.(bucket, names);
      if (verdict === "refuse") return { data: null, error: { message: "simulated outage" } };
      if (verdict === "ignore") return { data: [], error: null };
      const data = await q("delete from storage.objects where bucket_id=$1 and name=any($2::text[]) returning name", [bucket, names]);
      if (verdict === "lose-reply") throw new TypeError("fetch failed");
      return { data, error: null };
    },
  }) };
}
