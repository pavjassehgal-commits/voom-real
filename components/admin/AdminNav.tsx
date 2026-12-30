"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AdminIcon } from "./icons";
import { ADMIN_STUDIO_SECTION, ADMIN_SECTIONS, ADMIN_TEAM_SECTION } from "./sections";

/**
 * Section navigation. Client-side only for the active state; it holds no
 * data and imports nothing privileged. Hiding or showing a link here is never
 * an authorization decision — every page re-authorizes on the server.
 */
export function AdminNav({ showTeam = false, showStudio = false }: { showTeam?: boolean; showStudio?: boolean }) {
  const pathname = usePathname();
  return (
    <nav className="adm-nav" aria-label="Admin sections">
      <div className="adm-nav-label" id="adm-nav-label">
        Console
      </div>
      <ul aria-labelledby="adm-nav-label">
        {[...ADMIN_SECTIONS, ...(showTeam ? [ADMIN_TEAM_SECTION] : []), ...(showStudio ? [ADMIN_STUDIO_SECTION] : [])].map((section) => {
          const active = section.href === "/admin" ? pathname === "/admin" : pathname === section.href || pathname.startsWith(`${section.href}/`);
          return (
            <li key={section.key}>
              <Link href={section.href} aria-current={active ? "page" : undefined} prefetch={false}>
                <AdminIcon name={section.key} />
                <span>{section.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
