import "server-only";
/** Turns what a customer keeps in Voom into what the director is given: their business, their rules and their real pictures. */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadNewestBrandAssets, readBrandAssetObject } from "@/lib/brand/asset-storage";
import { brandKitPromptContext, loadBrandContext } from "@/lib/brand/context";
import { REEL_ASSET_BUCKET } from "@/lib/media/reel-asset-server";
import { readPlanWeeklyNote } from "@/lib/voom/workflow/weekly-note-service";
import type { StudioBrief } from "./briefs.ts";
import { reviewSchema } from "./footage.ts";
import { cutOut, filled } from "./draw.ts";
import { readPost } from "./post.ts";
import type { Facts } from "./layout.ts";
import { rows, STUDIO_BUCKET, StudioFailure } from "./runner.ts";

export const PHOTO_LIMIT = 4;
/** A customer's brief: the usual one, plus clips of theirs that still have to be looked at. */
export interface CustomerBrief extends StudioBrief { version: number | null; unchecked: string[]; leftOut: { shows: string; why: string }[]; /** The film that ended through no fault of the plan, when this one picks its plan up again. */ recovers?: string }

/** Turned the right way up and to a size a film needs. The picture itself isn't changed. */
async function upright(bytes: Uint8Array): Promise<{ bytes: Uint8Array; type: "image/png" | "image/jpeg" }> {
  const sharp = (await import("sharp")).default, image = sharp(Buffer.from(bytes), { failOn: "error" }), clear = (await image.metadata()).hasAlpha === true, sized = image.rotate().resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true });
  return { bytes: new Uint8Array(await (clear ? sized.png() : sized.jpeg({ quality: 94, chromaSubsampling: "4:4:4" })).toBuffer()), type: clear ? "image/png" : "image/jpeg" };
}
/** Where the product is in its photo, so words are kept off it. Where that can't be told, the whole photo is kept clear. */
export async function shapeOf(bytes: Uint8Array): Promise<NonNullable<Facts["product"]>> {
  const sharp = (await import("sharp")).default, image = sharp(Buffer.from(bytes)), { width, height } = await image.metadata(), whole = { aspect: height / width, inside: [0, 0, 100, 100] as [number, number, number, number] };
  try {
    const { info } = await image.clone().trim({ threshold: 28 }).toBuffer({ resolveWithObject: true }), left = Math.abs(info.trimOffsetLeft ?? 0), top = Math.abs(info.trimOffsetTop ?? 0), part = (n: number, of: number) => Math.round((n / of) * 1000) / 10;
    if (info.width < width * 0.05 || info.height < height * 0.05) return whole;
    return { aspect: height / width, inside: [part(left, width), part(top, height), part(info.width, width), part(info.height, height)] };
  } catch { return whole; }
}

