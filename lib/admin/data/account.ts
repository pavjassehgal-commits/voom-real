import "server-only";

import { isUuid } from "../audit";
import { all, countRows, isoOrNull, mapAvail, ok, recentRows, rowsWithin, safeCode, shortId, type Avail } from "./common";
import { CONNECTIONS, connectionStatesFor, type ConnectionState } from "./connections";
import { displayName } from "./directory";
import { PUBLISHING_QUEUES, queueRecent, type QueueRow } from "./publishing";
import type { AdminReportSource, ReportRow } from "./source";
import { labelFor, type StatusGroup } from "./statuses";

/**
 * One customer account, for support. Operational facts only: no captions,
 * prompts, pictures, handles or provider ids. The email is masked and exists
 * so an operator can tell two similarly named businesses apart.
 */

export type RecoveryAction = "cancel_video_preparation" | "confirmed_video_rejected" | "refund_undelivered_image" | "refund_orphan_reservation";

/** A paid job whose credits are still held. `actions` mirrors what the database function (0114) will accept. */
export type HeldJob = {
  generationId: string;
  ref: string;
  mediaType: string;
  credits: number;
  heldSince: string | null;
  status: string;
  providerState: string | null;
  /** The exact version the operator is looking at; the database refuses if it moved on. */
  updatedAt: string | null;
  actions: RecoveryAction[];
};

export type CreditState = { allowance: number; used: number; bonusRemaining: number; starterRemaining: number; remaining: number };
export type BillingChange = { at: string | null; before: string; after: string; credits: number; reason: string; operator: string };
export type MediaRow = { ref: string; mediaType: string; label: string; group: StatusGroup; code: string | null; attempts: number | null; at: string | null };

export type AccountReport = {
  businessId: string;
  ownerId: string;
  name: string;
  plan: string;
  automationLevel: string;
  onboardingCompleted: boolean | null;
  businessCreatedAt: string | null;
  accountCreatedAt: string | null;
  maskedEmail: string | null;
  connections: Array<{ key: string; label: string; state: ConnectionState }>;
  credits: Avail<CreditState>;
  posts: Avail<number>;
  held: Avail<HeldJob[]>;
  media: Avail<MediaRow[]>;
  queues: Array<{ key: string; label: string; rows: Avail<QueueRow[]> }>;
  changes: Avail<BillingChange[]>;
};

const LIVE_WAIT_MS = 30 * 60 * 1000;
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Only offers what is safe for the job's stored state, and never for work that may still be running. */
export function recoveryActions(job: ReportRow | null, mediaType: string, heldSince: string | null, nowMs: number): RecoveryAction[] {
  const touched = Date.parse(String(job?.updated_at ?? heldSince ?? ""));
  if (Number.isNaN(touched) || nowMs - touched < LIVE_WAIT_MS) return [];
  if (!job) return mediaType === "video" ? ["refund_orphan_reservation"] : [];
  const uncertain = job.provider_status === "submitting" || job.provider_status === "submission_uncertain";
  if (mediaType === "video" && job.status === "queued") {
    if (job.provider_status === "preparing") return ["cancel_video_preparation"];
    if (uncertain) return ["confirmed_video_rejected"];
  }
  if (mediaType === "image" && job.status === "processing" && job.workflow_atomic_attachment === true && uncertain) return ["refund_undelivered_image"];
  return [];
}

async function heldJobs(source: AdminReportSource, ownerId: string, nowMs: number): Promise<Avail<HeldJob[]>> {
  const held = await rowsWithin(source, "voom_credit_ledger", ["generation_id", "media_type", "credits", "created_at"],
    (query) => query.eq("owner_user_id", ownerId).eq("status", "reserved").order("created_at", { ascending: true }), 50);
  if (held.state !== "ok") return held;
  const ids = held.value.map((row) => String(row.generation_id)).filter(isUuid);
  const jobs = ids.length
    ? await rowsWithin(source, "mara_media_generations", ["id", "status", "provider_status", "workflow_atomic_attachment", "updated_at"],
      (query) => query.eq("owner_user_id", ownerId).in("id", ids), 50)
    : ok<ReportRow[]>([]);
  // Without the job rows every hold would look orphaned, so nothing is offered.
  if (jobs.state !== "ok") return jobs;
  const byId = new Map(jobs.value.map((row) => [String(row.id), row]));
  return mapAvail(held, (rows) => rows.map((row) => {
    const id = String(row.generation_id), job = byId.get(id) ?? null, mediaType = String(row.media_type ?? "unknown"), heldSince = isoOrNull(row.created_at);
    return {
      generationId: id, ref: shortId(id), mediaType, credits: num(row.credits), heldSince,
      status: job ? labelFor("mara_media_generations", job.status).label : "No job recorded",
      providerState: job ? safeCode(job.provider_status) : null,
      updatedAt: job ? isoOrNull(job.updated_at) : null,
      actions: isUuid(id) ? recoveryActions(job, mediaType, heldSince, nowMs) : [],
    };
  }));
}

