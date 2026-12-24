/**
 * Is a correctly signed session still alive on the auth server?
 *
 * An access token stays valid for up to an hour after its session is signed out,
 * its password is reset or its account is deleted. `getClaims()` checks only the
 * signature, so on its own it would keep honouring such a token.
 *
 * Every change is checked. Reads are checked at most once a minute per server
 * instance, so moving around the app stays fast.
 */
export const READ_RECHECK_MS = 60_000;
const MAX_REMEMBERED = 5_000;
const confirmedAt = new Map<string, number>();

type AuthFailure = { status?: number; code?: string } | null;
/** The auth server's own refusal; an outage or a rate limit is not a refusal. */
const refused = (error: AuthFailure) => Boolean(error && (error.status === 401 || error.status === 403
  || ["session_not_found", "user_not_found", "user_banned", "bad_jwt"].includes(error.code ?? "")));

export async function sessionIsRevoked(
  sessionId: string, method: string,
  getUser: () => Promise<{ error: AuthFailure }>, now: () => number = Date.now,
): Promise<boolean> {
  const reading = method === "GET" || method === "HEAD";
  const last = confirmedAt.get(sessionId);
  if (reading && last !== undefined && now() - last < READ_RECHECK_MS) return false;
  const { error } = await getUser().catch(() => ({ error: { status: 503 } }));
  if (refused(error)) { confirmedAt.delete(sessionId); return true; }
  if (!error) {
    if (confirmedAt.size >= MAX_REMEMBERED) confirmedAt.clear();
    confirmedAt.set(sessionId, now());
  }
  return false;
}
