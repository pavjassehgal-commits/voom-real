import type { SupabaseClient } from "@supabase/supabase-js";

export interface EmailBrandInput {
  logoAssetId?: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  website?: string | null;
  footerLine?: string | null;
}

/**
 * Saves the email branding the owner sent.
 *
 * `upsert_email_brand` keeps whatever it is given as empty, because other
 * callers send only the fields they own. For the footer line that meant an
 * owner could never remove an old address, so an emptied one is cleared here.
 */
export async function saveEmailBrand(admin: SupabaseClient, ownerId: string, brand: EmailBrandInput): Promise<{ error: string | null }> {
  const footerLine = brand.footerLine?.trim() || null;
  const { error } = await admin.rpc("upsert_email_brand", {
    p_owner_user_id: ownerId,
    p_payload: {
      logoAssetId: brand.logoAssetId ?? null,
      primaryColor: brand.primaryColor ?? null,
      secondaryColor: brand.secondaryColor ?? null,
      website: brand.website ?? null,
      footerLine,
    },
  });
  if (error) return { error: error.message };
  if (brand.footerLine !== undefined && footerLine === null) {
    const cleared = await admin.from("voom_email_brands").update({ footer_line: null }).eq("owner_user_id", ownerId);
    if (cleared.error) return { error: "footer_not_cleared" };
  }
  return { error: null };
}
