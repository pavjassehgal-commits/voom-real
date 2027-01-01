import "server-only";
/**
 * A customer's film, from their wish to a draft waiting for their approval.
 *
 * It follows the same steps and rules as a staff film. What differs:
 *   * the brief is their own business, read from Voom when they start;
 *   * nothing is filmed or charged before they approve the plan and its price;
 *   * the server does what the staff page's browser does, so no tab has to stay open;
 *   * nobody is there to press "go on", so a film that can't be finished ends,
 *     and the database gives the credits back in the same step;
 *   * the finished film becomes one ordinary draft. Approving, scheduling and
 *     publishing it work exactly as for every other post.
 */
import { createHash } from "node:crypto";
import { creditCostForFilm } from "@/lib/billing/credits";
import { canGenerateExplicitMedia, normalizePlan, type PlanId } from "@/lib/billing/plans";
import { loadAdminCreditState } from "@/lib/billing/starter";
import { encodeDraftChannel } from "@/lib/post/core";
import { ensureStudioConversation, POST_ASSET_BUCKET, syncPostToCalendar } from "@/lib/post/server-data";
import { inProduction } from "../lab/access.ts";
import type { LabRequest } from "../lab/records.ts";
import { refusedForMoney } from "./funds.ts";
import { filmAccess, filmsForCustomers } from "./flags.ts";
import { bindingProblems, tooManyClips, ownReviews } from "./director.ts";
import { onlyHeard, type ClipReview } from "./footage.ts";
import { ownClipRequest, RESERVE } from "./makers.ts";
import { clipName, customerBrief, FOOTAGE, newFilmId, type CustomerBrief, type FootageRow } from "./material.ts";
import { serverRenderer, type FilmFiles, type FilmRenderer } from "./render.ts";
import { advanceProduction, cleanWish, copyPath, defaultStudioDeps, filmingAllowance, finalCut, folderOf, handIn, isPaused, keyCovers, needFrom, ownFiles, pausedWhy, remainingAllowance, readBytes, readProduction, reserve, reviewsOf, rows, store, STUDIO_BUCKET, studioBlockers, StudioFailure, timed, under, whyRefused, type FinishedFilm, type ShotState, type StudioDeps, type StudioRow } from "./runner.ts";
import { postState } from "./post.ts";
import { loadNewestBrandAssets } from "@/lib/brand/asset-storage";
import { recordedByContent } from "./simulate.ts";
import { finalNext, FIRST_LOOK, musts, type FinalState } from "./final.ts";
import { signature } from "./variety.ts";

export interface CustomerDeps extends StudioDeps { owner: string; renderer: FilmRenderer }
export const customerDeps = (owner: string): CustomerDeps => ({ ...defaultStudioDeps(), owner, renderer: serverRenderer });
export const PLANS_A_DAY = 3;
/** Plans that never became a film, over 30 days. Without this, free planning could cost more than the subscription. */
export const UNUSED_PLANS_A_MONTH = 10;
const MAKING_STALE_MS = 15 * 60_000, MOST_TRIES = 3, GIVE_UP_MS = 24 * 3_600_000, PLAN_KEPT_MS = 14 * 24 * 3_600_000, OVER = ["failed", "uncertain"];
export const accessOf = (deps: Pick<CustomerDeps, "admin" | "owner" | "env">) => filmAccess(deps.admin, deps.owner, deps.env).catch(() => { throw new StudioFailure("unavailable"); });
const on = async (deps: CustomerDeps) => { const access = await accessOf(deps); if (access !== "on") throw new StudioFailure(access === "paused" ? "paused" : "unavailable"); };

export interface FilmWeek { limit: number; made: number; tries: number; full: boolean }
/** How many films this customer had made in the last seven days. The database counts and refuses; this is to say so beforehand. */
export async function weekOf(deps: Pick<CustomerDeps, "admin" | "owner">): Promise<FilmWeek> {
  const { data, error } = await deps.admin.rpc("creative_studio_week", { p_owner: deps.owner }), week = data as FilmWeek | null;
  if (error || typeof week?.full !== "boolean") throw new StudioFailure("unavailable"); return week;
}
const refusedBy = (message = "") => (message.includes("creative_studio_week_full") ? "weekly_limit" as const : message.includes("creative_studio_stopped") ? "paused" as const : message.includes("creative_studio_no_budget") ? "no_budget" as const : message.includes("creative_studio_post_closed") ? "post_closed" as const : message.includes("creative_studio_post_busy") ? "post_busy" as const : "unavailable" as const);

