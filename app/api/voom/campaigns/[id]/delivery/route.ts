import { deliveryPayload } from "@/lib/voom/campaign-delivery-payload";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getCampaign } from "@/lib/mara/internal-data";
import {
  BULK_SEND_CAP,
  getCampaignProviderAvailability,
  normalizeCampaignContact,
  readCampaignDelivery,
} from "@/lib/voom/campaign-delivery";
import {
  applyE1DeliveryTruth,
  assertSendEligible,
  readE1DeliveryState,
  resolveUnknownEnvelope,
  sendCampaignEmailToRecipient,
  sweepStaleDispatch,
} from "@/lib/voom/campaign-email-e1";
import { planAudienceSend } from "@/lib/voom/audience-send-plan";
import { resolveAudienceChannelEligibility } from "@/lib/contacts/server-data";
import { getCurrentUser } from "@/lib/voom/server-data";
import type { AudienceSendResultEntry, AudienceSendResults, CampaignDeliveryView, CampaignRecord } from "@/lib/voom/types";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;


export const runtime = "nodejs";
// AI calls / sequential provider sends can exceed the platform default timeout.
export const maxDuration = 300;

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const { id } = await params;
  if (!UUID_RE.test(id)) return Response.json({ error: "That campaign was not found." }, { status: 404 });

  try {
    const db = await createClient();
    const campaign = await getCampaign(db, user.id, id);
    if (!campaign) return Response.json({ error: "That campaign was not found." }, { status: 404 });
    try {
      // Lazily move attempts stuck in `dispatching` to `unknown` (never retried).
      await sweepStaleDispatch(createAdminClient(), user.id, campaign.id);
    } catch {
      // Read-only view still renders; the sweep runs again on the next read.
    }
    return Response.json({ delivery: await deliveryView(db, user.id, campaign) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Campaign delivery status is temporarily unavailable." }, { status: 503 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const { id } = await params;
  if (!UUID_RE.test(id)) return Response.json({ error: "That campaign was not found." }, { status: 404 });

  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ error: "That recipient is not valid." }, { status: 400 }); }
  const parsed = deliveryPayload.safeParse(body);
  if (!parsed.success) return Response.json({ error: "Check the recipient details before sending." }, { status: 400 });

  try {
    const db = await createClient();
    const campaign = await getCampaign(db, user.id, id);
    if (!campaign) return Response.json({ error: "That campaign was not found." }, { status: 404 });
    // SMS was removed from the active product. Historical SMS rows remain
    // readable, but there is no execution path for them any more.
    if (campaign.kind === "sms" || campaign.kind === "multi") {
      return Response.json({ error: "SMS marketing is no longer active in Voom. Historical SMS campaigns are read-only." }, { status: 410 });
    }

    let admin;
    try {
      admin = createAdminClient();
    } catch {
      return Response.json({ error: "Campaign delivery is not fully configured on the server yet." }, { status: 503 });
    }

    // Owner-initiated Resolve of an unknown outcome: same bytes, same key,
    // only before the immutable replay deadline. Never a new envelope.
    if ("resolveEnvelopeId" in parsed.data) {
      const result = await resolveUnknownEnvelope(admin, user.id, campaign.id, parsed.data.resolveEnvelopeId);
      const latest = await deliveryView(db, user.id, campaign);
      return Response.json(result.status === "accepted" || result.status === "already_accepted"
        ? { message: result.detail, outcome: result.status, delivery: latest }
        : { error: result.detail, outcome: result.status, delivery: latest },
      { status: result.status === "accepted" || result.status === "already_accepted" ? 200 : result.status === "unknown" ? 202 : 409 });
    }

    // Explicit, version-bound approval is always required before any send.
    const eligible = await assertSendEligible(admin, user.id, campaign.id, parsed.data.expectedApprovalId);
    if (!eligible.ok) {
      return Response.json({
        error: eligible.error,
        eligibility: eligible.eligibility,
        code: eligible.eligibility === "approval_changed" ? "approval_changed" : undefined,
        delivery: await deliveryView(db, user.id, campaign),
      }, { status: eligible.status });
    }

    const provider = getCampaignProviderAvailability(campaign.kind);
    if (!provider.configured) {
      return Response.json({ error: `${provider.label} is not configured on the server yet, so Voom cannot send this ${campaign.kind}.` }, { status: 503 });
    }

    if (campaign.audience_id) {
      if (!("audienceSend" in parsed.data)) {
        return Response.json({ error: "This campaign sends to its linked audience. Confirm the audience send from the campaign editor — individual recipients can't be entered for it." }, { status: 400 });
      }
      return await sendToLinkedAudience(db, admin, user.id, campaign, eligible.approvalId);
    }

    if ("audienceSend" in parsed.data) {
      return Response.json({ error: "No audience is linked to this campaign. Link an audience in the campaign editor, or send to a single recipient." }, { status: 400 });
    }

    const contact = normalizeCampaignContact(parsed.data.contact);
    if (!isValidEmailContact(contact)) return Response.json({ error: "Enter a valid recipient email address." }, { status: 400 });

    const delivery = await deliveryView(db, user.id, campaign);
    if (!delivery.schemaReady) {
      return Response.json({ error: "Campaign delivery is not available until the delivery migration is applied.", delivery }, { status: 503 });
    }
    if (delivery.recipient && normalizeCampaignContact(delivery.recipient.contact) !== contact) {
      return Response.json({ error: "This MVP supports one recipient per campaign. Keep the same recipient or create a new campaign.", delivery }, { status: 409 });
    }

    const result = await sendCampaignEmailToRecipient(admin, user.id, campaign, eligible.approvalId, {
      contact,
      contactName: parsed.data.contactName || null,
      audienceSend: false,
      consentSource: "voom-campaign-manual-send",
    });
    const latest = await deliveryView(db, user.id, campaign);
    // Only a provider acceptance is a success message. `unknown` (202) and
    // `in_progress` are reported as such — never as accepted or sent.
    const status = result.status === "accepted" || result.status === "already_accepted" ? 200
      : result.status === "unknown" || result.status === "in_progress" ? 202
      : result.status === "failed_safely" ? 503
      : 409;
    return Response.json(
      result.status === "accepted" || result.status === "already_accepted"
        ? { message: result.detail, outcome: result.status, delivery: latest }
        : { error: result.detail, outcome: result.status, delivery: latest },
      { status },
    );
  } catch {
    return Response.json({ error: "Voom couldn't send that campaign safely. Nothing was simulated." }, { status: 503 });
  }
}

