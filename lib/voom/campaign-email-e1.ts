import "server-only";

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  liveUnsubscribeBase,
  renderCampaignApprovalTemplate,
  resolveLiveSenderHeader,
  type BrandedSendDeps,
  type CampaignApprovalTemplate,
  CAMPAIGN_UNSUBSCRIBE_PLACEHOLDER,
} from "@/lib/email/branded/dispatch";
import { mintUnsubscribeToken, verifyUnsubscribeToken } from "@/lib/email/branded/unsubscribe";
import { sendCampaignEnvelope, type EnvelopeTransportDeps } from "@/lib/email/providers/resend-envelope";
import type { QualityFailure } from "@/lib/email/branded/quality";
import type { CampaignDeliveryView, CampaignE1DeliveryView, CampaignRecord } from "./types";

/**
 * E1 campaign-email orchestration (server only).
 *
 * The database is the authority: version, epoch and material hash come from
 * `campaign_email_review_state`; approval, claim, transport-begin and outcome
 * transitions are ordered SECURITY DEFINER functions. This module only renders
 * the canonical template, signs per-recipient unsubscribe links, verifies the
 * envelope bytes and talks to the provider. It never retries an ambiguous
 * send and never mints a second key for an envelope.
 */

/** The saved campaign fields, read in the SAME statement as version/epoch/hash. */
export interface CampaignReviewSnapshot {
  name: string;
  objective: string | null;
  subject: string | null;
  preview_text: string | null;
  content: string;
  cta_url: string | null;
  audience_id: string | null;
  audience_name: string | null;
  proposed_send_at: string | null;
}

export interface CampaignReviewState {
  found: boolean;
  content_version: number;
  render_epoch: number;
  material_sha256: string;
  status: string;
  approval_id: string | null;
  approval_provenance: "owner_versioned" | "legacy_unversioned" | null;
  eligibility: string;
  snapshot: CampaignReviewSnapshot;
}

/** What the owner saw; must be echoed back to approve. */
export interface ReviewedToken {
  contentVersion: number;
  renderEpoch: number;
  renderSha256: string;
  /** Fingerprint of the exact saved snapshot (content AND audience) rendered. */
  materialSha256: string;
}

export type E1Deps = BrandedSendDeps & { transport?: EnvelopeTransportDeps };

export async function readReviewState(admin: SupabaseClient, ownerId: string, campaignId: string): Promise<CampaignReviewState | null> {
  const { data, error } = await admin.rpc("campaign_email_review_state", { p_owner_user_id: ownerId, p_campaign_id: campaignId });
  if (error) throw new Error("campaign_review_state_unavailable");
  const state = data as CampaignReviewState | null;
  return state && state.found && state.snapshot ? state : null;
}

export function renderSha256(template: CampaignApprovalTemplate): string {
  const canonical = JSON.stringify([
    template.subject, template.htmlTemplate, template.textTemplate, template.fromHeader,
    template.replyTo, template.senderMode, template.unsubscribeBase, template.rendererVersion,
  ]);
  return createHash("sha256").update(Buffer.from(canonical, "utf8")).digest("hex");
}

/** Renders ONLY from the database snapshot — never from a separately read row. */
export async function buildApprovalRender(admin: SupabaseClient, ownerId: string, snapshot: CampaignReviewSnapshot, deps: E1Deps = {}) {
  return renderCampaignApprovalTemplate({
    admin,
    ownerId,
    subject: snapshot.subject?.trim() || snapshot.name,
    previewText: snapshot.preview_text ?? null,
    body: snapshot.content,
    cta: "Learn more",
    ctaUrl: snapshot.cta_url ?? null,
    campaignObjective: snapshot.objective ?? null,
    campaignName: snapshot.name,
  }, deps);
}

function sameSnapshot(a: CampaignReviewState, b: CampaignReviewState) {
  return a.content_version === b.content_version
    && a.render_epoch === b.render_epoch
    && a.material_sha256 === b.material_sha256;
}

export interface ApprovalPreviewDisplay {
  sender: { fromName: string; fromAddress: string; replyTo: string | null; mode: "business_verified" | "voom_fallback" };
  verification: { status: "not_configured" | "pending" | "verified" | "failed" | "unknown"; domain: string | null; providerConfigured: boolean };
  subject: string;
  preheader: string;
  html: string;
  text: string;
  layout: string;
  layoutReason: string;
  designSource: "compiled" | "proposed";
  quality: { ok: true; failures: [] };
}

