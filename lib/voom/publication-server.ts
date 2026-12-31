import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { businessMarkets, publicationContext, type PublicationContext } from "./publication";

/**
 * The publication moment for one piece of the owner's content. A failed read
 * returns null: the writing goes ahead without a date rather than with a wrong one.
 */
export async function loadPublicationContext(
  admin: SupabaseClient,
  ownerId: string,
  input: { publishAt?: string | null; businessWords: readonly (string | null | undefined)[]; now?: Date },
): Promise<PublicationContext | null> {
  try {
    const { data, error } = await admin.from("businesses").select("timezone").eq("owner_user_id", ownerId).maybeSingle();
    if (error || !data) return null;
    return publicationContext({
      publishAt: input.publishAt, now: input.now ?? new Date(),
      timeZone: (data as { timezone?: string | null }).timezone, markets: businessMarkets(...input.businessWords),
    });
  } catch {
    return null;
  }
}
