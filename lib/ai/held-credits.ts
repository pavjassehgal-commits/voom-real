/**
 * OpenRouter sets the price of every running request aside. One that doesn't fit beside them is refused with the same
 * status (402) as an empty account, although the money comes free again. Its own marks say which of the two it is. Its
 * sentence is read only when there are none, and a request bigger than the whole account is never worth waiting for.
 */
export function saysHeld(marks: { source?: string | null; reason?: string | null; message?: string | null }): boolean {
  if (marks.reason === "weight_exceeds_budget") return false;
  return marks.source ? marks.source === "openrouter_in_flight_budget" : marks.reason ? marks.reason === "in_flight_budget_exhausted" : /in-flight requests/i.test(marks.message ?? "");
}
