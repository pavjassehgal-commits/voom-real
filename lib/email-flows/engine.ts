/**
 * Email Automation v2 — the enrollment and execution engine.
 *
 * One tick does three things for one owner:
 *   1. discover contacts that became eligible and enroll them (consent checked);
 *   2. execute step runs that are due (consent re-checked immediately before
 *      each send, then an idempotent Resend call);
 *   3. advance enrollments to their next safe step, or complete them.
 *
 * Race safety, in three independent layers:
 *   - a partial unique index allows ONE active enrollment per contact per flow;
 *   - a unique index allows ONE run per (enrollment, position), ever;
 *   - `claim_email_flow_step_run_v2` hands the send to exactly one caller, and
 *     the caller only sends when its worker-unique claim token comes back.
 *
 * Truthfulness: a successful provider call is recorded as ACCEPTED. Nothing
 * here ever writes 'delivered'; only a verified Resend webhook does.
 */

import "server-only";

import { TemporaryFailure } from "@/lib/voom/temporary-failure";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { accountTimezone, addDays, localDate, localToUtcIso } from "@/lib/voom/timezone";
import { getResendAvailability } from "@/lib/email/config";
import { resolveAudienceContacts } from "@/lib/contacts/server-data";
import { everyRow } from "@/lib/supabase/every-row";
import {
  MAX_ENROLLMENTS_PER_TICK,
  MAX_SEND_ATTEMPTS,
  MAX_SENDS_PER_TICK,
  SEND_LEASE_MINUTES,
  SEND_WINDOW_START_MINUTES,
  eligibilityReasonLabel,
  flowContactEligibility,
  flowMayExecute,
  isInactiveContact,
} from "./policy";
import { computeStepInstant, isInsideSendWindow, nextSafeSendInstant } from "./timing";
import { dispatchPreparedFlowEmail, prepareFlowEmail, type FlowSendDeps } from "./send";
import type {
  EmailFlowEnrollmentRecord,
  EmailFlowRecord,
  EmailFlowStepRunRecord,
} from "./types";

/**
 * Proposed production cadence for `/api/cron/email-flows`.
 *
 * 15 minutes is enough to keep a "welcome" email inside its business-hours
 * window on the day a contact becomes eligible, while staying well inside the
 * per-tick caps. It is a proposal for the operator to configure in Supabase
 * Cron — this repository does not schedule it, and no existing cadence changes.
 */
export const EMAIL_FLOW_CRON_CADENCE_MINUTES = 15;

export interface EngineOptions {
  now?: Date;
  /** Provider test seam. Production uses the configured Resend client. */
  send?: FlowSendDeps;
  maxSendsPerTick?: number;
  maxEnrollmentsPerTick?: number;
}

export interface EngineRunSummary {
  ownerId: string;
  flowsEvaluated: number;
  discovered: number;
  enrolled: number;
  alreadyEnrolled: number;
  ineligible: number;
  coolingDown: number;
  dueRuns: number;
  claimed: number;
  submitted: number;
  sent: number;
  failed: number;
  retried: number;
  skipped: number;
  advanced: number;
  completed: number;
  stopped: number;
  reclaimed: number;
  providerConfigured: boolean;
}

const EMPTY_SUMMARY: Omit<EngineRunSummary, "ownerId" | "providerConfigured"> = {
  flowsEvaluated: 0,
  discovered: 0,
  enrolled: 0,
  alreadyEnrolled: 0,
  ineligible: 0,
  coolingDown: 0,
  dueRuns: 0,
  claimed: 0,
  submitted: 0,
  sent: 0,
  failed: 0,
  retried: 0,
  skipped: 0,
  advanced: 0,
  completed: 0,
  stopped: 0,
  reclaimed: 0,
};

/** People checked together, and the most checked for one flow in one run. */
const CHECK_GROUP = 100;
const MAX_CHECKED_PER_TICK = 10_000;

/** Stable, replayable keys. The same work always produces the same key. */
function key(...parts: string[]): string {
  return createHash("sha256").update(`voom-email-flow:${parts.join(":")}`).digest("hex").slice(0, 48);
}