/** Whether this plan includes films at all. The balance is decided by the ledger, when the credits are set aside. */
export async function filmsInPlan(deps: Pick<CustomerDeps, "admin" | "owner">): Promise<{ plan: PlanId; allowed: boolean }> {
  const found = rows<{ plan: string }>(await deps.admin.from("businesses").select("plan").eq("owner_user_id", deps.owner).limit(1))[0]; if (!found) throw new StudioFailure("no_business");
  const plan = normalizePlan(found.plan); return { plan, allowed: canGenerateExplicitMedia(plan) || (plan === "free" && (await loadAdminCreditState(deps.admin, deps.owner)).eligible) };
}

export async function startFilm(deps: CustomerDeps, input: { wish: unknown; product: unknown; photos: unknown; clips: unknown; /** The planned post it is for. */ post?: unknown }): Promise<string> {
  await on(deps);
  const post = input.post === undefined || input.post === null ? undefined : String(input.post);
  if (post !== undefined && !(await postState(deps.admin, deps.owner, post)).open) throw new StudioFailure("post_closed");
  // For a planned post one press is enough: the main product photo is used if there is one.
  if (post !== undefined && input.product === undefined) { const main = (await loadNewestBrandAssets(deps.admin, deps.owner)).find((asset) => asset.kind === "product"); input = { ...input, product: Boolean(main), photos: main ? [main.id] : [] }; }
  const wish = cleanWish(input.wish), list = (value: unknown, most: number) => (Array.isArray(value) && value.length <= most && value.every((item) => typeof item === "string" && item.length <= 80) ? [...new Set(value as string[])] : null), photos = list(input.photos ?? [], 5), clips = list(input.clips ?? [], 4);
  if (!wish || !photos || !clips || typeof input.product !== "boolean" || !clips.every((id) => /^[0-9a-f-]{36}$/.test(id))) throw new StudioFailure("invalid");
  if (!(await filmsInPlan(deps)).allowed) throw new StudioFailure("plan");
  // Planning is free for the customer and costs Voom money, so there is a limit to it.
  if (rows(await deps.admin.from("creative_studio_productions").select("id").eq("owner_user_id", deps.owner).gte("created_at", new Date(deps.now() - 24 * 3_600_000).toISOString()).limit(PLANS_A_DAY)).length >= PLANS_A_DAY) throw new StudioFailure("daily_limit");
  if (rows(await deps.admin.from("creative_studio_productions").select("id").eq("owner_user_id", deps.owner).is("filming_approved_at", null).gte("created_at", new Date(deps.now() - 30 * 24 * 3_600_000).toISOString()).limit(UNUSED_PLANS_A_MONTH)).length >= UNUSED_PLANS_A_MONTH) throw new StudioFailure("monthly_limit");
  if ((await weekOf(deps)).full) throw new StudioFailure("weekly_limit");
  const mode = studioBlockers(deps.env).length ? "simulated" : "paid";
  // Sample films are for test sites. A real customer never gets one because a setting is missing.
  if (mode === "simulated" && inProduction(deps.env)) throw new StudioFailure("paid_off");
  // A plan costs money too. Without enough on the key for the simplest film after it, the plan could never be made.
  if (mode === "paid") { await canDeliver(deps); await keyCovers(deps, RESERVE.director + filmingAllowance({ shots: [] }, "lite")); }
  const id = newFilmId(), brief = await customerBrief(deps.admin, { owner: deps.owner, film: id, product: input.product, photos, clips, post });
  if (mode === "simulated") brief.standIn = brief.assets.product ? "tumble" : clips.length ? "cafe" : "services";
  const made = await deps.admin.from("creative_studio_productions").insert({ id, created_by: deps.owner, owner_user_id: deps.owner, brief_key: "customer", brief, mode, wish, files: ownFiles(brief.assets), ...(post ? { post_id: post } : {}) }).select("id").single();
  if (made.error || !made.data) {
    await deps.admin.storage.from(STUDIO_BUCKET).remove([brief.assets.product, brief.assets.logo, ...Object.values(brief.assets.photos ?? {}).map((photo) => photo.path)].filter((path): path is string => Boolean(path))).catch(() => null);
    throw new StudioFailure(made.error?.code === "23505" ? "one_at_a_time" : refusedBy(made.error?.message));
  }
  return id;
}

