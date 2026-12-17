import "server-only";

import { normalizePlan, type PlanId } from "../billing/plans.ts";
import { createPostOnceClient } from "./client.ts";
import { isPostOnceRealSendingEnabled, readPostOnceConfig, readPostOnceRoutingConfig } from "./config.ts";
import type { PostOnceMediaSigner } from "./media-binding.ts";
import { POSTONCE_PUBLIC_POSTING_CONFIRMED } from "./post-sheet.ts";
import { createPostOnceTikTokAdapter } from "./tiktok-adapter.ts";
import { runPostOnceTikTokPublishWorker, type PostOnceJobOutcome } from "./tiktok-publish-worker.ts";
import { reconcilePostOnceTikTokPosts } from "./tiktok-reconcile.ts";
import type { PostOnceDb } from "./tiktok-routing.ts";
import {
  POSTONCE_TIKTOK_OPTIONS_CONTRACT, PostOnceSendRefusal, createPostOnceTikTokPostReaderFromEnv, createPostOnceTikTokSender,
  type PostOnceTikTokPostReader, type PostOnceTikTokSender,
} from "./tiktok-sender.ts";

/**
 * PostOnce TikTok SINGLE-ACCOUNT PILOT runner — server-only, NOT scheduled.
 *
 * The only path from a route to the general worker. It adds the application
 * layer the database (0095–0098) does not have, and every check fails CLOSED:
 *
 *   1. Application emergency stop: sending is stopped unless
 *      POSTONCE_TIKTOK_APP_STOP is exactly "released". Unset, empty or any
 *      other value = stopped. Independent of, and in addition to, the database
 *      stop (postonce_tiktok_emergency_stop), which is also read here and must
 *      answer exactly `false`; an error or any other answer = stopped.
 *   2. The existing real-sending, adapter and routing configuration.
 *   3. Customer release (0105): the business must hold an ACTIVE operator
 *      release (postonce_tiktok_business_releases, service-only). No row,
 *      a revoked row or an unreadable row = refused. Replaces the env allowlist.
 *   4. A per-business rolling 24-hour send limit: the business's plan limit
 *      (POSTONCE_TIKTOK_DAILY_SENDS_BY_PLAN), capped by the release's own
 *      ceiling, counted from first_sent_at in the queue, excluding the row's
 *      own retries. An unreadable count refuses. The database enforces the
 *      release ceiling again under a lock (0105).
 *   5. The TikTok option contract: confirmed by PostOnce in writing and
 *      documented (2026-12-14), recorded in CODE as
 *      POSTONCE_TIKTOK_OPTIONS_PROVIDER_CONFIRMED (a reviewed change).
 *   6. Privacy release: POSTONCE_TIKTOK_PILOT_PRIVACY is `private_only` when
 *      unset; only the exact value `public_allowed` lets a non-private row send
 *      (and only while POSTONCE_PUBLIC_POSTING_CONFIRMED is true in code). Any
 *      other value blocks the pilot entirely.
 *   7. At most POSTONCE_WORKER_CLAIMS_PER_RUN claims per run.
 *
 * What it reuses unchanged: 0098's one-shot send authorization (the general
 * claim returns ONLY the row a live, unexpired authorization names, so each
 * send still needs an operator grant), the lease, the approval/consent/account
 * gate, Pause all, cancellation, the per-version idempotency key, the bound
 * media URL, the uncertain/unresolved retry rules and reconciliation.
 *
 * Output is counts only: no row ids, captions, accounts, URLs or keys.
 */

/**
 * PostOnce confirmed in writing (2026-12-14) that these option names are
 * forwarded to TikTok, and documented them (docs.postonce.to/guides/partner-integration).
 */
export const POSTONCE_TIKTOK_OPTIONS_PROVIDER_CONFIRMED = true;
/**
 * TikTok sends per business per rolling 24 hours, by Voom plan (product
 * entitlement, not billing truth). Every value stays well under TikTok's own
 * per-creator posting cap; the release row's ceiling (1–10) applies on top.
 */
