import { NextRequest, NextResponse } from "next/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { beginGoogleConnect, finishGoogleConnect, type ConnectRpcArgs } from "@/lib/auth/google-connect-service";

export const runtime = "nodejs";
const COOKIE = "__Host-voom-google-connect";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const messages: Record<string, string> = {
  connect_password_required: "Password verification failed. Try again, or use password recovery, then return here.",
  connect_account_unavailable: "This account cannot connect Google here. Confirm your email and finish any pending email change first. Accounts using MFA or SSO need support; password login remains available.",
  connect_review_required: "This account needs an individual support review before Google can be connected.",
  connect_rate_limited: "Too many attempts. Wait 15 minutes before trying again.",
  connect_expired: "Verification expired or your session changed. Start again from your account settings.",
  connect_proofs_mismatch: "Choose the Google account with the same address as your verified VOOM account. No accounts were merged.",
  connect_different_account: "That Google identity belongs to a different VOOM account. Sign in to that account or contact support; accounts cannot be merged here.",
  connect_different_google: "A different Google identity is connected to this VOOM account. Contact support; no identities were changed.",
  google_verification_failed: "Google verification failed. Start again and choose the Google account for this VOOM email.",
};
function reply(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
}
function config() {
  const clientId = process.env.VOOM_GOOGLE_CONNECT_CLIENT_ID;
  const deploymentHost = process.env.VERCEL_URL;
  const staged = process.env.VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK === "true";
  if (staged && (!deploymentHost || !/^[a-zA-Z0-9-]+\.vercel\.app$/.test(deploymentHost))) return null;
  // An explicit first-party staging origin is configured server-side. The
  // immutable Vercel host is only a fallback, never an incoming Host header.
  const origin = process.env.VOOM_GOOGLE_CONNECT_ORIGIN ?? (staged ? `https://${deploymentHost}` : undefined);
  if (process.env.VOOM_GOOGLE_CONNECT_ENABLED !== "true" || !clientId || !origin) return null;
  try {
    if (!/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(clientId) || new URL(origin).origin !== origin || !origin.startsWith("https://")) return null;
  } catch { return null; }
  return { clientId, origin };
}
async function context() {
  const client = await createClient();
  const { data: userData, error } = await client.auth.getUser();
  const { data: claimsData, error: claimsError } = await client.auth.getClaims();
  const user = userData.user, claims = claimsData?.claims;
  if (error || claimsError || !user?.email || claims?.sub !== user.id || typeof claims.session_id !== "string") return null;
  return { userId: user.id, sessionId: claims.session_id, email: user.email };
}
function dependencies() {
  const admin = createAdminClient();
  return {
    async rpc(args: ConnectRpcArgs) {
      const { data, error } = await admin.rpc("voom_google_connect", args);
      if (error) {
        const known = Object.keys(messages).find((code) => error.message === code);
        throw new Error(known ?? "connect_unavailable");
      }
      return data as Record<string, unknown>;
    },
    async password(email: string, password: string) {
      // A separate, non-persistent client never replaces or signs out the existing session.
      const verifier = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { data, error } = await verifier.auth.signInWithPassword({ email, password });
      if (error || !data.session) throw new Error("connect_password_required");
      const checked = await verifier.auth.getUser(data.session.access_token);
      if (checked.error || !checked.data.user) throw new Error("connect_password_required");
      return { userId: checked.data.user.id, token: data.session.access_token };
    },
  };
}
export async function GET(request: NextRequest) {
  const settings = config();
  if (!settings) return reply({ enabled: false });
  const account = await context();
  if (!account) return reply({ error: "Sign in with your VOOM password to connect Google." }, 401);
  const requestId = request?.nextUrl.searchParams.get("request");
  if (requestId) {
    const binding = request?.cookies.get(COOKIE)?.value;
    if (!uuid.test(requestId) || !binding || !/^[a-zA-Z0-9_-]{43}$/.test(binding)) return reply({ valid: false }, 410);
    try {
      const { proofHash } = await import("@/lib/auth/google-connect-proof");
      await dependencies().rpc({ p_action: "read", p_user: account.userId, p_session: account.sessionId,
        p_request: requestId, p_binding: proofHash(binding) });
      return reply({ valid: true });
    } catch { return reply({ valid: false }, 410); }
  }
  return reply({ enabled: true, clientId: settings.clientId });
}
export async function POST(request: NextRequest) {
  const settings = config();
  if (!settings) return reply({ error: "Connect Google is currently unavailable. Your existing sign-in options remain available." }, 503);
  if (request.headers.get("origin") !== settings.origin || new URL(request.url).origin !== settings.origin ||
      request.headers.get("sec-fetch-site") === "cross-site" || !request.headers.get("content-type")?.startsWith("application/json")) {
    return reply({ error: "Return to your VOOM account settings to connect Google." }, 403);
  }
  const account = await context();
  if (!account) return reply({ error: "Sign in with your VOOM password first." }, 401);
  try {
    const raw = await request.text();
    if (raw.length > 16000) return reply({ error: "Invalid request." }, 400);
    const body = JSON.parse(raw);
    if (body.action === "begin" && typeof body.password === "string" && body.password.length > 0 && body.password.length <= 1024) {
      const ticket = await beginGoogleConnect(account, body.password, dependencies());
      const response = reply({ id: ticket.id, nonce: ticket.nonce, expiresAt: ticket.expiresAt, remainingMs: ticket.remainingMs });
      response.cookies.set(COOKIE, ticket.binding, { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: Math.max(1, Math.ceil(ticket.remainingMs / 1000)) });
      return response;
    }
    if (body.action === "finish" && typeof body.id === "string" && uuid.test(body.id) &&
        typeof body.credential === "string" && body.credential.length <= 12000) {
      const binding = request.cookies.get(COOKIE)?.value;
      if (!binding || !/^[a-zA-Z0-9_-]{43}$/.test(binding)) throw new Error("connect_expired");
      await finishGoogleConnect(account, body.id, binding, body.credential, settings.clientId, dependencies());
      const response = reply({ approved: true, message: "Google verified for your existing VOOM account. You can now use Continue with Google on the login page. Your workspace and password are unchanged." });
      response.cookies.set(COOKIE, "", { httpOnly: true, secure: true, sameSite: "strict", path: "/", maxAge: 0 });
      return response;
    }
    return reply({ error: "Invalid request." }, 400);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    // Never return provider errors, JWTs, passwords or database diagnostics.
    return reply({ error: messages[code] ?? "Could not finish connecting Google. Start again, or contact support. Your password login is unchanged." }, code === "connect_rate_limited" ? 429 : 400);
  }
}
