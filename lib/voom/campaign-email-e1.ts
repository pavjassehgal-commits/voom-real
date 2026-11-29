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
import type { CampaignRecord } from "./types";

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

export interface CampaignReviewState {
  found: boolean;
  content_version: number;
  render_epoch: number;
  material_sha256: string;
  status: string;
  approval_id: string | null;
  approval_provenance: "owner_versioned" | "legacy_unversioned" | null;
  eligibility: string;
}

/** What the owner saw; must be echoed back to approve. */
export interface ReviewedToken {
  contentVersion: number;
  renderEpoch: number;
  renderSha256: string;
}

export type E1Deps = BrandedSendDeps & { transport?: EnvelopeTransportDeps };

export async function readReviewState(admin: SupabaseClient, ownerId: string, campaignId: string): Promise<CampaignReviewState | null> {
  const { data, error } = await admin.rpc("campaign_email_review_state", { p_owner_user_id: ownerId, p_campaign_id: campaignId });
  if (error) throw new Error("campaign_review_state_unavailable");
  const state = data as CampaignReviewState | null;
  return state && state.found ? state : null;
}

export function renderSha256(template: CampaignApprovalTemplate): string {
  const canonical = JSON.stringify([
    template.subject, template.htmlTemplate, template.textTemplate, template.fromHeader,
    template.replyTo, template.senderMode, template.unsubscribeBase, template.rendererVersion,
  ]);
  return createHash("sha256").update(Buffer.from(canonical, "utf8")).digest("hex");
}

export async function buildApprovalRender(admin: SupabaseClient, ownerId: string, campaign: CampaignRecord, deps: E1Deps = {}) {
  return renderCampaignApprovalTemplate({
    admin,
    ownerId,
    subject: campaign.subject?.trim() || campaign.name,
    previewText: campaign.preview_text ?? null,
    body: campaign.content,
    cta: "Learn more",
    ctaUrl: campaign.cta_url ?? null,
    campaignObjective: campaign.objective ?? null,
    campaignName: campaign.name,
  }, deps);
}

export type ApprovalPreviewResult =
  | { ok: true; token: ReviewedToken; template: CampaignApprovalTemplate; displayHtml: string; displayText: string; state: CampaignReviewState }
  | { ok: false; status: number; error: string; qualityFailures?: QualityFailure[] };

/** The exact saved version an owner reviews, with the token approval needs. */
export async function prepareApprovalPreview(admin: SupabaseClient, ownerId: string, campaign: CampaignRecord, deps: E1Deps = {}): Promise<ApprovalPreviewResult> {
  const state = await readReviewState(admin, ownerId, campaign.id);
  if (!state) return { ok: false, status: 404, error: "That campaign was not found." };
  const rendered = await buildApprovalRender(admin, ownerId, campaign, deps);
  if (!rendered.ok) {
    return { ok: false, status: 422, error: rendered.message, qualityFailures: rendered.qualityFailures };
  }
  const after = await readReviewState(admin, ownerId, campaign.id);
  if (!after || after.content_version !== state.content_version || after.render_epoch !== state.render_epoch) {
    return { ok: false, status: 409, error: "This email changed while Voom was preparing the preview. Open it again." };
  }
  const display = (value: string) => value.replace(CAMPAIGN_UNSUBSCRIBE_PLACEHOLDER, "#unsubscribe-preview");
  return {
    ok: true,
    state,
    template: rendered.template,
    token: { contentVersion: state.content_version, renderEpoch: state.render_epoch, renderSha256: renderSha256(rendered.template) },
    displayHtml: display(rendered.template.htmlTemplate),
    displayText: display(rendered.template.textTemplate),
  };
}

export type ApproveResult =
  | { ok: true; approvalId: string }
  | { ok: false; status: number; error: string; code: string };