/** Never start paying for a film that couldn't be handed over at the end. */
async function canDeliver(deps: CustomerDeps) {
  // Not being able to ask is not the same as "no": it is asked once more, and then said as it is.
  for (let left = 1; ; left -= 1) try { if (await deps.renderer.makesAac()) return; throw new StudioFailure("no_aac"); } catch (reason) {
    if (reason instanceof StudioFailure) throw reason;
    console.error("[studio] the film maker could not be asked", { reason: reason instanceof Error ? reason.message.slice(0, 200) : "unknown" }); if (!left) throw Object.assign(new StudioFailure("unavailable"), { cause: reason });
  }
}
export const priceOf = (row: Pick<StudioRow, "direction">) => creditCostForFilm(row.direction?.best?.production.shots.length ?? 0);

/** The customer approves this plan at this price. The credits are set aside in the same step, or nothing happens. */
export async function approveFilm(deps: CustomerDeps, input: { id: string; credits: unknown }): Promise<void> {
  await on(deps);
  const row = await readProduction(deps.admin, input.id, deps.owner), plan = row?.direction?.best?.production; if (!row || !plan) throw new StudioFailure("invalid");
  if (row.stage !== "plan") { if (row.filming_approved_at) return; throw new StudioFailure("invalid"); }
  if (input.credits !== priceOf(row)) throw new StudioFailure("price_changed");
  if (bindingProblems(plan, row.brief!).length || tooManyClips(plan, row.wish).length) throw new StudioFailure("product_rule");
  if (!(await filmsInPlan(deps)).allowed) throw new StudioFailure("plan");
  if (row.mode === "paid") { if (studioBlockers(deps.env).length) throw new StudioFailure("paid_off"); await canDeliver(deps); await keyCovers(deps, remainingAllowance(row, plan, "lite")); }
  const { data, error } = await deps.admin.rpc("approve_customer_film", { p_owner: deps.owner, p_film: row.id, p_credits: priceOf(row), p_choice: "lite" }), answer = data as { ok?: boolean; reason?: string } | null;
  if (error || !answer) throw new StudioFailure(refusedBy(error?.message));
  if (!answer.ok) throw new StudioFailure(answer.reason === "insufficient_credits" ? "credits" : answer.reason === "plan_not_allowed" ? "plan" : "invalid");
}

/** Ends a film that isn't finished. Credits set aside for it are given back by the database in the same step. */
async function end(deps: CustomerDeps, row: StudioRow, code: string): Promise<void> {
  await deps.admin.from("creative_studio_productions").update({ stage: "failed", error_code: code, claimed_at: null, making_at: null, finished_at: new Date(deps.now()).toISOString() }).eq("id", row.id).eq("owner_user_id", deps.owner).eq("stage", row.stage).is("delivered_at", null);
}
export async function discardPlan(deps: CustomerDeps, id: string): Promise<void> {
  if (await accessOf(deps) === "off") throw new StudioFailure("unavailable"); // Saying no stays possible while films are paused.
  const row = await readProduction(deps.admin, id, deps.owner); if (!row || row.stage !== "plan") throw new StudioFailure("invalid"); await end(deps, row, "discarded");
}

/**
 * Until 30 December 2026 a fault found by Voom's own checks used up the corrections the reviewer's faults need. A film that
 * ended that way may be picked up once more. Films made since then count the two apart, so this never applies to them.
 */
