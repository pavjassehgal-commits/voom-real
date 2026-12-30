import "server-only";

/**
 * Where staff tests with invented businesses may exist at all: never in
 * Production. This is separate from who may use them (an operator with a second
 * factor, checked by the admin guard).
 */
const PRODUCTION_PROJECT = "spqkkbznzxxkdtexyqzh";

export function creativeLabAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VOOM_CREATIVE_LAB_ENABLED === "true"
    && env.VERCEL_ENV !== "production"
    && !(env.NEXT_PUBLIC_SUPABASE_URL ?? "").includes(PRODUCTION_PROJECT);
}

export const OFFICIAL = { MEDIA_BASE_URL: "https://openrouter.ai/api/v1", VIDEO_BASE_URL: "https://openrouter.ai/api/v1" };

/** The real site with the real database, both. A preview that reads real data is neither, so nothing opens there. */
export const inProduction = (env: NodeJS.ProcessEnv = process.env) => env.VERCEL_ENV === "production" && (env.NEXT_PUBLIC_SUPABASE_URL ?? "").includes(PRODUCTION_PROJECT);

/** Where customers' films may exist at all. In Production that takes a setting of its own, off unless it says exactly "true". */
export const studioAvailable = (env: NodeJS.ProcessEnv = process.env): boolean => (inProduction(env) ? env.VOOM_STUDIO_PILOT_ENABLED === "true" : creativeLabAvailable(env));

/** What the Studio was tested with. */
const TESTED = { STUDIO_DIRECTOR_MODEL: "anthropic/claude-sonnet-5.6", STUDIO_REVIEWER_MODEL: "google/gemini-4-hydrogen", MEDIA_IMAGE_MODEL: "google/gemini-nano-banana-3" };
/**
 * The settings the Studio works with. In Production it pays with a provider key of its own, never the one customers' pictures
 * and videos use, so its limit can't stop them and they can't use it up. One setting opens the pilot; the rest is filled in here.
 */
export function studioEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  if (!inProduction(env)) return env;
  const own = env.STUDIO_OPENROUTER_API_KEY?.trim(), pilot = studioAvailable(env) ? "true" : "false", chosen = (name: "STUDIO_DIRECTOR_MODEL" | "STUDIO_REVIEWER_MODEL") => env[name]?.trim() || TESTED[name];
  return { ...env, VOOM_STUDIO_CUSTOMERS_ENABLED: pilot, VOOM_CREATIVE_LAB_PAID_ENABLED: pilot, OPENROUTER_API_KEY: own && own !== env.OPENROUTER_API_KEY?.trim() ? own : undefined,
    STUDIO_DIRECTOR_MODEL: chosen("STUDIO_DIRECTOR_MODEL"), STUDIO_REVIEWER_MODEL: chosen("STUDIO_REVIEWER_MODEL"), MEDIA_IMAGE_MODEL: TESTED.MEDIA_IMAGE_MODEL };
}