/** The delivery view plus E1 truth (see applyE1DeliveryTruth). */
async function deliveryView(db: SupabaseClient, ownerId: string, campaign: CampaignRecord): Promise<CampaignDeliveryView> {
  const base = await readCampaignDelivery(db, ownerId, campaign);
  if (campaign.kind !== "email") return { ...base, e1: null };
  let e1: CampaignDeliveryView["e1"] = null;
  try {
    e1 = await readE1DeliveryState(createAdminClient(), ownerId, campaign.id);
  } catch {
    e1 = null;
  }
  return applyE1DeliveryTruth(base, e1, campaign);
}

/**
 * Explicit send to the campaign's linked audience.
 *
 * Safety properties (unchanged plus E1):
 * - Requires a current, exact-version approval (checked by the caller and
 *   again inside every database claim) plus this explicit send request.
 * - The audience is re-resolved server-side at send time from live contacts;
 *   the client never supplies recipients. The database re-checks membership,
 *   consent and suppression again immediately before each transport.
 * - STRICT cap: more than BULK_SEND_CAP eligible destinations refuses the
 *   ENTIRE send before any claim or provider call.
 * - Each recipient gets its own immutable envelope and idempotency key; an
 *   existing accepted/unknown/refused envelope is never resent.
 * - If the approval stops being current mid-run, the remaining recipients are
 *   blocked by the database and reported, never sent stale content.
 */
