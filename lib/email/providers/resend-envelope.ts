import "server-only";

import { createHash } from "node:crypto";
import { readResendConfig } from "@/lib/email/config";
import type { ProviderFetch } from "@/lib/email/core";

/**
 * E1 exact-byte campaign transport.
 *
 * Sends the immutable envelope body EXACTLY as the database stored it (UTF-8
 * bytes, never re-serialised) with the envelope's own Idempotency-Key. The
 * outcome classification is deliberately conservative — Resend documents no
 * status code as "definitely not accepted" — so only documented validation /
 * authorization refusals become `provider_refused`, and even those never
 * permit a new key. Everything ambiguous is `unknown`. There are no retries
 * here: replay is an explicit, deadline-bound owner action elsewhere.
 */

export type EnvelopeOutcome =
  | { outcome: "accepted"; providerEmailId: string; httpStatus: number; errorCode: null }
  | { outcome: "provider_refused"; providerEmailId: null; httpStatus: number; errorCode: string }
  | { outcome: "unknown"; providerEmailId: null; httpStatus: number | null; errorCode: string };

export interface EnvelopeTransportInput {
  requestBody: string;
  requestSha256: string;
  idempotencyKey: string;
  /** Hard ceiling from begin_campaign_send_transport (seconds). */
  secondsRemaining: number;
}

export interface EnvelopeTransportDeps {
  fetch?: ProviderFetch;
  apiKey?: string;
  apiBaseUrl?: string;
  /** Monotonic clock seam for tests. */
  now?: () => number;
}

const REFUSED_STATUSES = new Set([400, 401, 403, 422]);

export function sha256Utf8(value: string): string {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

export async function sendCampaignEnvelope(
  input: EnvelopeTransportInput,
  deps: EnvelopeTransportDeps = {},
): Promise<EnvelopeOutcome | { outcome: "not_sent"; reason: string }> {
  const started = (deps.now ?? (() => performance.now()))();
  if (sha256Utf8(input.requestBody) !== input.requestSha256) {
    // Never transmit bytes that differ from the approved envelope.
    return { outcome: "not_sent", reason: "envelope_hash_mismatch" };
  }
  const config = readResendConfig();
  const apiKey = deps.apiKey ?? config?.apiKey;
  const apiBaseUrl = deps.apiBaseUrl ?? config?.apiBaseUrl ?? "https://api.resend.com";
  if (!apiKey) return { outcome: "not_sent", reason: "provider_not_configured" };

  const budgetMs = Math.min(15_000, Math.max(0, input.secondsRemaining - 5) * 1000);
  const elapsed = (deps.now ?? (() => performance.now()))() - started;
  if (budgetMs - elapsed < 1_000) {
    return { outcome: "not_sent", reason: "transport_window_closed" };
  }

  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(new URL("/emails", apiBaseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json; charset=utf-8",
        Accept: "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: Buffer.from(input.requestBody, "utf8"),
      cache: "no-store",
      signal: AbortSignal.timeout(Math.floor(budgetMs - elapsed)),
    });
  } catch {
    return { outcome: "unknown", providerEmailId: null, httpStatus: null, errorCode: "network_or_timeout" };
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = (await response.json()) as Record<string, unknown>;
  } catch {
    parsed = null;
  }
  const id = typeof parsed?.id === "string" && parsed.id.trim() ? parsed.id.trim().slice(0, 200) : null;
  const name = typeof parsed?.name === "string" ? parsed.name.slice(0, 80) : null;

  if (response.ok && id) {
    return { outcome: "accepted", providerEmailId: id, httpStatus: response.status, errorCode: null };
  }
  if (response.ok) {
    return { outcome: "unknown", providerEmailId: null, httpStatus: response.status, errorCode: "accepted_without_id" };
  }
  if (response.status === 409) {
    return {
      outcome: "unknown",
      providerEmailId: null,
      httpStatus: 409,
      errorCode: name === "invalid_idempotent_request" ? "idempotency_payload_mismatch" : "idempotency_in_progress",
    };
  }
  if (REFUSED_STATUSES.has(response.status) && name !== "invalid_idempotency_key") {
    return { outcome: "provider_refused", providerEmailId: null, httpStatus: response.status, errorCode: `HTTP_${response.status}${name ? `:${name}` : ""}`.slice(0, 120) };
  }
  return { outcome: "unknown", providerEmailId: null, httpStatus: response.status, errorCode: `HTTP_${response.status}${name ? `:${name}` : ""}`.slice(0, 120) };
}

/** Resend webhooks carry tags as an object map; the send API takes {name,value}[]. */
export function envelopeTagFromWebhook(event: Record<string, unknown>): string | null {
  const data = (event.data && typeof event.data === "object" ? event.data : null) as Record<string, unknown> | null;
  const tags = data?.tags;
  if (tags && typeof tags === "object" && !Array.isArray(tags)) {
    const value = (tags as Record<string, unknown>).voom_envelope_id;
    return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
  }
  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (tag && typeof tag === "object" && (tag as { name?: unknown }).name === "voom_envelope_id") {
        const value = (tag as { value?: unknown }).value;
        return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
      }
    }
  }
  return null;
}
