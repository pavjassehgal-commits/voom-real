import "server-only";
/**
 * Clips a customer filmed themselves. The page prepares them (upright, H.264,
 * a sensible size) and puts them straight in private storage. Nothing about the
 * file is believed until it has been read here.
 */
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { inspectVideoBytes } from "@/lib/media/media-inspect";
import { FOOTAGE, type FootageRow } from "./material.ts";
import { readMovie } from "./pictures.ts";
import { movieSeconds } from "./slow.ts";
import { readBytes, rows, STUDIO_BUCKET, StudioFailure } from "./runner.ts";

export const CLIP_BYTES = 40 * 1024 * 1024, CLIP_SECONDS = [1.5, 20.5] as const, CLIP_COUNT = 20;
const pathOf = (owner: string, id: string) => `${owner}/studio-footage/${id}.mp4`;

export async function listClips(admin: SupabaseClient, owner: string) {
  const found = rows<FootageRow>(await admin.from("studio_footage").select(FOOTAGE).eq("owner_user_id", owner).is("removed_at", null).order("created_at", { ascending: false }).limit(CLIP_COUNT));
  const { data } = found.length ? await admin.storage.from(STUDIO_BUCKET).createSignedUrls(found.map((clip) => clip.path), 3600) : { data: [] };
  return found.map((clip, index) => ({ id: clip.id, shows: clip.shows, seconds: Number(clip.seconds), url: data?.[index]?.signedUrl ?? null }));
}
export async function clipAddress(admin: SupabaseClient, owner: string, size: unknown): Promise<{ id: string; url: string }> {
  if (typeof size !== "number" || !(size > 0)) throw new StudioFailure("invalid"); if (size > CLIP_BYTES) throw new StudioFailure("clip_too_large");
  if (rows(await admin.from("studio_footage").select("id").eq("owner_user_id", owner).is("removed_at", null).limit(CLIP_COUNT)).length >= CLIP_COUNT) throw new StudioFailure("clip_limit");
  const id = randomUUID(), { data, error } = await admin.storage.from(STUDIO_BUCKET).createSignedUploadUrl(pathOf(owner, id)); if (error || !data) throw new StudioFailure("unavailable");
  return { id, url: data.signedUrl };
}
export async function keepClip(admin: SupabaseClient, input: { owner: string; id: string; shows: unknown; rights: unknown }): Promise<void> {
  const shows = typeof input.shows === "string" ? input.shows.trim().replace(/\s+/g, " ") : "", path = pathOf(input.owner, input.id);
  if (shows.length < 3 || shows.length > 300) throw new StudioFailure("clip_needs_words"); if (input.rights !== true) throw new StudioFailure("clip_needs_rights");
  if (rows(await admin.from("studio_footage").select("id").eq("id", input.id).eq("owner_user_id", input.owner).limit(1)).length) return; // A retry of the same upload.
  const bytes = await readBytes({ admin }, path); if (!bytes) throw new StudioFailure("clip_missing");
  try {
    if (bytes.length > CLIP_BYTES) throw new StudioFailure("clip_too_large");
    const movie = inspectVideoBytes(bytes) ? readMovie(bytes) : null, seconds = movieSeconds(bytes); if (!movie || !seconds) throw new StudioFailure("clip_kind");
    if (seconds < CLIP_SECONDS[0] || seconds > CLIP_SECONDS[1]) throw new StudioFailure("clip_length");
    const sideways = movie.turn === 90 || movie.turn === 270, width = sideways ? movie.height : movie.width, height = sideways ? movie.width : movie.height;
    if (Math.abs(height / width - 16 / 9) > 0.03 || width < 540 || width > 1100) throw new StudioFailure("clip_shape");
    const made = await admin.from("studio_footage").insert({ id: input.id, owner_user_id: input.owner, path, shows, seconds: Number(seconds.toFixed(3)), width, height, byte_size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), rights_confirmed_at: new Date().toISOString() });
    if (made.error) throw new StudioFailure("unavailable");
  } catch (reason) { await admin.storage.from(STUDIO_BUCKET).remove([path]).catch(() => null); throw reason; }
}
/** Taken off the list. The file stays while a film may still be using it, and goes with the account. */
export async function removeClip(admin: SupabaseClient, owner: string, id: string): Promise<void> {
  if (rows(await admin.from("studio_footage").update({ removed_at: new Date().toISOString() }).eq("id", id).eq("owner_user_id", owner).is("removed_at", null).select("id")).length !== 1) throw new StudioFailure("invalid");
  const busy = rows<{ brief: { assets?: { footage?: Record<string, { path: string }> }; unchecked?: string[] } }>(await admin.from("creative_studio_productions").select("brief").eq("owner_user_id", owner).is("delivered_at", null).in("stage", ["direct", "plan", "film", "review", "ready"]).limit(5));
  if (!busy.some(({ brief }) => brief.unchecked?.includes(id) || Object.values(brief.assets?.footage ?? {}).some((clip) => clip.path === pathOf(owner, id)))) await admin.storage.from(STUDIO_BUCKET).remove([pathOf(owner, id)]);
}
