import "server-only";

import { createAdminClient } from "@/utils/supabase/admin";

/**
 * The ONLY door from the admin dashboard to platform data.
 *
 * Every read names a table and an explicit column list, and both are checked
 * against the allowlist below at runtime. Anything not listed — provider
 * secret tables, OAuth state, captions, titles, prompts, generated copy,
 * free-text provider/failure messages, upload URLs, provider ids, idempotency
 * keys, storage paths, email bodies, contact data — is unreachable from here,
 * even by a coding mistake. There are no write methods.
 *
 * The underlying client is the service-role client, which bypasses RLS. That
 * is why this module may only be used AFTER `requireAdminConsole()` succeeds,
 * and why it never touches customer-facing RLS policies.
 */
export const ADMIN_REPORT_COLUMNS = {
  businesses: ["id", "owner_user_id", "brand_name", "plan", "automation_level", "onboarding_completed", "created_at"],
  voom_credit_ledger: ["owner_user_id", "generation_id", "status", "source", "credits", "media_type", "created_at"],
  voom_admin_billing_changes: ["target_user_id", "plan_before", "plan_after", "bonus_credits", "reason", "operator_label", "applied_at"],
  credit_reconciliation_tasks: ["status", "action", "attempt_count", "last_error_code", "created_at", "updated_at"],
  ai_usage_operations: ["category", "provider", "model", "status", "input_tokens", "output_tokens", "estimated_cost_usd", "observed_cost_usd", "confirmed_provider_charge_usd", "created_at"],
  mara_drafts: ["owner_user_id", "status", "created_at"],
  mara_media_generations: ["id", "owner_user_id", "provider_status", "workflow_atomic_attachment", "media_type", "status", "provider", "attempt_count", "error_code", "created_at", "started_at", "completed_at", "updated_at"],
  mara_tool_runs: ["tool_name", "status", "started_at", "completed_at"],
  voom_coordinator_runs: ["id", "trigger", "automation_mode", "created_at"],
  instagram_connections: ["owner_user_id", "status", "token_expires_at", "last_synced_at"],
  tiktok_connections: ["owner_user_id", "status", "refresh_token_expires_at", "last_synced_at"],
  youtube_connections: ["owner_user_id", "status", "last_synced_at"],
  linkedin_connections: ["owner_user_id", "status", "token_expires_at"],
  postonce_tiktok_connections: ["owner_user_id", "status"],
  linkedin_publish_queue: ["id", "owner_user_id", "status", "attempts", "failure_code", "scheduled_at", "claimed_at", "published_at", "created_at", "updated_at"],
  postonce_tiktok_publish_queue: ["id", "owner_user_id", "status", "attempts", "failure_code", "scheduled_at", "claimed_at", "last_attempt_at", "last_provider_check_at", "published_at", "created_at", "updated_at"],
  instagram_publish_queue: ["id", "owner_user_id", "status", "media_kind", "attempts", "failure_code", "scheduled_at", "last_attempt_at", "claimed_at", "published_at", "created_at", "updated_at"],
  instagram_publish_jobs: ["id", "status", "attempt_count", "last_error_code", "publish_at", "started_at", "published_at", "created_at", "updated_at"],
  tiktok_publish_queue: [
    "id", "owner_user_id", "status", "provider_status", "attempts", "failure_code", "scheduled_at", "last_attempt_at", "last_provider_check_at", "claimed_at", "published_at", "created_at", "updated_at",
  ],
  youtube_publish_queue: [
    "id", "owner_user_id", "status", "provider_upload_status", "attempts", "failure_code", "scheduled_at", "last_attempt_at", "last_provider_check_at", "claimed_at", "published_at", "created_at", "updated_at",
  ],
  voom_email_flows: ["status", "flow_type"],
  voom_email_flow_step_runs: ["id", "status", "attempts", "last_error_code", "scheduled_for", "claimed_at", "accepted_at", "delivered_at", "created_at", "updated_at"],
  campaign_sends: ["id", "channel", "internal_status", "attempts", "last_error_code", "claimed_at", "accepted_at", "delivered_at", "created_at", "updated_at"],
} as const;

export type ReportTable = keyof typeof ADMIN_REPORT_COLUMNS;
export type ReportColumn<T extends ReportTable> = (typeof ADMIN_REPORT_COLUMNS)[T][number];
export type ReportRow = Record<string, unknown>;

export type ReadResult = { data: ReportRow[] | null; error: { code?: string; message?: string } | null; count?: number | null };