const wasShortChanged = (final: FinalState | null) => Boolean(final && !final.checks && final.report?.by === "watched" && musts(final.report) && final.history.some((look) => look.report.by === "checks"));
/** Stopped from outside, through no fault of the film. That may happen more than once, so each time it can be picked up again. */
const INTERRUPTED = ["insufficient_credits", "credits_held", "budget_reached"];
const RECOVERABLE = [...INTERRUPTED, "not_good_enough", "could_not_finish", "check_failed", "video_failed", "invalid_video", "video_timeout"];
/** Why a film ended. Older ones were all said to have failed the last check, so for those the film itself is asked. */
export const endedWhy = (row: Pick<StudioRow, "error_code" | "shots" | "edit" | "final">) => (row.error_code === "not_good_enough" ? pausedWhy(row) : row.error_code ?? "could_not_finish");
/**
 * Where each shot goes on. Footage that exists is kept, and an order already placed is fetched, never placed again. Only a
 * clip that was never ordered, or that the provider said it couldn't make, is made. Null: nobody knows whether it was paid for.
 */
export function shotsToGoOn(row: Pick<StudioRow, "error_code" | "shots" | "edit" | "final">): ShotState[] | null {
  const why = endedWhy(row), found = row.shots.map((shot): ShotState | null => {
    const first = { id: shot.id, ...(shot.openingPath ? { openingPath: shot.openingPath } : {}) };
    if (shot.stage === "done" && shot.clipPath) return { ...first, stage: "done", clipPath: shot.clipPath, ...(INTERRUPTED.includes(why) && shot.review ? { review: shot.review, ...(shot.heard ? { heard: shot.heard } : {}), ...(shot.sound ? { sound: shot.sound } : {}) } : {}) };
    if (shot.stage === "wait" && shot.jobId && why !== "video_failed" && why !== "invalid_video") return { ...first, stage: "wait", jobId: shot.jobId, pollingUrl: shot.pollingUrl ?? null, sentAt: shot.sentAt };
    return shot.stage === "wait" || shot.stage === "submit" || shot.stage === "opening" ? { ...first, stage: shot.openingPath ? "submit" : "opening" } : null;
  });
  return found.every((shot) => shot !== null) ? found : null;
}
/**
 * A film that ended while it was being made, although its plan was approved. Its plan can be picked up with the footage it
 * has, and only what is missing is made. Not one the owner discarded, nor one with a request nobody knows the outcome of.
 */
export async function canRecover(deps: Pick<CustomerDeps, "admin" | "owner">, row: StudioRow): Promise<boolean> {
  const why = endedWhy(row);
  if ((row.stage !== "failed" && !(row.stage === "uncertain" && why === "video_timeout")) || row.delivered_at || !RECOVERABLE.includes(why) || !row.filming_approved_at || !row.direction?.done || !row.direction.best || ((row.brief as CustomerBrief).recovers && !INTERRUPTED.includes(why) && !wasShortChanged(row.final)) || !shotsToGoOn(row)) return false;
  return !rows(await deps.admin.from("creative_studio_productions").select("id").eq("owner_user_id", deps.owner).eq("brief->>recovers", row.id).limit(1)).length;
}
/** The finished film of a production that ended while it was being handed over, if it had passed the last look. */
async function passedFilm(deps: CustomerDeps, row: StudioRow): Promise<Uint8Array | null> {
  const { film, final } = row, kept = `${folderOf(row)}/film.mp4`;
  if (row.error_code !== "could_not_finish" || film?.path !== kept || !film.bytes || !film.seconds || !film.sound || final?.error || final?.report?.by !== "watched" || musts(final.report) || finalNext(final) !== "settle" || !row.shots.every((shot) => shot.review && shot.heard)) return null;
  const bytes = await readBytes(deps, kept); return bytes?.length === film.bytes ? bytes : null;
}
/**
 * Picks the same plan up again as a new film. The film that ended stays as it is, credits returned. Nothing is planned
 * again, and only missing clips are filmed, so this isn't one of the day's plans, but it counts as one for the next. The owner approves it and its price like
 * any plan, and the credits, the budget and the last look all apply as usual. Their own clips are listened to again first. It goes on from the last cut MARA made, with what the reviewer said about it.
 * An edit that was never finished is left behind, with its verdict: the clips are looked at again, and the plan is judged on that.
 * A film that was finished, watched and passed, and only couldn't be handed over, comes along whole. Nothing is asked or made again.
 */
