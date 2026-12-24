import "server-only";

import { countRows, isoOrNull, ok, rowsWithin, type Avail } from "./common";
import { connectionStatesFor, type ConnectionState } from "./connections";
import type { AdminReportSource, ReadQuery } from "./source";

/**
 * Paginated business directory. Returns business-level operational fields
 * only: no email address, display name, brand description, audience or any
 * customer content. Account creation time is read from Supabase Auth for the
 * visible page only (bounded fan-out), and nothing else from Auth leaves.
 */
export const DIRECTORY_PAGE_SIZE = 25;
export const MAX_PAGE = 10000;
export const MAX_SEARCH_LENGTH = 64;

export type DirectoryRow = {
  businessId: string;
  name: string;
  plan: string;
  onboardingCompleted: boolean | null;
  automationLevel: string;
  businessCreatedAt: string | null;
  accountCreatedAt: string | null;
  connections: { instagram: ConnectionState; tiktok: ConnectionState; youtube: ConnectionState };
};

export type DirectoryPage = {
  search: string | null;
  page: number;
  pageSize: number;
  total: Avail<number>;
  pageCount: number;
  rows: Avail<DirectoryRow[]>;
};

export function parsePage(value: unknown): number {
  const page = typeof value === "string" && /^\d{1,6}$/.test(value) ? Number(value) : 1;
  return Math.min(Math.max(page, 1), MAX_PAGE);
}

/** Normalizes a search term: printable characters only, bounded, or null. */
export function parseSearch(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_SEARCH_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

/** Escapes LIKE metacharacters (and PostgREST's `*` wildcard) so input matches literally. */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (char) => `\\${char}`).replace(/\*/g, " ")}%`;
}

export function displayName(value: unknown): string {
  if (typeof value !== "string") return "Unnamed business";
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return "Unnamed business";
  return cleaned.length > 80 ? `${cleaned.slice(0, 79)}…` : cleaned;
}

const KNOWN_PLANS = new Set(["free", "pro", "max"]);
const KNOWN_LEVELS = new Set(["manual", "assisted", "autopilot"]);

export async function getBusinessDirectory(
  source: AdminReportSource,
  options: { page: number; search: string | null; nowMs: number; pageSize?: number },
): Promise<DirectoryPage> {
  const pageSize = options.pageSize ?? DIRECTORY_PAGE_SIZE;
  const filter = (query: ReadQuery) => (options.search ? query.ilike("brand_name", likePattern(options.search)) : query);
  const total = await countRows(source, "businesses", "id", filter);
  const pageCount = total.state === "ok" ? Math.max(1, Math.ceil(total.value / pageSize)) : 1;
  const page = Math.min(options.page, pageCount);
  const from = (page - 1) * pageSize;

  const rows = await rowsWithin(
    source,
    "businesses",
    ["id", "owner_user_id", "brand_name", "plan", "automation_level", "onboarding_completed", "created_at"],
    (query) => filter(query).order("created_at", { ascending: false }).order("id", { ascending: true }).range(from, from + pageSize - 1),
    pageSize,
  );
  if (rows.state !== "ok") return { search: options.search, page, pageSize, total, pageCount, rows };

  const owners = rows.value.map((row) => String(row.owner_user_id));
  const [connections, accountCreated] = await Promise.all([
    connectionStatesFor(source, owners, options.nowMs),
    source.auth.createdAt(owners).catch(() => new Map<string, string>()),
  ]);
  const none: ConnectionState = { state: "unavailable", expiringSoon: false };

  return {
    search: options.search,
    page,
    pageSize,
    total,
    pageCount,
    rows: ok(
      rows.value.map((row) => {
        const owner = String(row.owner_user_id);
        const plan = String(row.plan ?? "");
        const level = String(row.automation_level ?? "");
        return {
          businessId: String(row.id),
          name: displayName(row.brand_name),
          plan: KNOWN_PLANS.has(plan) ? plan : "unknown",
          onboardingCompleted: typeof row.onboarding_completed === "boolean" ? row.onboarding_completed : null,
          automationLevel: KNOWN_LEVELS.has(level) ? level : level ? "unrecognized" : "not_set",
          businessCreatedAt: isoOrNull(row.created_at),
          accountCreatedAt: isoOrNull(accountCreated.get(owner)),
          connections: {
            instagram: connections.instagram?.get(owner) ?? none,
            tiktok: connections.tiktok?.get(owner) ?? none,
            youtube: connections.youtube?.get(owner) ?? none,
          },
        };
      }),
    ),
  };
}
