import { adminSection } from "@/components/admin/sections";
import { PublishingView, SourceUnavailableView } from "@/components/admin/views";
import { parseWindow, reportWindow, requestNow } from "@/lib/admin/data/common";
import { getPublishingReport } from "@/lib/admin/data/publishing";
import { defaultReportSource } from "@/lib/admin/data/source";
import { requireAdminConsole } from "@/lib/admin/guards";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminPublishingPage({ searchParams }: { searchParams: SearchParams }) {
  const windowKey = parseWindow((await searchParams).window);
  // Re-authorize at the page itself; the layout check alone is not sufficient.
  await requireAdminConsole({ action: adminSection("publishing").action, metadata: { window: windowKey } });

  const nowMs = requestNow();
  let source;
  try {
    source = defaultReportSource();
  } catch {
    return <SourceUnavailableView sectionKey="publishing" />;
  }
  const report = await getPublishingReport(source, reportWindow(windowKey, nowMs), nowMs);
  return (
    <>
      <title>Publishing Monitor · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <PublishingView report={report} nowMs={nowMs} />
    </>
  );
}