export interface ApprovalPreviewReview {
  contentVersion: number;
  audience: { mode: "audience"; id: string; name: string | null } | { mode: "single" };
  proposedSendAt: string | null;
}

export type ApprovalPreviewResult =
  | { ok: true; token: ReviewedToken; template: CampaignApprovalTemplate; preview: ApprovalPreviewDisplay; review: ApprovalPreviewReview; state: CampaignReviewState }
  | { ok: false; status: number; error: string; qualityFailures?: QualityFailure[] };

/**
 * The exact saved version an owner reviews, with the token approval needs.
 * Content, audience, version, epoch and fingerprint come from ONE database
 * snapshot; the render uses only that snapshot; a second snapshot afterwards
 * must be identical or the preview is refused (nothing mixed across moments).
 */
export async function prepareApprovalPreview(admin: SupabaseClient, ownerId: string, campaignId: string, deps: E1Deps = {}): Promise<ApprovalPreviewResult> {
  const state = await readReviewState(admin, ownerId, campaignId);
  if (!state) return { ok: false, status: 404, error: "That campaign was not found." };
  const rendered = await buildApprovalRender(admin, ownerId, state.snapshot, deps);
  if (!rendered.ok) {
    return { ok: false, status: 422, error: rendered.message, qualityFailures: rendered.qualityFailures };
  }
  const { readBusinessSender } = await import("@/lib/email/branded/identity");
  const senderRead = await readBusinessSender(admin, ownerId, { client: deps.client ?? null, providerDomains: deps.providerDomains ?? undefined });
  const after = await readReviewState(admin, ownerId, campaignId);
  const senderDrift = senderRead.sender !== null && senderRead.sender.from !== rendered.template.fromHeader;
  if (!after || !sameSnapshot(state, after) || senderDrift) {
    return { ok: false, status: 409, error: "This email changed while Voom was preparing the preview. Open it again." };
  }
  const display = (value: string) => value.replace(CAMPAIGN_UNSUBSCRIBE_PLACEHOLDER, "#unsubscribe-preview");
  const t = rendered.template;
  return {
    ok: true,
    state,
    template: t,
    token: {
      contentVersion: state.content_version,
      renderEpoch: state.render_epoch,
      renderSha256: renderSha256(t),
      materialSha256: state.material_sha256,
    },
    preview: {
      sender: { fromName: rendered.meta.fromName, fromAddress: rendered.meta.fromAddress, replyTo: t.replyTo, mode: t.senderMode },
      verification: senderRead.verification,
      subject: t.subject,
      preheader: t.preheader,
      html: display(t.htmlTemplate),
      text: display(t.textTemplate),
      layout: rendered.meta.layout,
      layoutReason: rendered.meta.layoutReason,
      designSource: rendered.meta.designSource,
      quality: { ok: true, failures: [] },
    },
    review: {
      contentVersion: state.content_version,
      audience: state.snapshot.audience_id
        ? { mode: "audience", id: state.snapshot.audience_id, name: state.snapshot.audience_name }
        : { mode: "single" },
      proposedSendAt: state.snapshot.proposed_send_at,
    },
  };
}

export type ApproveResult =
  | { ok: true; approvalId: string }
  | { ok: false; status: number; error: string; code: string };

const STALE_REVIEW = "This email or its audience changed since you reviewed it. Review the latest version before approving.";

/**
 * Approves exactly the reviewed snapshot; any drift returns 409 "review again".
 * The database re-verifies version, epoch and the snapshot fingerprint the
 * owner viewed under the campaign lock, so a version-N render can never be
 * recorded as an approval of version N+1.
 */
