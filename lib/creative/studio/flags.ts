import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { studioAvailable, studioEnv } from "../lab/access.ts";
/** Films for customers: off unless switched on here. This is only the outer switch: the database decides who has them. */
export const filmsForCustomers = (env: NodeJS.ProcessEnv = process.env) => studioAvailable(env) && studioEnv(env).VOOM_STUDIO_CUSTOMERS_ENABLED === "true";
/** on; paused: stopped for everyone or for this customer, who can still look; off: this customer never had films. */
export type FilmAccess = "on" | "paused" | "off";
/** Whether this customer has films right now. An answer that can't be read is an error, never a yes. */
export async function filmAccess(admin: Pick<SupabaseClient, "rpc">, owner: string, env: NodeJS.ProcessEnv = process.env): Promise<FilmAccess> {
  if (!filmsForCustomers(env)) return "off";
  const { data, error } = await admin.rpc("creative_studio_access_of", { p_owner: owner });
  if (error || (data !== "on" && data !== "paused" && data !== "off")) throw new Error("film_access_unreadable"); return data;
}
