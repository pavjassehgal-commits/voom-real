import "server-only";
/** Who has films, and the switch that stops them all. For operators only: callers have already passed that check, and the database repeats it. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid } from "@/lib/admin/audit";
import { displayName } from "@/lib/admin/data/directory";
import { rows, StudioFailure } from "./runner.ts";

export interface StudioControl {
  stopped: boolean; reason: string; changedAt: string;
  mostCustomers: number;
  customers: { businessId: string; name: string; active: boolean; reason: string; changedAt: string; filmsAWeek: number }[];
  /** Set aside for requests whose cost was never stated. It stays counted, because it may have been charged. */ held: { count: number; usd: number };
}
export async function loadControl(admin: SupabaseClient): Promise<StudioControl> {
  const [found, access, spend] = await Promise.all([
    admin.from("creative_studio_switch").select("stopped,reason,changed_at,most_customers").limit(1),
    admin.from("creative_studio_access").select("owner_user_id,active,reason,changed_at,films_a_week").order("changed_at", { ascending: false }).limit(100),
    admin.from("creative_studio_spend").select("reserved_usd").eq("state", "held").limit(1000),
  ]);
  const [state] = rows<{ stopped: boolean; reason: string; changed_at: string; most_customers: number }>(found); if (!state) throw new StudioFailure("unavailable");
  const customers = rows<{ owner_user_id: string; active: boolean; reason: string; changed_at: string; films_a_week: number }>(access), held = rows<{ reserved_usd: number | string }>(spend);
  const names = customers.length ? rows<{ id: string; owner_user_id: string; brand_name: string }>(await admin.from("businesses").select("id,owner_user_id,brand_name").in("owner_user_id", customers.map((row) => row.owner_user_id))) : [];
  return {
    stopped: state.stopped, reason: state.reason, changedAt: state.changed_at, mostCustomers: state.most_customers, held: { count: held.length, usd: held.reduce((sum, row) => sum + Number(row.reserved_usd), 0) },
    customers: customers.flatMap((row) => { const business = names.find((item) => item.owner_user_id === row.owner_user_id); return business ? [{ businessId: business.id, name: displayName(business.brand_name), active: row.active, reason: row.reason, changedAt: row.changed_at, filmsAWeek: row.films_a_week }] : []; }),
  };
}

const said = (value: unknown) => { const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : ""; if (text.length < 3 || text.length > 300) throw new StudioFailure("reason_needed"); return text; };
async function change(admin: SupabaseClient, name: string, args: Record<string, unknown>) {
  const { error } = await admin.rpc(name, args); if (error) throw new StudioFailure(error.message?.includes("creative_studio_invalid") ? "invalid" : error.message?.includes("creative_studio_customers_full") ? "customers_full" : "unavailable");
}
/** Stopping never asks for a reason: in an emergency nothing should stand in the way. Starting again does. */
export const setStopped = async (admin: SupabaseClient, actor: string, stopped: boolean, reason?: unknown) =>
  change(admin, "creative_studio_set_switch", { p_actor: actor, p_stopped: stopped, p_reason: stopped && !(typeof reason === "string" && reason.trim().length >= 3) ? "Stopped in the admin panel." : said(reason) });
/** Films on or off for one customer. Their business name is typed as well, so a wrong id can't switch on someone else. */
export async function setAccess(admin: SupabaseClient, actor: string, input: { businessId: unknown; confirmation: unknown; reason: unknown }, active: boolean): Promise<void> {
  if (!isUuid(input.businessId)) throw new StudioFailure("invalid"); const reason = said(input.reason);
  const [business] = rows<{ owner_user_id: string; brand_name: string }>(await admin.from("businesses").select("owner_user_id,brand_name").eq("id", input.businessId).limit(1));
  if (!business) throw new StudioFailure("invalid"); if (input.confirmation !== displayName(business.brand_name)) throw new StudioFailure("name_differs");
  await change(admin, "creative_studio_set_access", { p_actor: actor, p_owner: business.owner_user_id, p_active: active, p_reason: reason });
}
/** Opens a spending limit for customers' films, in place of the one before, or closes it when no amount is given. */
export async function setBudget(admin: SupabaseClient, actor: string, input: { usd: unknown; days: unknown; reason: unknown }): Promise<void> {
  const whole = (value: unknown, most: number) => { const text = String(value ?? "").trim(), number = Number(text); if (!/^\d{1,2}$/.test(text) || number < 1 || number > most) throw new StudioFailure("invalid"); return number; }, reason = said(input.reason);
  if (reason.length > 140) throw new StudioFailure("reason_needed");
  await change(admin, "creative_studio_set_budget", { p_actor: actor, p_cap_usd: input.usd === null ? null : whole(input.usd, 50), p_days: input.usd === null ? null : whole(input.days, 35), p_reason: reason });
}
