/** Retry only a PostgreSQL deadlock, which aborts its entire transaction.
 * A lost acknowledgement or any other error is never replayed here. */
export async function retryDeadlock<T extends { error: { code?: string } | null }>(
  operation: () => PromiseLike<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    const result = await operation();
    if (result.error?.code !== "40P01" || attempt >= 2) return result;
    await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
  }
}
