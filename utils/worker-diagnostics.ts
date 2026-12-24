/**
 * Safe diagnostics for background workers.
 *
 * Workers answer 503 with a fixed sentence and used to drop the reason. These
 * two helpers write one structured log line instead. They only ever log values
 * that match a fixed shape (our own codes, system or SQLSTATE codes, an HTTP
 * status, a table or function name, timings). Messages, addresses, query
 * strings, headers and bodies are never logged, because they can carry
 * credentials or customer data. Neither helper changes a result.
 */
const NAMES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "TimeoutError", "AbortError"]);
/** snake_case words such as youtube_publish_claim_failed; anything token-like is refused. */
const OWN_CODE = /^[a-z]+\d{0,3}(?:_(?:[a-z]+\d{0,3}|\d{1,4})){1,9}$/;
const SYSTEM_CODE = /^(?:E[A-Z_]{3,20}|UND_ERR_[A-Z_]{3,30}|ERR_[A-Z_]{3,40}|PGRST[0-9X]{3}|[0-9A-Z]{5})$/;
/** The database service's own fixed sentences for a refused key; any other text is dropped. */
const REFUSALS = new Set(["JWT expired", "JWT issued at future", "JWT not yet valid", "JWT not in audience", "JWSError JWSInvalidSignature",
  "No suitable key or wrong key type", "Invalid API key", "No API key found in request", "Invalid JWT"]);
const RESOURCE = /^[a-z][a-z0-9_]{1,62}$/;

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
const matching = (value: unknown, shape: RegExp): string | null =>
  typeof value === "string" && value.length <= 80 && shape.test(value) ? value : null;

function describe(error: unknown) {
  const name = field(error, "name");
  let systemCode: string | null = null;
  for (let at = error, depth = 0; at && depth < 4 && !systemCode; at = field(at, "cause"), depth += 1) {
    systemCode = matching(field(at, "code"), SYSTEM_CODE);
  }
  return {
    kind: typeof name === "string" && NAMES.has(name) ? name : "other",
    code: matching(field(error, "message"), OWN_CODE) ?? "unclassified",
    systemCode,
  };
}

function write(event: string, detail: Record<string, unknown>) {
  try {
    console.error(event, JSON.stringify({
      ...detail,
      region: matching(process.env.VERCEL_REGION, /^[a-z]{3}\d$/),
      instanceAgeMs: Math.round(process.uptime() * 1000),
    }));
  } catch { /* Diagnostics must never affect the work. */ }
}

/** One line for a worker run that is about to answer 503. */
export function logWorkerFailure(worker: string, error: unknown): void {
  write("worker_failed", { worker, ...describe(error) });
}

/** "rpc/claim_due_x", a table name, or just the service; never an object path or a filter. */
function resourceOf(input: RequestInfo | URL): string {
  try {
    const parts = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname.split("/").filter(Boolean);
    if (parts[0] === "rest") {
      const name = matching(parts[2] === "rpc" ? parts[3] : parts[2], RESOURCE) ?? "unknown";
      return parts[2] === "rpc" ? `rpc/${name}` : name;
    }
    return ["auth", "storage", "functions"].includes(parts[0]) ? parts[0] : "unknown";
  } catch { return "unknown"; }
}

/**
 * The server database client's fetch: the same request and the same answer,
 * plus one line when the database service could not be reached or refused
 * service. Ordinary refusals (constraints, missing rows) are not logged.
 */
export const observedDatabaseFetch: typeof fetch = async (input, init) => {
  const started = Date.now();
  const log = (detail: Record<string, unknown>) =>
    write("database_request_failed", { resource: resourceOf(input), ms: Date.now() - started, ...detail });
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    const { kind, systemCode } = describe(error);
    log({ status: null, kind, systemCode });
    throw error;
  }
  if (response.status >= 500 || response.status === 401 || response.status === 408 || response.status === 429) {
    const { status } = response;
    try {
      // A copy, read alongside the caller: the caller's response is untouched and not delayed.
      void response.clone().json().then(
        (body: unknown) => {
          const message = field(body, "message");
          log({ status, systemCode: matching(field(body, "code"), SYSTEM_CODE), refusal: typeof message === "string" && REFUSALS.has(message) ? message : null });
        },
        () => log({ status, systemCode: null }),
      );
    } catch { log({ status, systemCode: null }); }
  }
  return response;
};
