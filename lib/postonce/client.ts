import "server-only";

import { POSTONCE_API_BASE } from "./config.ts";

/**
 * PostOnce Partner API client — the FOUR operations proven by the isolated
 * POC (2026-12-09), ONE read-only post lookup (owner-authorized 2026-12-11,
 * OpenAPI `GET /v1/posts/{id}`), and ONE create-post call used only by the
 * mocked sender foundation (owner-authorized 2026-12-11; no environment can
 * construct a real sender), and nothing else:
 *
 *   POST /v1/accounts/connect/tiktok               start TikTok OAuth for one tenant
 *   GET  /v1/accounts?external_user_id=…           list a tenant's connected accounts
 *   GET  /v1/accounts/{id}/tiktok/creator-info     TikTok creator posting options
 *   POST /v1/drafts  (Idempotency-Key)             PostOnce INTERNAL draft (never delivered)
 *   GET  /v1/posts/{id}                            READ one post with its per-target state
 *   POST /v1/posts   (Idempotency-Key)             create ONE post from caller-built bytes
 *
 * There is intentionally no method for disconnect, media upload, scheduling,
 * publish-now, cancellation or editing. Adding one requires a separate reviewed
 * change and owner approval. Connect only returns TikTok's authorization link; the
 * connection is proven afterwards by listing the tenant's accounts.
 *
 * Secrets discipline: the partner key travels only in the Authorization
 * header. It is never placed in a URL, an error message or a returned value.
 * Errors carry a fixed, sanitized shape (kind, HTTP status, provider code).
 */

export const POSTONCE_REQUEST_TIMEOUT_MS = 15_000;

export type PostOnceOperation = "connect_tiktok" | "list_accounts" | "tiktok_creator_info" | "create_internal_draft" | "get_post" | "create_post";

export type PostOnceErrorKind =
  | "auth"                 // 401: key missing, invalid, revoked or expired
  | "forbidden"            // 403: scope missing, cross-user target, plan limit
  | "not_found"            // 404
  | "idempotency_conflict" // 409 idempotency_key_reused: NEVER retry
  | "idempotency_in_progress" // 409 idempotency_request_in_progress: same key still processing; retry later with the SAME key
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
const RETRYABLE: ReadonlySet<PostOnceErrorKind> = new Set(["idempotency_in_progress", "rate_limited", "provider_unavailable", "timeout", "network", "response_interrupted"]);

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

/**
 * One target of a post exactly as PostOnce returned it (OpenAPI PostTarget).
 * Nullable fields stay null: nothing is inferred or defaulted.
 */
export interface PostOnceRawPostTarget {
  targetPostId: string | null;
  accountId: string | null;
  platform: string | null;
  /** Raw target status (OpenAPI enum: pending, scheduled, processing, submitted, published, failed, skipped, cancelled). */
  status: string | null;
  platformPostId: string | null;
  platformPostUrl: string | null;
}

export interface PostOnceCreatedPost {
  id: string;
  /** Raw status of the new post (diagnostics only; never proof). */
  status: string | null;
  /** `Idempotency-Replayed` response header, if PostOnce sends one (undocumented; diagnostics only). */
  replayed: boolean | null;
}

export interface PostOnceRawPost {
  id: string;
  /** Raw OVERALL status (diagnostics only). */
  status: string | null;
  targets: PostOnceRawPostTarget[];
}

export interface PostOnceClient {
  /** Returns TikTok's OAuth link for this tenant; only an https tiktok.com link is accepted. */
  connectTikTok(input: { externalUserId: string; redirectUrl: string }): Promise<{ authorizationUrl: string }>;
  listAccounts(externalUserId: string): Promise<PostOnceAccount[]>;
  getTikTokCreatorInfo(accountId: string): Promise<PostOnceTikTokCreatorInfoRaw>;
  createInternalDraft(input: { content: string; idempotencyKey: string }): Promise<PostOnceDraft>;
  /** Read-only. Throws invalid_response unless the body is `{ data: Post }` with well-typed targets. */
  getPost(postId: string): Promise<PostOnceRawPost>;
  /**
   * POST /v1/posts with the caller's exact body bytes (never re-serialized) and
   * idempotency key. `beforeDispatch` runs synchronously immediately before
   * the request leaves; if it throws, nothing is sent and the error propagates.
   */
  createPost(input: { body: string; idempotencyKey: string; beforeDispatch: () => void }): Promise<PostOnceCreatedPost>;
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
  if (status === 409) {
    if (providerCode === "idempotency_key_reused") return "idempotency_conflict";
    if (providerCode === "idempotency_request_in_progress") return "idempotency_in_progress";
    return "conflict";
  }
  if (status === 429) return "rate_limited";
  if (status >= 500) return "provider_unavailable";
  return "validation";
}

