import "server-only";

/**
 * Admin audit log writer (`public.admin_audit_events`, migration 0119).
 *
 * The table is append-only and service-role INSERT only. Everything written
 * here is sanitized against a fixed shape first: identifiers must match the
 * same patterns the table CHECKs enforce, and metadata is an allowlist of
 * short scalar fields. Free text, emails, tokens, prompts, customer content
 * and raw provider/database errors never reach the log.
 */

export type AdminAuditResult = "granted" | "denied" | "error";

export type AdminAuditEvent = {
  actorUserId: string | null;
  action: string;
  result: AdminAuditResult;
  reason?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
};

export type AdminAuditRow = {
  actor_user_id: string | null;
  action: string;
  result: AdminAuditResult;
  reason: string | null;
  target_type: string | null;
  target_id: string | null;
  request_id: string | null;
  metadata: Record<string, string | number | boolean | null>;
};

/** Minimal insert surface; satisfied by the service-role Supabase client. */
export type AdminAuditWriter = {
  from(table: "admin_audit_events"): {
    insert(row: AdminAuditRow): PromiseLike<{ error: unknown }>;
  };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTION = /^[a-z][a-z0-9_.]{0,63}$/;
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
const OPAQUE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const RESULTS = new Set<AdminAuditResult>(["granted", "denied", "error"]);

/**
 * Metadata keys that may be recorded, and nothing else. Values must be short
 * scalars. Extend this list deliberately; never pass objects through.
 */
const METADATA_KEYS = new Set([
  "role",
  "aal",
  "route",
  "section",
  "page",
  "page_size",
  "window",
  "status_filter",
  "provider",
  "count",
  "search_applied",
  "stage",
  "plan_before",
  "plan_after",
  "credits",
  "recovery",
]);
const MAX_METADATA_STRING = 64;
const SAFE_METADATA_STRING = /^[A-Za-z0-9_./:-]*$/;

export class AdminAuditError extends Error {
  readonly code: "invalid_event" | "write_failed";

  constructor(code: "invalid_event" | "write_failed") {
    super(`admin_audit_${code}`);
    this.name = "AdminAuditError";
    this.code = code;
  }
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function sanitizeMetadata(input: Record<string, unknown> | undefined) {
  const out: Record<string, string | number | boolean | null> = {};
  if (!input || typeof input !== "object") return out;
  for (const [key, value] of Object.entries(input)) {
    if (!METADATA_KEYS.has(key)) continue;
    if (value === null || typeof value === "boolean") out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "string" && value.length <= MAX_METADATA_STRING && SAFE_METADATA_STRING.test(value)) {
      out[key] = value;
    }
  }
  return out;
}

/** Validates and normalizes an event into the exact row shape. Throws on bad identifiers. */
export function sanitizeAdminAuditEvent(event: AdminAuditEvent): AdminAuditRow {
  if (event.actorUserId !== null && !isUuid(event.actorUserId)) throw new AdminAuditError("invalid_event");
  if (!ACTION.test(event.action)) throw new AdminAuditError("invalid_event");
  if (!RESULTS.has(event.result)) throw new AdminAuditError("invalid_event");
  const reason = event.reason ?? null;
  if (reason !== null && !CODE.test(reason)) throw new AdminAuditError("invalid_event");
  const targetType = event.targetType ?? null;
  if (targetType !== null && !CODE.test(targetType)) throw new AdminAuditError("invalid_event");
  const targetId = event.targetId ?? null;
  if (targetId !== null && !OPAQUE_ID.test(targetId)) throw new AdminAuditError("invalid_event");
  if (targetId !== null && targetType === null) throw new AdminAuditError("invalid_event");
  const requestId = event.requestId ?? null;
  if (requestId !== null && !OPAQUE_ID.test(requestId)) throw new AdminAuditError("invalid_event");

  return {
    actor_user_id: event.actorUserId,
    action: event.action,
    result: event.result,
    reason,
    target_type: targetType,
    target_id: targetId,
    request_id: requestId,
    metadata: sanitizeMetadata(event.metadata),
  };
}

/**
 * Appends one sanitized event. Throws `AdminAuditError` when the event is
 * malformed or the write fails, so callers can fail closed. The underlying
 * database error is intentionally discarded.
 */
export async function recordAdminAuditEvent(writer: AdminAuditWriter, event: AdminAuditEvent): Promise<void> {
  const row = sanitizeAdminAuditEvent(event);
  let error: unknown;
  try {
    ({ error } = await writer.from("admin_audit_events").insert(row));
  } catch {
    throw new AdminAuditError("write_failed");
  }
  if (error) throw new AdminAuditError("write_failed");
}
