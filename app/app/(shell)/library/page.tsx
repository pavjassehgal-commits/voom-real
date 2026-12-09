import { LibraryViewSwitch } from "@/components/voom/content/LibraryViewSwitch";
import { libraryView } from "@/lib/voom/library-view";
import CalendarPage from "../calendar/page";
import ContentPage from "../content/page";

export const dynamic = "force-dynamic";

/**
 * Track A8b — one Library (blueprint: "Library holds Calendar and Content").
 * One destination with two views of the same owner's posts: the content list
 * and the Calendar. Both reuse the existing owner-scoped loaders, editors and
 * safeguards unchanged; legacy `/app/content` and `/app/calendar` keep working.
 */
export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ tab?: string; view?: string | string[] }> }) {
  const params = await searchParams;
  const view = libraryView(params.view);
  return (
    <>
      <LibraryViewSwitch view={view} />
      {view === "calendar" ? <CalendarPage /> : <ContentPage searchParams={Promise.resolve({ tab: params.tab })} />}
    </>
  );
}
