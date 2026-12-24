import { adminSection } from "@/components/admin/sections";
import { SourceUnavailableView, UsersView } from "@/components/admin/views";
import { requestNow } from "@/lib/admin/data/common";
import { DIRECTORY_PAGE_SIZE, getBusinessDirectory, parsePage, parseSearch } from "@/lib/admin/data/directory";
import { defaultReportSource } from "@/lib/admin/data/source";
import { requireAdminConsole } from "@/lib/admin/guards";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminUsersPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const page = parsePage(params.page);
  const search = parseSearch(params.q);
  // Directory access is audited with the page and whether a search was used — never the search text.
  await requireAdminConsole({
    action: adminSection("users").action,
    metadata: { page, page_size: DIRECTORY_PAGE_SIZE, search_applied: search !== null },
  });

  let source;
  try {
    source = defaultReportSource();
  } catch {
    return <SourceUnavailableView sectionKey="users" />;
  }
  const directory = await getBusinessDirectory(source, { page, search, nowMs: requestNow() });
  return (
    <>
      <title>Users & Businesses · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <UsersView directory={directory} />
    </>
  );
}
