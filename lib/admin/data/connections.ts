import "server-only";

import { countRows, isoOrNull, mapAvail, rowsWithin, type Avail } from "./common";
import type { AdminReportSource, ReportTable } from "./source";

/**
 * Connection METADATA only: status and expiry/sync timestamps. Usernames,
 * handles, avatars, scopes, provider account ids, and every secret / OAuth
 * state table are outside the allowlist.
 */
export const CONNECTION_STATUSES = ["connected", "expired", "revoked", "error", "permission_required", "reconnect_required", "disconnected"] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export type ConnectionSpec = {
  key: "instagram" | "tiktok" | "tiktok_postonce" | "youtube" | "linkedin";
  label: string;
  table: ReportTable;
  /**
   * The credential expiry that actually limits the connection, or null when
   * none is stored. YouTube stores only short-lived access-token expiry (it is
   * refreshed routinely), so it is not treated as a health signal.
   */
  expiryColumn: string | null;
  /** False when no sync time is stored, so "stale sync" is never claimed. */
  hasSync?: boolean;
};

export const CONNECTIONS: ConnectionSpec[] = [
  { key: "instagram", label: "Instagram", table: "instagram_connections", expiryColumn: "token_expires_at" },
  { key: "tiktok", label: "TikTok", table: "tiktok_connections", expiryColumn: "refresh_token_expires_at" },
  { key: "youtube", label: "YouTube", table: "youtube_connections", expiryColumn: null },
  { key: "tiktok_postonce", label: "TikTok (PostOnce)", table: "postonce_tiktok_connections", expiryColumn: null, hasSync: false },
  { key: "linkedin", label: "LinkedIn", table: "linkedin_connections", expiryColumn: "token_expires_at", hasSync: false },
];

export const EXPIRING_SOON_MS = 7 * 24 * 60 * 60 * 1000;
export const SYNC_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export async function connectedCount(source: AdminReportSource, spec: ConnectionSpec): Promise<Avail<number>> {
  return countRows(source, spec.table, "status" as never, (query) => query.eq("status", "connected"));
}

export type ConnectionHealth = {
  key: ConnectionSpec["key"];
  label: string;
  hasExpirySignal: boolean;
  hasSync: boolean;
  summary: Avail<{
    byStatus: Record<ConnectionStatus | "unrecognized", number>;
    expiringSoon: number;
    pastExpiryWhileConnected: number;
    syncStale: number;
  }>;
};

export async function connectionHealth(source: AdminReportSource, spec: ConnectionSpec, nowMs: number): Promise<ConnectionHealth> {
  const columns = ["status", ...(spec.hasSync === false ? [] : ["last_synced_at"]), ...(spec.expiryColumn ? [spec.expiryColumn] : [])] as never[];
  const rows = await rowsWithin(source, spec.table, columns, (query) => query, 10000);
  return {
    key: spec.key,
    label: spec.label,
    hasExpirySignal: spec.expiryColumn !== null,
    hasSync: spec.hasSync !== false,
    summary: mapAvail(rows, (value) => {
      const byStatus = { connected: 0, expired: 0, revoked: 0, error: 0, permission_required: 0, reconnect_required: 0, disconnected: 0, unrecognized: 0 };
      let expiringSoon = 0;
      let pastExpiryWhileConnected = 0;
      let syncStale = 0;
      for (const row of value) {
        const status = String(row.status ?? "");
        if ((CONNECTION_STATUSES as readonly string[]).includes(status)) byStatus[status as ConnectionStatus] += 1;
        else byStatus.unrecognized += 1;
        if (status !== "connected") continue;
        const expiry = spec.expiryColumn ? isoOrNull(row[spec.expiryColumn]) : null;
        if (expiry) {
          const at = Date.parse(expiry);
          if (at < nowMs) pastExpiryWhileConnected += 1;
          else if (at < nowMs + EXPIRING_SOON_MS) expiringSoon += 1;
        }
        if (spec.hasSync === false) continue;
        const synced = isoOrNull(row.last_synced_at);
        if (!synced || Date.parse(synced) < nowMs - SYNC_STALE_MS) syncStale += 1;
      }
      return { byStatus, expiringSoon, pastExpiryWhileConnected, syncStale };
    }),
  };
}

export type ConnectionState = { state: ConnectionStatus | "none" | "unrecognized" | "unavailable"; expiringSoon: boolean };

/** Per-owner connection state for one bounded page of owners. */
export async function connectionStatesFor(
  source: AdminReportSource,
  ownerIds: readonly string[],
  nowMs: number,
): Promise<Record<ConnectionSpec["key"], Map<string, ConnectionState>>> {
  const out = {} as Record<ConnectionSpec["key"], Map<string, ConnectionState>>;
  await Promise.all(
    CONNECTIONS.map(async (spec) => {
      const map = new Map<string, ConnectionState>();
      out[spec.key] = map;
      if (ownerIds.length === 0) return;
      const columns = ["owner_user_id", "status", ...(spec.expiryColumn ? [spec.expiryColumn] : [])] as never[];
      const rows = await rowsWithin(source, spec.table, columns, (query) => query.in("owner_user_id", ownerIds), ownerIds.length * 2);
      for (const id of ownerIds) map.set(id, rows.state === "ok" ? { state: "none", expiringSoon: false } : { state: "unavailable", expiringSoon: false });
      if (rows.state !== "ok") return;
      for (const row of rows.value) {
        const owner = String(row.owner_user_id);
        const status = String(row.status ?? "");
        const expiry = spec.expiryColumn ? isoOrNull(row[spec.expiryColumn]) : null;
        map.set(owner, {
          state: (CONNECTION_STATUSES as readonly string[]).includes(status) ? (status as ConnectionStatus) : "unrecognized",
          expiringSoon: status === "connected" && expiry !== null && Date.parse(expiry) < nowMs + EXPIRING_SOON_MS,
        });
      }
    }),
  );
  return out;
}
