/**
 * The six Phase 1 admin sections. Navigation, page headers and audit action
 * codes all derive from this one list so they cannot drift apart.
 */
export type AdminSectionKey = "overview" | "users" | "mara" | "publishing" | "plans" | "health";

export type AdminSection = {
  key: AdminSectionKey;
  href: string;
  label: string;
  number: string;
  description: string;
  /** Audit action recorded when the section is viewed. */
  action: `admin.${AdminSectionKey}.view`;
};

export const ADMIN_SECTIONS: readonly AdminSection[] = [
  {
    key: "overview",
    href: "/admin",
    label: "Overview",
    number: "01",
    description: "Platform state at a glance: accounts, plans, connections, jobs and credit activity.",
    action: "admin.overview.view",
  },
  {
    key: "users",
    href: "/admin/users",
    label: "Users & Businesses",
    number: "02",
    description: "Paginated business directory: plan, onboarding, automation mode and connection metadata.",
    action: "admin.users.view",
  },
  {
    key: "mara",
    href: "/admin/mara",
    label: "MARA Monitor",
    number: "03",
    description: "Run and job lifecycle for MARA: status, provider, attempts, duration and sanitized errors.",
    action: "admin.mara.view",
  },
  {
    key: "publishing",
    href: "/admin/publishing",
    label: "Publishing Monitor",
    number: "04",
    description: "Provider-truthful publishing and delivery state across Instagram, TikTok, YouTube and email.",
    action: "admin.publishing.view",
  },
  {
    key: "plans",
    href: "/admin/plans",
    label: "Plans & Credits",
    number: "05",
    description: "Plan entitlements and the immutable credit ledger: reservations, settlements, refunds and grants.",
    action: "admin.plans.view",
  },
  {
    key: "health",
    href: "/admin/health",
    label: "System Health",
    number: "06",
    description: "Worker activity evidence, backlog, stale work, connection health and recent failures — no health claim without telemetry.",
    action: "admin.health.view",
  },
];

/**
 * Operators only, so it is not one of the six sections every administrator
 * sees. Hiding the link is a courtesy; the page and the database both check.
 */
export const ADMIN_TEAM_SECTION = {
  key: "team",
  href: "/admin/team",
  label: "Admin Team",
  number: "07",
  description: "Who can open this console, whether their authenticator is set up, pending invitations and the audit history.",
  action: "admin.team.view",
} as const;

/** Operators only, and only where the Studio is switched on. */
export const ADMIN_STUDIO_SECTION = {
  key: "studio",
  href: "/admin/creative-studio",
  label: "Creative Studio",
  number: "08",
  description: "Who can have MARA direct films, what they may cost, and the switch that stops them all.",
  action: "admin.creative_studio.view",
} as const;

export function adminSection(key: AdminSectionKey): AdminSection {
  const section = ADMIN_SECTIONS.find((candidate) => candidate.key === key);
  if (!section) throw new Error(`unknown admin section ${key}`);
  return section;
}