/**
 * Runs every active lifecycle flow for one owner.
 *
 * Never throws for expected conditions: an ineligible contact, a paused flow or
 * a provider failure is a counted outcome, not a crash. A tick that fails
 * halfway leaves the database consistent because every transition is its own
 * idempotent RPC call.
 */
export async function runEmailFlowsForOwner(
  admin: SupabaseClient,
  ownerId: string,
  options: EngineOptions = {},
): Promise<EngineRunSummary> {
  const now = options.now ?? new Date();
  const summary: EngineRunSummary = {
    ownerId,
    ...EMPTY_SUMMARY,
    providerConfigured: getResendAvailability().sendConfigured,
  };

  const timeZone = await ownerTimeZone(admin, ownerId);

  const { data: flowRows } = await admin.from("voom_email_flows")
    .select("*")
    .eq("owner_user_id", ownerId)
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(20);

  const flows = (flowRows ?? []) as unknown as EmailFlowRecord[];

  for (const flow of flows) {
    // A flow that was never explicitly activated by its owner never runs. This
    // is the mode gate: Autopilot cannot self-authorise an activation.
    if (!flowMayExecute(flow)) continue;
    summary.flowsEvaluated += 1;

    await enrollForFlow(admin, ownerId, flow, timeZone, now, summary, options);
    await executeFlow(admin, ownerId, flow, timeZone, now, summary, options);
  }

  return summary;
}

// ─── 1. Discovery + enrollment ─────────────────────────────────────────────

async function enrollForFlow(
  admin: SupabaseClient,
  ownerId: string,
  flow: EmailFlowRecord,
  timeZone: string,
  now: Date,
  summary: EngineRunSummary,
  options: EngineOptions,
): Promise<void> {
  const limit = options.maxEnrollmentsPerTick ?? MAX_ENROLLMENTS_PER_TICK;

  const candidates = await discoverCandidates(admin, ownerId, flow);
  const inactivityDays = Number((flow.trigger_config as { inactivityDays?: number } | null)?.inactivityDays ?? 45);

  // Everyone is reached in turn: people are checked in groups until this tick
  // has enrolled or asked about enough of them, so a long list can never hide
  // the people behind its first few hundred.
  let asked = 0;
  for (let start = 0; start < Math.min(candidates.length, MAX_CHECKED_PER_TICK); start += CHECK_GROUP) {
    if (summary.enrolled >= limit || asked >= limit * 4) return;
    const group = candidates.slice(start, start + CHECK_GROUP);
    const suppressed = await loadSuppressedEmails(admin, ownerId, group.map((c) => c.email).filter((e): e is string => Boolean(e)));
    const lastEmailed = flow.flow_type === "re_engagement"
      ? await loadLastEmailedAt(admin, ownerId, group)
      : new Map<string, string>();
    if (!lastEmailed) return;

    for (const contact of group) {
      if (summary.enrolled >= limit || asked >= limit * 4) return;

      // Consent is authoritative and fail-closed: only an explicit subscription
      // with a valid, unsuppressed address may enroll.
      const eligibility = flowContactEligibility(contact, suppressed);
      if (!eligibility.eligible) {
        summary.ineligible += 1;
        continue;
      }

      // Re-engagement only ever acts on inactivity Voom can actually observe.
      if (flow.flow_type === "re_engagement") {
        const inactive = isInactiveContact({
          lastEmailedAt: lastEmailed.get(contact.id) ?? null,
          contactCreatedAt: contact.created_at ?? null,
          inactivityDays,
          now,
        });
        if (!inactive) continue;
      }

      summary.discovered += 1;

      // The first email goes out in the next business-hours window; it is never
      // scheduled in the past and never at 03:00 local time.
      const scheduledFor = nextSafeSendInstant({ after: now, timeZone, now });

      asked += 1;
      const { data, error } = await admin.rpc("enroll_email_flow_contact", {
        p_owner_user_id: ownerId,
        p_flow_id: flow.id,
        p_contact_id: contact.id,
        p_scheduled_for: scheduledFor,
        p_idempotency_key: key("enroll", flow.id, contact.id),
      });

      if (error) {
        // A concurrent tick may have won the race; the unique index already made
        // that safe, so this is counted and skipped rather than retried.
        summary.skipped += 1;
        continue;
      }

      const outcome = (data as { outcome?: string } | null)?.outcome;
      if (outcome === "enrolled") summary.enrolled += 1;
      else if (outcome === "already_enrolled") summary.alreadyEnrolled += 1;
      else if (outcome === "cooldown") summary.coolingDown += 1;
      else if (outcome === "ineligible") summary.ineligible += 1;
      else summary.skipped += 1;
    }
  }
}

