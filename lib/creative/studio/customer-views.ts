import "server-only";
/** What a customer sees of their own film. No prompts, provider names, costs in dollars or internal codes. */
import { getCreditSummary } from "@/lib/billing/ledger";
import { loadNewestBrandAssets, signBrandAssetUrls } from "@/lib/brand/asset-storage";
import { restsUntil } from "./funds.ts";
import { accessOf, canRecover, endedWhy, filmsInPlan, priceOf, weekOf, type CustomerDeps } from "./customer.ts";
import { duration } from "./language.ts";
import type { CustomerBrief } from "./material.ts";
import { listClips } from "./own-clips.ts";
import { postState } from "./post.ts";
import { finalCut, needFrom, readProduction, rows, type StudioError, type StudioRow } from "./runner.ts";

const LOW = "Voom's own account with the film service is too low to make a film right now. This isn't about your credits, and nothing was charged. Please try again later.";
/** Plain words for everything that can go wrong. */
export const FILM_WORDS: Record<StudioError, string> = {
  reason_needed: "That didn't work. Reload the page and try again.", name_differs: "That didn't work. Reload the page and try again.",
  weekly_limit: "You've had your films for this week. You can ask for another when the oldest one is seven days old.", customers_full: "That didn't work. Reload the page and try again.",
  paused: "Films are paused for the moment. Nothing was charged. Please try again later.",
  unavailable: "Films aren't available right now. Nothing was charged. Please try again in a moment.", invalid: "That didn't work. Reload the page and try again.", paid_off: "Films aren't available right now. Nothing was charged.", no_budget: "Voom has reached its own spending limit for films. This isn't about your credits, and nothing was charged. Please try again later.", no_sample: "Films aren't available right now. Nothing was charged.", limit: "That's enough for now. Try again later.", key_too_low: LOW, account_low: LOW, no_aac: "Films aren't available right now. Nothing was charged.",
  product_rule: "This plan would show your product or facts wrongly, so it can't be made. Discard it and ask for another.",
  plan: "Films are part of the Pro and Max plans.", credits: "You don't have enough credits for this film. Nothing was charged.", price_changed: "The price of this film changed. Reload the page to see it.", monthly_limit: "You've had ten plans this month that weren't made into films. You can ask for another when the oldest is 30 days old.", daily_limit: "You've had three plans in the last 24 hours. You can ask for another tomorrow.", one_at_a_time: "You already have a film in the works. Finish or discard it first.",
  post_closed: "This post can't take a new film any more: it was published, is on its way, or was removed. Nothing was charged.", post_busy: "A video for this post is being made right now. Wait for it to finish. Nothing was charged.",
  no_business: "Tell Voom about your business first, on the Brand page.", no_product_photo: "Add a product photo to your Brand Kit first, or make this film without the product.", picture_unreadable: "One of your Brand Kit pictures couldn't be opened. Replace it on the Brand page and try again.",
  clip_too_large: "That clip is too big. Choose one up to 40 MB.", clip_limit: "You have 20 clips already. Remove one first.", clip_needs_words: "Say in a few words what the clip shows.", clip_needs_rights: "Confirm that you may use this clip.", clip_missing: "The upload didn't finish. Please try again.", clip_kind: "This clip couldn't be read. Try another one, or record it again on your phone.", clip_length: "Clips need to be between 2 and 20 seconds.", cannot_recover: "This film can't be picked up again. Ask MARA for a new plan.", clip_shape: "Clips need to be upright, the way a phone films them.",
};
const ENDED: Record<string, string> = {
  insufficient_credits: "Voom's own account with the film service ran too low, so MARA had to stop. This wasn't about your credits.", credits_held: "The film service had no room for the rest of this film, even after MARA tried again several times. This wasn't about your credits.",
  budget_reached: "Voom reached its own spending limit for films, so MARA had to stop. This wasn't about your credits.", check_failed: "MARA had the footage, but it couldn't be checked and finished this time.", video_timeout: "The new footage took too long to arrive.", invalid_video: "The new footage arrived damaged.", outcome_unknown: "The film service stopped answering while the footage was being made.",
  discarded: "You discarded this plan.", expired: "This plan waited two weeks and was put away.", not_good_enough: "MARA made this film, but it didn't pass her own final check, so she didn't hand it over.", could_not_finish: "Something went wrong while this film was being made.", clip_not_checked: "One of your clips couldn't be checked, so MARA stopped before planning. Ask again to retry, or leave that clip out.", too_many_clips: "MARA couldn't plan this film within the new footage you allowed.", product_rule: "MARA couldn't find a film that shows your product and facts correctly this time.", video_failed: "The new footage couldn't be filmed.", pitch_unusable: "MARA didn't come up with a good enough idea this time.", film_unusable: "MARA didn't come up with a good enough film this time.", plan_too_long: "MARA's plan for this film grew too long to finish. Ask for another one." };

