import { after } from "next/server";
import { accessOf, approveFilm, checkedCopy, discardPlan, recoverFilm, workOnFilm } from "@/lib/creative/studio/customer";
import { FILM_ID, forOwner } from "@/lib/creative/studio/customer-request";
import { canGoOn, loadFilm } from "@/lib/creative/studio/customer-views";
import { readProduction, StudioFailure } from "@/lib/creative/studio/runner";

export const runtime = "nodejs";
export const maxDuration = 800;
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  const copy = new URL(request.url).searchParams.has("copy");
  return forOwner(async (deps) => (!FILM_ID.test(id) ? null : copy ? checkedCopy(deps, id) : loadFilm(deps, id)), { paused: true });
}

/** approve, discard and recover are the owner's decisions. "go on" only asks the server to continue; it can't decide anything. */
export async function POST(request: Request, { params }: Context) {
  const { id } = await params, input = (await request.json().catch(() => null) ?? {}) as Record<string, unknown>;
  return forOwner(async (deps) => {
    if (!FILM_ID.test(id)) return null;
    if (input.action === "approve") await approveFilm(deps, { id, credits: input.credits });
    else if (input.action === "discard") { await discardPlan(deps, id); return loadFilm(deps, id); }
    else if (input.action === "recover") return loadFilm(deps, await recoverFilm(deps, id));
    else if (input.action !== "go_on") throw new StudioFailure("invalid");
    const row = await readProduction(deps.admin, id, deps.owner); if (!row) return null;
    if (canGoOn(row) && await accessOf(deps) === "on") after(() => workOnFilm(deps, id, Date.now() + 400_000).catch((reason) => console.error("[films] stopped early", { film: id, reason: reason instanceof StudioFailure ? reason.code : "unexpected" })));
    return loadFilm(deps, id);
  }, { paused: true });
}