/** Approves exactly the reviewed version; any drift returns 409 "review again". */
export async function approveReviewedCampaignEmail(
  admin: SupabaseClient,
  ownerId: string,
  campaign: CampaignRecord,
  reviewed: ReviewedToken,
  requestId: string | null,
  deps: E1Deps = {},
): Promise<ApproveResult> {
  const state = await readReviewState(admin, ownerId, campaign.id);
  if (!state) return { ok: false, status: 404, code: "campaign_not_found", error: "That campaign was not found." };
  if (state.content_version !== reviewed.contentVersion || state.render_epoch !== reviewed.renderEpoch) {
    return { ok: false, status: 409, code: "review_stale", error: "This email changed since you reviewed it. Review the latest version before approving." };
  }
  const rendered = await buildApprovalRender(admin, ownerId, campaign, deps);
  if (!rendered.ok) return { ok: false, status: 422, code: rendered.code, error: rendered.message };
  if (renderSha256(rendered.template) !== reviewed.renderSha256) {
    return { ok: false, status: 409, code: "review_stale", error: "The rendered email changed since you reviewed it (sender, branding or design). Review it again before approving." };
  }
  const t = rendered.template;
  const manifest = {
    material_sha256: state.material_sha256,
    render_sha256: reviewed.renderSha256,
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
    p_campaign_id: campaign.id,
    p_expected_version: reviewed.contentVersion,
    p_expected_epoch: reviewed.renderEpoch,
    p_manifest: manifest,
    p_request_id: requestId,
  }).single();
  if (error || !data) {
    const message = `${error?.message ?? ""}`;
    if (/approval_(version|dependencies)_stale|approval_material_mismatch/.test(message)) {
      return { ok: false, status: 409, code: "review_stale", error: "This email changed since you reviewed it. Review the latest version before approving." };
    }
    if (/campaign_not_found/.test(message)) return { ok: false, status: 404, code: "campaign_not_found", error: "That campaign was not found." };
    if (/approval_template_invalid/.test(message)) return { ok: false, status: 422, code: "approval_template_invalid", error: "This email must contain exactly one unsubscribe link." };
    return { ok: false, status: 503, code: "approval_unavailable", error: "Voom couldn't record that approval safely. Nothing was approved." };
  }
  return { ok: true, approvalId: String((data as { id: string }).id) };
}

export type RecipientSendStatus =
  | "accepted" | "provider_refused" | "unknown" | "blocked" | "existing" | "legacy_unresolved" | "not_sent" | "failed_safely";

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

export async function assertSendEligible(admin: SupabaseClient, ownerId: string, campaignId: string): Promise<{ ok: true; approvalId: string } | { ok: false; status: number; error: string; eligibility: string }> {
  const state = await readReviewState(admin, ownerId, campaignId);
  if (!state) return { ok: false, status: 404, error: "That campaign was not found.", eligibility: "not_found" };
  if (state.eligibility !== "eligible" || !state.approval_id) {
    return { ok: false, status: 409, error: eligibilityMessage(state.eligibility), eligibility: state.eligibility };
  }
  return { ok: true, approvalId: state.approval_id };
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
    if (/campaign_not_send_eligible|approval_dependencies_stale/.test(message)) return { status: "blocked", envelopeId: null, detail: "The approval is no longer current. Review and approve the email again." };
    return { status: "failed_safely", envelopeId: null, detail: "Voom couldn't prepare this send safely. Nothing was sent." };
  }
  const claim = claimed as { outcome: string; envelope_id?: string; state?: string; legacy_state?: string };
  if (claim.outcome === "legacy_send_exists") {
    return {
      status: claim.legacy_state === "legacy_accepted" ? "existing" : "legacy_unresolved",
      envelopeId: null,
      detail: claim.legacy_state === "legacy_accepted"
        ? "Already sent before — not sent again."
        : "An earlier send to this recipient has an unresolved outcome, so Voom will not send again automatically.",
    };
  }
  if (claim.outcome === "envelope_exists") {
    if (claim.state !== "created") {
      return { status: "existing", envelopeId: claim.envelope_id ?? null, detail: describeState(claim.state ?? "") };
    }
  }
  const envelopeId = claim.envelope_id as string;
  return transmitEnvelope(admin, ownerId, envelopeId, "initial", contact, deps);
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
export async function resolveUnknownEnvelope(admin: SupabaseClient, ownerId: string, envelopeId: string, deps: E1Deps = {}): Promise<RecipientSendResult> {
  const { data: env, error } = await admin.from("campaign_send_envelopes").select("id,to_address").eq("id", envelopeId).eq("owner_user_id", ownerId).maybeSingle();
  if (error || !env) return { status: "failed_safely", envelopeId, detail: "That send was not found." };
  return transmitEnvelope(admin, ownerId, envelopeId, "replay", String((env as { to_address: string }).to_address), deps);
}

export async function sweepStaleDispatch(admin: SupabaseClient, ownerId: string, campaignId: string): Promise<void> {
  await admin.rpc("sweep_stale_campaign_dispatch", { p_owner_user_id: ownerId, p_campaign_id: campaignId });
}
