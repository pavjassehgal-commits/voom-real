import { z } from "zod";

/**
 * Campaign delivery request shapes (shared by the route and its tests).
 * Strict: a client-supplied recipient list is never accepted, and every send
 * names the exact approval the owner was shown.
 */
const UUID_VALUE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// E1: every send names the exact approval the owner was shown. A different
// current approval is refused, never silently substituted.
const expectedApprovalId = z.string().regex(UUID_VALUE_RE);

const singleRecipientPayload = z.object({
  contact: z.string().trim().min(1).max(320),
  contactName: z.string().trim().max(200).optional().or(z.literal("")),
  expectedApprovalId,
}).strict();

// Explicit confirmation to send to the campaign's linked audience. The
// audience is re-resolved server-side at send time — a client-supplied
// recipient list is never accepted (both branches stay strict).
const audienceSendPayload = z.object({
  audienceSend: z.literal(true),
  expectedApprovalId,
}).strict();

// Owner-initiated Resolve of one unknown/refused envelope (same bytes, same key).
const resolvePayload = z.object({
  resolveEnvelopeId: z.string().regex(UUID_VALUE_RE),
}).strict();

export const deliveryPayload = z.union([singleRecipientPayload, audienceSendPayload, resolvePayload]);
