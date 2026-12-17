import "server-only";

import { PostOnceApiError, type PostOnceErrorKind } from "./client.ts";
import { PostOnceAdapterError } from "./tiktok-adapter.ts";
import {
  PostOnceMediaBindingError, bindPostOnceTikTokMedia, postOnceMediaOrigin, readStoredPostOnceTikTokMedia,
  supabasePostOnceMediaSigner,
  type PostOnceBoundMedia, type PostOnceMediaBindingCode, type PostOnceMediaSigner,
} from "./media-binding.ts";
import type { PostOnceDb } from "./tiktok-routing.ts";
import { PostOnceSendRefusal, type PostOnceTikTokPostRequest, type PostOnceTikTokSender } from "./tiktok-sender.ts";

/**
 * PostOnce TikTok publishing worker — server-only, NOT scheduled anywhere.
 *
 * No route or cron calls this. It runs only when given a sender, and the only
 * sender that exists outside tests refuses to be created (tiktok-sender.ts).
 *
 * Every safety rule lives in migrations 0095 + 0096; this worker follows them:
 *   - claim_due_postonce_tiktok_jobs leases rows with a fresh claim token (and,
 *     on the database clock, moves sends older than the 20-hour retry window
 *     to 'unresolved' instead of re-claiming them);
 *   - local pre-send checks (declaration, media, account ownership) can only
 *     hand a never-sent row back (return_postonce_tiktok_claim);
 *   - begin_postonce_tiktok_send is the last gate: current lease, the 20-hour
 *     cutoff, exact approved version, consent fingerprint and account, live
 *     connection for THAT account, cancellation and Pause all, and (0097) the
 *     stored media binding. It returns the ONE account and the ONE idempotency
 *     key every attempt must use.
 *
 * Media (0097): a never-sent attempt binds ONE 72-hour signed URL to the row
 * under its claim (bind_postonce_tiktok_media) just before the gate; a retry
 * of a possibly-delivered send never signs anything and reads the stored URL
 * back (read_postonce_tiktok_media_binding), so its body stays byte-identical.
 * The URL is never on the claimed row, never logged and never returned.
 *
 * Stall protection: the gate runs inside `authorize()`, which the sender calls
 * immediately before the create-post HTTP request, so lease, eligibility and
 * cutoff are re-validated by the database at the last moment, after any stall
 * in pre-checks or media preparation. The hold clock starts BEFORE the claim
 * call, so a slow claim counts against the budget. A passed authorize() fixes
 * an absolute dispatch deadline (the earlier of the gate budget and the hold
 * budget) that the sender checks synchronously immediately before the request. A superseded worker's old claim token is
 * refused there (postonce_tiktok_not_claimed) and nothing is sent. authorize()
 * also refuses if this worker has held its claim longer than `holdBudgetMs`
 * (well inside the stale-lease window) or if the gate itself took longer than
 * `gateBudgetMs`; after a passed gate that refusal is recorded as uncertain
 * (nothing was sent; a later retry uses the same key, inside the window).
 *
 * Outcomes after the gate (the row counts as possibly received by PostOnce):
 *   - unclear outcome (timeout, reset, truncated body, 5xx, 429, or 409
 *     idempotency_request_in_progress) -> uncertain: retried later with the
 *     SAME key and body, or 'unresolved' once the window/budget is spent;
 *   - 409 idempotency_key_reused -> 'unresolved' immediately: PostOnce holds a
 *     different request under this key, so neither retry nor failure is safe;
 *   - a definitive rejection fails the row only on its FIRST attempt; a
 *     rejection of a RETRY cannot prove the earlier attempt was not accepted;
 *   - an accepted post id is recorded as provider_processing, never published.
 *     PostOnce's Idempotency-Replayed flag is reported for diagnostics only.
 */

/** Outcomes that prove PostOnce did not accept THIS request. */
const DEFINITIVE_REJECTIONS: ReadonlySet<PostOnceErrorKind> = new Set(["auth", "forbidden", "not_found", "validation"]);
const SAFE_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const POST_ID = /^[!-~]{1,200}$/;

