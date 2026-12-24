import { TemporaryFailure } from "@/lib/voom/temporary-failure";

/**
 * A read that decides what a customer sees: tried once more, then refused.
 * Without it an unreadable plan or business looks like an empty one.
 */
export async function readAgain<T extends { error: unknown }>(read: () => PromiseLike<T>, failure: string): Promise<T> {
  let result = await read();
  if (result.error) result = await read();
  if (result.error) throw new TemporaryFailure(failure);
  return result;
}
