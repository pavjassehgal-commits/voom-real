import Link from "next/link";
import type { ReactNode } from "react";
import { AdminFrame } from "./AdminFrame";
import { AdminNav } from "./AdminNav";

/** What the shell may show about the signed-in administrator. No email, no ids. */
export type AdminShellViewer = {
  role: string;
  /** ISO timestamp of the second-factor verification backing this session. */
  mfaVerifiedAt: string;
  /** Whether the Creative Studio exists here at all. */
  creativeStudio?: boolean;
};

export function formatUtc(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  return `${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(date)} UTC`;
}

export function AdminShell({ viewer, children }: { viewer: AdminShellViewer; children: ReactNode }) {
  return (
    <AdminFrame>
      <a className="adm-skip" href="#adm-main">
        Skip to content
      </a>
      <div className="adm-layout">
        <aside className="adm-sidebar">
          <Link className="adm-brand" href="/admin" prefetch={false} aria-label="Voom Admin, Overview">
            <span className="adm-wordmark">Voom</span>
            <span className="adm-brand-tag">Admin</span>
          </Link>
          <AdminNav showTeam={viewer.role === "operator"} showStudio={viewer.role === "operator" && viewer.creativeStudio === true} />
          <div className="adm-sidebar-foot">
            <span className="adm-pill adm-pill--violet">
              <span className="adm-dot" aria-hidden="true" />
              {viewer.role === "viewer" ? "Viewer · read-only" : viewer.role}
            </span>
            <span className="adm-foot-detail">MFA verified {formatUtc(viewer.mfaVerifiedAt)}</span>
            <span className="adm-foot-detail">Every view is audited.</span>
            <Link className="adm-foot-detail" href="/app" prefetch={false}>
              Back to Voom
            </Link>
          </div>
        </aside>
        <main className="adm-main" id="adm-main" tabIndex={-1}>
          <div className="adm-content">{children}</div>
        </main>
      </div>
    </AdminFrame>
  );
}
