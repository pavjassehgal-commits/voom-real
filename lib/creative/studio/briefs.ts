/** Invented businesses for the Studio. No customer appears here, and nothing else is accepted while it is being tested. */
import type { BrandKitPromptContext } from "@/lib/brand/context";
import { LAB_BRIEFS } from "../lab/briefs.ts";
import type { ClipReview } from "./footage.ts";
import type { REGISTERS } from "./language.ts";
import type { Facts } from "./layout.ts";
import { RECORDED } from "./recorded.ts";

export type Register = (typeof REGISTERS)[number];
/** What was already decided about the post a film is made for. MARA wrote most of it, so it says what to make, never what is true. */
export interface PostBrief {
  kind: "reel" | "story" | "tiktok_video" | "youtube_short"; title: string; concept: string; caption: string; script: string; guidance: string; callToAction: string; goesOut: string | null;
  /** The same moment as a date Voom can check words against. Absent in briefs saved earlier. */ publishAt?: string; timeZone?: string;
  /** offer and notes are the owner's own words. */ campaign?: { name: string; goal: string; purpose: string; offer: string; notes: string };
}
export interface StudioBrief {
  key: string; kind: string;
  business: { name: string; description: string; industry: string; audience: string[]; goal: string; personality: string[] };
  /** Only when nothing is paid for: the invented business whose sample film stands in for this customer's. */ standIn?: string;
  /** When the film is for a post that is already planned. */ post?: PostBrief;
  products: string[]; brandKit: BrandKitPromptContext | null; weeklyNote: string; recentIdeas: string[];
  /** Real files the owner supplied, by their place in private storage. */
  assets: {
    product?: string; logo?: string;
    /** Measured from the product photo when it is added. */
    productShape?: Facts["product"];
    photos?: Record<string, { path: string; shows: string }>;
    /** False when the product can't be lifted off its background, because the background isn't plain. */
    cutsOut?: boolean;
    /** The owner's own clips. Looked at once, when they are added. */
    footage?: Record<string, { path: string; shows: string; review: ClipReview }>;
  };
}
/** What the owner asks for this time. Everything is optional; silence leaves it to the director. */
export interface Wish { register: Register | "any"; people: "any" | "yes" | "no"; note: string; /** The most new AI clips this film may use. Left out, the director decides. */ newClips?: 0 | 1 | 2 }
export const NO_WISH: Wish = { register: "any", people: "any", note: "" };

/** Clips made in an earlier test, standing in for what a café owner might film on a phone. */
const CAFE: StudioBrief["assets"] = { footage: {
  own_bun: { path: "samples/cafe_post2_B.mp4", shows: "A hand picks a bun up off its plate at the window counter and holds it to the light. One take, no speech.", review: RECORDED["cafe_post2_B.mp4"] },
  own_room: { path: "samples/cafe_post2_A.mp4", shows: "The counter with a bun, a cup and the copper scoop, then a slow turn to a regular reading on the window bench. No speech.", review: RECORDED["cafe_post2_A.mp4"] },
} };

export const STUDIO_BRIEFS: readonly StudioBrief[] = [
  {
    key: "tumble", kind: "Drinks bottles",
    business: { name: "tumble", description: "One insulated steel drinks bottle with a screw lid that seals completely, sold online.", industry: "Homeware", audience: ["Commuters who carry a laptop and a drink in the same bag", "Parents with a car full of things that spill"], goal: "Online sales of the bottle", personality: ["dry", "quick", "sure of itself"] },
    products: ["The tumble bottle"],
    brandKit: { brief: "We make one bottle. It doesn't leak. That's the whole company.", offerings: ["The tumble bottle"], mustAvoid: ["No gyms or athletes", "No mountains"], bannedWords: ["hydration", "game-changer"], factsYouMayState: ["Steel body", "Sealed screw lid", "Carry handle"], ownerNotes: "Orange is the only colour we make.", voiceSamples: { soundsLikeUs: ["It stays in the bottle."], notUs: ["Elevate your hydration journey"] } } as BrandKitPromptContext,
    weeklyNote: "", recentIdeas: ["Bottle on a desk beside a laptop"], assets: { product: "samples/tumble_product.jpg", productShape: { aspect: 4 / 3, inside: [34, 10.5, 32, 80.5] } },
  },
  ...LAB_BRIEFS.map((brief): StudioBrief => ({ key: brief.key, kind: brief.kind, business: brief.business, products: brief.products, brandKit: brief.brandKit, weeklyNote: brief.weeklyNote, recentIdeas: [...brief.recentConcepts, ...brief.recentVisuals], assets: brief.key === "cafe" ? CAFE : {} })),
];
export const studioBrief = (key: unknown): StudioBrief | null => STUDIO_BRIEFS.find((brief) => brief.key === key) ?? null;
