import { startFilm } from "@/lib/creative/studio/customer";
import { forOwner } from "@/lib/creative/studio/customer-request";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Starts one film for the signed-in owner. It only plans; nothing is filmed or charged. */
export async function POST(request: Request) {
  const input = (await request.json().catch(() => null) ?? {}) as Record<string, unknown>;
  return forOwner(async (deps) => ({ id: await startFilm(deps, { wish: input.wish, product: input.product, photos: input.photos, clips: input.clips }) }));
}