interface QueueJob {
  id: string;
  owner_user_id: string;
  draft_id: string;
  approved_content_version: string | number;
  status: string;
  claim_token: string | null;
  postonce_account_id: string;
  idempotency_key: string;
  title: string;
  privacy_level: string | null;
  disable_comment: boolean | null;
  disable_duet: boolean | null;
  disable_stitch: boolean | null;
  brand_content_toggle: boolean | null;
  brand_organic_toggle: boolean | null;
  is_aigc: boolean | null;
  first_sent_at: string | null;
  media_storage_path?: string | null;
  media_byte_size?: string | number | null;
  media_url_expires_at?: string | null;
}

export type PostOnceJobOutcome =
  | "accepted"
  | "accepted_unrecorded"
  | "uncertain"
  | "unresolved"
  | "failed"
  | "returned"
  | "lease_lost";

export interface PostOnceWorkerResult {
  ran: boolean;
  reason?: "sending_disabled";
  claimed: number;
  outcomes: Record<string, PostOnceJobOutcome>;
  /** Row id -> PostOnce's Idempotency-Replayed flag for accepted sends (diagnostics only). */
  replayed?: Record<string, boolean | null>;
}

/**
 * 0098 refusals at the send gate: the database emergency stop is engaged, or
 * no live send authorization names this row. The gate rolled back; nothing was
 * sent. (0098 also makes the general claim return nothing in those states.)
 */
// 0105: daily_send_limit = the released business is at its rolling 24-hour limit (checked under the release lock).
const AUTHORIZATION_REFUSALS = ["emergency_stop", "send_not_authorized", "send_authorization_expired", "send_authorization_consumed", "daily_send_limit"] as const;
export type PostOnceAuthorizationRefusal = (typeof AUTHORIZATION_REFUSALS)[number];

/** Thrown by authorize(): the sender must not send. */
class PostOnceSendRefused extends Error {
  readonly code: string;
  readonly exit: () => Promise<PostOnceJobOutcome>;
  constructor(code: string, exit: () => Promise<PostOnceJobOutcome>) {
    super(`postonce_send_refused_${code}`);
    this.name = "PostOnceSendRefused";
    this.code = code;
    this.exit = exit;
  }
}

interface WorkerContext {
  db: PostOnceDb;
  sender: PostOnceTikTokSender;
  clock: () => number;
  claimedAt: number;
  holdBudgetMs: number;
  gateBudgetMs: number;
  replayed: Record<string, boolean | null>;
  signMedia: PostOnceMediaSigner | null;
  wallClock: () => number;
  mediaOrigin: string | null;
}

const code = (value: string) => (SAFE_CODE.test(value) ? value : "postonce_unknown_error");
const first = <T>(data: unknown): T | null => (Array.isArray(data) ? (data[0] as T) ?? null : (data as T) ?? null);
const errorText = (error: unknown) => String((error as { message?: unknown } | null)?.message ?? "");

