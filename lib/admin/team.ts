import "server-only";

import { createAdminClient } from "@/utils/supabase/admin";
import { isUuid } from "./audit";
import { isoOrNull, ok, safeCode, unavailableFrom, type Avail } from "./data/common";

/**
 * Who has admin access, and what the audit log recorded. Read only.
 *
 * Kept apart from the shared report source, which must never reach the admin
 * tables. Everything comes from two database functions (migration 0123) that
 * check the caller again and return a fixed shape without codes, authenticator
 * ids, session ids or full email addresses. Call only after
 * `requireAdminConsole({ operatorOnly: true })`.
 */
export type MfaState = "ready" | "not_set_up" | "window_closed" | "extra_authenticator" | "authenticator_missing" | "suspended" | "closed" | "unknown";
export type InvitationState = "waiting" | "in_progress" | "expired" | "locked" | "unknown";
export type TeamMember = { ref: string; you: boolean; email: string | null; role: string; active: boolean; grantedAt: string | null; revokedAt: string | null; mfa: MfaState; mfaSince: string | null; lastOpenedAt: string | null };
export type TeamInvitation = { ref: string; email: string | null; role: string; state: InvitationState; createdAt: string | null; expiresAt: string | null; wrongCodes: number };
export type AuditShow = "all" | "changes" | "refused";
export type AuditEntry = { id: number; at: string | null; who: string; whoRef: string | null; action: string; result: string; reason: string | null; target: string | null; details: string[]; request: boolean };
export type AuditPage = { entries: AuditEntry[]; olderThan: number | null };
export type TeamReport = { members: Avail<TeamMember[]>; invitations: Avail<TeamInvitation[]>; history: Avail<AuditPage>; show: AuditShow; before: number | null };

type Row = Record<string, unknown>;
export type TeamRpc = (name: "admin_team_report" | "admin_audit_history", args: Row) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;

export const AUDIT_PAGE_SIZE = 25;
const SHOWS: readonly AuditShow[] = ["all", "changes", "refused"];
const MFA_STATES: readonly MfaState[] = ["ready", "not_set_up", "window_closed", "extra_authenticator", "authenticator_missing", "suspended", "closed"];
const INVITATION_STATES: readonly InvitationState[] = ["waiting", "in_progress", "expired", "locked"];

export const parseShow = (value: unknown): AuditShow => SHOWS.find((show) => show === value) ?? "all";
export function parseBefore(value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,14}$/.test(value)) return null;
  return Number(value);
}

const ref = (value: unknown) => (isUuid(value) ? value.slice(0, 8) : "unknown");
/** Defence in depth: only an already masked address is ever shown. */
const masked = (value: unknown) => (typeof value === "string" && /^[^@\s]•••@[^@\s]•••\.[A-Za-z]{2,24}$/.test(value) ? value : null);
const rowsOf = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((row): row is Row => !!row && typeof row === "object") : []);

function describe(details: unknown): string[] {
  const d = (details && typeof details === "object" ? details : {}) as Row, out: string[] = [];
  const before = safeCode(d.plan_before), after = safeCode(d.plan_after);
  if (before && after) out.push(before === after ? `plan kept at ${after}` : `plan ${before} to ${after}`);
  if (typeof d.credits === "number" && d.credits > 0) out.push(`${d.credits} bonus credits`);
  const recovery = safeCode(d.recovery);
  if (recovery) out.push(recovery.replace(/_/g, " "));
  return out;
}

export async function getTeamReport(rpc: TeamRpc, actorId: string, options: { show: AuditShow; before: number | null }): Promise<TeamReport> {
  const call = async (...args: Parameters<TeamRpc>) => {
    try { return await rpc(...args); } catch (error) { return { data: null, error: (error ?? {}) as { code?: string } }; }
  };
  const [team, audit] = await Promise.all([
    call("admin_team_report", { p_actor_user_id: actorId }),
    // One extra row says whether an older page exists.
    call("admin_audit_history", { p_actor_user_id: actorId, p_show: options.show, p_before_id: options.before, p_limit: AUDIT_PAGE_SIZE + 1 }),
  ]);
  const unavailable = (error: { code?: string } | null) => unavailableFrom(error?.code === "PGRST202" ? { code: "42P01" } : error);

  const body = team.error || !team.data || typeof team.data !== "object" ? null : (team.data as { members?: unknown; invitations?: unknown });
  const emails = new Map<string, string | null>();
  const memberRows = rowsOf(body?.members);
  for (const row of memberRows) if (isUuid(row.user_id)) emails.set(row.user_id, masked(row.masked_email));

  const members: TeamReport["members"] = body ? ok(memberRows.map((row) => ({
    ref: ref(row.user_id), you: row.user_id === actorId, email: masked(row.masked_email), role: safeCode(row.role) ?? "unknown", active: row.active === true,
    grantedAt: isoOrNull(row.granted_at), revokedAt: isoOrNull(row.revoked_at), mfa: MFA_STATES.find((state) => state === row.mfa_state) ?? "unknown",
    mfaSince: isoOrNull(row.mfa_bound_at), lastOpenedAt: isoOrNull(row.last_opened_at),
  }))) : unavailable(team.error);
  const invitations: TeamReport["invitations"] = body ? ok(rowsOf(body.invitations).map((row) => ({
    ref: ref(row.user_id), email: emails.get(String(row.user_id)) ?? null, role: safeCode(row.role) ?? "unknown", state: INVITATION_STATES.find((state) => state === row.state) ?? "unknown",
    createdAt: isoOrNull(row.created_at), expiresAt: isoOrNull(row.expires_at), wrongCodes: typeof row.failed_attempts === "number" ? row.failed_attempts : 0,
  }))) : unavailable(team.error);

  let history: TeamReport["history"];
  if (audit.error || !Array.isArray(audit.data)) history = unavailable(audit.error);
  else {
    const entries = rowsOf(audit.data).map((row): AuditEntry => {
      const actor = isUuid(row.actor_user_id) ? row.actor_user_id : null;
      return {
        id: Number(row.id), at: isoOrNull(row.occurred_at), whoRef: actor ? actor.slice(0, 8) : null,
        // Nobody signed in to the console means the owner worked in the database.
        who: !actor ? "Owner, in the database" : actor === actorId ? "You" : row.actor_is_admin === true ? emails.get(actor) ?? "Administrator" : "Someone without admin access",
        action: safeCode(row.action) ?? "unknown", result: safeCode(row.result) ?? "unknown", reason: safeCode(row.reason),
        target: typeof row.target_ref === "string" && /^[A-Za-z0-9_.:-]{1,8}$/.test(row.target_ref) ? `${(safeCode(row.target_type) ?? "item").replace(/_/g, " ")} ${row.target_ref}` : null,
        details: describe(row.details),
        // An operator change writes two entries: the request, then its outcome.
        request: /^admin\.account\.(billing|recover)$/.test(String(row.action)) && (row.details as Row | null)?.stage !== "outcome",
      };
    });
    const page = entries.slice(0, AUDIT_PAGE_SIZE);
    history = ok({ entries: page, olderThan: entries.length > AUDIT_PAGE_SIZE ? page[page.length - 1].id : null });
  }
  return { members, invitations, history, show: options.show, before: options.before };
}

/** Production caller: the server-only service-role client, limited to the two functions above. */
export function defaultTeamRpc(): TeamRpc {
  const client = createAdminClient();
  return (name, args) => client.rpc(name, args) as unknown as ReturnType<TeamRpc>;
}
