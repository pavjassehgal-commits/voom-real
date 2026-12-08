import { randomBytes, randomUUID } from "node:crypto";
import { decodeJwt } from "jose";
import { GOOGLE_CONNECT_WINDOW_MS } from "./google-connect-window";
import { proofHash, verifyGoogleProof } from "./google-connect-proof";

export type ConnectContext = { userId: string; sessionId: string; email: string };
export type ConnectRpcArgs = Record<string, string | null>;
export type ConnectDependencies = {
  rpc: (args: ConnectRpcArgs) => Promise<Record<string, unknown>>;
  password: (email: string, password: string) => Promise<{ userId: string; token: string }>;
  google?: typeof verifyGoogleProof;
  now?: () => number;
};
export async function beginGoogleConnect(context: ConnectContext, password: string, deps: ConnectDependencies) {
  const id = randomUUID(), binding = randomBytes(32).toString("base64url"), nonce = randomBytes(32).toString("base64url");
  const args = { p_user: context.userId, p_session: context.sessionId, p_request: id, p_binding: proofHash(binding) };
  // Reserve/rate-limit before attempting a password, including invalid passwords.
  await deps.rpc({ ...args, p_action: "begin", p_nonce: proofHash(nonce) });
  try {
    const proof = await deps.password(context.email, password);
    const claims = decodeJwt(proof.token); // Token was verified with Auth getUser by the adapter.
    if (proof.userId !== context.userId || claims.sub !== context.userId || typeof claims.session_id !== "string") {
      throw new Error("connect_password_required");
    }
    await deps.rpc({ ...args, p_action: "password", p_password_session: claims.session_id });
    // The existing DB read returns its authoritative creation time. Derive
    // the same ten-minute deadline; never restart the clock after reauth.
    const ticket = await deps.rpc({ ...args, p_action: "read" });
    const expiresAt = typeof ticket.created_at === "string" ? Date.parse(ticket.created_at) + GOOGLE_CONNECT_WINDOW_MS : NaN;
    const remainingMs = Math.min(GOOGLE_CONNECT_WINDOW_MS, expiresAt - (deps.now?.() ?? Date.now()));
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) throw new Error("connect_expired");
    return { id, binding, nonce, expiresAt: new Date(expiresAt).toISOString(), remainingMs };
  } catch (error) {
    // A stale/expired request can also reject the cleanup RPC. Preserve the
    // original failure and never turn a failed check into a usable ticket.
    await deps.rpc({ ...args, p_action: "fail" }).catch(() => undefined);
    throw new Error(error instanceof Error && error.message === "connect_expired" ? "connect_expired" : "connect_password_required");
  }
}
export async function finishGoogleConnect(context: ConnectContext, id: string, binding: string,
  credential: string, clientId: string, deps: ConnectDependencies) {
  const args = { p_user: context.userId, p_session: context.sessionId, p_request: id, p_binding: proofHash(binding) };
  const ticket = await deps.rpc({ ...args, p_action: "read" });
  try {
    if (typeof ticket.nonce_hash !== "string" || typeof ticket.created_at !== "string") throw new Error("connect_expired");
    const google = await (deps.google ?? verifyGoogleProof)(credential, clientId, ticket.nonce_hash, ticket.created_at);
    await deps.rpc({ ...args, p_action: "approve", p_google_subject: google.subject,
      p_google_email_hash: google.emailHash, p_google_issued_at: google.issuedAt,
      p_google_token_hash: google.tokenHash, p_google_client_id: google.clientId, p_google_key_id: google.keyId });
  } catch (error) {
    await deps.rpc({ ...args, p_action: "fail" });
    throw error;
  }
}