interface CandidateContact {
  id: string;
  email: string | null;
  email_status: string | null;
  first_name: string | null;
  created_at: string | null;
}

/**
 * Contacts that could possibly be eligible for this flow: people it has never
 * reached first (newest first), then those whose last enrollment ended longest
 * ago. Someone in the flow right now can't be enrolled again, so they are left
 * out. Ownership and consent are re-checked per contact; this is only a
 * candidate set, never a recipient list.
 */
async function discoverCandidates(
  admin: SupabaseClient,
  ownerId: string,
  flow: EmailFlowRecord,
): Promise<CandidateContact[]> {
  let contacts: CandidateContact[];
  if (flow.audience_id) {
    const resolved = await resolveAudienceContacts(admin, ownerId, flow.audience_id);
    if (!resolved.ok) return [];
    contacts = resolved.data
      .map((contact) => ({
        id: contact.id,
        email: contact.email,
        email_status: contact.email_status,
        first_name: contact.first_name,
        created_at: contact.created_at,
      }));
  } else {
    const { data, error } = await everyRow((from, to) => admin.from("contacts")
      .select("id,email,email_status,first_name,created_at")
      .eq("owner_id", ownerId)
      .eq("email_status", "subscribed")
      .not("email", "is", null)
      .order("id")
      .range(from, to));
    if (error) return [];
    contacts = (data ?? []) as unknown as CandidateContact[];
  }

  const { data: past, error: pastError } = await everyRow((from, to) => admin.from("voom_email_flow_enrollments")
    .select("contact_id,status,completed_at,stopped_at")
    .eq("owner_user_id", ownerId)
    .eq("flow_id", flow.id)
    .order("id")
    .range(from, to));
  if (pastError) return [];
  const active = new Set<string>();
  const ended = new Map<string, string>();
  for (const row of (past ?? []) as Array<{ contact_id: string; status: string; completed_at?: string | null; stopped_at?: string | null }>) {
    if (row.status === "active") active.add(row.contact_id);
    const at = String(row.completed_at ?? row.stopped_at ?? "");
    if (row.status !== "active" && at >= (ended.get(row.contact_id) ?? "")) ended.set(row.contact_id, at);
  }

  return contacts
    // Enrolled once is enough when the flow says so; the database enforces it too.
    .filter((contact) => !active.has(contact.id) && !(flow.reentry_policy === "once_per_contact" && ended.has(contact.id)))
    .sort((a, b) => {
      const left = ended.get(a.id), right = ended.get(b.id);
      if (left === undefined || right === undefined) return left === right ? String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")) : left === undefined ? -1 : 1;
      return left.localeCompare(right);
    });
}

// ─── 2. Execution ──────────────────────────────────────────────────────────

async function executeFlow(
  admin: SupabaseClient,
  ownerId: string,
  flow: EmailFlowRecord,
  timeZone: string,
  now: Date,
  summary: EngineRunSummary,
  options: EngineOptions,
): Promise<void> {
  const limit = Math.max(1, options.maxSendsPerTick ?? MAX_SENDS_PER_TICK);
  const leaseCutoff = new Date(now.getTime() - SEND_LEASE_MINUTES * 60_000).toISOString();

  // Due runs, oldest first, plus abandoned leases from a crashed tick.
  const [{ data: dueRows }, { data: staleRows }] = await Promise.all([
    admin.from("voom_email_flow_step_runs")
      .select("*")
      .eq("owner_user_id", ownerId)
      .eq("flow_id", flow.id)
      .eq("status", "scheduled")
      .lte("scheduled_for", now.toISOString())
      .order("scheduled_for", { ascending: true })
      .limit(limit),
    admin.from("voom_email_flow_step_runs")
      .select("*")
      .eq("owner_user_id", ownerId)
      .eq("flow_id", flow.id)
      .eq("status", "sending")
      .lt("updated_at", leaseCutoff)
      .order("updated_at", { ascending: true })
      .limit(limit),
  ]);

  const stale = (staleRows ?? []) as unknown as EmailFlowStepRunRecord[];
  for (const run of stale) {
    const { data, error } = await admin.rpc("abandon_stale_email_flow_step_run", {
      p_owner_user_id: ownerId,
      p_run_id: run.id,
      p_lease_minutes: SEND_LEASE_MINUTES,
    });
    if (!error && (data as { outcome?: string } | null)?.outcome === "abandoned") {
      summary.failed += 1;
      summary.reclaimed += 1;
    }
  }

  const runs = (dueRows ?? []) as unknown as EmailFlowStepRunRecord[];
  if (runs.length === 0) return;
  summary.dueRuns += runs.length;

  // A delayed cron must not send at night. Scheduled rows remain durable and
  // are picked up inside the next business-local window.
  if (!isInsideSendWindow(now, timeZone)) {
    summary.skipped += runs.length;
    return;
  }

  for (const run of runs) {
    await executeRun(admin, ownerId, flow, timeZone, now, run, summary, options);
  }
}

