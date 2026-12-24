"use server";

import { createClient } from "@/utils/supabase/server";

export async function logout() {
  const supabase = await createClient();
  // Settings promises to end the session "on this device": other devices stay signed in.
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) throw new Error("Sign out failed. Please retry.");
}