export async function approveReviewedCampaignEmail(
  admin: SupabaseClient,
  ownerId: string,
  campaignId: string,
  reviewed: ReviewedToken,
  requestId: string | null,
  deps: E1Deps = {},
): Promise<ApproveResult> {
  const state = await readReviewState(admin, ownerId, campaignId);
  if (!state) return { ok: false, status: 404, code: "campaign_not_found", error: "That campaign was not found." };
  if (state.content_version !== reviewed.contentVersion
      || state.render_epoch !== reviewed.renderEpoch
      || state.material_sha256 !== reviewed.materialSha256) {
    return { ok: false, status: 409, code: "review_stale", error: STALE_REVIEW };
  }
  const rendered = await buildApprovalRender(admin, ownerId, state.snapshot, deps);
  if (!rendered.ok) return { ok: false, status: 422, code: rendered.code, error: rendered.message };
  if (renderSha256(rendered.template) !== reviewed.renderSha256) {
    return { ok: false, status: 409, code: "review_stale", error: "The rendered email changed since you reviewed it (sender, branding or design). Review it again before approving." };
  }
  const t = rendered.template;
  const manifest = {
    // The fingerprint of the snapshot the owner VIEWED (not a fresh read).
    material_sha256: reviewed.materialSha256,
    render_sha256: reviewed.renderSha256,
    audience_id: state.snapshot.audience_id,
    subject: t.subject,
    preheader: t.preheader,
    html_template: t.htmlTemplate,
    text_template: t.textTemplate,
    from_header: t.fromHeader,
    reply_to: t.replyTo,
    sender_mode: t.senderMode,
    unsubscribe_base: t.unsubscribeBase,
    renderer_version: t.rendererVersion,
    cta_label: "Learn more",
  };
  const { data, error } = await admin.rpc("approve_campaign_email_v2", {
    p_owner_user_id: ownerId,
    p_campaign_id: campaignId,
    p_expected_version: reviewed.contentVersion,
    p_expected_epoch: reviewed.renderEpoch,
    p_manifest: manifest,
    p_request_id: requestId,
  }).single();
  if (error || !data) {
    const message = `${error?.message ?? ""}`;
    if (/approval_(version|dependencies)_stale|approval_material_mismatch/.test(message)) {
      return { ok: false, status: 409, code: "review_stale", error: STALE_REVIEW };
    }
    if (/campaign_not_found/.test(message)) return { ok: false, status: 404, code: "campaign_not_found", error: "That campaign was not found." };
    if (/approval_template_invalid/.test(message)) return { ok: false, status: 422, code: "approval_template_invalid", error: "This email must contain exactly one unsubscribe link." };
    if (/approval_expected_values_invalid/.test(message)) return { ok: false, status: 400, code: "approval_expected_values_invalid", error: "Review the email again before approving." };
    return { ok: false, status: 503, code: "approval_unavailable", error: "Voom couldn't record that approval safely. Nothing was approved." };
  }
  return { ok: true, approvalId: String((data as { id: string }).id) };
}

/**
 * Truthful per-recipient outcome. `accepted` is ONLY a provider acceptance in
 * this request; `already_accepted` an earlier one; `unknown` is never shown as
 * accepted; `in_progress` is a send still dispatching.
 */
export type RecipientSendStatus =
  | "accepted" | "already_accepted" | "provider_refused" | "unknown" | "in_progress" | "blocked"
  | "legacy_unresolved" | "not_sent" | "failed_safely";

export interface RecipientSendResult {
  status: RecipientSendStatus;
  envelopeId: string | null;
  detail: string;
}

function eligibilityMessage(eligibility: string): string {
  switch (eligibility) {
    case "legacy_approval_needs_review": return "This campaign was approved before exact-version tracking. Review and approve it again before sending.";
    case "approval_stale_version": return "This email changed after it was approved. Review and approve the latest version before sending.";
    case "approval_stale_dependencies": return "Your branding, sender or audience settings changed after approval. Review and approve the email again before sending.";
    case "not_approved": return "Approve the exact email version before sending it.";
    default: return "This campaign can't be sent right now.";
  }
}

export const APPROVAL_CHANGED_MESSAGE = "This email was approved again (or changed) after you opened it. Reload it, review the version that is approved now, then send.";

/**
 * Send eligibility bound to the approval the owner SAW. A different current
 * approval is refused (never silently substituted); the database compares the
 * same id again atomically inside every claim.
 */
