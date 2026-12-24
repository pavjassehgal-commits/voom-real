/**
 * Server-side limits for the business details customers type. The form fields
 * have the same or smaller limits, but a server action accepts any payload, and
 * this text goes into every MARA prompt and page. Pure.
 */
const TEXT_LIMITS = {
  displayName: ["your name", 200], brandName: ["the business name", 200], brandDescription: ["the business description", 8000],
  industry: ["the industry", 300], mainGoal: ["the main goal", 500], monthlyAdBudget: ["the ad budget", 200],
  contentFrequency: ["the posting frequency", 200], automationLevel: ["the automation choice", 200],
  publishingPermission: ["the publishing choice", 200], website: ["the website", 2000],
} as const;
const LIST_LIMITS = { targetCustomer: "audience", brandPersonality: "brand personality", preferredChannels: "channel" } as const;
const REQUIRED = new Set(["displayName", "brandName", "brandDescription"]);

/** Null when the details can be saved; otherwise what to change, in plain words. */
export function businessInputError(input: unknown): string | null {
  const invalid = "Those business details are not valid. Check them and try again.";
  if (!input || typeof input !== "object" || Array.isArray(input)) return invalid;
  const values = input as Record<string, unknown>;
  for (const [key, [label, limit]] of Object.entries(TEXT_LIMITS)) {
    const value = values[key];
    if (value === undefined || value === null) { if (REQUIRED.has(key)) return invalid; continue; }
    // Postgres cannot store a NUL character.
    if (typeof value !== "string" || value.includes("\u0000")) return invalid;
    if (value.length > limit) return `Shorten ${label} to ${limit.toLocaleString("en-US")} characters.`;
  }
  for (const [key, label] of Object.entries(LIST_LIMITS)) {
    const value = values[key];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.includes("\u0000"))) return invalid;
    if (value.length > 50 || value.some((entry) => entry.length > 300)) return `Use fewer or shorter ${label} choices.`;
  }
  return null;
}