async function sendToLinkedAudience(db: SupabaseClient, admin: SupabaseClient, ownerId: string, campaign: CampaignRecord, approvalId: string) {
  if (campaign.kind !== "email") {
    return Response.json({ error: "Only email campaigns can be delivered. SMS marketing is retired in Voom." }, { status: 410 });
  }
  const audienceId = campaign.audience_id as string;
  const delivery = await deliveryView(db, ownerId, campaign);
  if (!delivery.schemaReady) {
    return Response.json({ error: "Campaign delivery is not available until the delivery migration is applied.", delivery }, { status: 503 });
  }

  const eligibility = await resolveAudienceChannelEligibility(db, ownerId, audienceId, campaign.kind);
  if (!eligibility.ok) {
    if (eligibility.error.code === "not_found") {
      return Response.json({ error: "The linked audience was not found in your workspace. Nothing was initiated.", delivery }, { status: 404 });
    }
    return Response.json({ error: "Audience eligibility is temporarily unavailable. Nothing was initiated.", delivery }, { status: 503 });
  }

  const eligible = eligibility.data.eligible;
  if (eligible.length === 0) {
    const latest = await deliveryView(db, ownerId, campaign);
    return Response.json({
      error: `No contacts in "${eligibility.data.audience.name}" are eligible for this ${campaign.kind} right now — subscribed status plus a valid destination is required. Nothing was initiated.`,
      delivery: latest,
    }, { status: 409 });
  }

  const plan = planAudienceSend(eligible, BULK_SEND_CAP);
  if (!plan.ok) {
    const latest = await deliveryView(db, ownerId, campaign);
    const results: AudienceSendResults = { attempted: 0, accepted: 0, unknown: 0, failed: 0, skipped: plan.total, overLimit: plan.overLimit, cap: plan.cap, recipients: [] };
    return Response.json({
      error: `"${eligibility.data.audience.name}" has ${plan.total} eligible destinations — over the limit of ${plan.cap} per send. The entire send was refused and no recipient was contacted. Narrow the audience to ${plan.cap} or fewer eligible destinations and try again.`,
      results,
      delivery: latest,
    }, { status: 422 });
  }

  const recipients: AudienceSendResultEntry[] = [];
  let accepted = 0;
  let failed = 0;
  let skipped = 0;
  let unknown = 0;
  for (const target of plan.batch) {
    const result = await sendCampaignEmailToRecipient(admin, ownerId, campaign, approvalId, {
      contact: target.destination,
      contactName: target.contactName,
      audienceSend: true,
      consentSource: "voom-campaign-audience-send",
    });
    if (result.status === "accepted") {
      accepted += 1;
      recipients.push({ destination: target.masked, status: "accepted", detail: result.detail });
    } else if (result.status === "unknown" || result.status === "in_progress") {
      unknown += 1;
      recipients.push({ destination: target.masked, status: "unknown", detail: result.detail });
    } else if (result.status === "provider_refused" || result.status === "failed_safely") {
      failed += 1;
      recipients.push({ destination: target.masked, status: "failed", detail: result.detail });
    } else {
      skipped += 1;
      recipients.push({ destination: target.masked, status: "skipped", detail: result.detail });
    }
  }

  const results: AudienceSendResults = { attempted: plan.batch.length, accepted, unknown, failed, skipped, overLimit: 0, cap: BULK_SEND_CAP, recipients };
  const latest = await deliveryView(db, ownerId, campaign);
  const summary = `Resend run finished for "${eligibility.data.audience.name}": ${accepted} accepted, ${failed} refused or not started, ${unknown} with an unknown outcome (kept for review, never retried automatically), ${skipped} skipped.`;
  const message = `${summary} Accepted means the provider took the message; Delivered is only ever set by a verified provider callback.`;
  // Success wording only when every attempted recipient was accepted or
  // skipped; any unknown or refused outcome is reported as needing review.
  const clean = unknown === 0 && failed === 0;
  const allFailed = plan.batch.length > 0 && accepted === 0 && skipped === 0;
  return Response.json(clean ? { message, results, delivery: latest } : { error: message, results, delivery: latest, needsReview: unknown > 0 }, { status: unknown > 0 ? 202 : allFailed ? 502 : 200 });
}

function isValidEmailContact(contact: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
}
