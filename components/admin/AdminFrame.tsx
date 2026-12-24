import type { ReactNode } from "react";
import { ADMIN_CSS } from "./admin-styles";

/**
 * Light-first admin canvas. Render ONLY after authorization: it carries the
 * admin stylesheet, so a denied request never receives it.
 */
export function AdminFrame({ children }: { children: ReactNode }) {
  return (
    <div className="voom-admin">
      <style dangerouslySetInnerHTML={{ __html: ADMIN_CSS }} />
      {children}
    </div>
  );
}
