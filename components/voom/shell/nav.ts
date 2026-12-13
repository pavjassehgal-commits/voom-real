import { discoveryHrefVisible, DEFERRED_FEATURES_VISIBLE, NO_DISCOVERY_USAGE, type DiscoveryUsage } from "../../../lib/voom/feature-visibility.ts";

export interface NavItem {
  id: string;
  n: string;
  i: string;
  badge?: string;
  /** Explicit link when the destination is not the id's canonical route (Track A8b Library views). */
  href?: string;
}

export interface NavGroup {
  g: string;
  items: NavItem[];
}

/** Blueprint primary destinations, in order. Utilities sit below the workspace card. */
export const PRIMARY_NAV: NavItem[] = [
  { id: "home", n: "Home", i: "house" },
  { id: "plan", n: "Plan", i: "map" },
  { id: "studio", n: "Create", i: "pencil" },
  { id: "library", n: "Library", i: "file" },
  { id: "results", n: "Results", i: "bars" },
  { id: "brand", n: "Brand", i: "heart" },
];

// No extra headings or invented groups in the blueprint menu. Campaigns and
// Contacts appear only for owners who already use them (or when the build
// switch shows deferred features to everyone).
export function navFor(usage: DiscoveryUsage = NO_DISCOVERY_USAGE, enabled = DEFERRED_FEATURES_VISIBLE): NavGroup[] {
  return [{ g: "", items: [...PRIMARY_NAV,
    { id: "campaigns", n: "Campaigns", i: "mail" },
    { id: "contacts", n: "Contacts", i: "users" },
  ].filter(item => discoveryHrefVisible(`/app/${item.id}`, enabled, usage)) }];
}
/** The menu for an owner with no Campaigns/Contacts history. */
export const NAV: NavGroup[] = navFor();
export const UTILITY_NAV: NavItem[] = [
  { id: "connections", n: "Channels", i: "share" },
  { id: "settings", n: "Settings", i: "settings" },
];
// The phone mockup has five tabs. Brand and utilities remain in the drawer.
export const MOBILE_NAV = PRIMARY_NAV.filter((item) => item.id !== "brand");

export const PLAN_NAV: NavItem[] = [
  { id: "plan", n: "Plan", i: "map" },
  { id: "approvals", n: "Approvals", i: "checkCircle" },
  { id: "mara", n: "MARA", i: "sparkles" },
  { id: "automations", n: "Automations", i: "bolt" },
];
// Track A8b: both views live in the one Library; the legacy routes link into it.
export const LIBRARY_NAV: NavItem[] = [
  { id: "library", n: "Content", i: "file", href: "/app/library" },
  { id: "calendar", n: "Calendar", i: "cal", href: "/app/library?view=calendar" },
];

export const TITLES: Record<string, string> = {
  home: "Home",
  today: "Home",
  library: "Library",
  results: "Results",
  brand: "Brand",
  plan: "Plan",
  studio: "Create",
  create: "Create",
  calendar: "Calendar",
  content: "Content",
  performance: "Performance",
  campaigns: "Campaigns",
  contacts: "Contacts",
  connections: "Channels",
  approvals: "Approvals",
  automations: "Automations",
  settings: "Settings",
  // Legacy routes that still resolve — kept for safe access, not in primary nav
  ads: "Paid Advertising",
  reels: "Create",
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  mara: "MARA",
  pricing: "Plans & Billing",
};

export function pageIdFromPath(pathname: string): string {
  if (pathname === "/app" || pathname === "/app/") return "today";
  const seg = pathname.replace(/^\/app\/?/, "").split("/")[0];
  // Normalize legacy aliases
  if (seg === "ads") return "ads";
  if (seg === "reels") return "studio";
  if (seg === "create") return "studio";
  return seg || "today";
}

/** Select the parent destination without changing the legacy route's identity. */
export function primaryNavId(pathname: string): string {
  const page = pageIdFromPath(pathname);
  const parents: Record<string, string> = {
    today: "home", content: "library", calendar: "library", performance: "results",
    approvals: "plan", mara: "plan", automations: "plan",
    instagram: "connections", tiktok: "connections", youtube: "connections", linkedin: "connections",
    pricing: "settings",
  };
  return parents[page] ?? page;
}

export function contextualNav(pathname: string): NavItem[] {
  const parent = primaryNavId(pathname);
  // The unified Library page renders its own view switch from the URL it received.
  if (pageIdFromPath(pathname) === "library") return [];
  return parent === "plan" ? PLAN_NAV : parent === "library" ? LIBRARY_NAV : [];
}

export function contextualNavId(pathname: string): string {
  const page = pageIdFromPath(pathname);
  return page === "content" ? "library" : page;
}
