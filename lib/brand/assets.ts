/** Brand asset validation. Browser state imports the dependency-free assets-client module. */
import { z } from "zod";
import { BRAND_ASSET_KINDS, BRAND_ASSET_LIMITS, BRAND_ASSET_MIME_TYPES, PAST_POST_CHIPS, UUID, PATH_RE, type BrandAsset, type BrandAssetKind } from "./assets-client";
export * from "./assets-client";

const assetSchema = z.object({
  id: z.string().regex(new RegExp(`^${UUID}$`, "i")),
  kind: z.enum(BRAND_ASSET_KINDS),
  path: z.string().regex(PATH_RE),
  mimeType: z.enum(BRAND_ASSET_MIME_TYPES),
  byteSize: z.number().int().min(1).max(BRAND_ASSET_LIMITS.maxBytes),
  description: z.string().transform((v) => v.trim().slice(0, BRAND_ASSET_LIMITS.description)).default(""),
  chips: z.array(z.string()).default([]),
  look: z.string().transform((v) => v.trim().slice(0, BRAND_ASSET_LIMITS.look)).default(""),
  describedBy: z.enum(["mara", "owner", ""]).default(""),
}).strip();

/**
 * Validates and caps a list of asset references: unknown chips dropped, chips
 * and look kept only on past posts, duplicates removed, and at most one logo,
 * ten products and five past posts (the first ones win). Returns null when any
 * entry is malformed, so a bad payload is refused rather than half-saved.
 */
export function cleanBrandAssets(raw: unknown): BrandAsset[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const counts: Record<BrandAssetKind, number> = { logo: 0, product: 0, past_post: 0 };
  const out: BrandAsset[] = [];
  for (const item of raw) {
    const parsed = assetSchema.safeParse(item);
    if (!parsed.success) return null;
    const asset = parsed.data;
    if (seen.has(asset.path)) continue;
    if (counts[asset.kind] >= BRAND_ASSET_LIMITS[asset.kind]) continue;
    seen.add(asset.path);
    counts[asset.kind] += 1;
    const pastPost = asset.kind === "past_post";
    const chips = pastPost
      ? [...new Set(asset.chips.filter((chip) => (PAST_POST_CHIPS as readonly string[]).includes(chip)))].slice(0, BRAND_ASSET_LIMITS.chips)
      : [];
    out.push({
      id: asset.id,
      kind: asset.kind,
      path: asset.path,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      description: asset.description,
      chips,
      look: pastPost ? asset.look : "",
      describedBy: asset.describedBy,
    });
  }
  return out;
}
