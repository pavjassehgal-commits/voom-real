import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { importApp } from "./helpers/rendered-surface.mjs";
import * as doubles from "./helpers/auth-doubles.mjs";

const doublesUrl = new URL("./helpers/auth-doubles.mjs", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith("/app/auth/google/actions.ts")) {
      if (specifier === "next/headers") return {
        url: "data:text/javascript," + encodeURIComponent('export async function headers(){return new Headers({origin:"https://voom.today"})}'),
        shortCircuit: true,
      };
      if (["@/utils/supabase/server", "next/navigation"].includes(specifier)) return { url: doublesUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

test("public Google callback exactly matches Production allowlist without next query", async () => {
  process.env.VOOM_GOOGLE_AUTH_ENABLED = "true";
  process.env.VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK = "false";
  process.env.NEXT_PUBLIC_SITE_URL = "https://voom.today";
  process.env.NODE_ENV = "production";
  const { continueWithGoogle } = await importApp("app/auth/google/actions.ts");
  doubles.reset();
  await doubles.redirectedTo(continueWithGoogle);
  assert.equal(doubles.state.oauthCalls.length, 1);
  assert.equal(doubles.state.oauthCalls[0].options.redirectTo, "https://voom.today/auth/callback");
});
