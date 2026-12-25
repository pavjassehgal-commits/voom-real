import { TeamView } from "@/components/admin/TeamView";
import { ADMIN_TEAM_SECTION } from "@/components/admin/sections";
import { requestNow } from "@/lib/admin/data/common";
import { requireAdminConsole } from "@/lib/admin/guards";
import { defaultTeamRpc, getTeamReport, parseBefore, parseShow } from "@/lib/admin/team";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminTeamPage({ searchParams }: { searchParams: SearchParams }) {
  // Operators only: a viewer gets the same 404 as anyone else. The database checks again.
  const session = await requireAdminConsole({ action: ADMIN_TEAM_SECTION.action, operatorOnly: true });
  const query = await searchParams;
  const report = await getTeamReport((name, args) => defaultTeamRpc()(name, args), session.userId, { show: parseShow(query.show), before: parseBefore(query.before) });
  return (
    <>
      <title>Admin Team · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <TeamView report={report} nowMs={requestNow()} />
    </>
  );
}
