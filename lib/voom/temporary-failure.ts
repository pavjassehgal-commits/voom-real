/**
 * Something couldn't be read just now. It says nothing about what is stored:
 * "couldn't read the connection" must never be treated as "not connected".
 */
export class TemporaryFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemporaryFailure";
  }
}

const PASSING = new Set(["network", "server", "rate_limited"]);

/** A failure that may be gone on the next try, from Voom's own reads or a provider's answer. */
export function isTemporaryFailure(cause: unknown): boolean {
  return cause instanceof TemporaryFailure || PASSING.has(String((cause as { kind?: unknown } | null)?.kind ?? ""));
}