export async function recoverFilm(deps: CustomerDeps, id: string): Promise<string> {
  await on(deps);
  const from = await readProduction(deps.admin, id, deps.owner); if (!from || !(await canRecover(deps, from))) throw new StudioFailure("cannot_recover");
  if (!(await filmsInPlan(deps)).allowed) throw new StudioFailure("plan");
  if (from.mode === "paid") { if (studioBlockers(deps.env).length) throw new StudioFailure("paid_off"); await canDeliver(deps); }
  const old = from.brief as CustomerBrief, footage: NonNullable<CustomerBrief["assets"]["footage"]> = {};
  for (const [name, clip] of Object.entries(old.assets.footage ?? {})) {
    const kept = rows<FootageRow>(await deps.admin.from("studio_footage").select(FOOTAGE).eq("owner_user_id", deps.owner).eq("path", clip.path).is("removed_at", null).limit(1))[0], bytes = kept ? await readBytes(deps, clip.path) : null;
    if (!kept || !bytes) throw new StudioFailure("cannot_recover"); // Taken back by the owner, so it isn't used again.
    const played = clip.review.said.length ? await deps.renderer.hear({ clip: bytes }).catch(() => { throw new StudioFailure("unavailable"); }) : null, review = played ? onlyHeard(clip.review, played.clip.heard) : clip.review;
    footage[name] = { ...clip, review };
    if (played) await deps.admin.from("studio_footage").update({ review }).eq("id", kept.id).eq("owner_user_id", deps.owner);
  }
  const film = await passedFilm(deps, from), newId = newFilmId();
  // Held from the first moment, so no worker can mistake it for a film that still has to be planned.
  const now = new Date(deps.now()).toISOString(), post = from.post_id && (await postState(deps.admin, deps.owner, from.post_id)).open ? from.post_id : null, brief: CustomerBrief = { ...old, unchecked: [], recovers: from.id, assets: { ...old.assets, ...(old.assets.footage ? { footage } : {}) } };
  const made = await deps.admin.from("creative_studio_productions").insert({ id: newId, created_by: deps.owner, owner_user_id: deps.owner, brief_key: from.brief_key, ...(post ? { post_id: post } : {}), brief, mode: from.mode, wish: from.wish, files: from.files, direction: from.direction, signature: signature(from.direction!.best!.production), ...(film ? { shots: from.shots, edit: from.edit, final: from.final } : { shots: shotsToGoOn(from)!, ...(from.edit?.done && from.edit.best ? { edit: from.edit, ...(from.final?.report?.by === "watched" && musts(from.final.report) ? { final: { ...FIRST_LOOK, report: from.final.report } } : {}) } : {}) }), claimed_at: now, making_at: now }).select("id").single();
  if (made.error || !made.data) throw new StudioFailure(made.error?.code === "23505" ? "one_at_a_time" : refusedBy(made.error?.message));
  const next = (made.data as { id: string }).id;
  // A copy of its own, so each film keeps its own files. If it can't be put there, the same cut is simply made once more.
  const kept = `${folderOf({ id: next, owner_user_id: deps.owner })}/film.mp4`, copied = film ? await store(deps, kept, film, "video/mp4").then(() => true, () => false) : false;
  if (rows(await deps.admin.from("creative_studio_productions").update({ stage: "plan", claimed_at: null, making_at: null, ...(copied ? { film: { ...from.film, path: kept, tries: 0 } } : {}) }).eq("id", next).eq("stage", "direct").select("id")).length !== 1) throw new StudioFailure("unavailable");
  return next;
}

/** One worker at a time makes or plays the film. A worker that vanished is replaced after a while. */
async function claimMaking(deps: CustomerDeps, row: StudioRow): Promise<boolean> {
  if (row.making_at && deps.now() - Date.parse(row.making_at) < MAKING_STALE_MS) return false;
  const query = deps.admin.from("creative_studio_productions").update({ making_at: new Date(deps.now()).toISOString(), film: { ...(row.film ?? {}), tries: (row.film?.tries ?? 0) + 1 } }).eq("id", row.id).eq("stage", row.stage).is("delivered_at", null);
  return rows(await (row.making_at ? query.eq("making_at", row.making_at) : query.is("making_at", null)).select("id")).length === 1;
}
const letGo = async (deps: CustomerDeps, id: string, done = false) => { await deps.admin.from("creative_studio_productions").update({ making_at: null, ...(done ? { film: null } : {}) }).eq("id", id).is("delivered_at", null).not("stage", "in", "(failed,uncertain)"); };

