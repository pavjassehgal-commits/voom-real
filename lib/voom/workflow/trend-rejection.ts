import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Why a trend-based draft was turned down, kept beside the paid call that wrote
 * it (ai_provider_attempts.error_code). Only fixed words are stored: which rule
 * and which part of the draft. Never the draft, the matched text, the topic or
 * anything about the business.
 */
const RULES = new Set(["unsupported_number", "price_or_discount", "partnership_claim", "link", "guarantee_or_result", "popularity_claim", "mistimed"]);
const FIELDS = new Set(["concept", "hook", "caption", "cta", "hashtags", "description", "script", "visualBrief"]);
const PREFIX = "trend_rejected:";
const MAX_REASONS = 8;

export function trendRejectionCode(input: {
  topicNamed: boolean;
  /** Encyclopedia titles such as "Name (2026 film)" are hard to repeat in natural copy. */
  topic: string;
  findings: readonly { kind: string; field: string }[];
}): string {
  const reasons = input.topicNamed ? [] : [/\(/.test(input.topic) ? "topic_not_named_bracketed_title" : "topic_not_named"];
  for (const { kind, field } of input.findings) {
    reasons.push(`${RULES.has(kind) ? kind : "other"}@${FIELDS.has(field) ? field : "other"}`);
  }
  return PREFIX + [...new Set(reasons)].slice(0, MAX_REASONS).join(",");
}

/** Never throws and never changes the draft's outcome, the usage or the cost. */
export async function recordTrendRejection(admin: SupabaseClient, input: { ownerId: string; operationKey: string; code: string }): Promise<void> {
  try {
    const { data: operation, error } = await admin.from("ai_usage_operations").select("id")
      .eq("owner_user_id", input.ownerId).eq("operation_key", input.operationKey.slice(0, 160)).maybeSingle();
    if (error || !operation?.id) throw new Error("operation_not_found");
    const { error: saveError } = await admin.from("ai_provider_attempts").update({ error_code: input.code })
      .eq("operation_id", operation.id).eq("owner_user_id", input.ownerId).eq("status", "succeeded").is("error_code", null);
    if (saveError) throw new Error("save_failed");
  } catch {
    console.error("[trend-rejection] reason not saved", input.code);
  }
}
