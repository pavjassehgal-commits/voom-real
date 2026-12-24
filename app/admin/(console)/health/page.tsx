import { adminSection } from "@/components/admin/sections";
import { HealthView, SourceUnavailableView } from "@/components/admin/views";
import { parseWindow, reportWindow, requestNow } from "@/lib/admin/data/common";
import { getHealthReport } from "@/lib/admin/data/health";
import { defaultReportSource } from "@/lib/admin/data/source";
import { requireAdminConsole } from "@/lib/admin/guards";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminHealthPage({ searchParams }: { searchParams: SearchParams }) {
  const windowKey = parseWindow((await searchParams).window);
  // Re-authorize at the page itself; the layout check alone is not sufficient.
  await requireAdminConsole({ action: adminSection("health").action, metadata: { window: windowKey } });

  const nowMs = requestNow();
  let source;
  try {
    source = defaultReportSource();
  } catch {
    return <SourceUnavailableView sectionKey="health" />;
  }
  const report = await getHealthReport(source, reportWindow(windowKey, nowMs), nowMs);
  return (
    <>
      <title>System Health · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <HealthView report={report} nowMs={nowMs} />
    </>
  );
}