async function filesFor(deps: CustomerDeps, row: StudioRow): Promise<FilmFiles> {
  const get = async (path: string) => { const bytes = await readBytes(deps, path); if (!bytes) throw new Error("file_unreadable"); return bytes; }, all = async (list: Record<string, string> = {}) => Object.fromEntries(await Promise.all(Object.entries(list).map(async ([id, path]) => [id, await get(path)] as const)));
  const [product, logo, photos, clips] = await Promise.all([row.files.product ? get(row.files.product) : undefined, row.files.logo ? get(row.files.logo) : undefined, all(row.files.photos), all(row.files.clips)]);
  return { product, logo, photos, clips, reviews: { ...ownReviews(row.brief!), ...reviewsOf(row) }, productShape: row.brief!.assets.productShape };
}

/**
 * Looks at one of the owner's own clips before directing starts. A test run goes on without one that can't be checked.
 * A real one stops there: nobody should pay for a plan that is missing footage the owner chose. Clips already checked stay checked.
 */
async function lookAtClip(deps: CustomerDeps, row: StudioRow): Promise<void> {
  const brief = row.brief as CustomerBrief, id = brief.unchecked[0], clip = rows<FootageRow>(await deps.admin.from("studio_footage").select(FOOTAGE).eq("id", id).eq("owner_user_id", deps.owner).limit(1))[0], seconds = Number(clip?.seconds), sent: LabRequest[] = [];
  let stopped: string | null = null, review: ClipReview | null = null, why = "It couldn't be opened.";
  const bytes = clip ? await readBytes(deps, clip.path) : null;
  if (clip && bytes) {
    const played = await deps.renderer.hear({ clip: bytes }).catch(() => null);
    if (!played) why = "It couldn't be played.";
    else if (row.mode === "simulated") { review = recordedByContent(clip.sha256); why = "This is a test run, and only the test clips can be checked in one."; }
    else {
      // Everything that can go wrong here goes wrong before money is set aside.
      const small = await deps.renderer.small(bytes), hold = await reserve(deps, row.id, "check_own_clip", RESERVE.look), prompt = ownClipRequest(clip.shows, seconds, brief.brandKit?.mustAvoid), note = timed(deps, under((request) => sent.push(request), hold), "check_own_clip", prompt);
      if (hold) try { const looked = await deps.makers().look({ prompt, clip: small, seconds, moments: [] }); note(looked.reportedCostUsd, looked.review !== null); review = looked.review; } catch (reason) { const { error, detail } = whyRefused(reason); note.refused(reason, `${error} ${detail}`.trim()); if (refusedForMoney(reason)) stopped = error; }
      why = "It couldn't be checked this time.";
    }
    // Real footage can't show something impossible, so a checker who thinks so is mistaken.
    if (review) review = { ...onlyHeard(review, played?.clip.heard ?? []), ...(played?.clip.sound ? { sound: played.clip.sound } : {}), seconds, glitches: [], product: review.product.map((item) => ({ ...item, state: item.state === "absent" ? "absent" as const : "right" as const })) };
  }
  if (clip && review) await deps.admin.from("studio_footage").update({ review, check_error: null }).eq("id", clip.id).eq("owner_user_id", deps.owner);
  const next: CustomerBrief = { ...brief, unchecked: brief.unchecked.slice(1), ...(clip && review ? { assets: { ...brief.assets, footage: { ...brief.assets.footage, [clipName(clip.id)]: { path: clip.path, shows: clip.shows, review } } } } : { leftOut: [...brief.leftOut, { shows: clip?.shows ?? "A clip", why }] }) };
  if (rows(await deps.admin.from("creative_studio_productions").update({ brief: next, files: ownFiles(next.assets), requests: [...row.requests, ...sent], film: null }).eq("id", row.id).eq("stage", "direct").select("id")).length !== 1) throw new StudioFailure("unavailable");
  if (!review && row.mode === "paid") await end(deps, row, stopped ?? "clip_not_checked");
}

