/** Said when a request never got a readable answer: it may or may not have worked. */
export const CONNECTION_LOST = "The connection dropped before Voom could finish. Check your connection, then refresh to see what was saved before trying again.";

/**
 * What to show a customer when a request fails. Voom's own refusals are shown
 * as written. A dropped connection, a gateway page instead of an answer, or a
 * browser error ("Failed to fetch", "Unexpected token '<'") is never shown raw.
 */
export function failureText(reason: unknown, fallback: string): string {
  if (reason instanceof TypeError || reason instanceof SyntaxError || (typeof DOMException !== "undefined" && reason instanceof DOMException)) return CONNECTION_LOST;
  if (!(reason instanceof Error) || !reason.message) return fallback;
  return /unexpected response was received|Server Components render/i.test(reason.message) ? CONNECTION_LOST : reason.message;
}
