import { notFound } from "next/navigation";
import { AccountView } from "@/components/admin/AccountView";
import { SourceUnavailableView } from "@/components/admin/views";
import { getAccountReport } from "@/lib/admin/data/account";
import { requestNow } from "@/lib/admin/data/common";
import { defaultReportSource } from "@/lib/admin/data/source";
import { isUuid } from "@/lib/admin/audit";
import { ADMIN_OPERATOR_MFA_MAX_AGE_SECONDS } from "@/lib/admin/authorization";
import { requireAdminConsole } from "@/lib/admin/guards";
import { changeAccountBilling, recoverAccountJob } from "./actions";

export const dynamic = "force-dynamic";

export default async function AdminAccountPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  // Opening one customer's account is recorded with that account's id.
  const session = await requireAdminConsole({ action: "admin.account.view", ...(isUuid(businessId) ? { targetType: "business", targetId: businessId } : {}) });
  if (!isUuid(businessId)) notFound();

  let source;
  try {
    source = defaultReportSource();
  } catch {
    return <SourceUnavailableView sectionKey="users" />;
  }
  const now = requestNow();
  const report = await getAccountReport(source, businessId, now);
  if (report === "missing") notFound();
  if (report === "unavailable") return <SourceUnavailableView sectionKey="users" />;
  const access = session.role !== "operator" ? "viewer" : report.ownerId === session.userId ? "own" : now - session.mfaVerifiedAt.getTime() > ADMIN_OPERATOR_MFA_MAX_AGE_SECONDS * 1000 ? "stale" : "operator";
  return (
    <>
      <title>Account · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <AccountView report={report} nowMs={now} access={access} changeBilling={changeAccountBilling} recoverJob={recoverAccountJob} />
    </>
  );
}