export async function assertSendEligible(
  admin: SupabaseClient,
  ownerId: string,
  campaignId: string,
  expectedApprovalId: string | null,
): Promise<{ ok: true; approvalId: string } | { ok: false; status: number; error: string; eligibility: string }> {
  const state = await readReviewState(admin, ownerId, campaignId);
  if (!state) return { ok: false, status: 404, error: "That campaign was not found.", eligibility: "not_found" };
  if (state.eligibility !== "eligible" || !state.approval_id) {
    return { ok: false, status: 409, error: eligibilityMessage(state.eligibility), eligibility: state.eligibility };
  }
  if (!expectedApprovalId || state.approval_id !== expectedApprovalId) {
    return { ok: false, status: 409, error: APPROVAL_CHANGED_MESSAGE, eligibility: "approval_changed" };
  }
  return { ok: true, approvalId: state.approval_id };
}

export type CampaignE1DeliveryState = CampaignE1DeliveryView;

function maskAddress(value: string) {
  const [local, domain] = value.split("@");
  if (!domain) return "•••";
  return `${local.slice(0, 1)}•••@${domain}`;
}

/** Server-side E1 truth for delivery UIs (addresses masked before returning). */
export async function readE1DeliveryState(admin: SupabaseClient, ownerId: string, campaignId: string): Promise<CampaignE1DeliveryState | null> {
  const state = await readReviewState(admin, ownerId, campaignId);
  if (!state) return null;
  const { data, error } = await admin.rpc("campaign_email_delivery_state", { p_owner_user_id: ownerId, p_campaign_id: campaignId });
  if (error || !data) throw new Error("campaign_delivery_state_unavailable");
  const raw = data as { counts: CampaignE1DeliveryState["counts"]; legacy_unresolved: number; unresolved: Array<{ envelope_id: string; to_address: string; state: string; replay_open: boolean; replay_deadline: string | null }> };
  return {
    eligibility: state.eligibility,
    approvalId: state.approval_id,
    contentVersion: state.content_version,
    provenance: state.approval_provenance,
    eligibilityMessage: state.eligibility === "eligible" ? null : eligibilityMessage(state.eligibility),
    counts: raw.counts,
    legacyUnresolved: Number(raw.legacy_unresolved ?? 0),
    unresolved: (raw.unresolved ?? []).map((u) => ({
      envelopeId: u.envelope_id,
      destination: maskAddress(String(u.to_address)),
      state: u.state as "unknown" | "provider_refused" | "dispatching",
      replayOpen: Boolean(u.replay_open),
      replayDeadline: u.replay_deadline,
    })),
  };
}

/**
 * Merges E1 truth into a delivery view. `canSend` additionally requires
 * CURRENT send eligibility (exact-version approval, unchanged render
 * dependencies) so no control offers a send the server would refuse; a
 * single-recipient campaign with any recorded envelope is never re-offered;
 * an unknown outcome is reported as `unknown`, never as sending or sent.
 * Unavailable E1 state fails closed (no send offered).
 */
export function applyE1DeliveryTruth(
  base: CampaignDeliveryView,
  e1: CampaignE1DeliveryView | null,
  campaign: Pick<CampaignRecord, "audience_id">,
): CampaignDeliveryView {
  if (!e1) {
    return { ...base, canSend: false, e1: null, note: base.schemaReady ? "Send status is temporarily unavailable, so sending is paused." : base.note };
  }
  const eligible = e1.eligibility === "eligible";
  const c = e1.counts;
  const singleBlocked = !campaign.audience_id
    && (c.unknown > 0 || c.provider_refused > 0 || c.dispatching > 0 || c.accepted > 0 || e1.legacyUnresolved > 0);
  const state = base.state === "sending" && c.unknown > 0 && c.dispatching === 0 ? "unknown" : base.state;
  return {
    ...base,
    state,
    canSend: base.canSend && eligible && !singleBlocked,
    note: eligible ? base.note : (e1.eligibilityMessage ?? base.note),
    e1,
  };
}