export type FilmStep = "planning" | "approve" | "filming" | "checking" | "finishing" | "done" | "ended";
const stepOf = (row: StudioRow): FilmStep => row.delivered_at ? "done" : row.stage === "direct" ? "planning" : row.stage === "plan" ? "approve" : row.stage === "film" ? (row.shots.some((shot) => shot.stage !== "done") ? "filming" : "checking") : row.stage === "review" ? "checking" : row.stage === "ready" ? "finishing" : "ended";
export interface CustomerFilm {
  id: string; step: FilmStep; title: string; test: boolean; createdAt: string; ended: { why: string; credits: string; /** The same plan can be picked up again. */ recover: boolean; /** Clips that would still have to be made. */ missing: number } | null; draftId: string | null;
  /** The planned post it is for, and whether the finished film went into it. If the post changed meanwhile, the film is its own draft. */ post: { id: string; inside: boolean | null; /** It opens in Create, not in the TikTok or YouTube editor. */ studio: boolean } | null;
  plan: { idea: string; truth: string; seconds: number; scenes: { what: string; words: string[]; seconds: number }[]; filmed: { what: string; person: string; says: string[] }[]; uses: string[]; credits: number } | null;
  leftOut: { shows: string; why: string }[]; corrections: number; /** Films are stopped for now. Nothing is lost. */ paused: boolean; /** The film service has no room right now. MARA asks again by herself. */ held: boolean; /** Clips that were made before this plan was picked up again. */ already: number;
}
export async function loadFilm(deps: CustomerDeps, id: string): Promise<CustomerFilm | null> {
  const row = await readProduction(deps.admin, id, deps.owner); if (!row) return null;
  const production = finalCut(row), step = stepOf(row), brief = row.brief as CustomerBrief, layers = production?.scenes.flatMap((scene) => scene.layers) ?? [];
  // What the ledger says, not what should have happened.
  const ledger = step === "ended" && row.credits ? rows<{ status: string }>(await deps.admin.from("voom_credit_ledger").select("status").eq("owner_user_id", deps.owner).eq("generation_id", row.id).limit(1))[0]?.status : null;
  return {
    id: row.id, step, title: row.signature?.title ?? "Your film", test: row.mode === "simulated", createdAt: row.created_at, draftId: row.draft_id,
    post: row.post_id ? { id: row.post_id, inside: row.delivered_at ? row.draft_id === row.post_id : null, studio: ["reel", "story"].includes(brief.post?.kind ?? "") } : null,
    ended: step === "ended" ? { why: ENDED[endedWhy(row)] ?? ENDED.could_not_finish, credits: !row.credits ? "No credits were used." : ledger === "refunded" ? `Your ${row.credits} credits were given back.` : "Your credits are being checked.", recover: await canRecover(deps, row), missing: row.shots.filter((shot) => shot.stage !== "done").length } : null,
    plan: production && row.direction?.done ? {
      idea: production.idea, truth: row.direction.pitch?.customerTruth ?? "", seconds: duration(production), credits: row.credits ?? priceOf(row),
      scenes: production.scenes.map((scene) => ({ what: scene.job, seconds: scene.seconds, words: scene.layers.flatMap((item) => (item.kind === "text" ? [item.text.replace(/[*]/g, "").replace(/\n/g, " ")] : [])) })),
      filmed: production.shots.map((shot) => ({ what: shot.action, person: shot.person ?? "", says: shot.lines })),
      uses: [...(layers.some((item) => item.kind === "picture" && item.asset === "product") ? ["Your product photo"] : []), ...(layers.some((item) => item.kind === "picture" && item.asset === "logo") ? ["Your logo"] : []), ...Object.entries(brief.assets.footage ?? {}).filter(([name]) => layers.some((item) => item.kind === "clip" && item.clip === name)).map(([, clip]) => `Your clip: ${clip.shows}`)],
    } : null,
    paused: !["done", "ended"].includes(step) && await accessOf(deps) !== "on", held: !["done", "ended", "approve"].includes(step) && deps.now() < restsUntil(row.requests), already: (brief as CustomerBrief).recovers && step === "approve" ? row.shots.filter((shot) => shot.stage === "done").length : 0, leftOut: brief.leftOut, corrections: (row.final?.fixes ?? 0) + (row.final?.checks?.fixes ?? 0),
  };
}
/** Everything a post's own screen needs to offer a film: whether it can have one, the newest one, and what it would use. */
export async function loadPostFilm(deps: CustomerDeps, post: string) {
  const [state, access, { allowed, plan }, week, newest, busy, assets] = await Promise.all([postState(deps.admin, deps.owner, post), accessOf(deps), filmsInPlan(deps), weekOf(deps),
    deps.admin.from("creative_studio_productions").select("id").eq("owner_user_id", deps.owner).eq("post_id", post).order("created_at", { ascending: false }).limit(1),
    deps.admin.from("creative_studio_productions").select("id,post_id").eq("owner_user_id", deps.owner).is("delivered_at", null).in("stage", ["direct", "plan", "film", "review", "ready"]).limit(1), loadNewestBrandAssets(deps.admin, deps.owner)]);
  const [film, credits] = await Promise.all([rows<{ id: string }>(newest)[0] ? loadFilm(deps, rows<{ id: string }>(newest)[0].id) : null, getCreditSummary(deps.admin, deps.owner, plan)]), other = rows<{ id: string; post_id: string | null }>(busy)[0];
  return { open: state.open, approved: state.approved, paused: access !== "on", allowed, week, credits: credits.remaining, product: assets.some((asset) => asset.kind === "product"), film, /** One film at a time: another one that is under way. */ elsewhere: other && other.post_id !== post ? other.id : null };
}
export type PostFilmHome = Awaited<ReturnType<typeof loadPostFilm>>;