/** The read-only subset of the PostgREST filter builder the reports use. */
export interface ReadQuery extends PromiseLike<ReadResult> {
  eq(column: string, value: unknown): ReadQuery;
  in(column: string, values: readonly unknown[]): ReadQuery;
  is(column: string, value: null): ReadQuery;
  not(column: string, operator: "is", value: null): ReadQuery;
  gte(column: string, value: string): ReadQuery;
  lt(column: string, value: string): ReadQuery;
  ilike(column: string, pattern: string): ReadQuery;
  order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): ReadQuery;
  limit(count: number): ReadQuery;
  range(from: number, to: number): ReadQuery;
}

export type ReadClient = {
  from(table: string): { select(columns: string, options?: { count?: "exact"; head?: boolean }): ReadQuery };
};

export type AuthDirectory = {
  /** Total registered Auth users, or null when unavailable. */
  totalUsers(): Promise<number | null>;
  /** Account creation time for each id (ISO), for a bounded page of ids. */
  createdAt(userIds: readonly string[]): Promise<Map<string, string>>;
  /** One account's email with most of it hidden, to tell similar businesses apart. Null when unavailable. */
  maskedEmail(userId: string): Promise<string | null>;
};

/** The only database functions a report may call. Both are read-only and return a fixed shape. */
export type ReportFunctions = {
  creditBalance(ownerId: string): Promise<ReadResult["data"] | Record<string, unknown> | null>;
  workerHistory(hours: number): Promise<{ data: ReportRow[] | null; error: { code?: string } | null }>;
};

/** "ada.lovelace@example.com" → "a•••@e•••.com". */
export function maskEmail(value: unknown): string | null {
  const match = typeof value === "string" ? /^([^@\s])[^@\s]*@([^@\s.])[^@\s]*(\.[A-Za-z]{2,24})$/.exec(value) : null;
  return match ? `${match[1]}•••@${match[2]}•••${match[3]}` : null;
}

export class AdminReportPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdminReportPolicyError";
  }
}

export type AdminReportSource = {
  select<T extends ReportTable>(table: T, columns: readonly ReportColumn<T>[], options?: { count?: "exact"; head?: boolean }): ReadQuery;
  auth: AuthDirectory;
  functions?: ReportFunctions;
};

/** Wraps a client so only allowlisted tables and columns can ever be selected. */
export function createReportSource(client: ReadClient, auth: AuthDirectory, functions?: ReportFunctions): AdminReportSource {
  return {
    select(table, columns, options) {
      const allowed = ADMIN_REPORT_COLUMNS[table] as readonly string[] | undefined;
      if (!allowed) throw new AdminReportPolicyError(`table not allowlisted: ${String(table)}`);
      if (columns.length === 0) throw new AdminReportPolicyError("explicit columns required");
      for (const column of columns) {
        if (!allowed.includes(column)) throw new AdminReportPolicyError(`column not allowlisted: ${String(table)}.${String(column)}`);
      }
      return client.from(table).select(columns.join(","), options);
    },
    auth,
    functions,
  };
}

const AUTH_LOOKUP_CONCURRENCY = 5;
const MAX_AUTH_LOOKUPS = 50;

/** Production source: the server-only service-role client. */
export function defaultReportSource(): AdminReportSource {
  const client = createAdminClient();
  return createReportSource(client as unknown as ReadClient, {
    async totalUsers() {
      // One user is fetched only so the API reports the total; it is discarded.
      const { data, error } = await client.auth.admin.listUsers({ page: 1, perPage: 1 });
      if (error || !data) return null;
      const total = (data as { total?: unknown }).total;
      return typeof total === "number" && Number.isFinite(total) ? total : null;
    },
    async createdAt(userIds) {
      const ids = [...new Set(userIds)].slice(0, MAX_AUTH_LOOKUPS);
      const out = new Map<string, string>();
      for (let index = 0; index < ids.length; index += AUTH_LOOKUP_CONCURRENCY) {
        await Promise.all(
          ids.slice(index, index + AUTH_LOOKUP_CONCURRENCY).map(async (id) => {
            try {
              const { data, error } = await client.auth.admin.getUserById(id);
              // Only the creation timestamp leaves this function.
              if (!error && typeof data?.user?.created_at === "string") out.set(id, data.user.created_at);
            } catch {
              /* unavailable for this row */
            }
          }),
        );
      }
      return out;
    },
    async maskedEmail(id) {
      const { data, error } = await client.auth.admin.getUserById(id);
      return error ? null : maskEmail(data?.user?.email);
    },
  }, {
    async creditBalance(ownerId) {
      const { data, error } = await client.rpc("media_credit_balance", { p_owner_user_id: ownerId });
      return error ? null : data as Record<string, unknown>;
    },
    async workerHistory(hours) {
      const { data, error } = await client.rpc("admin_worker_history", { p_hours: hours });
      return { data: Array.isArray(data) ? data as ReportRow[] : null, error };
    },
  });
}
