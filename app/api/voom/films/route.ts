import { startFilm } from "@/lib/creative/studio/customer";
import { loadPostFilm } from "@/lib/creative/studio/customer-views";
import { POST_ID } from "@/lib/creative/studio/post";
import { forOwner } from "@/lib/creative/studio/customer-request";

export const runtime = "nodejs";
export const maxDuration = 60;

/** What one of the owner's planned posts can have, and the film it already has. Starts nothing. */
export async function GET(request: Request) {
  const post = new URL(request.url).searchParams.get("post") ?? "";
  return forOwner(async (deps) => (POST_ID.test(post) ? loadPostFilm(deps, post) : null), { paused: true });
}

/** Starts one film for the signed-in owner, on its own or for a planned post. It only plans; nothing is filmed or charged. */
export async function POST(request: Request) {
  const input = (await request.json().catch(() => null) ?? {}) as Record<string, unknown>;
  return forOwner(async (deps) => ({ id: await startFilm(deps, { wish: input.wish, product: input.product, photos: input.photos, clips: input.clips, post: input.post }) }));
}
