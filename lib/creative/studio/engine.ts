import "server-only";
/**
 * Which engine makes an owner's videos. While films are being tried out, both exist:
 *   * an owner without films: the older engine, exactly as before;
 *   * an owner with films, also while they are paused: films. The older engine runs only when the owner picked it by name.
 * An answer that can't be read refuses. Nothing here ever falls back.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { filmAccess, filmsForCustomers } from "./flags.ts";

/** What a request says when the owner chose the older, silent six-second video themselves. */
export const QUICK = "quick";
export type VideoChoice = typeof QUICK | undefined;
export const videoChoice = (value: unknown): VideoChoice => (value === QUICK ? QUICK : undefined);

export type EngineRefusalCode = "film_first" | "film_under_way" | "film_access_unreadable";
export interface EngineRefusal { status: 409 | 503; code: EngineRefusalCode; message: string }
const REFUSALS: Record<EngineRefusalCode, EngineRefusal> = {
  film_first: { status: 409, code: "film_first", message: "MARA makes this video as a film now. Ask for a plan first: you see the film and its price before anything is made. Nothing was charged." },
  film_under_way: { status: 409, code: "film_under_way", message: "MARA is already working on a film for this post. Finish or discard it first. Nothing was charged." },
  film_access_unreadable: { status: 503, code: "film_access_unreadable", message: "Voom couldn't check how to make this video. Nothing was started or charged. Please try again in a moment." },
};
export const isEngineRefusal = (code: unknown): code is EngineRefusalCode => typeof code === "string" && Object.hasOwn(REFUSALS, code);
export const engineRefusal = (code: EngineRefusalCode) => REFUSALS[code];

const OPEN = ["direct", "plan", "film", "review", "ready"];
/** Asked before every start of the older engine, before any credit or provider call. null means it may start. */
export async function refuseOlderEngine(admin: SupabaseClient, input: { owner: string; post: string; choice: VideoChoice }, env: NodeJS.ProcessEnv = process.env): Promise<EngineRefusal | null> {
  if (!filmsForCustomers(env)) return null;
  try {
    if (await filmAccess(admin, input.owner, env) === "off") return null;
    if (input.choice !== QUICK) return REFUSALS.film_first;
    const { data, error } = await admin.from("creative_studio_productions").select("id").eq("owner_user_id", input.owner).eq("post_id", input.post).is("delivered_at", null).in("stage", OPEN).limit(1);
    if (error || !Array.isArray(data)) return REFUSALS.film_access_unreadable;
    return data.length ? REFUSALS.film_under_way : null;
  } catch { return REFUSALS.film_access_unreadable; }
}
