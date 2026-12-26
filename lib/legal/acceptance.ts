import "server-only";
import { createAdminClient } from "@/utils/supabase/admin";
import { PRIVACY_VERSION, TERMS_VERSION } from "./contact";

export type LegalAcceptanceMethod = "email_signup" | "google_signup";

/**
 * Records which Terms and Privacy Policy a new account was shown. The database
 * decides whether the account is new (0126), so an existing customer signing in
 * is never recorded as having accepted anything. Never blocks a sign-up.
 */
export async function recordLegalAcceptance(userId: string, method: LegalAcceptanceMethod): Promise<void> {
  try {
    const result = await createAdminClient()
      .rpc("record_legal_acceptance", { p_owner: userId, p_terms_version: TERMS_VERSION, p_privacy_version: PRIVACY_VERSION, p_method: method })
      .abortSignal(AbortSignal.timeout(1500));
    if (result.error) throw new Error("record_failed");
  } catch {
    console.error("[legal] acceptance_not_recorded");
  }
}