export const POSTONCE_TIKTOK_DAILY_SENDS_BY_PLAN: Readonly<Record<PlanId, number>> = { free: 1, pro: 3, max: 10 };
/** Sends per worker run; each takes ~12 s end to end, inside the route's 60 s budget. */
export const POSTONCE_WORKER_CLAIMS_PER_RUN = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

type EnvLike = Record<string, string | undefined>;

export type PostOncePilotBlock =
  | "app_stop_engaged"
  | "real_sending_disabled"
  | "privacy_mode_invalid"
  | "options_unconfirmed";

export type PostOncePilotPrivacyMode = "private_only" | "public_allowed";

export interface PostOncePilotConfig {
  apiKey: string;
  externalIdSecret: string;
  privacyMode: PostOncePilotPrivacyMode;
}

const text = (value: string | undefined) => String(value ?? "").trim();

export function isPostOnceAppStopReleased(env: EnvLike = process.env): boolean {
  return text(env.POSTONCE_TIKTOK_APP_STOP) === "released";
}

export interface PostOnceBusinessRelease { businessId: string; ownerId: string; dailySendLimit: number; plan: PlanId }

/** The business's ACTIVE operator release (0105) with its plan; null when absent, revoked or unreadable. */
export async function readPostOnceBusinessRelease(db: PostOnceDb, businessId: string): Promise<PostOnceBusinessRelease | null> {
  try {
    const [{ data: release, error }, { data: business, error: businessError }] = await Promise.all([
      db.from("postonce_tiktok_business_releases").select("business_id,owner_user_id,daily_send_limit,revoked_at")
        .eq("business_id", businessId).maybeSingle(),
      db.from("businesses").select("id,owner_user_id,plan").eq("id", businessId).maybeSingle(),
    ]);
    if (error || businessError || !release || !business || release.revoked_at !== null) return null;
    if (release.owner_user_id !== business.owner_user_id) return null;
    const limit = Number(release.daily_send_limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) return null;
    return { businessId: String(business.id), ownerId: String(business.owner_user_id), dailySendLimit: limit, plan: normalizePlan(business.plan) };
  } catch {
    return null;
  }
}

/** Rolling 24-hour sends allowed: the plan's limit, never above the release's ceiling. */
export function postOnceDailySendLimit(release: Pick<PostOnceBusinessRelease, "dailySendLimit" | "plan">): number {
  return Math.min(POSTONCE_TIKTOK_DAILY_SENDS_BY_PLAN[release.plan], release.dailySendLimit);
}

/** Hide and refuse the PostOnce entry points for every owner whose business is not released (0105). */
export async function isPostOncePilotOwnerAllowed(db: PostOnceDb, ownerId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from("businesses").select("id").eq("owner_user_id", ownerId).maybeSingle();
    if (error || typeof data?.id !== "string") return false;
    return (await readPostOnceBusinessRelease(db, data.id))?.ownerId === ownerId;
  } catch {
    return false;
  }
}

/** Unset = private_only. Only the exact value `public_allowed` releases public sends; anything else is invalid. */
export function readPostOncePilotPrivacyMode(env: EnvLike = process.env): PostOncePilotPrivacyMode | null {
  const raw = text(env.POSTONCE_TIKTOK_PILOT_PRIVACY);
  if (!raw || raw === "private_only") return "private_only";
  return raw === "public_allowed" ? "public_allowed" : null;
}

/** Every application gate, in order. The first failure is reported; nothing is partially enabled. */
export function readPostOncePilotConfig(env: EnvLike = process.env): { config: PostOncePilotConfig } | { blocked: PostOncePilotBlock } {
  if (!isPostOnceAppStopReleased(env)) return { blocked: "app_stop_engaged" };
  const adapter = readPostOnceConfig(env);
  if (!isPostOnceRealSendingEnabled(env) || !adapter || !readPostOnceRoutingConfig(env)) return { blocked: "real_sending_disabled" };
  const privacyMode = readPostOncePilotPrivacyMode(env);
  if (privacyMode === null) return { blocked: "privacy_mode_invalid" };
  if (!POSTONCE_TIKTOK_OPTIONS_PROVIDER_CONFIRMED) return { blocked: "options_unconfirmed" };
  return { config: { apiKey: adapter.apiKey, externalIdSecret: adapter.externalIdSecret, privacyMode } };
}

