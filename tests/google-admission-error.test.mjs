import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { importApp, renderToStaticMarkup } from "./helpers/rendered-surface.mjs";
import * as doubles from "./helpers/auth-doubles.mjs";

const doublesUrl = new URL("./helpers/auth-doubles.mjs", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (["/app/auth/callback/route.ts", "/app/login/page.tsx"].some(path => context.parentURL?.endsWith(path))) {
      if (["@/utils/supabase/server", "next/navigation"].includes(specifier)) return { url: doublesUrl, shortCircuit: true };
      if (specifier === "@/lib/transactional-email/server") return {
        url: "data:text/javascript," + encodeURIComponent("export async function queueWelcome(){throw new Error('No welcome for denied login')};"),
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const { GET } = await importApp("app/auth/callback/route.ts");
const request = () => new Request("https://voom.today/auth/callback?code=synthetic-local-only");

test("Google admission denial displays account eligibility instead of expired confirmation", async () => {
  doubles.reset({ exchangeError: Object.assign(new Error("VOOM_GOOGLE_ADMISSION: Google/OAuth admission denied"), { status: 403 }) });
  assert.equal(await doubles.redirectedTo(() => GET(request())), "/login?error=google_not_eligible");
});
test("ordinary PKCE exchange failure retains existing failure handling", async () => {
  doubles.reset({ exchangeError: Object.assign(new Error("Invalid code verifier"), { status: 400, code: "bad_code_verifier" }) });
  assert.equal(await doubles.redirectedTo(() => GET(request())), "/login?error=confirm_failed");
});
test("unrelated forbidden errors are not labeled Google eligibility failures", async () => {
  doubles.reset({ exchangeError: Object.assign(new Error("Forbidden provider detail"), { status: 403 }) });
  assert.equal(await doubles.redirectedTo(() => GET(request())), "/login?error=confirm_failed");
});
test("eligibility notice renders fixed copy and the password sign-in form", async () => {
  doubles.reset();
  const { default: LoginPage } = await importApp("app/login/page.tsx");
  const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ error: "google_not_eligible" }) }));
  assert.match(html, /Google sign-in isn&#x27;t enabled for this account|Google sign-in isn&#39;t enabled for this account|Google sign-in isn't enabled for this account/);
  assert.match(html, /email and password/);
  assert.doesNotMatch(html, /confirmation link is invalid|VOOM_GOOGLE_ADMISSION/);
});