/** Plays the clips, or makes the small copy that is watched before the film may go out. */
async function make(deps: CustomerDeps, row: StudioRow, need: "listen" | "render"): Promise<void> {
  if (need === "listen") {
    const shots = await Promise.all(row.shots.map(async (shot) => [shot.id, await readBytes(deps, shot.clipPath!)] as const)); if (shots.some(([, bytes]) => !bytes)) throw new Error("file_unreadable");
    const played = await deps.renderer.hear(Object.fromEntries(shots) as Record<string, Uint8Array>);
    return handIn(deps, { id: row.id, heard: Object.fromEntries(Object.entries(played).map(([id, clip]) => [id, clip.heard])), sound: Object.fromEntries(Object.entries(played).flatMap(([id, clip]) => (clip.sound ? [[id, clip.sound]] : []))) });
  }
  const version = (row.final ?? FIRST_LOOK).version, made = await deps.renderer.render(finalCut(row)!, await filesFor(deps, row), "review");
  if (!made.ok) return handIn(deps, { id: row.id, version, problems: made.blocked });
  // Our own fault, not the film's: it is made again, and nobody is paid to watch it.
  if (made.movement?.some((one) => one.state === "frozen")) throw new Error("film_frozen");
  const { error } = await deps.admin.storage.from(STUDIO_BUCKET).upload(copyPath(row, version), made.film, { contentType: "video/mp4", upsert: true }); if (error) throw new Error("not_stored");
  await handIn(deps, { id: row.id, version }, made.movement, made.heard);
}

/** A link to the last copy that was checked, for looking into a film that was turned down. Test sites only. */
export async function checkedCopy(deps: CustomerDeps, id: string): Promise<{ url: string; version: number } | null> {
  const row = deps.env.VERCEL_ENV === "production" ? null : await readProduction(deps.admin, id, deps.owner); if (!row?.final?.film) return null;
  const { data } = await deps.admin.storage.from(STUDIO_BUCKET).createSignedUrl(row.final.film.path, 300); return data ? { url: data.signedUrl, version: row.final.version } : null;
}

/** Makes the film itself and hands it over as a draft. The draft, the video and the spent credits appear together or not at all. */
async function deliver(deps: CustomerDeps, row: StudioRow): Promise<void> {
  const production = finalCut(row)!, test = row.mode === "simulated", kept = `${folderOf(row)}/film.mp4`; let film: Uint8Array | null = row.film?.path === kept ? await readBytes(deps, kept) : null, facts: FinishedFilm | null = row.film;
  if (!film) {
    const made = await deps.renderer.render(production, await filesFor(deps, row), "full", test); if (!made.ok) throw new Error("film_blocked");
    if (made.sound !== "aac" && !test) throw new Error("no_aac"); // Social apps would refuse it.
    film = made.film; facts = { tries: row.film?.tries ?? 1, path: kept, bytes: film.length, seconds: made.seconds, sound: made.sound };
    await deps.admin.storage.from(STUDIO_BUCKET).remove([kept]); await store(deps, kept, film, "video/mp4");
    if (rows(await deps.admin.from("creative_studio_productions").update({ film: facts }).eq("id", row.id).eq("stage", "ready").is("delivered_at", null).select("id")).length !== 1) throw new Error("changed");
  }
  const path = `${deps.owner}/mara-generated-videos/${createHash("sha256").update(`studio-film:${row.id}`).digest("hex").slice(0, 16)}-${row.id}.mp4`, { error } = await deps.admin.storage.from(POST_ASSET_BUCKET).upload(path, film, { contentType: "video/mp4", upsert: true }); if (error) throw new Error("not_stored");
  const conversation = await ensureStudioConversation(deps.admin as never, deps.owner), generated = production.shots.length > 0;
  const { data, error: refused } = await deps.admin.rpc("deliver_customer_film", { p_owner: deps.owner, p_film: row.id, p_conversation: conversation, p_channel: encodeDraftChannel("reel", "9:16"), p_title: production.title, p_caption: production.title, p_path: path, p_bytes: film.length, p_seconds: facts!.seconds, p_meta: { studioFilm: true, aiGenerated: generated, containsSyntheticMedia: generated, ...(test || facts!.sound !== "aac" ? { testOnly: true } : {}) } });
  if (refused || (data !== row.id && data !== row.post_id)) throw new Error("not_delivered");
  // As for every other new video: what the calendar shows follows the post, which is a draft again.
  if (data === row.post_id && ["reel", "story"].includes(row.brief!.post?.kind ?? "")) await syncPostToCalendar(deps.admin as never, deps.owner, row.post_id!).catch(() => null);
}

