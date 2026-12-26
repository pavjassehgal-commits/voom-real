/**
 * What OpenRouter may do with Voom's requests, per request.
 *
 *   OPENROUTER_DATA_POLICY unset          today's behaviour: nothing is sent
 *   OPENROUTER_DATA_POLICY=no-training    only providers that do not collect or train on the data
 *   OPENROUTER_DATA_POLICY=no-retention   the same, and text and pictures only go to
 *                                         zero-retention endpoints
 *
 * Video never asks for zero retention: OpenRouter offers it on no video model,
 * because the finished file has to be held until Voom collects it, so asking
 * would refuse every video. An unrecognised value means no-training: a typo must
 * not quietly drop the protection.
 *
 * When no provider qualifies OpenRouter refuses the request; it never falls
 * back to one that does not.
 */
export type OpenRouterRequestKind = "text" | "image" | "video";

export function openRouterDataPolicy(
  kind: OpenRouterRequestKind,
  env: Partial<Record<"OPENROUTER_DATA_POLICY", string>> = process.env as Partial<Record<"OPENROUTER_DATA_POLICY", string>>,
): { provider?: { data_collection: "deny"; zdr?: true } } {
  const value = env.OPENROUTER_DATA_POLICY?.trim().toLowerCase();
  if (!value) return {};
  const strict = value === "no-retention" && kind !== "video";
  return { provider: { data_collection: "deny", ...(strict ? { zdr: true as const } : {}) } };
}
