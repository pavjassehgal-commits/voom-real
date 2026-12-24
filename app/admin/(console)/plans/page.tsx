import { adminSection } from "@/components/admin/sections";
import { PlansView, SourceUnavailableView } from "@/components/admin/views";
import { parseWindow, reportWindow, requestNow } from "@/lib/admin/data/common";
import { getPlansReport } from "@/lib/admin/data/plans";
import { defaultReportSource } from "@/lib/admin/data/source";
import { requireAdminConsole } from "@/lib/admin/guards";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminPlansPage({ searchParams }: { searchParams: SearchParams }) {
  const windowKey = parseWindow((await searchParams).window);
  // Re-authorize at the page itself; the layout check alone is not sufficient.
  await requireAdminConsole({ action: adminSection("plans").action, metadata: { window: windowKey } });

  const nowMs = requestNow();
  let source;
  try {
    source = defaultReportSource();
  } catch {
    return <SourceUnavailableView sectionKey="plans" />;
  }
  const report = await getPlansReport(source, reportWindow(windowKey, nowMs), nowMs);
  return (
    <>
      <title>Plans & Credits · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <PlansView report={report} />
    </>
  );
}
