import Link from "next/link";
import { notFound } from "next/navigation";
import { FilmStart } from "@/components/voom/films/FilmStart";
import { Badge, PageHeader } from "@/components/voom/redesign/ui";
import { accessOf, customerDeps } from "@/lib/creative/studio/customer";
import { filmsForCustomers } from "@/lib/creative/studio/flags";
import { loadFilmsHome, type FilmStep } from "@/lib/creative/studio/customer-views";
import { POST_ID, postState, readPost } from "@/lib/creative/studio/post";
import { getCurrentUser } from "@/lib/voom/server-data";

export const dynamic = "force-dynamic";
const STATE: Record<FilmStep, [string, string]> = { planning: ["Planning", "t-brand"], approve: ["Waiting for you", "t-amber"], filming: ["Filming", "t-brand"], checking: ["Being checked", "t-brand"], finishing: ["Being finished", "t-brand"], done: ["In your drafts", "t-green"], ended: ["Not made", "t-grey"] };

/** Create · Films. Hidden, like every route behind it, unless films for customers are switched on. */
export default async function FilmsPage({ searchParams }: { searchParams?: Promise<{ post?: string | string[] }> }) {
  if (!filmsForCustomers()) notFound();
  const user = await getCurrentUser(); if (!user) return null;
  const deps = customerDeps(user.id); if (await accessOf(deps) === "off") notFound();
  const asked = (await searchParams)?.post, wanted = typeof asked === "string" && POST_ID.test(asked) ? asked : null;
  const [home, planned] = await Promise.all([loadFilmsHome(deps), wanted ? postState(deps.admin, user.id, wanted).then(async (state) => (state.open ? { id: wanted, title: (await readPost(deps.admin, user.id, wanted)).brief.title } : null)) : null]);
  return (
    <div className="mx-auto min-w-0 max-w-[760px] pb-24">
      <PageHeader title="Make a film" subtitle={`MARA directs a short vertical film for your business. You have ${home.credits} credits.`} />
      {home.paused ? <p role="status" className="voom-card p-5 text-[14.5px] text-text-2">Films are paused for the moment. Films you started wait here, and drafts you already have aren&apos;t affected.</p> : <>{wanted && !planned && <p role="status" className="voom-card mb-4 p-5 text-[14.5px] text-text-2">That post can&apos;t take a new film any more. A film you ask for here becomes a draft of its own.</p>}<FilmStart home={home} post={planned ?? undefined} /></>}
      {home.films.length > 0 && <section className="mt-8"><h2 className="mb-2 text-[17px] font-semibold">Your films</h2><ul className="voom-card divide-y divide-line">{home.films.map((film) => <li key={film.id}><Link href={`/app/films/${film.id}`} className="flex min-h-14 items-center justify-between gap-3 px-5 py-3 text-[14.5px] transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"><span className="min-w-0 truncate font-semibold">{film.title}</span><Badge tone={STATE[film.step][1]}>{STATE[film.step][0]}</Badge></Link></li>)}</ul></section>}
    </div>
  );
}