/** Claims, re-checks and transmits ONE recipient's immutable envelope. */
export async function sendCampaignEmailToRecipient(
  admin: SupabaseClient,
  ownerId: string,
  campaign: CampaignRecord,
  approvalId: string,
  recipient: { contact: string; contactName: string | null; audienceSend: boolean; consentSource: string },
  deps: E1Deps = {},
): Promise<RecipientSendResult> {
  const contact = recipient.contact.trim().toLowerCase();
  // `${base}${token}` is byte-identical to unsubscribeUrl(site, token): the
  // base64url token and its dot need no query encoding.
  const signedUnsubscribe = `${liveUnsubscribeBase(deps)}${mintUnsubscribeToken(ownerId, contact)}`;
  const { data: claimed, error: claimError } = await admin.rpc("claim_campaign_send_v2", {
    p_owner_user_id: ownerId,
    p_campaign_id: campaign.id,
    p_expected_approval_id: approvalId,
    p_contact: contact,
    p_contact_name: recipient.contactName,
    p_consent_source: recipient.consentSource,
    p_unsubscribe_url: signedUnsubscribe,
    p_audience_send: recipient.audienceSend,
  });
  if (claimError) {
    const message = `${claimError.message ?? ""}`;
    if (/recipient_suppressed|recipient_opted_out/.test(message)) return { status: "blocked", envelopeId: null, detail: "This recipient has opted out or is suppressed and was not contacted." };
    if (/recipient_not_eligible/.test(message)) return { status: "blocked", envelopeId: null, detail: "This contact is no longer eligible for the audience and was not contacted." };
    if (/campaign_not_send_eligible|approval_dependencies_stale|claim_expected_approval_required/.test(message)) return { status: "blocked", envelopeId: null, detail: "The approval you opened is no longer the current one. Reload, review and approve the email again; nothing was sent." };
    return { status: "failed_safely", envelopeId: null, detail: "Voom couldn't prepare this send safely. Nothing was sent." };
  }
  const claim = claimed as { outcome: string; envelope_id?: string; state?: string; legacy_state?: string };
  if (claim.outcome === "legacy_send_exists") {
    return {
      status: claim.legacy_state === "legacy_accepted" ? "already_accepted" : "legacy_unresolved",
      envelopeId: null,
      detail: claim.legacy_state === "legacy_accepted"
        ? "Already sent before — not sent again."
        : "An earlier send to this recipient has an unresolved outcome, so Voom will not send again automatically.",
    };
  }
  if (claim.outcome === "envelope_exists") {
    if (claim.state !== "created") {
      return { status: existingStatus(claim.state ?? ""), envelopeId: claim.envelope_id ?? null, detail: describeState(claim.state ?? "") };
    }
  }
  const envelopeId = claim.envelope_id as string;
  return transmitEnvelope(admin, ownerId, envelopeId, "initial", contact, deps);
}

function existingStatus(state: string): RecipientSendStatus {
  switch (state) {
    case "accepted": return "already_accepted";
    case "dispatching": return "in_progress";
    case "unknown": return "unknown";
    case "provider_refused": return "provider_refused";
    default: return "blocked";
  }
}

function describeState(state: string): string {
  switch (state) {
    case "accepted": return "Already accepted by the provider — not sent again.";
    case "dispatching": return "A send to this recipient is already in progress.";
    case "unknown": return "The provider outcome for this recipient is unknown. It is kept for review and is not retried automatically.";
    case "provider_refused": return "The provider refused this send. It is kept for review; Voom will not send a second copy.";
    default: return "This recipient already has a send record.";
  }
}

