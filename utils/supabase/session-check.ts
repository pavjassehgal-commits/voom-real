/**
 * Is a correctly signed session still alive on the auth server?
 *
 * An access token stays correctly signed for up to an hour after its session is
 * signed out, its password is reset or its account is deleted. `getClaims()`
 * checks only the signature, so every signed-in request also asks the auth server.
 * Nothing is remembered between requests: an ended session can read nothing more.
 */
export type SessionState = "live" | "revoked" | "unknown";
export const CHECK_TIMEOUT_MS = 3_000;

type AuthFailure = { name?: string; status?: number; code?: string } | null;
/** The auth server's own refusal; an outage or a rate limit is not a refusal. */
const refused = (error: AuthFailure) => Boolean(error && (error.name === "AuthSessionMissingError" // how the client reports session_not_found
  || error.status === 401 || error.status === 403
  || ["session_not_found", "user_not_found", "user_banned", "bad_jwt"].includes(error.code ?? "")));

async function ask(getUser: () => Promise<{ error: AuthFailure }>, timeoutMs: number): Promise<SessionState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SessionState>((resolve) => { timer = setTimeout(() => resolve("unknown"), timeoutMs); });
  const answer = getUser().then(({ error }): SessionState => (!error ? "live" : refused(error) ? "revoked" : "unknown"), (): SessionState => "unknown");
  try { return await Promise.race([answer, late]); } finally { clearTimeout(timer); }
}

/** One retry, so a single dropped connection does not interrupt anybody. */
export async function readSessionState(getUser: () => Promise<{ error: AuthFailure }>, timeoutMs = CHECK_TIMEOUT_MS): Promise<SessionState> {
  const first = await ask(getUser, timeoutMs);
  return first === "unknown" ? ask(getUser, timeoutMs) : first;
}

/** Everything that can carry customer information or change it. */
export const needsLiveSession = (pathname: string) => /^\/(app|api)(\/|$)/.test(pathname);
