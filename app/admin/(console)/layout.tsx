import type { ReactNode } from "react";
import { AdminShell } from "@/components/admin/AdminShell";
import { requireAdminConsole } from "@/lib/admin/guards";
import { studioAvailable } from "@/lib/creative/lab/access";

export const dynamic = "force-dynamic";

/**
 * Admin console shell. Authorizes before rendering anything admin-specific
 * (a denied caller gets the ordinary 404, with no admin markup or styles).
 * This is NOT the only check: every page below re-authorizes on its own,
 * because layouts are not re-run on client-side navigation.
 */
export default async function AdminConsoleLayout({ children }: { children: ReactNode }) {
  const session = await requireAdminConsole({ action: "admin.console.view" });
  return <AdminShell viewer={{ role: session.role, mfaVerifiedAt: session.mfaVerifiedAt.toISOString(), creativeStudio: studioAvailable() }}>{children}</AdminShell>;
}
