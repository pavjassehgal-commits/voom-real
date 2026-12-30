import { notFound } from "next/navigation";
import { FilmView } from "@/components/voom/films/FilmView";
import { accessOf, customerDeps } from "@/lib/creative/studio/customer";
import { filmsForCustomers } from "@/lib/creative/studio/flags";
import { FILM_ID } from "@/lib/creative/studio/customer-request";
import { loadFilm } from "@/lib/creative/studio/customer-views";
import { getCurrentUser } from "@/lib/voom/server-data";

export const dynamic = "force-dynamic";

export default async function FilmPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params; if (!filmsForCustomers() || !FILM_ID.test(id)) notFound();
  const user = await getCurrentUser(); if (!user) return null;
  const deps = customerDeps(user.id); if (await accessOf(deps) === "off") notFound();
  const film = await loadFilm(deps, id); if (!film) notFound();
  return <FilmView key={film.id} first={film} />;
}