/** Whether the page should nudge the server to go on. */
export const canGoOn = (row: StudioRow) => !row.delivered_at && ["direct", "film", "review", "ready"].includes(row.stage) && !row.claimed_at && (!row.making_at || needFrom(row) === null);

export async function loadFilmsHome(deps: CustomerDeps) {
  const [access, { allowed, plan }, week, films, clips, assets] = await Promise.all([accessOf(deps), filmsInPlan(deps), weekOf(deps), deps.admin.from("creative_studio_productions").select("id,stage,signature,created_at,delivered_at,shots").eq("owner_user_id", deps.owner).order("created_at", { ascending: false }).limit(12), listClips(deps.admin, deps.owner), loadNewestBrandAssets(deps.admin, deps.owner)]);
  const products = assets.filter((asset) => asset.kind === "product"), [urls, credits] = await Promise.all([signBrandAssetUrls(deps.admin, deps.owner, products.map((asset) => asset.path)), getCreditSummary(deps.admin, deps.owner, plan)]);
  return {
    paused: access !== "on", allowed, week, credits: credits.remaining, clips, photos: products.map((asset) => ({ id: asset.id, shows: asset.description, url: urls[asset.path] ?? null })),
    films: rows<StudioRow>(films).map((row) => ({ id: row.id, title: row.signature?.title ?? "A new film", step: stepOf(row), createdAt: row.created_at })),
  };
}
export type FilmsHome = Awaited<ReturnType<typeof loadFilmsHome>>;
