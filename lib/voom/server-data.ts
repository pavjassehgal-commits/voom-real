import { TemporaryFailure } from "@/lib/voom/temporary-failure";
import { loadStarterCreditState } from "@/lib/billing/starter";
import { createAdminClient } from "@/utils/supabase/admin";
import { cache } from "react";
import { createClient } from "@/utils/supabase/server";
import type { BusinessRecord, ProfileRecord } from "./types";

export const getCurrentUser = cache(async (): Promise<{ id: string; email: string | null } | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims) return null;
  const claims = data.claims as { sub?: string; email?: string };
  if (!claims.sub) return null;
  return { id: claims.sub, email: claims.email ?? null };
});

export const getBusinessRecord = cache(async (): Promise<BusinessRecord | null> => {
  const user = await getCurrentUser();
  if (!user) return null;
  const supabase = await createClient();
  const read = () => supabase.from("businesses").select("*").eq("owner_user_id", user.id).maybeSingle();
  let { data, error } = await read();
  if (error) ({ data, error } = await read());
  // No answer isn't "no business": that would send an existing customer back to setup.
  if (error) throw new TemporaryFailure("business_unavailable");
  if(!data) return null;
  const eligible=data.plan === "free" ? (await loadStarterCreditState(createAdminClient(),user.id)).eligible : false;
  return {...data,starter_trial_eligible:eligible} as BusinessRecord;
});

export const getProfileRecord = cache(async (): Promise<ProfileRecord | null> => {
  const user = await getCurrentUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("*").eq("user_id", user.id).maybeSingle();
  return (data as ProfileRecord | null) ?? null;
});