/**
 * Wraps the real sender with the per-business gates. Refusals are
 * PostOnceSendRefusal BEFORE the database gate, so the worker hands a
 * never-sent row back and a retry stays uncertain (never failed).
 */
export function createPostOncePilotSender({ inner, db, privacyMode = "private_only", wallClock = () => Date.now() }: {
  inner: PostOnceTikTokSender;
  db: PostOnceDb;
  /** Default private_only: a non-private row is handed back unsent until public is released. */
  privacyMode?: PostOncePilotPrivacyMode;
  /** Epoch ms. The window is real time: first_sent_at is stamped by the database clock, not the run's schedule clock. */
  wallClock?: () => number;
}): PostOnceTikTokSender {
  const refuse = (code: string, status: "scheduled" | "needs_declaration"): never => { throw new PostOnceSendRefusal(code, status); };

  async function released(businessId: string): Promise<PostOnceBusinessRelease> {
    return (await readPostOnceBusinessRelease(db, String(businessId))) ?? refuse("business_not_released", "scheduled");
  }

  async function sendsInWindow(release: PostOnceBusinessRelease, idempotencyKey: string, dailyLimit: number): Promise<number> {
    // One extra slot: the row's own earlier attempt (a retry) is not a new send.
    const { data, error: countError } = await db.from("postonce_tiktok_publish_queue").select("idempotency_key")
      .eq("owner_user_id", release.ownerId)
      .gte("first_sent_at", new Date(wallClock() - DAY_MS).toISOString())
      .limit(dailyLimit + 2);
    if (countError || !Array.isArray(data)) return refuse("send_limit_unverifiable", "scheduled");
    return (data as { idempotency_key: string }[]).filter((row) => row.idempotency_key !== idempotencyKey).length;
  }

  return {
    async verifyAccount(input) {
      // Before any provider call: an unreleased business is never looked up at PostOnce.
      await released(input.businessId);
      await inner.verifyAccount(input);
    },
    getPost: inner.getPost,
    async createPost(input) {
      const ctx = input?.context;
      if (!ctx?.planned) return refuse("sender_context_missing", "scheduled");
      const release = await released(ctx.businessId);
      // Duet/Stitch: any consented combination is sent explicitly. TikTok's own
      // records showed both flags honored either way (2026-12-17 evidence); the
      // inner sender still validates the full consent fingerprint.
      if (ctx.planned.privacyLevel !== "SELF_ONLY") {
        if (!POSTONCE_PUBLIC_POSTING_CONFIRMED) refuse("public_posting_unconfirmed", "needs_declaration");
        // The creator's choice stays valid; the operator has not released public sends yet.
        if (privacyMode !== "public_allowed") refuse("public_posting_not_released", "scheduled");
      }
      const dailyLimit = postOnceDailySendLimit(release);
      if (await sendsInWindow(release, ctx.planned.idempotencyKey, dailyLimit) >= dailyLimit) refuse("daily_send_limit_reached", "scheduled");
      return inner.createPost(input);
    },
  };
}

/** A reconciler input that can only read: create and verify always refuse. */
function readOnlySender(reader: PostOnceTikTokPostReader): PostOnceTikTokSender {
  return {
    getPost: reader.getPost,
    verifyAccount: async () => { throw new PostOnceSendRefusal("read_only", "scheduled"); },
    createPost: async () => { throw new PostOnceSendRefusal("read_only", "scheduled"); },
  };
}

/** The database stop must answer exactly `false` to count as released. */
export async function readPostOnceDbStopReleased(db: PostOnceDb): Promise<boolean> {
  try {
    const { data, error } = await db.rpc("postonce_tiktok_emergency_stopped", {});
    return !error && data === false;
  } catch {
    return false;
  }
}