export async function creditState(source: AdminReportSource, ownerId: string): Promise<Avail<CreditState>> {
  const balance = await source.functions?.creditBalance(ownerId).catch(() => null) as Record<string, unknown> | null | undefined;
  if (!balance || typeof balance.remaining !== "number") return { state: "unavailable", reason: "error" };
  return ok({ allowance: num(balance.allowance) + num(balance.additional), used: num(balance.used), bonusRemaining: num(balance.bonusRemaining), starterRemaining: num(balance.starterRemaining), remaining: balance.remaining });
}

/** "missing" is a real absence; "unavailable" means it could not be read. */
export async function getAccountReport(source: AdminReportSource, businessId: string, nowMs: number): Promise<AccountReport | "missing" | "unavailable"> {
  if (!isUuid(businessId)) return "missing";
  const found = await rowsWithin(source, "businesses", ["id", "owner_user_id", "brand_name", "plan", "automation_level", "onboarding_completed", "created_at"], (query) => query.eq("id", businessId), 1);
  if (found.state !== "ok") return "unavailable";
  const row = found.value[0];
  if (!row) return "missing";
  const ownerId = String(row.owner_user_id);
  const [states, created, maskedEmail, credits, posts, held, media, queues, changes] = await all([
    connectionStatesFor(source, [ownerId], nowMs),
    source.auth.createdAt([ownerId]).catch(() => new Map<string, string>()),
    source.auth.maskedEmail(ownerId).catch(() => null),
    creditState(source, ownerId),
    countRows(source, "mara_drafts", "owner_user_id", (query) => query.eq("owner_user_id", ownerId)),
    heldJobs(source, ownerId, nowMs),
    recentRows(source, "mara_media_generations", ["id", "media_type", "status", "error_code", "attempt_count", "updated_at"], (query) => query.eq("owner_user_id", ownerId).order("updated_at", { ascending: false }), 10),
    Promise.all(PUBLISHING_QUEUES.map(async (spec) => ({ key: spec.key, label: spec.label, rows: await queueRecent(source, spec, 5, ownerId) }))),
    recentRows(source, "voom_admin_billing_changes", ["plan_before", "plan_after", "bonus_credits", "reason", "operator_label", "applied_at"], (query) => query.eq("target_user_id", ownerId).order("applied_at", { ascending: false }), 20),
  ]);
  const level = String(row.automation_level ?? "");
  return {
    businessId, ownerId, name: displayName(row.brand_name),
    plan: ["free", "pro", "max"].includes(String(row.plan)) ? String(row.plan) : "unknown",
    automationLevel: ["manual", "assisted", "autopilot"].includes(level) ? level : level ? "unrecognized" : "not_set",
    onboardingCompleted: typeof row.onboarding_completed === "boolean" ? row.onboarding_completed : null,
    businessCreatedAt: isoOrNull(row.created_at), accountCreatedAt: isoOrNull(created.get(ownerId)), maskedEmail,
    connections: CONNECTIONS.map((spec) => ({ key: spec.key, label: spec.label, state: states[spec.key]?.get(ownerId) ?? { state: "unavailable", expiringSoon: false } })),
    credits, posts, held,
    media: mapAvail(media, (rows) => rows.map((item) => ({
      ref: shortId(item.id), mediaType: String(item.media_type ?? "unknown"), ...labelFor("mara_media_generations", item.status),
      code: safeCode(item.error_code), attempts: typeof item.attempt_count === "number" ? item.attempt_count : null, at: isoOrNull(item.updated_at),
    }))),
    queues,
    changes: mapAvail(changes, (rows) => rows.map((item) => ({
      at: isoOrNull(item.applied_at), before: String(item.plan_before ?? "none"), after: String(item.plan_after ?? "none"), credits: num(item.bonus_credits),
      reason: String(item.reason ?? "").slice(0, 500), operator: String(item.operator_label ?? "").slice(0, 120),
    }))),
  };
}