async function executeRun(
  admin: SupabaseClient,
  ownerId: string,
  flow: EmailFlowRecord,
  timeZone: string,
  now: Date,
  run: EmailFlowStepRunRecord,
  summary: EngineRunSummary,
  options: EngineOptions,
): Promise<void> {
  // ── Eligibility is re-checked immediately before EVERY send ───────────────
  const { data: enrollmentRow, error: enrollmentError } = await admin.from("voom_email_flow_enrollments")
    .select("id,status,contact_id,revision,current_position")
    .eq("owner_user_id", ownerId)
    .eq("id", run.enrollment_id)
    .maybeSingle();
  const enrollment = enrollmentRow as unknown as EmailFlowEnrollmentRecord | null;

  if (enrollmentError) {
    summary.skipped += 1;
    return;
  }

  if (!enrollment || enrollment.status !== "active") {
    summary.skipped += 1;
    return;
  }

  const { data: contactRow, error: contactError } = await admin.from("contacts")
    .select("id,email,email_status,first_name")
    .eq("owner_id", ownerId)
    .eq("id", enrollment.contact_id)
    .maybeSingle();
  const contact = contactRow as unknown as (CandidateContact | null);

  if (contactError) {
    summary.skipped += 1;
    return;
  }

  if (!contact) {
    // The contact was removed: stop the enrollment, send nothing.
    await admin.rpc("stop_email_flow_enrollment", {
      p_owner_user_id: ownerId,
      p_enrollment_id: enrollment.id,
      p_reason: "contact_removed",
      p_kind: "enrollment_stopped",
    });
    summary.stopped += 1;
    summary.skipped += 1;
    return;
  }

  let suppressed: Set<string>;
  try {
    suppressed = await loadSuppressedEmails(admin, ownerId, contact.email ? [contact.email] : []);
  } catch {
    summary.skipped += 1;
    return;
  }
  const eligibility = flowContactEligibility(contact, suppressed);

  if (!eligibility.eligible) {
    // Enrolled Monday, unsubscribed Tuesday, follow-up due Wednesday:
    // Wednesday's email does not send, and the enrollment stops here.
    await admin.rpc("stop_email_flow_enrollment", {
      p_owner_user_id: ownerId,
      p_enrollment_id: enrollment.id,
      p_reason: eligibility.reason,
      p_kind: "send_skipped",
    });
    summary.stopped += 1;
    summary.skipped += 1;
    return;
  }

  if (!summary.providerConfigured) {
    // Fail closed and say why: nothing is attempted, nothing is claimed.
    await admin.rpc("stop_email_flow_enrollment", {
      p_owner_user_id: ownerId,
      p_enrollment_id: enrollment.id,
      p_reason: "email_provider_not_configured",
      p_kind: "send_skipped",
    });
    summary.stopped += 1;
    summary.skipped += 1;
    return;
  }

  // What follows this email is read BEFORE it is sent: finding out afterwards
  // that it can't be read would end the sequence early. Unread, it waits.
  let nextStep: { wait_minutes: number } | null;
  try {
    nextStep = await loadStep(admin, ownerId, flow.id, enrollment.revision, run.position + 1);
  } catch {
    summary.skipped += 1;
    return;
  }

  // ── Claim: exactly one caller may send this step ──────────────────────────
  const claimToken = `claim-${randomUUID()}`;
  // Stable for the whole run, including explicit provider rejections. Resend
  // therefore sees one logical submission identity, never one per retry.
  const providerIdempotencyKey = key("send", run.id);
  const { data: claimedRow, error: claimError } = await admin.rpc("claim_email_flow_step_run_v2", {
    p_owner_user_id: ownerId,
    p_run_id: run.id,
    p_claim_token: claimToken,
    p_provider_idempotency_key: providerIdempotencyKey,
  });

  if (claimError) {
    // flow_not_active / enrollment_not_active: nothing is sent, ever.
    summary.skipped += 1;
    return;
  }

  const claimed = claimedRow as unknown as EmailFlowStepRunRecord | null;
  if (!claimed || claimed.claim_token !== claimToken) {
    // Another worker owns it, it is in flight, or it already completed.
    summary.skipped += 1;
    return;
  }
  summary.claimed += 1;

  const snapshot = (claimed.content_snapshot ?? {}) as {
    subject?: string;
    body?: string;
    previewText?: string;
    cta?: string;
    ctaUrl?: string;
  };
  const subject = String(snapshot.subject ?? "").slice(0, 300);
  const body = String(snapshot.body ?? "");
  if (!subject || !body) {
    await admin.rpc("record_email_flow_step_provider_result", {
      p_owner_user_id: ownerId,
      p_run_id: claimed.id,
      p_outcome: "failed",
      p_error_code: "invalid_step_content",
      p_error_message: "The stored step content could not be sent.",
    });
    summary.failed += 1;
    return;
  }

  // ── Send through the shared Branded Email Engine ──────────────────────────
  // The same pipeline campaign sends use: business sender identity (with
  // provider-backed verification), validated design, deterministic renderer,
  // quality guard, real unsubscribe — then the existing Resend client.
  const sendInput = {
    admin,
    ownerId,
    to: eligibility.destination as string,
    subject,
    body,
    previewText: snapshot.previewText ?? null,
    cta: snapshot.cta ?? "",
    ctaUrl: snapshot.ctaUrl ?? null,
    flowType: flow.flow_type,
    idempotencyKey: providerIdempotencyKey,
    firstName: contact.first_name,
  };
  const prepared = await prepareFlowEmail(sendInput, options.send ?? {});
  let provider;
  if (!prepared.ok) {
    provider = prepared.result;
  } else {
    // Preparation can involve provider-backed sender verification. Re-check
    // authorization and recipient state immediately before the send boundary.
    const stillEligible = await recipientStillEligible(admin, ownerId, flow.id, enrollment.contact_id);
    const dispatchClock = options.now ? now : new Date();
    if (!stillEligible || !isInsideSendWindow(dispatchClock, timeZone)) {
      provider = {
        ok: false,
        providerMessageId: null,
        providerStatus: null,
        errorCode: "send_precondition_changed",
        errorMessage: "The flow or recipient was no longer eligible at send time.",
        terminal: true,
      };
    } else {
      summary.submitted += 1;
      provider = await dispatchPreparedFlowEmail(prepared.payload, options.send ?? {});
    }
  }

  const { data: recordedRow } = await admin.rpc("record_email_flow_step_provider_result", {
    p_owner_user_id: ownerId,
    p_run_id: claimed.id,
    p_outcome: provider.ok ? "accepted" : "failed",
    p_provider_status: provider.providerStatus,
    p_provider_message_id: provider.providerMessageId,
    p_error_code: provider.errorCode,
    p_error_message: provider.errorMessage,
  });

  if (!provider.ok) {
    summary.failed += 1;
    // Terminal failures (quality guard, sender identity unresolved, missing
    // unsubscribe) cannot be fixed by resending the same content — the run
    // fails without a retry. Provider refusals still get the bounded retry.
    if (provider.ambiguous) {
      await admin.rpc("abandon_stale_email_flow_step_run", {
        p_owner_user_id: ownerId,
        p_run_id: claimed.id,
        p_lease_minutes: SEND_LEASE_MINUTES,
      });
    } else if (!provider.terminal) {
      await maybeRetry(admin, ownerId, timeZone, now, claimed, summary);
    }
    return;
  }

  summary.sent += 1;

  // ── Advance: schedule the next step, or complete the enrollment ───────────
  const recorded = recordedRow as unknown as EmailFlowStepRunRecord | null;
  if (!nextStep) {
    await admin.rpc("advance_email_flow_enrollment", {
      p_owner_user_id: ownerId,
      p_enrollment_id: enrollment.id,
      p_completed_position: run.position,
      p_next_scheduled_for: null,
      p_next_idempotency_key: null,
    });
    summary.completed += 1;
    return;
  }

  // The wait is measured from when this step actually executed, then moved into
  // the business-local send window and guaranteed to be in the future.
  const executedAt = recorded?.accepted_at ?? now.toISOString();
  const nextAt = computeStepInstant({ from: executedAt, waitMinutes: nextStep.wait_minutes, timeZone, now });

  const { data: advance } = await admin.rpc("advance_email_flow_enrollment", {
    p_owner_user_id: ownerId,
    p_enrollment_id: enrollment.id,
    p_completed_position: run.position,
    p_next_scheduled_for: nextAt,
    p_next_idempotency_key: key("run", enrollment.id, String(run.position + 1)),
  });

  const outcome = (advance as { outcome?: string } | null)?.outcome;
  if (outcome === "advanced") summary.advanced += 1;
  else if (outcome === "completed") summary.completed += 1;
}

