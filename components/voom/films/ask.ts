/** Asks Voom's film routes and turns every failure into words the owner can use. */
export async function askFilms<T>(url: string, body?: unknown): Promise<T> {
  const answer = await fetch(url, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const found = await answer?.json().catch(() => null) as (T & { error?: string }) | null;
  if (!answer?.ok || !found) throw new Error(found?.error ?? "Voom couldn't be reached. Check your connection and try again.");
  return found;
}
