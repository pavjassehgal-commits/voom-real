import "server-only";

import { createClient } from "@/utils/supabase/server";
import { getCurrentUser } from "@/lib/voom/server-data";
import { resolveAudienceContacts } from "./server-data";
import type { AudienceRecord, ContactRecord } from "./types";

export interface ContactsSummary {
  total: number;
  emailSubscribers: number;
  unsubscribed: number;
  unknownConsent: number;
}

export interface ContactsLoadResult {
  userId: string;
  contacts: ContactRecord[];
  audiences: AudienceRecord[];
  audienceSizes: Record<string, number>;
  summary: ContactsSummary;
}

/**
 * Load all data the /app/contacts page needs in one server-side round trip.
 * Owner-scoped via auth.uid(). Returns null if there is no session.
 */
export async function loadContactsPage(): Promise<ContactsLoadResult | null> {
  const user = await getCurrentUser();
  if (!user) return null;

  const db = await createClient();

  // Pull up to 500 contacts and 200 audiences for the workspace.
  // The owner-scoping here is the same predicate that RLS uses; doing it
  // explicitly in the query keeps the payload small and predictable.
  const count = (status?: ContactRecord["email_status"]) => {
    const query = db.from("contacts").select("id", { count: "exact", head: true }).eq("owner_id", user.id);
    return status ? query.eq("email_status", status) : query;
  };
  const [contactsRes, audiencesRes, ...counts] = await Promise.all([
    db
      .from("contacts")
      .select("*")
      .eq("owner_id", user.id)
      .order("created_at", { ascending: false })
      .limit(500),
    db
      .from("audiences")
      .select("*")
      .eq("owner_id", user.id)
      .order("created_at", { ascending: false })
      .limit(200),
    // The totals describe every contact, not only the ones loaded above.
    count(), count("subscribed"), count("unsubscribed"), count("unknown"),
  ]);
  // "Could not read" must never look like "you have none".
  if (contactsRes.error || audiencesRes.error || counts.some((result) => result.error || typeof result.count !== "number")) throw new Error("contacts_unavailable");

  const contacts = (contactsRes.data ?? []) as ContactRecord[];
  const audiences = (audiencesRes.data ?? []) as AudienceRecord[];

  const [total, emailSubscribers, unsubscribed, unknownConsent] = counts.map((result) => result.count as number);
  const summary: ContactsSummary = { total, emailSubscribers, unsubscribed, unknownConsent };

  // Audience sizes — reuse resolveAudienceContacts so we never duplicate
  // the eligibility rules in UI code. We run them in parallel for speed.
  const audienceSizes: Record<string, number> = {};
  await Promise.all(
    audiences.map(async (audience) => {
      const result = await resolveAudienceContacts(db, user.id, audience.id);
      audienceSizes[audience.id] = result.ok ? result.data.length : 0;
    }),
  );

  return { userId: user.id, contacts, audiences, audienceSizes, summary };
}
