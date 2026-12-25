/**
 * The amount a provider itself says it charged, from a response's `usage`.
 *
 * OpenRouter reports `usage.cost` in US dollars for text, pictures and finished
 * videos. Anything absent, null or malformed is null: unknown, never zero. With
 * the customer's own provider key (`is_byok`) the figure is only OpenRouter's
 * fee, not the price of the work, so it is not used as the cost.
 */
export function providerReportedCostUsd(usage: unknown): number | null {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const { cost, is_byok: ownKey } = usage as { cost?: unknown; is_byok?: unknown };
  if (ownKey === true || typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return null;
  // The column holds numeric(14,8); a larger figure could not be stored at all.
  if (cost >= 1_000_000) return null;
  return Math.round(cost * 100_000_000) / 100_000_000;
}
