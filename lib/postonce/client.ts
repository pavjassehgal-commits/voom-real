import "server-only";

import { POSTONCE_API_BASE } from "./config.ts";

/**
 * PostOnce Partner API client — the THREE operations proven by the isolated
 * POC (2026-12-09) and nothing else:
 *
 *   GET  /v1/accounts?external_user_id=…           list a tenant's connected accounts
 *   GET  /v1/accounts/{id}/tiktok/creator-info     TikTok creator posting options
 *   POST /v1/drafts  (Idempotency-Key)             PostOnce INTERNAL draft (never delivered)
 *
 * There is intentionally no method for connect, disconnect, media upload,
 * posts, scheduling or publishing. Adding one requires a separate reviewed
 * change and owner approval.
 *
 * Secrets discipline: the partner key travels only in the Authorization
 * header. It is never placed in a URL, an error message or a returned value.
 * Errors carry a fixed, sanitized shape (kind, HTTP status, provider code).
 */

export const POSTONCE_REQUEST_TIMEOUT_MS = 15_000;

export type PostOnceOperation = "list_accounts" | "tiktok_creator_info" | "create_internal_draft";

export type PostOnceErrorKind =
  | "auth"                 // 401: key missing, invalid, revoked or expired
  | "forbidden"            // 403: scope missing, cross-user target, plan limit
  | "not_found"            // 404
  | "idempotency_conflict" // 409 idempotency_key_reused: NEVER retry
  | "conflict"             // other 409
  | "validation"           // 400 / 422
  | "rate_limited"         // 429
  | "provider_unavailable" // 5xx
  | "timeout"
  | "network"
  | "response_interrupted" // 2xx whose body was cut off or unreadable: outcome UNCERTAIN
  | "invalid_response";    // complete body with an unexpected shape

/**
 * Retryable kinds are safe to retry because every write carries a stable
 * Idempotency-Key: a retry of an uncertain draft replays the original rather
 * than creating a second one. Callers MUST reuse the same key.
 */
const RETRYABLE: ReadonlySet<PostOnceErrorKind> = new Set(["rate_limited", "provider_unavailable", "timeout", "network", "response_interrupted"]);

/** Provider error codes are untrusted: only short snake_case identifiers are kept. */
const SAFE_PROVIDER_CODE = /^[a-z][a-z0-9_]{0,63}$/;

export function safeProviderCode(value: unknown): string | null {
  return typeof value === "string" && SAFE_PROVIDER_CODE.test(value) ? value : null;
}

export class PostOnceApiError extends Error {
  readonly operation: PostOnceOperation;
  readonly kind: PostOnceErrorKind;
  readonly status: number | null;
  readonly providerCode: string | null;
  readonly retryable: boolean;
  constructor(operation: PostOnceOperation, kind: PostOnceErrorKind, status: number | null, providerCode: string | null) {
    super(`postonce_${operation}_${kind}`);
    this.name = "PostOnceApiError";
    this.operation = operation;
    this.kind = kind;
    this.status = status;
    this.providerCode = safeProviderCode(providerCode);
    this.retryable = RETRYABLE.has(kind);
  }
}

export interface PostOnceAccount {
  id: string;
  platform: string;
  username: string | null;
  status: string;
  externalUserId: string | null;
}

export interface PostOnceTikTokCreatorInfoRaw {
  creatorNickname: string | null;
  creatorUsername: string | null;
  privacyLevelOptions: string[];
  commentDisabled: boolean | null;
  duetDisabled: boolean | null;
  stitchDisabled: boolean | null;
  maxVideoPostDurationSec: number | null;
}

export interface PostOnceDraft {
  id: string;
}

export interface PostOnceClient {
  listAccounts(externalUserId: string): Promise<PostOnceAccount[]>;
  getTikTokCreatorInfo(accountId: string): Promise<PostOnceTikTokCreatorInfoRaw>;
  createInternalDraft(input: { content: string; idempotencyKey: string }): Promise<PostOnceDraft>;
}

export interface PostOnceClientOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

function classifyStatus(status: number, providerCode: string | null): PostOnceErrorKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return providerCode === "idempotency_key_reused" ? "idempotency_conflict" : "conflict";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "provider_unavailable";
  return "validation";
}