/**
 * Bounded retry. A failed step is put back in the queue at the next safe window
 * with the SAME run row, so `attempts` keeps counting and the claim writer stops
 * it for good after `MAX_SEND_ATTEMPTS`. A run is never retried forever.
 */
async function maybeRetry(
  admin: SupabaseClient,
  ownerId: string,
  timeZone: string,
  now: Date,
  run: EmailFlowStepRunRecord,
  summary: EngineRunSummary,
): Promise<void> {
  if (run.attempts + 1 >= MAX_SEND_ATTEMPTS) return;
  const retryAt = nextSafeSendInstant({
    after: new Date(now.getTime() + 30 * 60_000).toISOString(),
    timeZone,
    now,
  });
  const { error } = await admin.rpc("reschedule_email_flow_step_run", {
    p_owner_user_id: ownerId,
    p_run_id: run.id,
    p_new_scheduled_for: retryAt,
  });
  if (!error) summary.retried += 1;
}

async function loadStep(
  admin: SupabaseClient,
  ownerId: string,
  flowId: string,
  revision: number,
  position: number,
): Promise<{ wait_minutes: number } | null> {
  const { data, error } = await admin.from("voom_email_flow_steps")
    .select("id,wait_minutes")
    .eq("owner_user_id", ownerId)
    .eq("flow_id", flowId)
    .eq("revision", revision)
    .eq("position", position)
    .maybeSingle();
  if (error) throw new TemporaryFailure("email_flow_step_unavailable");
  return (data as unknown as { wait_minutes: number } | null) ?? null;
}

