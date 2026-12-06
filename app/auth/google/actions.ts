"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { resolveSiteUrl } from "@/utils/site-url";

/**
 * "Continue with Google" for both login and signup. Asks Supabase for the
 * Google sign-in URL and sends the browser there. Google returns to Supabase,
 * which returns to our /auth/callback?next=/app with a code; the existing
 * callback exchanges it for a session. A brand-new Google user has no
 * business row, so the app's onboarding gate takes over. Same email as an
 * existing email/password account → Supabase links it to that account.
 *
 * The Google client ID and secret live in the Supabase dashboard
 * (Authentication → Providers → Google), not in this code or in env vars,
 * so switching Supabase projects needs no code change.
 */
export async function continueWithGoogle(): Promise<void> {
  // UI visibility alone is not an authorization boundary.
  if (process.env.VOOM_GOOGLE_AUTH_ENABLED !== "true") {
    redirect("/login?error=google_unavailable");
  }
  const origin = (await headers()).get("origin");
  // Opt in only on the protected controlled-test deployment. Vercel supplies
  // this hostname; request headers cannot choose a callback destination.
  let callbackBase = resolveSiteUrl(origin);
  if (process.env.VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK === "true") {
    const host = process.env.VERCEL_URL ?? "";
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.vercel\.app$/.test(host)) {
      redirect("/login?error=google_unavailable");
    }
    callbackBase = new URL(`https://${host}`);
    if (origin !== callbackBase.origin) {
      redirect("/login?error=google_unavailable");
    }
  }
  const redirectTo = new URL("/auth/callback", callbackBase);
  // Public callback defaults to /app; keep its URL byte-exact with the allowlist.
  if (process.env.VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK === "true") {
    redirectTo.searchParams.set("next", "/app");
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: redirectTo.toString() },
  });

  if (error || !data?.url) {
    console.error("[auth/google] could not start Google sign-in", error?.message ?? "no URL returned");
    redirect("/login?error=google_failed");
  }

  redirect(data.url);
}