const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
const bool = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);

export function createPostOnceClient({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = POSTONCE_REQUEST_TIMEOUT_MS }: PostOnceClientOptions): PostOnceClient {
  if (!apiKey) throw new Error("postonce_api_key_missing");

  async function request(
    operation: PostOnceOperation,
    method: "GET" | "POST",
    path: string,
    { query, body, idempotencyKey }: { query?: Record<string, string>; body?: Json; idempotencyKey?: string } = {},
  ): Promise<Json> {
    if (!path.startsWith("/v1/")) throw new PostOnceApiError(operation, "validation", null, "path_not_allowed");
    const url = new URL(`${POSTONCE_API_BASE}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);

    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    let response: Response;
    try {
      response = await fetchImpl(url.href, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      throw new PostOnceApiError(operation, name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", null, null);
    }

    // Reading the body can fail after the headers arrived (connection reset,
    // timeout mid-body). For a 2xx that means PostOnce may have acted, so the
    // outcome is uncertain: report it as retryable, never as a final failure.
    let text: string | null = null;
    try {
      text = await response.text();
    } catch {
      text = null;
    }
    let json: Json | null = null;
    let parseFailed = false;
    if (text) {
      try {
        const value: unknown = JSON.parse(text);
        if (value && typeof value === "object" && !Array.isArray(value)) json = value as Json;
      } catch {
        parseFailed = true;
      }
    }
    if (!response.ok) {
      const providerCode = safeProviderCode((json?.error as Json | undefined)?.code);
      throw new PostOnceApiError(operation, classifyStatus(response.status, providerCode), response.status, providerCode);
    }
    if (!text || parseFailed) {
      // Unreadable, empty or truncated success body: uncertain, retry with the same key.
      throw new PostOnceApiError(operation, "response_interrupted", response.status, null);
    }
    if (!json) throw new PostOnceApiError(operation, "invalid_response", response.status, null);
    return json;
  }

  return {
    async listAccounts(externalUserId) {
      const json = await request("list_accounts", "GET", "/v1/accounts", { query: { external_user_id: externalUserId } });
      if (!Array.isArray(json.data)) throw new PostOnceApiError("list_accounts", "invalid_response", 200, null);
      return (json.data as Json[]).map((row) => {
        const id = str(row?.id);
        if (!id) throw new PostOnceApiError("list_accounts", "invalid_response", 200, null);
        return {
          id,
          platform: str(row.platform) ?? "unknown",
          username: str(row.username),
          status: str(row.status) ?? "unknown",
          externalUserId: str(row.external_user_id),
        };
      });
    },

    async getTikTokCreatorInfo(accountId) {
      const json = await request("tiktok_creator_info", "GET", `/v1/accounts/${encodeURIComponent(accountId)}/tiktok/creator-info`);
      const data = json.data as Json | undefined;
      if (!data || typeof data !== "object") throw new PostOnceApiError("tiktok_creator_info", "invalid_response", 200, null);
      const options = Array.isArray(data.privacy_level_options) ? data.privacy_level_options.filter((v): v is string => typeof v === "string") : [];
      const maxSec = typeof data.max_video_post_duration_sec === "number" && Number.isFinite(data.max_video_post_duration_sec)
        ? data.max_video_post_duration_sec
        : null;
      return {
        creatorNickname: str(data.creator_nickname),
        creatorUsername: str(data.creator_username),
        privacyLevelOptions: options,
        commentDisabled: bool(data.comment_disabled),
        duetDisabled: bool(data.duet_disabled),
        stitchDisabled: bool(data.stitch_disabled),
        maxVideoPostDurationSec: maxSec,
      };
    },

    async createInternalDraft({ content, idempotencyKey }) {
      if (!idempotencyKey) throw new PostOnceApiError("create_internal_draft", "validation", null, "idempotency_key_required");
      // Caption-only body: no account target, media, schedule or platform options.
      const json = await request("create_internal_draft", "POST", "/v1/drafts", { body: { content }, idempotencyKey });
      const id = str((json.data as Json | undefined)?.id);
      if (!id) throw new PostOnceApiError("create_internal_draft", "invalid_response", 200, null);
      return { id };
    },
  };
}