// ─── Pause / resume ────────────────────────────────────────────────────────

/**
 * Recalculates safe execution times after a resume (or after a long outage).
 *
 * Nothing is burst-sent: overdue runs are spread across the next business-hours
 * windows, a bounded number per window, and every new instant is in the future.
 * Runs that already left Voom (sending/accepted/delivered/failed/skipped) are
 * never touched.
 */
export async function rescheduleOverdueRuns(
  admin: SupabaseClient,
  ownerId: string,
  flowId: string,
  options: { now?: Date; perWindow?: number; spacingMinutes?: number } = {},
): Promise<{ rescheduled: number }> {
  const now = options.now ?? new Date();
  const timeZone = await ownerTimeZone(admin, ownerId);

  const { data: rows } = await admin.from("voom_email_flow_step_runs")
    .select("id,scheduled_for")
    .eq("owner_user_id", ownerId)
    .eq("flow_id", flowId)
    .eq("status", "scheduled")
    .lte("scheduled_for", now.toISOString())
    .order("scheduled_for", { ascending: true })
    .limit(500);

  const overdue = (rows ?? []) as unknown as Array<{ id: string; scheduled_for: string }>;
  if (overdue.length === 0) return { rescheduled: 0 };

  const perWindow = Math.max(1, options.perWindow ?? 5);
  const spacing = Math.max(1, options.spacingMinutes ?? 5);
  let rescheduled = 0;
  let cursor = nextSafeSendInstant({ after: now, timeZone, now });

  for (let index = 0; index < overdue.length; index += 1) {
    if (index > 0) {
      const nextWindowStart = index % perWindow === 0
        ? localToUtcIso(addDays(localDate(new Date(cursor), timeZone), 1), SEND_WINDOW_START_MINUTES, timeZone)
        : new Date(Date.parse(cursor) + spacing * 60_000).toISOString();
      cursor = nextSafeSendInstant({ after: nextWindowStart, timeZone, now });
    }
    const { error } = await admin.rpc("reschedule_email_flow_step_run", {
      p_owner_user_id: ownerId,
      p_run_id: overdue[index].id,
      p_new_scheduled_for: cursor,
    });
    if (!error) rescheduled += 1;
  }

  return { rescheduled };
}

