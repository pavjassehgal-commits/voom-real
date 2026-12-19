import "server-only";
import type { AiErrorCode, AiFailureStage } from "@/lib/ai/types";

/**
 * Safe structured diagnostics for the durable media worker. The allow-list is
 * deliberately narrower than a provider response: provider job ids, storage
 * paths, signed URLs, prompts, request bodies and credentials never enter a
 * log record.
 */
export const VIDEO_POLL_EVENTS = [
  "poll_started",
  "provider_status",
  "provider_completed",
  "asset_stored",
  "provider_failed",
  "timed_out",
] as const;

export type VideoPollEvent = (typeof VIDEO_POLL_EVENTS)[number];
export const VIDEO_POLL_LOG_PREFIX = "[voom:media-generation]";

const SAFE_TOKEN_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const PROVIDERS = ["magic-hour", "gemini", "openai", "openrouter"] as const;
type ProviderName = (typeof PROVIDERS)[number];

export interface VideoPollLogInput {
  generationId?: unknown;
  provider?: unknown;
  providerStatus?: unknown;
  errorCode?: unknown;
  batchSize?: unknown;
  durationMs?: unknown;
}

export interface VideoPollLogRecord {
  event: VideoPollEvent;
  at: string;
  generationId: string | null;
  provider: ProviderName | null;
  providerStatus: string | null;
  errorCode: string | null;
  batchSize: number | null;
  durationMs: number | null;
}

export function buildVideoPollLogRecord(
  event: VideoPollEvent,
  input: VideoPollLogInput = {},
  at: number = Date.now(),
): VideoPollLogRecord {
  return {
    event: VIDEO_POLL_EVENTS.includes(event) ? event : "provider_failed",
    at: new Date(Number.isFinite(at) ? at : Date.now()).toISOString(),
    generationId: safeToken(input.generationId),
    provider: providerOrNull(input.provider),
    providerStatus: safeToken(input.providerStatus),
    errorCode: safeToken(input.errorCode),
    batchSize: boundedInteger(input.batchSize, 0, 100),
    durationMs: boundedInteger(input.durationMs, 0, 3_600_000),
  };
}

export function logVideoPoll(event: VideoPollEvent, input: VideoPollLogInput = {}, at?: number): void {
  console.info(VIDEO_POLL_LOG_PREFIX, buildVideoPollLogRecord(event, input, at));
}

function safeToken(value: unknown): string | null {
  return typeof value === "string" && SAFE_TOKEN_RE.test(value) ? value : null;
}

const PLAN_CONTENT_TYPES = ["reel", "instagram_story", "tiktok_video", "youtube_short"] as const;
type PlanContentType = (typeof PLAN_CONTENT_TYPES)[number];

const PLAN_ERROR_CODES = [
  "not_configured",
  "rate_limited",
  "unavailable",
  "malformed_response",
  "plan_failed",
] as const satisfies readonly (AiErrorCode | "plan_failed")[];
type PlanErrorCode = (typeof PLAN_ERROR_CODES)[number];

const PLAN_FAILURE_STAGES = [
  "transport",
  "response_json",
  "structured_content_missing",
  "structured_json_parse",
  "structured_schema_validation",
  "provider_http",
] as const satisfies readonly AiFailureStage[];
type PlanFailureStage = (typeof PLAN_FAILURE_STAGES)[number];

export interface VideoPlanFailureLogInput {
  generationId?: unknown;
  contentType?: unknown;
  hasSourceImage?: unknown;
  errorCode?: unknown;
  stage?: unknown;
  transient?: unknown;
  durationMs?: unknown;
}

export interface VideoPlanFailureLogRecord {
  event: "plan_failed";
  at: string;
  generationId: string | null;
  contentType: PlanContentType | null;
  hasSourceImage: boolean | null;
  errorCode: PlanErrorCode;
  stage: PlanFailureStage | null;
  transient: boolean | null;
  durationMs: number | null;
}

export function buildVideoPlanFailureLogRecord(
  input: VideoPlanFailureLogInput = {},
  at: number = Date.now(),
): VideoPlanFailureLogRecord {
  return {
    event: "plan_failed",
    at: new Date(Number.isFinite(at) ? at : Date.now()).toISOString(),
    generationId: safeToken(input.generationId),
    contentType: allowListed(input.contentType, PLAN_CONTENT_TYPES),
    hasSourceImage: typeof input.hasSourceImage === "boolean" ? input.hasSourceImage : null,
    errorCode: allowListed(input.errorCode, PLAN_ERROR_CODES) ?? "plan_failed",
    stage: allowListed(input.stage, PLAN_FAILURE_STAGES),
    transient: typeof input.transient === "boolean" ? input.transient : null,
    durationMs: boundedInteger(input.durationMs, 0, 3_600_000),
  };
}

export function logVideoPlanFailure(input: VideoPlanFailureLogInput = {}, at?: number): void {
  console.warn(VIDEO_POLL_LOG_PREFIX, buildVideoPlanFailureLogRecord(input, at));
}

function allowListed<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? value as T
    : null;
}

function providerOrNull(value: unknown): ProviderName | null {
  return allowListed(value, PROVIDERS);
}

function boundedInteger(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}