export async function runPostOnceTikTokPublishWorker({
  db, sender, now = new Date(), limit = 5, maxAttempts = 5, staleAfterSeconds = 900,
  clock = () => performance.now(), holdBudgetMs, gateBudgetMs = 10_000, signMedia, wallClock = () => Date.now(),
  mediaOrigin = postOnceMediaOrigin(),
}: {
  db: PostOnceDb;
  sender: PostOnceTikTokSender | null;
  now?: Date;
  limit?: number;
  maxAttempts?: number;
  staleAfterSeconds?: number;
  /** Monotonic milliseconds; injectable for tests. */
  clock?: () => number;
  /** Longest a claim may be held before sending. Default: half the stale-lease window. */
  holdBudgetMs?: number;
  /** Longest the send gate round-trip may take before the send is refused. */
  gateBudgetMs?: number;
  /** Signs the private video once per attempt. Default: the db client's own Storage (none: nothing is sent). */
  signMedia?: PostOnceMediaSigner | null;
  /** Epoch milliseconds, for the recorded URL expiry; injectable for tests. */
  wallClock?: () => number;
  /** The only origin a signed media URL may have. Default: the configured Supabase project. */
  mediaOrigin?: string | null;
}): Promise<PostOnceWorkerResult> {
  if (!sender) return { ran: false, reason: "sending_disabled", claimed: 0, outcomes: {} };
  const stale = Math.max(1, Math.floor(staleAfterSeconds));
  // Started BEFORE the claim: time spent claiming counts against the hold budget.
  const claimedAt = clock();
  // With 0098 installed this claims nothing while the database emergency stop
  // is engaged or no live send authorization exists.
  const { data, error } = await db.rpc("claim_due_postonce_tiktok_jobs", {
    p_limit: limit, p_now: now.toISOString(), p_max_attempts: maxAttempts,
    p_stale_after: `${stale} seconds`,
  });
  if (error) throw new Error("postonce_tiktok_claim_failed");
  const ctx: WorkerContext = {
    db, sender, clock, claimedAt,
    holdBudgetMs: Math.min(holdBudgetMs ?? Infinity, (stale * 1000) / 2),
    gateBudgetMs, replayed: {},
    signMedia: signMedia === undefined ? supabasePostOnceMediaSigner(db) : signMedia,
    wallClock, mediaOrigin,
  };
  const jobs = (Array.isArray(data) ? data : data ? [data] : []) as QueueJob[];
  const outcomes: Record<string, PostOnceJobOutcome> = {};
  for (const job of jobs) outcomes[job.id] = await processJob(ctx, job);
  return { ran: true, claimed: jobs.length, outcomes, replayed: ctx.replayed };
}

async function returnClaim(db: PostOnceDb, job: QueueJob, status: string, failureCode: string): Promise<PostOnceJobOutcome> {
  const { data } = await db.rpc("return_postonce_tiktok_claim", {
    p_id: job.id, p_owner: job.owner_user_id, p_claim_token: job.claim_token, p_status: status, p_failure_code: failureCode,
  });
  // false: the lease was lost or the row was already sent; either way, leave it.
  return data === true ? "returned" : "lease_lost";
}

async function recordUncertain(db: PostOnceDb, job: QueueJob, failureCode: string): Promise<PostOnceJobOutcome> {
  const { data, error } = await db.rpc("record_postonce_tiktok_send_uncertain", {
    p_id: job.id, p_owner: job.owner_user_id, p_claim_token: job.claim_token, p_failure_code: code(failureCode),
  });
  // On a database error the row stays 'sending' and is re-claimed as a retry
  // with the same key after the stale window: still never assumed failed.
  if (error || data === null) return "lease_lost";
  return data === "unresolved" ? "unresolved" : "uncertain";
}

/**
 * Possibly delivered, but a retry is unsafe (PostOnce holds a different request
 * under this key): stop now. Fenced on the current claim token; the table's
 * constraints require first_sent_at for 'unresolved'. 0095/0096 have no RPC for
 * this transition, so it is a single conditional UPDATE (service role only).
 */
async function markUnresolved(db: PostOnceDb, job: QueueJob, failureCode: string): Promise<PostOnceJobOutcome> {
  const { data, error } = await db.from("postonce_tiktok_publish_queue")
    .update({ status: "unresolved", claimed_at: null, claim_token: null, failure_code: code(failureCode) })
    .eq("id", job.id).eq("owner_user_id", job.owner_user_id)
    .eq("status", "sending").eq("claim_token", job.claim_token)
    .select("id");
  if (error || !Array.isArray(data) || data.length !== 1) return "lease_lost";
  return "unresolved";
}