// ─── Fleet ─────────────────────────────────────────────────────────────────

export interface FleetSummary {
  owners: number;
  evaluated: number;
  claimed: number;
  submitted: number;
  enrolled: number;
  sent: number;
  failed: number;
  skipped: number;
  completed: number;
  failures: number;
  providerConfigured: boolean;
}

/**
 * The scheduled fleet pass. Only owners with at least one ACTIVE flow are
 * touched, so an account with no lifecycle automation costs nothing.
 */
export async function runEmailFlowsFleet(
  admin: SupabaseClient,
  options: EngineOptions & { ownerIds?: string[] } = {},
): Promise<FleetSummary> {
  const now = options.now ?? new Date();
  const summary: FleetSummary = {
    owners: 0,
    evaluated: 0,
    claimed: 0,
    submitted: 0,
    enrolled: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    completed: 0,
    failures: 0,
    providerConfigured: getResendAvailability().sendConfigured,
  };

  let query = admin.from("voom_email_flows")
    .select("owner_user_id")
    .eq("status", "active");
  if (options.ownerIds && options.ownerIds.length > 0) {
    query = query.in("owner_user_id", options.ownerIds);
  }
  const { data: rows, error } = await query.limit(500);
  if (error) throw new Error("email_flow_fleet_query_failed");

  const ownerIds = [...new Set(((rows ?? []) as Array<{ owner_user_id: string }>).map((row) => String(row.owner_user_id)))];
  summary.owners = ownerIds.length;

  for (const ownerId of ownerIds) {
    try {
      const result = await runEmailFlowsForOwner(admin, ownerId, { ...options, now });
      summary.evaluated += result.dueRuns;
      summary.claimed += result.claimed;
      summary.submitted += result.submitted;
      summary.enrolled += result.enrolled;
      summary.sent += result.sent;
      summary.failed += result.failed;
      summary.skipped += result.skipped;
      summary.completed += result.completed;
    } catch (cause) {
      summary.failures += 1;
      console.error("[voom][email-flow] owner tick failed", {
        ownerId,
        message: cause instanceof Error ? cause.message : "unknown_error",
      });
    }
  }

  return summary;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

async function ownerTimeZone(admin: SupabaseClient, ownerId: string): Promise<string> {
  const { data } = await admin.from("businesses")
    .select("timezone")
    .eq("owner_user_id", ownerId)
    .maybeSingle();
  return accountTimezone((data as { timezone?: string | null } | null)?.timezone);
}

/** Suppression lookup is fail-closed: an unavailable table sends nothing. */
async function loadSuppressedEmails(
  admin: SupabaseClient,
  ownerId: string,
  emails: string[],
): Promise<Set<string>> {
  const unique = [...new Set(emails.filter(Boolean).map((email) => email.toLowerCase()))].slice(0, 500);
  if (unique.length === 0) return new Set();
  try {
    const { data, error } = await admin.from("voom_email_suppressions")
      .select("email")
      .eq("owner_id", ownerId)
      .in("email", unique);
    if (error) throw new Error("suppression_lookup_failed");
    return new Set(((data ?? []) as Array<{ email: string }>).map((row) => String(row.email).toLowerCase()));
  } catch {
    throw new Error("suppression_lookup_failed");
  }
}

async function recipientStillEligible(
  admin: SupabaseClient,
  ownerId: string,
  flowId: string,
  contactId: string,
): Promise<boolean> {
  const [{ data: flow, error: flowError }, { data: contact, error: contactError }] = await Promise.all([
    admin.from("voom_email_flows")
      .select("id,status,activated_by")
      .eq("owner_user_id", ownerId)
      .eq("id", flowId)
      .maybeSingle(),
    admin.from("contacts")
      .select("id,email,email_status")
      .eq("owner_id", ownerId)
      .eq("id", contactId)
      .maybeSingle(),
  ]);
  if (flowError || contactError) return false;
  const currentFlow = flow as { status?: string; activated_by?: string } | null;
  const currentContact = contact as CandidateContact | null;
  if (currentFlow?.status !== "active" || currentFlow.activated_by !== "user" || !currentContact) return false;
  try {
    const suppressed = await loadSuppressedEmails(admin, ownerId, currentContact.email ? [currentContact.email] : []);
    return flowContactEligibility(currentContact, suppressed).eligible;
  } catch {
    return false;
  }
}

/**
 * The last time Voom emailed each candidate — from real stored sends only.
 *
 * Voom observes two things: campaign sends (0018) and lifecycle step runs
 * (0040). Nothing else is inferred: no purchases, no carts, no page views.
 * If neither source answers, the contact is treated as NOT inactive, so a
 * re-engagement flow can never act on invented behaviour.
 */
async function loadLastEmailedAt(
  admin: SupabaseClient,
  ownerId: string,
  candidates: CandidateContact[],
): Promise<Map<string, string> | null> {
  const out = new Map<string, string>();
  const byEmail = new Map<string, string>();
  for (const candidate of candidates) {
    if (candidate.email) byEmail.set(candidate.email.toLowerCase(), candidate.id);
  }
  if (byEmail.size === 0) return out;
  const keepLatest = (contactId: string | undefined, row: Record<string, unknown>) => {
    const at = String(row.delivered_at ?? row.accepted_at ?? "");
    if (!contactId || !at) return;
    const previous = out.get(contactId);
    if (!previous || Date.parse(at) > Date.parse(previous)) out.set(contactId, at);
  };

  const [campaigns, lifecycle] = await Promise.all([
    everyRow((from, to) => admin.from("campaign_sends")
      .select("accepted_at,delivered_at,campaign_recipients!inner(contact)")
      .eq("owner_user_id", ownerId)
      .in("internal_status", ["accepted", "delivered"])
      .in("campaign_recipients.contact", [...byEmail.keys()])
      .order("id")
      .range(from, to)),
    everyRow((from, to) => admin.from("voom_email_flow_step_runs")
      .select("accepted_at,delivered_at,voom_email_flow_enrollments!inner(contact_id)")
      .eq("owner_user_id", ownerId)
      .in("status", ["accepted", "delivered"])
      .in("voom_email_flow_enrollments.contact_id", candidates.map((candidate) => candidate.id))
      .order("id")
      .range(from, to)),
  ]).catch(() => [null, null] as const);
  // Without the whole history nobody can be called inactive.
  if (!campaigns || !lifecycle || campaigns.error || lifecycle.error) return null;

  for (const row of (campaigns.data ?? []) as Array<Record<string, unknown>>) {
    const recipient = row.campaign_recipients as { contact?: string } | null;
    keepLatest(byEmail.get(String(recipient?.contact ?? "").toLowerCase()), row);
  }
  for (const row of (lifecycle.data ?? []) as Array<Record<string, unknown>>) {
    const enrollment = row.voom_email_flow_enrollments as { contact_id?: string } | null;
    keepLatest(enrollment?.contact_id ? String(enrollment.contact_id) : undefined, row);
  }
  return out;
}

/** Plain-language reason for a skip, for logs and needs-attention surfaces. */
export function skipReasonLabel(reason: string): string {
  if (reason === "contact_removed") return "The contact was removed, so nothing was sent.";
  if (reason === "email_provider_not_configured") return "Resend is not configured, so nothing was sent.";
  return eligibilityReasonLabel(reason as never);
}
