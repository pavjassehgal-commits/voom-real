import { FILM_ID, forOwner } from "@/lib/creative/studio/customer-request";
import { clipAddress, keepClip, listClips, removeClip } from "@/lib/creative/studio/own-clips";
import { StudioFailure } from "@/lib/creative/studio/runner";

export const runtime = "nodejs";
export const maxDuration = 60;

/** The owner's own clips: a one-time upload address, then a check of what really arrived. */
export async function POST(request: Request) {
  const input = (await request.json().catch(() => null) ?? {}) as Record<string, unknown>;
  return forOwner(async ({ admin, owner }) => {
    if (input.action === "start") return clipAddress(admin, owner, input.size);
    if (typeof input.id !== "string" || !FILM_ID.test(input.id)) throw new StudioFailure("invalid");
    if (input.action === "keep") await keepClip(admin, { owner, id: input.id, shows: input.shows, rights: input.rights });
    else if (input.action === "remove") await removeClip(admin, owner, input.id);
    else throw new StudioFailure("invalid");
    return { clips: await listClips(admin, owner) };
  }, { paused: input.action === "remove" });
}
