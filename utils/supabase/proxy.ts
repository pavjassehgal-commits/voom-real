import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { needsLiveSession, readSessionState } from "./session-check";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  // With Fluid compute, don't put this client in a global environment
  // variable. Always create a new one on each request.
  const supabase = createServerClient(supabaseUrl!, supabaseKey!, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options),
        );
        Object.entries(headers).forEach(([key, value]) =>
          supabaseResponse.headers.set(key, value),
        );
      },
    },
  });

  // Do not run code between createServerClient and
  // supabase.auth.getClaims(). A simple mistake could make it very hard to debug
  // issues with users being randomly logged out.

  // IMPORTANT: If you remove getClaims() and you use server-side rendering
  // with the Supabase client, your users may be randomly logged out.
  const { data } = await supabase.auth.getClaims();
  const sessionId = data?.claims?.session_id;
  // Listed before asking: the client clears a refused session from the request itself.
  const held = request.cookies.getAll().map(({ name }) => name).filter((name) => /^sb-[a-z0-9]+-auth-token(\.\d+)?$/.test(name));
  const state = data?.claims ? (typeof sessionId === "string" ? await readSessionState(() => supabase.auth.getUser()) : "revoked") : null;
  if (state === "unknown" && (needsLiveSession(request.nextUrl.pathname) || !["GET", "HEAD"].includes(request.method))) {
    // Not proof of anything: keep the cookie, but show and change nothing until it is confirmed.
    const message = "VOOM couldn’t confirm your sign-in just now. Nothing was changed. Please try again in a moment.";
    const headers = { "Cache-Control": "private, no-store", "Retry-After": "5" };
    return request.nextUrl.pathname.startsWith("/api/")
      ? NextResponse.json({ error: message }, { status: 503, headers })
      : new NextResponse(message, { status: 503, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  }
  if (state === "revoked") {
    // Signed out elsewhere, password reset or account deleted: forget the cookie
    // here and for everything after this proxy, which then sees a signed-out visitor.
    held.forEach((name) => request.cookies.delete(name));
    supabaseResponse = NextResponse.next({ request });
    held.forEach((name) => supabaseResponse.cookies.set(name, "", { path: "/", maxAge: 0 }));
    supabaseResponse.headers.set("Cache-Control", "private, no-store");
  }

  // Route protection and redirects are not part of this phase.

  // IMPORTANT: You *must* return the supabaseResponse object as it is. If you're
  // creating a new response object with NextResponse.next() make sure to:
  // 1. Pass the request in it, like so:
  //    const myNewResponse = NextResponse.next({ request })
  // 2. Copy over the cookies, like so:
  //    myNewResponse.cookies.setAll(supabaseResponse.cookies.getAll())
  // 3. Change the myNewResponse object to fit your needs, but avoid changing
  //    the cookies!
  // 4. Finally:
  //    return myNewResponse
  // If this is not done, you may be causing the browser and server to go out
  // of sync and terminate the user's session prematurely!

  return supabaseResponse;
}
