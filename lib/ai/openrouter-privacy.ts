/**
 * What OpenRouter may do with Voom's requests, per request.
 *
 *   OPENROUTER_DATA_POLICY unset                      nothing is sent (OpenRouter's own account settings apply)
 *   OPENROUTER_DATA_POLICY=no-training                only providers that do not collect or train on the data
 *   OPENROUTER_DATA_POLICY=no-retention               also zero-retention endpoints only. OpenRouter offers none
 *                                                     for video, so no new video is started at all
 *   OPENROUTER_DATA_POLICY=no-retention-except-video  zero retention for text and pictures, no-training for video
 *
 * The protection asked for is never quietly reduced: the weaker rule for video
 * has to be chosen by name, and an unrecognised value (a typo) gets the
 * strictest rule and a log line.
 *
 * When no provider qualifies OpenRouter refuses the request; it never falls
 * back to one that does not, and neither does Voom.
 */
export type OpenRouterRequestKind = "text" | "image" | "video";
type PolicyEnv = Partial<Record<"OPENROUTER_DATA_POLICY", string>>;
type Policy = "none" | "no-training" | "no-retention" | "no-retention-except-video";

function dataPolicy(env: PolicyEnv): Policy {
  const value = env.OPENROUTER_DATA_POLICY?.trim().toLowerCase();
  if (!value) return "none";
  if (value === "no-training" || value === "no-retention" || value === "no-retention-except-video") return value;
  console.error("[ai] OPENROUTER_DATA_POLICY is not a known value; using the strictest policy");
  return "no-retention";
}

export function openRouterDataPolicy(
  kind: OpenRouterRequestKind,
  env: PolicyEnv = process.env as PolicyEnv,
): { provider?: { data_collection: "deny"; zdr?: true } } {
  const policy = dataPolicy(env);
  if (policy === "none") return {};
  const strict = policy === "no-retention" || (policy === "no-retention-except-video" && kind !== "video");
  return { provider: { data_collection: "deny", ...(strict ? { zdr: true as const } : {}) } };
}

/**
 * True when the policy rules out every video provider. Only starting a video is
 * refused: one already paid for is still collected.
 */
export function openRouterVideoRefused(env: PolicyEnv = process.env as PolicyEnv): boolean {
  return openRouterDataPolicy("video", env).provider?.zdr === true;
}