const WATCHED = ["scheduled", "sending", "send_uncertain", "provider_processing", "unresolved", "failed", "reconnect_required", "needs_declaration"] as const;

/** Bounded queue counts for monitoring; null when unreadable. */
export async function readPostOnceQueueHealth(db: PostOnceDb): Promise<Record<string, number> | null> {
  try {
    const { data, error } = await db.from("postonce_tiktok_publish_queue").select("status").in("status", [...WATCHED]).limit(1000);
    if (error || !Array.isArray(data)) return null;
    const counts: Record<string, number> = Object.fromEntries(WATCHED.map((s) => [s, 0]));
    for (const row of data as { status: string }[]) counts[row.status] = (counts[row.status] ?? 0) + 1;
    return counts;
  } catch {
    return null;
  }
}

export interface PostOncePilotRunResult {
  stops: { app: "released" | "engaged"; database: "released" | "engaged" };
  publish: { ran: boolean; blocked: PostOncePilotBlock | "database_stop_engaged" | null; claimed: number; outcomes: Partial<Record<PostOnceJobOutcome, number>> };
  reconcile: { ran: boolean; checked: number; errors: number; failed: boolean };
  queue: Record<string, number> | null;
  /** Rows a human must look at: possibly delivered but unproven. */
  attention: number | null;
}

export async function runPostOnceTikTokPilot({
  db, env = process.env, now = new Date(), fetchImpl, signMedia, mediaOrigin,
}: {
  db: PostOnceDb;
  env?: EnvLike;
  now?: Date;
  fetchImpl?: typeof fetch;
  signMedia?: PostOnceMediaSigner | null;
  mediaOrigin?: string | null;
}): Promise<PostOncePilotRunResult> {
  const dbReleased = await readPostOnceDbStopReleased(db);
  const stops = { app: isPostOnceAppStopReleased(env) ? "released" as const : "engaged" as const, database: dbReleased ? "released" as const : "engaged" as const };

  // Reading provider status never sends; it finishes in-flight rows even while stopped.
  const reconcile = { ran: false, checked: 0, errors: 0, failed: false };
  const reader = createPostOnceTikTokPostReaderFromEnv(env, fetchImpl);
  if (reader) {
    try {
      const r = await reconcilePostOnceTikTokPosts({ db, sender: readOnlySender(reader), limit: 20, now });
      Object.assign(reconcile, { ran: r.ran, checked: r.checked, errors: r.errors });
    } catch {
      reconcile.failed = true;
    }
  }

  const publish: PostOncePilotRunResult["publish"] = { ran: false, blocked: null, claimed: 0, outcomes: {} };
  const gate = readPostOncePilotConfig(env);
  if ("blocked" in gate) publish.blocked = gate.blocked;
  else if (!dbReleased) publish.blocked = "database_stop_engaged";
  else {
    const { config } = gate;
    const client = createPostOnceClient({ apiKey: config.apiKey, fetchImpl });
    const inner = createPostOnceTikTokSender({
      client,
      adapter: createPostOnceTikTokAdapter({ config: { apiKey: config.apiKey, externalIdSecret: config.externalIdSecret }, client }),
      externalIdSecret: config.externalIdSecret,
      tiktokOptionsContract: POSTONCE_TIKTOK_OPTIONS_CONTRACT,
    });
    const sender = createPostOncePilotSender({ inner, db, privacyMode: config.privacyMode });
    const result = await runPostOnceTikTokPublishWorker({
      db, sender, now, limit: POSTONCE_WORKER_CLAIMS_PER_RUN,
      ...(signMedia !== undefined ? { signMedia } : {}),
      ...(mediaOrigin !== undefined ? { mediaOrigin } : {}),
    });
    publish.ran = result.ran;
    publish.claimed = result.claimed;
    for (const outcome of Object.values(result.outcomes)) publish.outcomes[outcome] = (publish.outcomes[outcome] ?? 0) + 1;
  }

  const queue = await readPostOnceQueueHealth(db);
  return { stops, publish, reconcile, queue, attention: queue ? queue.send_uncertain + queue.unresolved : null };
}
