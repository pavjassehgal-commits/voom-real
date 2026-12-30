export type MediaType = "image" | "video";
export type MediaAspectRatio = "1:1" | "4:5" | "9:16" | "16:9";
export type MediaGenerationStatus = "pending_confirmation" | "queued" | "processing" | "completed" | "failed" | "cancelled";

export interface MediaGenerationRecord {
  id: string;
  conversation_id: string;
  message_id: string | null;
  draft_id: string | null;
  media_type: MediaType;
  prompt: string;
  aspect_ratio: MediaAspectRatio;
  status: MediaGenerationStatus;
  approval_status: "draft" | "approved" | "rejected";
  mime_type: string | null;
  estimated_cost_usd: number | null;
  duration_seconds: number | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  asset_url: string | null;
}

export interface GeneratedMedia {
  kind: "complete";
  bytes: Uint8Array;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "video/mp4";
  /** What the provider says this cost, in US dollars. Absent or null: it did not say. */
  reportedCostUsd?: number | null;
}

export interface PendingMedia {
  kind: "pending";
  providerJobId: string;
}

export interface ImageReference { bytes: Uint8Array; mimeType: string }

export interface MediaProvider {
  /** `references` are real photos the picture must stay true to. A provider that can't use them refuses. */
  generateImage(input: { prompt: string; aspectRatio: MediaAspectRatio; references?: ImageReference[] }): Promise<GeneratedMedia>;
  generateVideo(input: { prompt: string; aspectRatio: MediaAspectRatio; durationSeconds: number }): Promise<GeneratedMedia | PendingMedia>;
  pollVideo(providerJobId: string): Promise<GeneratedMedia | PendingMedia>;
}

export type MediaErrorCode =
  | "not_configured"
  | "rate_limited"
  | "unavailable"
  | "malformed_response"
  | "rejected"
  /** The provider cannot perform the requested mode (e.g. no image-to-video). */
  | "unsupported_input"
  /** The provider returned bytes that failed Voom's byte-level validation. */
  | "invalid_output"
  /** The provider job outlived Voom's job timeout and was abandoned safely. */
  | "provider_timeout"
  /** The provider account is out of credits (HTTP 402). */
  | "insufficient_credits";

export interface MediaDiagnostic {
  http_status: number;
  content_type: string | null;
  provider_code: string | null;
  provider_status: string | null;
  provider_message: string | null;
  provider_details: Record<string, string> | null;
  body_excerpt: string | null;
}

export class MediaError extends Error {
  readonly code: MediaErrorCode;
  readonly diagnostic: MediaDiagnostic | null;
  /** Parsed Retry-After delay for a retryable provider response, if present. */
  readonly retryAfterMs: number | null;
  /** A charge the provider stated even though the result could not be used. */
  readonly reportedCostUsd: number | null;
  constructor(
    code: MediaErrorCode,
    diagnostic: MediaDiagnostic | null = null,
    options: { retryAfterMs?: number | null; reportedCostUsd?: number | null } = {},
  ) {
    super(code);
    this.name = "MediaError";
    this.code = code;
    this.diagnostic = diagnostic;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.reportedCostUsd = options.reportedCostUsd ?? null;
  }
}