async function transmitEnvelope(
  admin: SupabaseClient,
  ownerId: string,
  envelopeId: string,
  kind: "initial" | "replay",
  contact: string,
  deps: E1Deps,
): Promise<RecipientSendResult> {
  const liveFrom = await resolveLiveSenderHeader(admin, ownerId, deps);
  const { data: envRow } = await admin.from("campaign_send_envelopes").select("unsubscribe_url").eq("id", envelopeId).eq("owner_user_id", ownerId).maybeSingle();
  const token = (() => {
    try { return new URL(String((envRow as { unsubscribe_url?: string } | null)?.unsubscribe_url ?? "")).searchParams.get("token"); } catch { return null; }
  })();
  const check = verifyUnsubscribeToken(token);
  const signatureValid = check.ok && check.email === contact && check.ownerId === ownerId;

  const { data: begun, error: beginError } = await admin.rpc("begin_campaign_send_transport", {
    p_owner_user_id: ownerId,
    p_envelope_id: envelopeId,
    p_kind: kind,
    p_live_from_header: liveFrom,
    p_live_unsubscribe_base: liveUnsubscribeBase(deps),
    p_unsubscribe_signature_valid: signatureValid,
  });
  if (beginError) return { status: "failed_safely", envelopeId, detail: "Voom couldn't start this send safely. Nothing was sent." };
  const start = begun as { ok: boolean; reason?: string; attempt_no?: number; idempotency_key?: string; request_body?: string; request_sha256?: string; seconds_remaining?: number };
  if (!start.ok) {
    return { status: "blocked", envelopeId, detail: blockedDetail(start.reason ?? "") };
  }

  const result = await sendCampaignEnvelope({
    requestBody: String(start.request_body),
    requestSha256: String(start.request_sha256),
    idempotencyKey: String(start.idempotency_key),
    secondsRemaining: Number(start.seconds_remaining ?? 0),
  }, deps.transport);

  const outcome = result.outcome === "not_sent" ? "unknown" : result.outcome;
  // `not_sent` happens BEFORE transport (hash mismatch / closed window /
  // missing key) but after the dispatching mark, so it is recorded as unknown
  // conservatively: the attempt is preserved, never silently re-keyed.
  const { data: recorded, error: recordError } = await admin.rpc("record_campaign_send_outcome_v2", {
    p_owner_user_id: ownerId,
    p_envelope_id: envelopeId,
    p_attempt_no: start.attempt_no,
    p_outcome: outcome,
    p_http_status: result.outcome === "not_sent" ? null : result.httpStatus,
    p_error_code: result.outcome === "not_sent" ? result.reason : result.errorCode,
    p_provider_email_id: result.outcome === "accepted" ? result.providerEmailId : null,
  });
  if (recordError) {
    return { status: "unknown", envelopeId, detail: "The provider was contacted but Voom could not store the outcome. It is kept as unknown and is not retried automatically." };
  }
  const final = (recorded as { result?: string } | null)?.result ?? outcome;
  // `already_accepted` from the recorder means a verified callback recorded the
  // same acceptance first; the provider did accept this envelope.
  if (outcome === "accepted" || final === "accepted" || final === "already_accepted") {
    return { status: "accepted", envelopeId, detail: "Accepted by the provider. Delivered appears only after a verified provider callback." };
  }
  if (outcome === "provider_refused") {
    return { status: "provider_refused", envelopeId, detail: "The provider refused this send. It is kept for review; Voom will not send a second copy." };
  }
  return { status: "unknown", envelopeId, detail: "The provider outcome is unknown. Voom keeps it for review and does not retry automatically." };
}

function blockedDetail(reason: string): string {
  switch (reason) {
    case "recipient_opted_out":
    case "recipient_suppressed": return "This recipient opted out or is suppressed and was not contacted.";
    case "recipient_not_eligible": return "This contact is no longer eligible and was not contacted.";
    case "approval_changed":
    case "dependencies_changed": return "The approved email or its branding changed. Review and approve it again; nothing was sent.";
    case "sender_changed": return "The sending address changed since approval. Review and approve the email again; nothing was sent.";
    case "unsubscribe_base_changed":
    case "unsubscribe_signature_invalid": return "The unsubscribe link could not be verified. Nothing was sent.";
    case "replay_deadline_passed": return "The safe re-check window for this send has closed. It is kept for review and cannot be resent automatically.";
    case "envelope_not_replayable": return "This send is not in a state that can be re-checked.";
    default: return "This send was not started. Nothing was sent.";
  }
}

/**
 * Owner-initiated Resolve: replays the SAME bytes with the SAME key, only while
 * the immutable replay deadline is open. Never creates a new envelope.
 */
export async function resolveUnknownEnvelope(admin: SupabaseClient, ownerId: string, campaignId: string, envelopeId: string, deps: E1Deps = {}): Promise<RecipientSendResult> {
  const { data: env, error } = await admin.from("campaign_send_envelopes").select("id,to_address").eq("id", envelopeId).eq("owner_user_id", ownerId).eq("campaign_id", campaignId).maybeSingle();
  if (error || !env) return { status: "failed_safely", envelopeId, detail: "That send was not found." };
  return transmitEnvelope(admin, ownerId, envelopeId, "replay", String((env as { to_address: string }).to_address), deps);
}

export async function sweepStaleDispatch(admin: SupabaseClient, ownerId: string, campaignId: string): Promise<void> {
  await admin.rpc("sweep_stale_campaign_dispatch", { p_owner_user_id: ownerId, p_campaign_id: campaignId });
}