async function processJob(ctx: WorkerContext, job: QueueJob): Promise<PostOnceJobOutcome> {
  const { db, sender, clock } = ctx;
  if (job.status !== "sending" || !job.claim_token) return "lease_lost";
  const isRetry = job.first_sent_at !== null;
  // Before the gate a never-sent row can be handed back; a retry cannot.
  const preSendExit = (status: string, failureCode: string) =>
    isRetry ? recordUncertain(db, job, failureCode) : returnClaim(db, job, status, failureCode);

  if (!job.privacy_level) return preSendExit("needs_declaration", "declaration_missing");
  const { data: asset, error: assetError } = await db.from("post_draft_assets").select("storage_path,mime_type,byte_size,status")
    .eq("owner_user_id", job.owner_user_id).eq("draft_id", job.draft_id).maybeSingle();
  if (assetError) return preSendExit("scheduled", "media_read_failed");
  if (!asset || asset.status !== "uploaded") return preSendExit("waiting_for_media", "media_missing");
  const { data: business, error: businessError } = await db.from("businesses").select("id")
    .eq("owner_user_id", job.owner_user_id).maybeSingle();
  if (businessError || !business?.id) return preSendExit("scheduled", "business_read_failed");
  // The approved draft as it is now: the sender re-verifies consent against it.
  const { data: draft, error: draftError } = await db.from("mara_drafts")
    .select("content_meta,content_version,approved_content_version")
    .eq("owner_user_id", job.owner_user_id).eq("id", job.draft_id).maybeSingle();
  if (draftError || !draft) return preSendExit("scheduled", "draft_read_failed");

  // Tenant isolation: the consented account must still be THIS business's
  // active TikTok account at PostOnce before anything is sent to it.
  try {
    await sender.verifyAccount({ businessId: String(business.id), accountId: job.postonce_account_id });
  } catch (err) {
    // A sender gate (e.g. the pilot allowlist) declined before any provider call.
    if (err instanceof PostOnceSendRefusal) return preSendExit(err.status, err.code);
    if (err instanceof PostOnceAdapterError) return preSendExit("reconnect_required", "account_not_verified");
    return preSendExit("scheduled", "account_verify_unavailable");
  }

  const byteSize = asset.byte_size === null || asset.byte_size === undefined ? null : Number(asset.byte_size);
  const media = { storagePath: String(asset.storage_path), mimeType: String(asset.mime_type), byteSize: Number.isFinite(byteSize) ? byteSize : null };
  const privacyLevel = job.privacy_level;
  let authorizeCalls = 0;
  let gatePassed = false;
  let dispatchBy = -Infinity;
  // The request the row describes; the gate must hand back exactly this.
  const planned: PostOnceTikTokPostRequest = {
    accountId: job.postonce_account_id,
    idempotencyKey: job.idempotency_key,
    caption: job.title,
    privacyLevel,
    disableComment: job.disable_comment,
    disableDuet: job.disable_duet,
    disableStitch: job.disable_stitch,
    brandContentToggle: job.brand_content_toggle,
    brandOrganicToggle: job.brand_organic_toggle,
    isAigc: job.is_aigc,
    media,
  };
  const version = (value: unknown) => (value === null || value === undefined ? null : String(value));
  const meta = draft.content_meta && typeof draft.content_meta === "object" ? draft.content_meta as Record<string, unknown> : {};
  const refuse = (failureCode: string, exit: () => Promise<PostOnceJobOutcome>) => new PostOnceSendRefused(failureCode, exit);

  // ONE media reference per attempt, bound before the gate. A retry never signs:
  // it reuses the URL PostOnce may already hold, so the body stays identical.
  const bindingExit = (bindCode: PostOnceMediaBindingCode): (() => Promise<PostOnceJobOutcome>) => {
    switch (bindCode) {
      case "lease_lost": return () => Promise.resolve("lease_lost");
      case "approval_changed": return () => preSendExit("failed", "approval_changed");
      case "consent_changed": return () => preSendExit("needs_declaration", "consent_changed");
      case "media_changed": case "media_path_unsupported": return () => preSendExit("waiting_for_media", bindCode);
      default: return () => preSendExit("scheduled", bindCode);
    }
  };
  let binding: Promise<PostOnceBoundMedia> | null = null;
  function bindMedia(): Promise<PostOnceBoundMedia> {
    binding ??= (async () => {
      try {
        if (isRetry) {
          return await readStoredPostOnceTikTokMedia({
            db, id: job.id, ownerId: job.owner_user_id, claimToken: job.claim_token as string, mediaOrigin: ctx.mediaOrigin,
          });
        }
        return await bindPostOnceTikTokMedia({
          db, signer: ctx.signMedia, id: job.id, ownerId: job.owner_user_id, claimToken: job.claim_token as string,
          storagePath: media.storagePath, byteSize: media.byteSize as number, nowMs: ctx.wallClock(),
          mediaOrigin: ctx.mediaOrigin,
        });
      } catch (err) {
        const bindCode = err instanceof PostOnceMediaBindingError ? err.code : "media_bind_failed";
        throw refuse(bindCode, bindingExit(bindCode));
      }
    })();
    return binding;
  }

  // Runs the database send gate at the last moment. Refusals carry their exit.
  async function authorize(): Promise<PostOnceTikTokPostRequest> {
    if (++authorizeCalls > 1) throw refuse("authorize_repeated", () => Promise.resolve("lease_lost"));
    // The gate requires the binding; a sender that did not bind gets it here.
    const bound = await bindMedia();
    if (clock() - ctx.claimedAt > ctx.holdBudgetMs) {
      throw refuse("claim_stalled", () => preSendExit("scheduled", "claim_stalled"));
    }
    const gateStart = clock();
    const { data: gate, error: gateError } = await db.rpc("begin_postonce_tiktok_send", {
      p_id: job.id, p_owner: job.owner_user_id, p_claim_token: job.claim_token,
    });
    if (gateError) {
      const message = errorText(gateError);
      if (message.includes("postonce_tiktok_not_claimed")) throw refuse("lease_lost", () => Promise.resolve("lease_lost"));
      // 0098: no authorization, or the emergency stop. The gate rolled back; nothing was sent.
      for (const r of AUTHORIZATION_REFUSALS) {
        if (message.includes(`postonce_tiktok_${r}`)) throw refuse(r, () => preSendExit("scheduled", r));
      }
      if (message.includes("postonce_tiktok_retry_window_expired")) throw refuse("retry_window_expired", () => recordUncertain(db, job, "retry_window_expired"));
      if (message.includes("postonce_tiktok_automation_paused")) throw refuse("automation_paused", () => preSendExit("scheduled", "automation_paused"));
      if (message.includes("postonce_tiktok_consent_changed")) throw refuse("consent_changed", () => preSendExit("needs_declaration", "consent_changed"));
      if (message.includes("postonce_tiktok_approval_changed")) throw refuse("approval_changed", () => preSendExit("failed", "approval_changed"));
      if (message.includes("postonce_tiktok_connection_unavailable")) throw refuse("connection_unavailable", () => preSendExit("reconnect_required", "connection_unavailable"));
      if (message.includes("postonce_tiktok_media_changed")) throw refuse("media_changed", () => preSendExit("waiting_for_media", "media_changed"));
      if (message.includes("postonce_tiktok_media_binding_stale")) throw refuse("media_binding_stale", () => preSendExit("scheduled", "media_binding_stale"));
      if (message.includes("postonce_tiktok_media_expired")) throw refuse("media_expired", () => preSendExit("scheduled", "media_expired"));
      // Unknown: the gate may not have committed. A never-sent row is handed
      // back (refused by the database if the gate did commit); a retry stays uncertain.
      throw refuse("send_gate_failed", () => preSendExit("scheduled", "send_gate_failed"));
    }
    gatePassed = true;
    const target = first<{ idempotency_key: string; postonce_account_id: string }>(gate);
    if (!target || target.postonce_account_id !== job.postonce_account_id || target.idempotency_key !== job.idempotency_key) {
      // Nothing was sent, but the row is now marked possibly received: keep it uncertain, never failed.
      throw refuse("send_gate_mismatch", () => recordUncertain(db, job, "send_gate_mismatch"));
    }
    // Stalled during or right after the gate: the lease may be close to being
    // taken over. Nothing has been sent; a later retry reuses the same key.
    const end = clock();
    if (end - gateStart > ctx.gateBudgetMs || end - ctx.claimedAt > ctx.holdBudgetMs) {
      throw refuse("send_stalled", () => recordUncertain(db, job, "send_stalled"));
    }
    // Absolute deadline the sender re-checks synchronously right before dispatch.
    dispatchBy = Math.min(gateStart + ctx.gateBudgetMs, ctx.claimedAt + ctx.holdBudgetMs);
    // Built only from the leased row and the gate's answer: identical on every
    // retry of this approved version (same key, same body).
    return {
      accountId: target.postonce_account_id,
      idempotencyKey: target.idempotency_key,
      caption: job.title,
      privacyLevel,
      disableComment: job.disable_comment,
      disableDuet: job.disable_duet,
      disableStitch: job.disable_stitch,
      brandContentToggle: job.brand_content_toggle,
      brandOrganicToggle: job.brand_organic_toggle,
      isAigc: job.is_aigc,
      // The ONE URL bound for this attempt: the sender must have built its body with it.
      media: { ...media, url: bound.url },
    };
  }

  let accepted;
  try {
    accepted = await sender.createPost({
      media, authorize, bindMedia, clock, deadline: () => dispatchBy,
      context: {
        businessId: String(business.id), draftId: job.draft_id,
        approvedContentVersion: String(job.approved_content_version),
        draftContentVersion: version(draft.content_version),
        draftApprovedContentVersion: version(draft.approved_content_version),
        consent: meta.tiktokPost, planned,
      },
    });
  } catch (err) {
    if (err instanceof PostOnceSendRefused) return err.exit();
    // The sender declined. Before the gate: hand back; after it: nothing was sent, keep uncertain.
    if (err instanceof PostOnceSendRefusal) return gatePassed ? recordUncertain(db, job, err.code) : preSendExit(err.status, err.code);
    // The sender failed before authorizing: nothing can have been sent under our key.
    if (!gatePassed) return preSendExit("scheduled", "postonce_prepare_failed");
    if (err instanceof PostOnceApiError && err.kind === "idempotency_conflict") {
      return markUnresolved(db, job, "postonce_idempotency_key_reused");
    }
    if (err instanceof PostOnceApiError && DEFINITIVE_REJECTIONS.has(err.kind) && !isRetry) {
      const { data: failed } = await db.rpc("fail_postonce_tiktok_send", {
        p_id: job.id, p_owner: job.owner_user_id, p_claim_token: job.claim_token, p_failure_code: code(`postonce_${err.kind}`),
      });
      return failed === true ? "failed" : "lease_lost";
    }
    return recordUncertain(db, job, err instanceof PostOnceApiError ? `postonce_${err.kind}` : "postonce_send_error");
  }
  // A sender that never authorized cannot hold our key or account: ignore its answer.
  if (!gatePassed) return preSendExit("scheduled", "sender_contract_violation");
  if (!accepted || typeof accepted.postId !== "string" || !POST_ID.test(accepted.postId)) {
    return recordUncertain(db, job, "postonce_invalid_response");
  }
  ctx.replayed[job.id] = typeof accepted.replayed === "boolean" ? accepted.replayed : null;
  const { error: recordError } = await db.rpc("record_postonce_tiktok_accepted", {
    p_id: job.id, p_owner: job.owner_user_id, p_post_id: accepted.postId, p_raw_status: accepted.rawStatus,
  });
  // If recording failed the row stays 'sending'; after the stale window it is
  // retried with the same key and PostOnce's replay returns the same post id.
  return recordError ? "accepted_unrecorded" : "accepted";
}
