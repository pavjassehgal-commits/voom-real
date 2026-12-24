import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { MfaPanel } from "@/components/admin/MfaPanel";
import { requireAdminEnrollmentPage } from "@/lib/admin/guards";
import { claimAdminMfaInvitation, startAdminMfaEnrollment, verifyAdminMfaCode } from "./actions";

export const dynamic = "force-dynamic";

/**
 * Admin-only MFA enrollment and verification. Anyone who is not an active
 * administrator receives the ordinary 404. This page never shows platform data.
 */
export default async function AdminMfaPage() {
  const context = await requireAdminEnrollmentPage({ action: "admin.mfa.view" });
  if (context.status === "ready") redirect("/admin");

  return (
    <AdminFrame>
      <title>Verify · Voom Admin</title>
      <meta name="robots" content="noindex, nofollow" />
      <main className="adm-auth">
        <div className="adm-auth-card">
          <div className="adm-brand">
            <span className="adm-wordmark">Voom</span>
            <span className="adm-brand-tag">Admin</span>
          </div>
          <div className="adm-card">
            <MfaPanel
              status={context.status}
              factorId={context.verifiedTotpFactorIds[0] ?? null}
              claimInvitation={claimAdminMfaInvitation}
              startEnrollment={startAdminMfaEnrollment}
              verifyCode={verifyAdminMfaCode}
            />
          </div>
          <p className="adm-auth-foot">
            <Link href="/app" prefetch={false}>
              Back to Voom
            </Link>
          </p>
        </div>
      </main>
    </AdminFrame>
  );
}
