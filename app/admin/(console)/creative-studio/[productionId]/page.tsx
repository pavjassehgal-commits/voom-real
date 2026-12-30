import { notFound } from "next/navigation";
import { CreativeStudioFilm } from "@/components/admin/CreativeStudioViews";
import { isUuid } from "@/lib/admin/audit";
import { requireAdminConsole } from "@/lib/admin/guards";
import { creativeLabAvailable } from "@/lib/creative/lab/access";
import { loadFilmView } from "@/lib/creative/studio/views";
import { approvePlan, continueFilm, copyFilm, handInFilm, recutFilm, resumeFilm } from "../actions";

export const dynamic = "force-dynamic";
/** One request to the director or a picture can take most of this. */
export const maxDuration = 300;

export default async function CreativeStudioFilmPage({ params }: { params: Promise<{ productionId: string }> }) {
  const { productionId } = await params;
  await requireAdminConsole({ action: "admin.creative_studio.film", operatorOnly: true, ...(isUuid(productionId) ? { targetType: "creative_studio_production", targetId: productionId } : {}) });
  if (!creativeLabAvailable() || !isUuid(productionId)) notFound();
  const view = await loadFilmView(productionId).catch(() => "unavailable" as const);
  if (view === null) notFound();
  return (
    <>
      <title>Film · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <CreativeStudioFilm view={view === "unavailable" ? null : view} continueFilm={continueFilm} approve={approvePlan} resume={resumeFilm} recut={recutFilm} copy={copyFilm} handIn={handInFilm} />
    </>
  );
}
