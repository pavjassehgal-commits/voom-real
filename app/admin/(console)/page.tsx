import { adminSection } from "@/components/admin/sections";
import { OverviewView, SourceUnavailableView } from "@/components/admin/views";
import { parseWindow, reportWindow, requestNow } from "@/lib/admin/data/common";
import { getOverviewReport } from "@/lib/admin/data/overview";
import { defaultReportSource } from "@/lib/admin/data/source";
import { requireAdminConsole } from "@/lib/admin/guards";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminOverviewPage({ searchParams }: { searchParams: SearchParams }) {
  const windowKey = parseWindow((await searchParams).window);
  // Re-authorize at the page itself; the layout check alone is not sufficient.
  const session = await requireAdminConsole({ action: adminSection("overview").action, metadata: { window: windowKey } });

  const nowMs = requestNow();
  let source;
  try {
    source = defaultReportSource();
  } catch {
    return <SourceUnavailableView sectionKey="overview" />;
  }
  const report = await getOverviewReport(source, reportWindow(windowKey, nowMs), nowMs);
  return (
    <>
      <title>Overview · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <OverviewView report={report} nowMs={nowMs} viewer={{ role: session.role, mfaVerifiedAt: session.mfaVerifiedAt.toISOString() }} />
    </>
  );
}
