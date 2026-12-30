import "server-only";
/** The one door for a customer's film requests. The owner always comes from the session, never from the request. */
import { getCurrentUser } from "@/lib/voom/server-data";
import { FILM_WORDS } from "./customer-views.ts";
import { accessOf, customerDeps, type CustomerDeps } from "./customer.ts";
import { filmsForCustomers } from "./flags.ts";
import { StudioFailure } from "./runner.ts";

/** Whether to offer films to this customer. Anything unclear hides them. */
export const offersFilms = async (owner: string): Promise<boolean> => filmsForCustomers() && (await accessOf(customerDeps(owner)).catch(() => "off")) === "on";
/** What the video buttons should offer. The server decides again on every request, so a wrong guess here can't start anything. */
export const makesFilms = async (owner: string): Promise<boolean> => filmsForCustomers() && (await accessOf(customerDeps(owner)).catch(() => "off")) !== "off";
export const FILM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
/** The cause in a few words, on test sites only. */
const why = (reason: unknown) => (process.env.VERCEL_ENV !== "production" && reason instanceof Error ? { why: `${reason.name}: ${reason.message}`.slice(0, 160) } : {});
/** While films are paused an owner can still look, discard and remove, where the route says so. */
export async function forOwner(work: (deps: CustomerDeps) => Promise<unknown>, { paused = false } = {}): Promise<Response> {
  if (!filmsForCustomers()) return answer({ error: "Not found." }, 404);
  const user = await getCurrentUser(); if (!user) return answer({ error: "Please log in again." }, 401);
  try {
    const deps = customerDeps(user.id), access = await accessOf(deps); if (access === "off") return answer({ error: "Not found." }, 404); if (access === "paused" && !paused) throw new StudioFailure("paused");
    const found = await work(deps); return found === null ? answer({ error: "That film was not found." }, 404) : answer(found ?? { ok: true });
  }
  catch (reason) {
    if (reason instanceof StudioFailure) return answer({ error: FILM_WORDS[reason.code], code: reason.code, ...why(reason.cause) }, reason.code === "unavailable" ? 503 : 409);
    console.error("[films] request failed", { reason: reason instanceof Error ? reason.name : "unknown" });
    return answer({ error: FILM_WORDS.unavailable, ...why(reason) }, 503);
  }
}
