import { adminSection } from "@/components/admin/sections";
import { MaraView, SourceUnavailableView } from "@/components/admin/views";
import { parseWindow, reportWindow, requestNow } from "@/lib/admin/data/common";
import { getMaraReport } from "@/lib/admin/data/mara";
import { defaultReportSource } from "@/lib/admin/data/source";
import { requireAdminConsole } from "@/lib/admin/guards";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminMaraPage({ searchParams }: { searchParams: SearchParams }) {
  const windowKey = parseWindow((await searchParams).window);
  // Re-authorize at the page itself; the layout check alone is not sufficient.
  await requireAdminConsole({ action: adminSection("mara").action, metadata: { window: windowKey } });

  const nowMs = requestNow();
  let source;
  try {
    source = defaultReportSource();
  } catch {
    return <SourceUnavailableView sectionKey="mara" />;
  }
  const report = await getMaraReport(source, reportWindow(windowKey, nowMs), nowMs);
  return (
    <>
      <title>MARA Monitor · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <MaraView report={report} nowMs={nowMs} />
    </>
  );
}