export type FilmPause = "over" | "customer" | "waiting" | "time";
/** Does everything that can be done now, and says why it stopped. Safe to call as often as you like. */
export async function workOnFilm(deps: CustomerDeps, id: string, until: number): Promise<FilmPause> {
  while (deps.now() < until) {
    // Looked at before every step, so a film on its way waits as soon as someone presses stop.
    if (await accessOf(deps) !== "on") return "waiting";
    const row = await readProduction(deps.admin, id, deps.owner); if (!row) throw new StudioFailure("invalid");
    if (OVER.includes(row.stage) || row.delivered_at) return "over";
    if (row.stage === "plan") return "customer";
    const clip = row.stage === "direct" && !row.direction && (row.brief as CustomerBrief).unchecked.length > 0, need = row.stage === "ready" ? "deliver" : clip ? "clip" : needFrom(row);
    if (isPaused(row)) { await end(deps, row, pausedWhy(row)); return "over"; }
    if (need) {
      if ((row.film?.tries ?? 0) >= MOST_TRIES && !(row.making_at && deps.now() - Date.parse(row.making_at) < MAKING_STALE_MS)) { await end(deps, row, "could_not_finish"); return "over"; }
      if (!(await claimMaking(deps, row))) return "waiting";
      const held = { ...row, film: { ...(row.film ?? {}), tries: (row.film?.tries ?? 0) + 1 } };
      try { if (need === "deliver") await deliver(deps, held); else if (need === "clip") await lookAtClip(deps, held); else await make(deps, held, need); if (need === "deliver") return "over"; await letGo(deps, id, true); }
      catch (reason) { console.error("[studio] a step failed", { film: id, step: need, reason: reason instanceof Error ? reason.message.slice(0, 200) : "unknown" }); await letGo(deps, id); }
      continue;
    }
    const step = await advanceProduction(deps, id); if (step.waiting) return "waiting";
  }
  return "time";
}

/** For the scheduled worker: goes on with films whose page was closed, and tidies up ones nobody will finish. One film per run, because one fills the server. */
export async function workOnNextFilm(deps: Omit<CustomerDeps, "owner">, budgetMs: number): Promise<{ film: string | null; stopped: FilmPause | "failed" | null; ended: number }> {
  if (!filmsForCustomers(deps.env)) return { film: null, stopped: null, ended: 0 };
  const now = deps.now(), until = now + budgetMs, open = rows<StudioRow & { owner_user_id: string }>(await deps.admin.from("creative_studio_productions").select("id,owner_user_id,stage,created_at,filming_approved_at,making_at,claimed_at,shots").not("owner_user_id", "is", null).is("delivered_at", null).in("stage", ["direct", "plan", "film", "review", "ready"]).order("created_at", { ascending: true }).limit(50));
  let ended = 0;
  for (const row of open) {
    const mine = { ...deps, owner: row.owner_user_id }, age = now - Date.parse(row.filming_approved_at ?? row.created_at);
    if (row.stage === "plan" ? age > PLAN_KEPT_MS : age > GIVE_UP_MS) { // An order that was being sent may have been charged, so it isn't taken for one that never was.
      await end(mine, row, row.stage === "plan" ? "expired" : row.claimed_at && row.stage === "film" && row.shots.some((shot) => shot.stage === "opening" || shot.stage === "submit") ? "outcome_unknown" : "could_not_finish"); ended += 1; continue; }
    if (row.stage === "plan" || (row.making_at && now - Date.parse(row.making_at) < MAKING_STALE_MS)) continue;
    try { const stopped = await workOnFilm(mine, row.id, until); if (stopped === "waiting") continue; return { film: row.id, stopped, ended }; }
    catch (reason) { console.error("[studio] film skipped", { film: row.id, reason: reason instanceof StudioFailure ? reason.code : "unexpected" }); if (deps.now() > until) return { film: row.id, stopped: "failed", ended }; }
  }
  return { film: null, stopped: null, ended };
}
