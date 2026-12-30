import { notFound } from "next/navigation";
import { CreativeStudioHome } from "@/components/admin/CreativeStudioViews";
import { requireAdminConsole } from "@/lib/admin/guards";
import { studioAvailable } from "@/lib/creative/lab/access";
import { loadStudioHome } from "@/lib/creative/studio/views";
import { closeBudget, giveFilms, openBudget, restartStudio, startFilm, stopStudio, takeFilms } from "./actions";

export const dynamic = "force-dynamic";

export default async function CreativeStudioPage() {
  await requireAdminConsole({ action: "admin.creative_studio.view", operatorOnly: true });
  if (!studioAvailable()) notFound();
  return (
    <>
      <title>Creative Studio · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <CreativeStudioHome home={await loadStudioHome().catch(() => null)} start={startFilm} control={{ stop: stopStudio, restart: restartStudio, give: giveFilms, take: takeFilms, open: openBudget, close: closeBudget }} />
    </>
  );
}
