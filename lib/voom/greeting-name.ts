/**
 * The name Home greets the owner with. Settings promises that "Your name" is
 * "Shown in your greeting and account menu", so the saved profile name wins;
 * the account menu already uses it. Without a saved name, the email's local
 * part is used without any "+tag" alias suffix or separators. Nothing is
 * stored or inferred beyond those two values.
 */
export function greetingName(displayName?: string | null, email?: string | null): string {
  const saved = displayName?.trim().split(/\s+/)[0];
  if (saved) return saved;
  const local = email?.split("@")[0]?.split("+")[0]?.trim();
  const first = local ? local.split(/[._-]/).find(Boolean) : undefined;
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : "there";
}