/** Whether a film can show the product without its background, and where the product then is in its photo, in percent. */
export async function cutFrom(bytes: Uint8Array): Promise<{ inside: [number, number, number, number] } | null> {
  const sharp = (await import("sharp")).default, { data, info } = await sharp(Buffer.from(bytes)).resize({ width: 1000, height: 1000, fit: "inside", withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let pixels = new Uint8ClampedArray(data); const { width, height } = info, make = () => ({ width, height, getContext: () => ({ drawImage: () => {}, getImageData: () => ({ data: pixels }), putImageData: (image: { data: Uint8ClampedArray<ArrayBuffer> }) => { pixels = image.data; } }) });
  if (cutOut({ width, height } as never, make as never) === null) return null; const box = filled(pixels, width, height), part = (n: number, of: number) => Math.round((n / of) * 1000) / 10;
  return { inside: box ? [part(box[0], width), part(box[1], height), part(box[2], width), part(box[3], height)] : [0, 0, 100, 100] };
}

export interface FootageRow { id: string; path: string; shows: string; seconds: number | string; sha256: string; review: unknown; check_error: string | null; created_at: string }
export const FOOTAGE = "id,path,shows,seconds,sha256,review,check_error,created_at";
/** The brief's name for an owner's clip. */
export const clipName = (id: string) => `own_${id.replace(/-/g, "").slice(0, 10)}`;

/**
 * Reads the Brand Kit as it is now and copies the chosen files beside the film,
 * so a later change to the kit can't alter a film that was already approved.
 * If the kit can't be read this stops: rules that can't be seen can't be kept.
 */
export async function customerBrief(admin: SupabaseClient, input: { owner: string; film: string; product: boolean; photos: readonly string[]; clips: readonly string[]; post?: string }): Promise<CustomerBrief> {
  const context = await loadBrandContext(admin, input.owner); if (!context) throw new StudioFailure("no_business");
  const planned = input.post ? await readPost(admin, input.owner, input.post) : null;
  const folder = `${input.owner}/studio/${input.film}`, assets = await loadNewestBrandAssets(admin, input.owner), files = admin.storage.from(STUDIO_BUCKET);
  const fromPost = async (path: string) => { if (!path.startsWith(`${input.owner}/`)) return null; const { data, error } = await admin.storage.from(REEL_ASSET_BUCKET).download(path); return error || !data ? null : new Uint8Array(await data.arrayBuffer()); };
  const keep = async (path: string, name: string, read = (from: string) => readBrandAssetObject(admin, input.owner, from)) => {
    const found = await read(path); if (!found) throw new StudioFailure("picture_unreadable");
    const made = await upright(found).catch(() => { throw new StudioFailure("picture_unreadable"); }), to = `${folder}/${name}.${made.type === "image/png" ? "png" : "jpg"}`, { error } = await files.upload(to, made.bytes, { contentType: made.type, upsert: true });
    if (error) throw new StudioFailure("unavailable"); return { path: to, bytes: made.bytes };
  };
  const logo = assets.find((asset) => asset.kind === "logo"), products = assets.filter((asset) => asset.kind === "product"), main = products.find((asset) => asset.id === input.photos[0]) ?? products[0];
  if (input.product && !main) throw new StudioFailure("no_product_photo");
  const chosen = input.product ? input.photos.filter((id) => id !== main?.id).slice(0, PHOTO_LIMIT) : [], extra = chosen.map((id) => { const asset = products.find((item) => item.id === id); if (!asset) throw new StudioFailure("invalid"); return asset; });
  const clips = input.clips.length ? rows<FootageRow>(await admin.from("studio_footage").select(FOOTAGE).eq("owner_user_id", input.owner).is("removed_at", null).in("id", [...input.clips])) : [];
  if (clips.length !== new Set(input.clips).size) throw new StudioFailure("invalid");
  const [product, mark, ...photos] = await Promise.all([input.product && main ? keep(main.path, "product") : null, logo ? keep(logo.path, "logo") : null, ...extra.map((asset, index) => keep(asset.path, `photo-${index + 1}`))]);
  // Pictures given for this very post come after the ones chosen from the Brand Kit, as far as there is room.
  const given = (planned?.files.pictures ?? []).slice(0, PHOTO_LIMIT - photos.length), more = await Promise.all(given.map((picture, index) => keep(picture.path, `post-${index + 1}`, fromPost)));
  const [note, recent] = await Promise.all([readPlanWeeklyNote(admin, input.owner), admin.from("mara_drafts").select("id,title").eq("owner_user_id", input.owner).order("created_at", { ascending: false }).limit(12)]);
  const seen = clips.flatMap((clip) => { const review = reviewSchema.safeParse(clip.review); return review.success ? [[clip, review.data] as const] : []; });
  // The cut-out itself says best how large the product is. Where there is none, the photo's plain border does.
  const cut = product ? await cutFrom(product.bytes) : null, shape = product ? await shapeOf(product.bytes) : null;
  return {
    key: "customer", kind: context.industry || "Business", version: context.kit.version,
    business: { name: context.brandName, description: context.brandDescription, industry: context.industry, audience: context.targetCustomer, goal: context.mainGoal, personality: context.brandPersonality },
    products: context.kit.offerings.slice(0, 20), brandKit: brandKitPromptContext(context.kit), weeklyNote: note.note, recentIdeas: rows<{ id: string; title: string }>(recent).filter((row) => row.id !== input.post).map((row) => row.title), ...(planned ? { post: planned.brief } : {}),
    assets: {
      ...(product ? { product: product.path, productShape: { ...shape!, ...(cut ?? {}) }, cutsOut: cut !== null } : {}), ...(mark ? { logo: mark.path } : {}),
      ...(photos.length || more.length ? { photos: Object.fromEntries([...extra.map((asset, index) => ({ path: photos[index]!.path, shows: asset.description || "Another photo of the product" })), ...more.map((file, index) => ({ path: file.path, shows: given[index].shows }))].map((photo, index) => [`photo${index + 1}`, photo])) } : {}),
      footage: Object.fromEntries(seen.map(([clip, review]) => [clipName(clip.id), { path: clip.path, shows: clip.shows, review }])),
    },
    unchecked: clips.filter((clip) => !seen.some(([other]) => other.id === clip.id)).map((clip) => clip.id), leftOut: (planned?.files.videos ?? []).map((name) => ({ shows: name, why: "To use a video in a film, add it under Your own clips first, where MARA can look at it." })),
  };
}
export const newFilmId = () => randomUUID();
