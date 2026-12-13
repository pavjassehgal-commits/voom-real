import "server-only";
import { cache } from "react";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createClient } from "@/utils/supabase/server";
import { DEFERRED_FEATURES_VISIBLE, NO_DISCOVERY_USAGE, discoveryUsageFrom, type DiscoveryUsage } from "@/lib/voom/feature-visibility";

type UsageClient = { from(table: string): any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Discovery only (never authorization): does this owner already have any
 * Campaigns/Contacts records? Each read is owner-scoped, runs on the caller's
 * RLS client, selects only `id` and stops at one row. Only booleans leave
 * this module. A failed read keeps the feature visible, so an existing user
 * never loses their way to data they own because of a transient error.
 */
export async function readDiscoveryUsage(db: UsageClient, ownerId: string): Promise<DiscoveryUsage> {
  const has = async (table: string, ownerColumn: string) => {
    try {
      const { data, error } = await db.from(table).select("id").eq(ownerColumn, ownerId).limit(1);
      return error ? true : Array.isArray(data) && data.length > 0;
    } catch {
      return true;
    }
  };
  const [campaigns, contacts, audiences] = await Promise.all([
    has("voom_campaigns", "owner_user_id"),
    has("contacts", "owner_id"),
    has("audiences", "owner_id"),
  ]);
  return discoveryUsageFrom({ campaigns, contacts, audiences });
}

/** Per-request usage for the signed-in owner; no reads when the build switch already shows everything. */
export const getDiscoveryUsage = cache(async (): Promise<DiscoveryUsage> => {
  if (DEFERRED_FEATURES_VISIBLE) return { campaigns: true, contacts: true };
  const user = await getCurrentUser();
  if (!user) return NO_DISCOVERY_USAGE;
  return readDiscoveryUsage(await createClient(), user.id);
});
