/**
 * Track A3 — Teach MARA more (blueprint: the questions that leave setup "come
 * back after the first week as a checklist" on Home).
 *
 * Pure: derives the six checklist items from the owner's newest Brand Kit
 * values (the same `brandHubValues` the Brand page shows), so Home and Brand
 * always agree. Nothing here writes, generates or spends credits; every item
 * only links to the existing Brand section that already saves it and that
 * MARA's prompts already read (lib/brand/context.ts).
 */

/** The slice of Brand Kit values the checklist reads (structural, so this module stays pure). */
export interface TeachMaraInput {
  voice: { liked: readonly string[]; disliked: readonly string[] };
  avoid: { rules: readonly string[]; words: readonly string[] };
  facts: { facts: readonly string[] };
  assets: { assets: readonly { kind: string }[] };
}

export type TeachMaraItemId = "samples" | "avoid" | "banned" | "facts" | "products" | "past_posts";

export interface TeachMaraItem {
  id: TeachMaraItemId;
  label: string;
  /** Why it helps, in one plain line. */
  hint: string;
  done: boolean;
  /** The Brand section that saves this answer. */
  href: string;
}

export interface TeachMaraChecklist {
  items: TeachMaraItem[];
  doneCount: number;
  total: number;
}

/** "Sort three sample captions" means three sorted, liked or not. */
export const TEACH_MARA_SAMPLES = 3;
/** "More product photos": at least this many product photos on the Brand page. */
export const TEACH_MARA_PRODUCT_PHOTOS = 3;

export const BRAND_SECTION_HREF = (section: "voice" | "avoid" | "facts" | "assets") => `/app/brand#brand-${section}`;

const filled = (list: readonly string[] | undefined) => (list ?? []).some((entry) => typeof entry === "string" && entry.trim().length > 0);
const count = (list: readonly string[] | undefined) => (list ?? []).filter((entry) => typeof entry === "string" && entry.trim().length > 0).length;

/**
 * The checklist, or null when every item is done (Home then shows nothing:
 * there is nothing left to teach from this list).
 */
export function teachMaraChecklist(values: TeachMaraInput): TeachMaraChecklist | null {
  const assets = values.assets?.assets ?? [];
  const kinds = (kind: string) => assets.filter((asset) => asset?.kind === kind).length;
  const items: TeachMaraItem[] = [
    {
      id: "samples",
      label: "Sort three sample captions",
      hint: "Mark captions “Sounds like us” or “Not us” so MARA learns your voice.",
      done: count(values.voice?.liked) + count(values.voice?.disliked) >= TEACH_MARA_SAMPLES,
      href: BRAND_SECTION_HREF("voice"),
    },
    {
      id: "avoid",
      label: "Things MARA should never say",
      hint: "Hard rules, like “No discounts talk” or “Never mention competitors”.",
      done: filled(values.avoid?.rules),
      href: BRAND_SECTION_HREF("avoid"),
    },
    {
      id: "banned",
      label: "Banned words",
      hint: "Words or emoji that must never appear in your posts.",
      done: filled(values.avoid?.words),
      href: BRAND_SECTION_HREF("avoid"),
    },
    {
      id: "facts",
      label: "Facts MARA may state",
      hint: "Years, awards or numbers you can stand behind. MARA says no others.",
      done: filled(values.facts?.facts),
      href: BRAND_SECTION_HREF("facts"),
    },
    {
      id: "products",
      label: "More product photos",
      hint: `Add at least ${TEACH_MARA_PRODUCT_PHOTOS} so MARA can show what you really sell.`,
      done: kinds("product") >= TEACH_MARA_PRODUCT_PHOTOS,
      href: BRAND_SECTION_HREF("assets"),
    },
    {
      id: "past_posts",
      label: "Posts you’re proud of",
      hint: "One or two past posts help MARA keep your look.",
      done: kinds("past_post") >= 1,
      href: BRAND_SECTION_HREF("assets"),
    },
  ];
  const doneCount = items.filter((item) => item.done).length;
  if (doneCount === items.length) return null;
  return { items, doneCount, total: items.length };
}
