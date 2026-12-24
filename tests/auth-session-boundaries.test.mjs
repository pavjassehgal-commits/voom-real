/**
 * Sessions ended elsewhere, simultaneous devices and account switches.
 * The REAL proxy and Supabase client against a local auth server that issues
 * genuine ES256 tokens, so a signed-out token is still correctly signed.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { after } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier === "./session-check") return next("./session-check.ts", context);
    return next(specifier, context);
  },
});
const { publicKey, privateKey } = await generateKeyPair("ES256");
const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256", use: "sig" };
const live = new Set();
let outage = false, checks = 0;
const server = createServer((request, response) => {
  const send = (status, body) => { response.writeHead(status, { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" }); response.end(JSON.stringify(body)); };
  if (request.url.endsWith("/jwks.json")) return send(200, { keys: [jwk] });
  if (request.url.startsWith("/auth/v1/user")) {
    checks++;
    if (outage) return send(503, { code: "unexpected_failure", message: "down" });
    const claims = JSON.parse(Buffer.from(request.headers.authorization.split(".")[1], "base64url"));
    return live.has(claims.session_id) ? send(200, { id: claims.sub, aud: "authenticated", email: claims.email })
      : send(403, { code: "session_not_found", message: "Session from session_id claim in JWT does not exist" });
  }
  send(404, {});
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => { server.closeAllConnections(); server.close(); });
process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${server.address().port}`;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "synthetic";
const { NextRequest } = await import("next/server.js");
const { updateSession } = await import("../utils/supabase/proxy.ts");
const { sessionIsRevoked, READ_RECHECK_MS } = await import("../utils/supabase/session-check.ts");
const { watchAccountBoundary } = await import("../lib/voom/account-boundary.ts");

const COOKIE = "sb-127-auth-token";
async function signIn(user, padding = "") {
  const session = crypto.randomUUID(); live.add(session);
  const access_token = await new SignJWT({ session_id: session, email: "qa@example.invalid", role: "authenticated", pad: padding }).setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setSubject(user).setIssuedAt().setExpirationTime("1h").setIssuer(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1`).sign(privateKey);
  const value = `base64-${Buffer.from(JSON.stringify({ access_token, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: user } })).toString("base64url")}`;
  const parts = value.match(/.{1,3180}/g);
  return { session, cookie: parts.length === 1 ? `${COOKIE}=${value}` : parts.map((part, index) => `${COOKIE}.${index}=${part}`).join("; ") };
}
async function visit(cookie, method = "GET") {
  const request = new NextRequest("https://voom.invalid/api/plan", { method, headers: cookie ? { cookie: `theme=dark; ${cookie}` } : {} });
  const response = await updateSession(request);
  const forwarded = response.headers.get("x-middleware-request-cookie") ?? request.headers.get("cookie") ?? "";
  return { signedIn: /auth-token(\.\d+)?=base64-/.test(forwarded), forwarded, cleared: response.cookies.getAll().filter((c) => c.value === "").map((c) => c.name) };
}

test("a session signed out elsewhere can change nothing, although its token is still correctly signed", async () => {
  const phone = await signIn("u1"), laptop = await signIn("u1");
  assert.equal((await visit(phone.cookie, "PATCH")).signedIn, true);
  live.delete(phone.session);
  for (const method of ["POST", "PATCH", "DELETE", "PUT"]) {
    const result = await visit(phone.cookie, method);
    assert.equal(result.signedIn, false, method);
    assert.deepEqual(result.cleared, [COOKIE], "the dead cookie is removed from the browser");
    assert.match(result.forwarded, /theme=dark/, "other cookies are untouched");
  }
  assert.equal((await visit(laptop.cookie, "PATCH")).signedIn, true, "the other device stays signed in");
});

test("a long session split over several cookies is refused as a whole", async () => {
  const device = await signIn("u2", "x".repeat(5000)); live.delete(device.session);
  const result = await visit(device.cookie, "POST");
  assert.equal(result.signedIn, false); assert.ok(result.cleared.length >= 2);
});

test("reading is re-checked once a minute, and a change checks at once", async () => {
  let clock = 0, asked = 0, alive = true;
  const ask = (method) => sessionIsRevoked("s-read", method, async () => { asked++; return { error: alive ? null : { status: 403, code: "session_not_found" } }; }, () => clock);
  assert.equal(await ask("GET"), false); assert.equal(await ask("GET"), false); assert.equal(asked, 1);
  alive = false; clock = READ_RECHECK_MS - 1; assert.equal(await ask("GET"), false);
  assert.equal(await ask("POST"), true); assert.equal(await ask("GET"), true, "once known to be dead it stays dead");
  alive = true; clock = 0; await ask("GET"); alive = false; clock += READ_RECHECK_MS; assert.equal(await ask("GET"), true);
});

test("an auth outage or rate limit never signs a customer out", async () => {
  const device = await signIn("u3"); outage = true;
  try { const result = await visit(device.cookie, "POST"); assert.equal(result.signedIn, true); assert.deepEqual(result.cleared, []); }
  finally { outage = false; }
  assert.equal(await sessionIsRevoked("s-429", "POST", async () => ({ error: { status: 429 } })), false);
  assert.equal(await sessionIsRevoked("s-throw", "POST", async () => { throw new TypeError("network"); }), false);
});

test("a deleted or banned account is refused", async () => {
  for (const code of ["user_not_found", "user_banned"]) assert.equal(await sessionIsRevoked(`s-${code}`, "POST", async () => ({ error: { status: 403, code } })), true);
});

test("signed-out visitors and scheduled jobs cost no session check", async () => {
  const before = checks; const result = await visit("", "POST");
  assert.equal(checks, before); assert.deepEqual(result.cleared, []);
});

test("Sign out ends only this device; a completed password reset still ends every device", () => {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  assert.match(read("app/app/actions.ts"), /signOut\(\{ scope: "local" \}\)/);
  assert.match(read("app/app/(shell)/settings/page.tsx"), /End this session across all open tabs on this device/);
  assert.match(read("app/forgot-password/actions.ts"), /signOut\(\{ scope: "global" \}\)/);
});

test("coming back to a window after switching account in another one leaves the old workspace", async (t) => {
  const listeners = new Map(), previous = globalThis.window, calls = [];
  globalThis.window = { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) };
  t.after(() => { globalThis.window = previous; });
  let session = { user: { id: "A" } }, error = null;
  const stop = watchAccountBoundary({ onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), getSession: async () => ({ data: { session }, error }) },
    "A", () => calls.push("clear"), (href) => calls.push(href), () => null);
  const focus = async () => { listeners.get("focus")(); await new Promise(setImmediate); };
  await focus(); assert.deepEqual(calls, [], "same account: nothing happens");
  session = null; error = { message: "offline" }; await focus(); assert.deepEqual(calls, [], "an unreadable session is not a sign-out");
  session = { user: { id: "B" } }; error = null; await focus(); assert.deepEqual(calls, ["clear", "/app"]);
  await focus(); assert.equal(calls.length, 2); stop(); assert.equal(listeners.size, 0);
});
