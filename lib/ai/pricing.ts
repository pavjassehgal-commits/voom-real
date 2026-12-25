export const AI_PRICING_VERSION = "2026-12-26.v2";

export interface ModelPricing {
  provider: string;
  model: string;
  inputUsdPerMillionTokens: number;
  /** Price of the part of the input served from the provider's cache. Defaults to the full input price. */
  cachedInputUsdPerMillionTokens?: number;
  outputUsdPerMillionTokens: number;
  reasoningUsdPerMillionTokens?: number;
}

// Conservative reference data only. Unknown models deliberately produce no estimate.
export const MODEL_PRICING: readonly ModelPricing[] = [
  { provider: "openai", model: "gpt-4o-mini", inputUsdPerMillionTokens: 0.15, outputUsdPerMillionTokens: 0.6 },
  { provider: "openrouter", model: "openai/gpt-oss-20b", inputUsdPerMillionTokens: 0.03, outputUsdPerMillionTokens: 0.14 },
  // Groq's published pay-as-you-go price, read 2026-12-26 from
  // console.groq.com/docs/model/openai/gpt-oss-120b. Groq's answers carry tokens but
  // no amount, so this is only ever an estimate (a free plan is not charged).
  { provider: "groq", model: "openai/gpt-oss-120b", inputUsdPerMillionTokens: 0.33, cachedInputUsdPerMillionTokens: 0.17, outputUsdPerMillionTokens: 0.71 },
] as const;

export function estimateTextCostUsd(input: {
  provider: string;
  model: string;
  inputTokens: number | null;
  /** Part of inputTokens the provider says it served from cache. */
  cachedInputTokens?: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  pricing?: readonly ModelPricing[];
}): { costUsd: number | null; pricingVersion: string | null } {
  const row = (input.pricing ?? MODEL_PRICING).find((candidate) =>
    candidate.provider.toLowerCase() === input.provider.toLowerCase() && candidate.model === input.model,
  );
  if (!row || input.inputTokens === null || input.outputTokens === null) return { costUsd: null, pricingVersion: null };
  const reasoningRate = row.reasoningUsdPerMillionTokens ?? row.outputUsdPerMillionTokens;
  const outputWithoutReasoning = Math.max(0, input.outputTokens - (input.reasoningTokens ?? 0));
  const cached = Math.min(input.inputTokens, input.cachedInputTokens ?? 0);
  const cost = ((input.inputTokens - cached) * row.inputUsdPerMillionTokens
    + cached * (row.cachedInputUsdPerMillionTokens ?? row.inputUsdPerMillionTokens)
    + outputWithoutReasoning * row.outputUsdPerMillionTokens
    + (input.reasoningTokens ?? 0) * reasoningRate) / 1_000_000;
  return { costUsd: Math.round(cost * 100_000_000) / 100_000_000, pricingVersion: AI_PRICING_VERSION };
}