const str = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
/** Strict nullable string: absent/null -> null, non-empty string -> itself, anything else -> malformed. */
const MALFORMED = Symbol("malformed");
const nullableStr = (value: unknown): string | null | typeof MALFORMED =>
  value === undefined || value === null ? null : typeof value === "string" ? (value || null) : MALFORMED;
const bool = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);

export function createPostOnceClient({ apiKey, fetchImpl = globalThis.fetch, timeoutMs = POSTONCE_REQUEST_TIMEOUT_MS }: PostOnceClientOptions): PostOnceClient {
  if (!apiKey) throw new Error("postonce_api_key_missing");

  async function request(
    operation: PostOnceOperation,
    method: "GET" | "POST",
    path: string,
    options: { query?: Record<string, string>; body?: Json; rawBody?: string; idempotencyKey?: string; beforeDispatch?: () => void } = {},
  ): Promise<Json> {
    return (await requestWithHeaders(operation, method, path, options)).json;
  }

  async function requestWithHeaders(
    operation: PostOnceOperation,
    method: "GET" | "POST",
    path: string,
    { query, body, rawBody, idempotencyKey, beforeDispatch }: { query?: Record<string, string>; body?: Json; rawBody?: string; idempotencyKey?: string; beforeDispatch?: () => void } = {},
  ): Promise<{ json: Json; headers: Headers }> {
    if (!path.startsWith("/v1/")) throw new PostOnceApiError(operation, "validation", null, "path_not_allowed");
    const url = new URL(`${POSTONCE_API_BASE}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);

    const payload = rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    // Synchronous last check (e.g. a dispatch deadline): no await separates it from the request.
    beforeDispatch?.();
    let response: Response;
    try {
      response = await fetchImpl(url.href, {
        method,
        headers,
        body: payload,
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
    return { json, headers: response.headers };
  }

  return {
    async connectTikTok({ externalUserId, redirectUrl }) {
      const json = await request("connect_tiktok", "POST", "/v1/accounts/connect/tiktok", {
        body: { external_user_id: externalUserId, redirect_url: redirectUrl },
      });
      const data = json.data as Json | undefined;
      const raw = str(data?.authorization_url);
      let url: URL | null = null;
      try { url = raw ? new URL(raw) : null; } catch { url = null; }
      // Never hand the browser anything but TikTok's own https consent page.
      if (data?.mode !== "oauth_authorization_url" || !url || url.protocol !== "https:"
        || !/(^|\.)tiktok\.com$/.test(url.hostname) || url.username || url.password) {
        throw new PostOnceApiError("connect_tiktok", "invalid_response", 200, null);
      }
      return { authorizationUrl: url.href };
    },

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

    async createPost({ body, idempotencyKey, beforeDispatch }) {
      if (typeof body !== "string" || !body) throw new PostOnceApiError("create_post", "validation", null, "body_required");
      if (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 200) {
        throw new PostOnceApiError("create_post", "validation", null, "idempotency_key_required");
      }
      const { json, headers } = await requestWithHeaders("create_post", "POST", "/v1/posts", { rawBody: body, idempotencyKey, beforeDispatch });
      const data = json.data as Json | undefined;
      const id = str(data?.id);
      const status = nullableStr(data?.status);
      // Accepted but unreadable: the outcome is uncertain, never a failure.
      if (!data || typeof data !== "object" || !id || status === MALFORMED) {
        throw new PostOnceApiError("create_post", "response_interrupted", 200, null);
      }
      const replayedHeader = headers.get("idempotency-replayed");
      const replayed = replayedHeader === "true" ? true : replayedHeader === "false" ? false : null;
      return { id, status: status as string | null, replayed };
    },

    async getPost(postId) {
      if (!str(postId)) throw new PostOnceApiError("get_post", "validation", null, "post_id_required");
      const json = await request("get_post", "GET", `/v1/posts/${encodeURIComponent(postId)}`);
      const bad = () => new PostOnceApiError("get_post", "invalid_response", 200, null);
      const data = json.data as Json | undefined;
      if (!data || typeof data !== "object" || Array.isArray(data)) throw bad();
      const id = str(data.id);
      const status = nullableStr(data.status);
      if (!id || status === MALFORMED || !Array.isArray(data.targets)) throw bad();
      const targets = (data.targets as unknown[]).map((raw): PostOnceRawPostTarget => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad();
        const t = raw as Json;
        const fields = {
          targetPostId: nullableStr(t.target_post_id),
          accountId: nullableStr(t.account_id),
          platform: nullableStr(t.platform),
          status: nullableStr(t.status),
          platformPostId: nullableStr(t.platform_post_id),
          platformPostUrl: nullableStr(t.platform_post_url),
        };
        if (Object.values(fields).some((v) => v === MALFORMED)) throw bad();
        return fields as PostOnceRawPostTarget;
      });
      return { id, status: status as string | null, targets };
    },
  };
}
