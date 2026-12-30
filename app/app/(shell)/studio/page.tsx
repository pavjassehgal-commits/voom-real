import Link from "next/link";
import { MakeOnePost } from "@/components/voom/create/MakeOnePost";
import { BTN } from "@/components/voom/redesign/ui";
import { offersFilms } from "@/lib/creative/studio/customer-request";
import { initialOneOffKind, unavailableOneOffChannel } from "@/lib/voom/create/one-off";
import { getCurrentUser } from "@/lib/voom/server-data";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Create · Make one post (Track A8a, blueprint "Create a post outside the plan").
 *
 * The only server read is whether this owner already has a YouTube connection,
 * which decides whether YouTube is offered (the accepted Wave 2.2 visibility
 * rule). It reads the owner's own row id under their RLS session — never tokens
 * — and fails closed by hiding YouTube. Drafts are created by the existing
 * routes from the client and edited in the existing UnifiedEditor.
 */
export default async function CreatePage({ searchParams }: { searchParams: Promise<{ kind?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) return null;
  const db = await createClient();
  const { data, error } = await db.from("youtube_connections").select("owner_user_id").eq("owner_user_id", user.id).maybeSingle();
  const youtube = !error && Boolean(data);
  const { kind } = await searchParams;
  const form = <MakeOnePost youtube={youtube} initialKind={initialOneOffKind(kind, { youtube })} unavailable={unavailableOneOffChannel(kind, { youtube })} />;
  if (!(await offersFilms(user.id))) return form;
  return (
    <>
      <p className="voom-card mx-auto mb-5 flex max-w-[720px] flex-wrap items-center gap-x-4 gap-y-2 p-4 text-[14.5px] text-text-2">
        <span className="min-w-0 flex-1">Want more than one shot? MARA can direct a short film for your business.</span>
        <Link href="/app/films" className={BTN.outline}>Make a film</Link>
      </p>
      {form}
    </>
  );
}
