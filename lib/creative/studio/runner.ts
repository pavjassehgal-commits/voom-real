import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saysHeld } from "@/lib/ai/held-credits";
import { AiError, type AiProvider } from "@/lib/ai";
import { OpenAiCompatibleProvider } from "@/lib/ai/openai-compatible";
import { aspectMatches, inspectImageBytes, inspectVideoBytes } from "@/lib/media/media-inspect";
import { MediaError } from "@/lib/media/types";
import { createAdminClient } from "@/utils/supabase/admin";
import { openRouterVideoRefused } from "@/lib/ai/openrouter-privacy";
import { creativeLabAvailable, inProduction, OFFICIAL, studioAvailable, studioEnv } from "../lab/access.ts";
import { patient, recordedAi, type LabRecorder, type LabRequest } from "../lab/records.ts";
import { studioBrief, type StudioBrief, type Wish } from "./briefs.ts";
import { bindingProblems, tooManyClips, DirectionError, directStep, editProblems, editStep, MAX_EDITS, START, type DirectionState, type EditState } from "./director.ts";
import type { SoundFacts, Span } from "./listen.ts";
import { withMeasured, type Movement } from "./movement.ts";
import { bestVersion, drawingsAsked, faultLine, FILM_SLOW, finalNext, finalRequest, FIRST_LOOK, MAX_FIXES, MAX_TRIES, musts, reportFromChecks, spentOn, type FinalNext, type FinalState } from "./final.ts";
import { withHeard, type ClipReview, type Reviews } from "./footage.ts";
import { movieSeconds, slowPictures } from "./slow.ts";
import { productionSchema, REGISTERS, type Production } from "./language.ts";
import { askedToWait, heldByOthers, mayWait, refusedForMoney, restsUntil } from "./funds.ts";
import { accountBalance, directorConfig, filmReserve, KEY_MARGIN, keyAllowance, lookRequest, mustShow, openingPrompt, paidMakers, RESERVE, sameCast, shotPrompt, soundActions, type StudioMakers, type VideoChoice } from "./makers.ts";
import { recordedReport, recordedReview, sampleFor, sampleNamed, simulatedBriefs, simulatedDirector, simulatedEditor, simulatedFixer } from "./simulate.ts";
import { signature, type Signature } from "./variety.ts";

/**
 * Makes one production a step at a time, keeping the Lab's rules: work is
 * claimed first, a paid request is reserved in the budget before it is sent,
 * and one whose outcome is unknown is never sent again. Directing stops at a
 * plan. Filming starts only when an operator approves that plan and its cost.
 *
 * A finished clip isn't trusted. Each is checked once, and a film is ready only
 * when its cut uses nothing that failed. If the approved cut can't, the director
 * makes a new one from the same footage; another take is never ordered here.
 */
export const STUDIO_BUCKET = "creative-lab";
const STALE_MS = 10 * 60_000, FILM_TIMEOUT_MS = 30 * 60_000;
export type StudioMode = "simulated" | "paid";
export type StudioStage = "direct" | "plan" | "film" | "review" | "ready" | "failed" | "uncertain";
export type StudioError = "unavailable" | "invalid" | "paid_off" | "no_budget" | "no_sample" | "limit" | "key_too_low" | "product_rule" | "reason_needed" | "name_differs"
  // For customers.
  | "plan" | "credits" | "price_changed" | "daily_limit" | "monthly_limit" | "one_at_a_time" | "no_business" | "no_product_photo" | "picture_unreadable" | "no_aac" | "clip_too_large" | "clip_limit" | "clip_needs_words" | "clip_needs_rights" | "clip_missing" | "clip_kind" | "clip_length" | "clip_shape" | "cannot_recover" | "paused" | "weekly_limit" | "post_closed" | "post_busy"
  // For operators.
  | "customers_full" | "account_low";
export interface ShotState { id: string; stage: "opening" | "submit" | "wait" | "done" | "failed" | "uncertain"; openingPath?: string; clipPath?: string; jobId?: string; pollingUrl?: string | null; sentAt?: string; /** Refused before anything was charged. Skipped until an operator says to try again. */ error?: string; detail?: string; review?: ClipReview; /** When someone is really heard speaking, measured from the clip's sound. */ heard?: { start: number; end: number }[]; /** Where the clip has anything to hear, measured the same way. */ sound?: Span[] }
export interface StudioRow {
  id: string; brief_key: string; mode: StudioMode; wish: Wish; stage: StudioStage; claimed_at: string | null; direction: DirectionState | null; signature: Signature | null; video_choice: VideoChoice; shots: ShotState[];
  edit: EditState | null; /** The last look at the finished film. */ final: FinalState | null;
  files: { product?: string; logo?: string; photos?: Record<string, string>; clips?: Record<string, string> }; requests: LabRequest[]; reserved_usd: number | string; reported_usd: number | string | null; error_code: string | null; created_at: string; filming_approved_at: string | null;
  /** Set for a customer's film, together with what the director is told about them. */ owner_user_id: string | null; brief: StudioBrief | null; credits: number | null; film: FinishedFilm | null; making_at: string | null; delivered_at: string | null; draft_id: string | null; /** The planned post this film is for. */ post_id: string | null;
}
export interface FinishedFilm { tries: number; path?: string; bytes?: number; seconds?: number; sound?: "aac" | "opus" }
export interface StudioDeps { /** Whose film this is. Without one only staff films can be reached, and with one only that customer's. */ owner?: string; admin: SupabaseClient; env: NodeJS.ProcessEnv; now(): number; director(record: LabRecorder): Pick<AiProvider, "structured">; makers(): StudioMakers; allowance(): Promise<number | null>; /** What is left in the provider's account, which every key shares. */ balance(): Promise<number> }
export class StudioFailure extends Error { constructor(public readonly code: StudioError) { super(code); this.name = "StudioFailure"; } }

export const defaultStudioDeps = (): StudioDeps => ({
  admin: createAdminClient(), env: studioEnv(), now: () => Date.now(), makers: paidMakers, allowance: () => keyAllowance(), balance: () => accountBalance(),
  director: (record) => patient(recordedAi(record, () => Date.now(), (onAttempt) => new OpenAiCompatibleProvider(directorConfig(), onAttempt))),
});

/** Staff films exist on test sites only; customers' films wherever the Studio does. */
const existsHere = (deps: Pick<StudioDeps, "owner" | "env">) => (deps.owner ? studioAvailable : creativeLabAvailable)(deps.env);

/** What still stops real AI here, in plain words. The budget is checked separately. */
export function studioBlockers(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  if (!studioAvailable(env)) out.push("The Studio is off here.");
  if (env.VOOM_CREATIVE_LAB_PAID_ENABLED !== "true") out.push("Paid runs are switched off.");
  if (!env.STUDIO_DIRECTOR_MODEL?.trim()) out.push("No director model has been chosen.");
  if (env.MEDIA_PROVIDER !== "openrouter" || env.VIDEO_PROVIDER !== "openrouter") out.push("Picture and video are not set to OpenRouter.");
  for (const name of ["MEDIA_BASE_URL", "VIDEO_BASE_URL"] as const) if (env[name]?.trim() && env[name].trim().replace(/\/$/, "") !== OFFICIAL[name]) out.push(`${name} is not the provider's own address.`);
  if (!env.STUDIO_REVIEWER_MODEL?.trim()) out.push("Nothing has been chosen to check the footage.");
  if (openRouterVideoRefused(env as { OPENROUTER_DATA_POLICY?: string })) out.push("The data policy doesn't allow making video.");
  if (!env.OPENROUTER_API_KEY) out.push(inProduction(env) ? "The Studio's own provider key is not set, or it is the one customers' pictures use." : "The provider key is not set.");
  return out;
}

const COLUMNS = "id,brief_key,mode,wish,stage,claimed_at,direction,signature,video_choice,shots,edit,final,files,requests,reserved_usd,reported_usd,error_code,created_at,filming_approved_at,owner_user_id,brief,credits,film,making_at,delivered_at,draft_id,post_id";
export const rows = <T,>(result: { data: unknown; error: unknown }): T[] => { if (result.error || !Array.isArray(result.data)) throw new StudioFailure("unavailable"); return result.data as T[]; };
/** One film, and only for the side it belongs to: staff never open a customer's by its id, nor one customer another's. */
export const readProduction = async (admin: SupabaseClient, id: string, owner?: string) => { const query = admin.from("creative_studio_productions").select(COLUMNS).eq("id", id); return rows<StudioRow>(await (owner ? query.eq("owner_user_id", owner) : query.is("owner_user_id", null)).limit(1))[0] ?? null; };
/** What the director is told: a customer's own business, or an invented one. */
export const briefOf = (row: Pick<StudioRow, "brief" | "brief_key"> | null) => (row ? row.brief ?? studioBrief(row.brief_key) : null);
/** Where this film's files are kept. A customer's sit under their own id, so deleting the account removes them. */
export const folderOf = (row: Pick<StudioRow, "id" | "owner_user_id">) => (row.owner_user_id ? `${row.owner_user_id}/studio/${row.id}` : `studio/${row.id}`);
export const listProductions = async (admin: SupabaseClient) => rows<StudioRow>(await admin.from("creative_studio_productions").select(COLUMNS).is("owner_user_id", null).order("created_at", { ascending: false }).limit(20));

export function cleanWish(raw: unknown): Wish | null {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>, register = input.register ?? "any", people = input.people ?? "any", note = String(input.note ?? "").trim(), most = input.newClips ?? "any";
  if ((register !== "any" && !REGISTERS.includes(register as never)) || !["any", "yes", "no"].includes(String(people)) || note.length > 400 || !["any", 0, 1, 2].includes(most as never)) return null;
  return { register, people, note, ...(most === "any" ? {} : { newClips: most }) } as Wish;
}

/** The live director is only told about its own films. Samples were directed by hand. */
const recentFor = async (deps: StudioDeps, briefKey: string, except?: string, mode?: StudioMode, sameFilm?: string): Promise<Signature[]> =>
  rows<{ id: string; mode: StudioMode; signature: Signature | null }>(await deps.admin.from("creative_studio_productions").select("id,mode,signature").eq("brief_key", briefKey)[deps.owner ? "eq" : "is"]("owner_user_id", (deps.owner ?? null) as never).in("stage", ["plan", "film", "review", "ready"]).order("created_at", { ascending: false }).limit(mode ? 30 : 6)).filter((row) => row.id !== except && row.signature && (!mode || row.mode === mode) && (!sameFilm || row.signature.title !== sameFilm)).slice(0, 6).map((row) => row.signature!);

export async function startProduction(deps: StudioDeps, input: { briefKey: unknown; mode: unknown; wish: unknown; actor: string }): Promise<string> {
  if (!creativeLabAvailable(deps.env)) throw new StudioFailure("unavailable");
  const brief = studioBrief(input.briefKey), wish = cleanWish(input.wish);
  if (!brief || !wish || (input.mode !== "simulated" && input.mode !== "paid")) throw new StudioFailure("invalid");
  if (input.mode === "paid" && studioBlockers(deps.env).length) throw new StudioFailure("paid_off");
  if (input.mode === "simulated" && (!simulatedBriefs.includes(brief.key) || !sampleFor(brief, wish.register, []))) throw new StudioFailure("no_sample");
  if (rows(await deps.admin.from("creative_studio_productions").select("id").eq("created_by", input.actor).gte("created_at", new Date(deps.now() - 3_600_000).toISOString()).limit(40)).length >= 40) throw new StudioFailure("limit");
  const made = await deps.admin.from("creative_studio_productions").insert({ created_by: input.actor, brief_key: brief.key, mode: input.mode, wish, files: ownFiles(brief.assets) }).select("id").single();
  if (made.error || !made.data) throw new StudioFailure(made.error?.message?.includes("creative_studio_no_budget") ? "no_budget" : "unavailable");
  return String(made.data.id);
}

export const ownFiles = ({ product, logo, photos, footage }: StudioBrief["assets"]): StudioRow["files"] => ({ ...(product ? { product } : {}), ...(logo ? { logo } : {}), ...(photos ? { photos: Object.fromEntries(Object.entries(photos).map(([id, photo]) => [id, photo.path])) } : {}), ...(footage ? { clips: Object.fromEntries(Object.entries(footage).map(([id, clip]) => [id, clip.path])) } : {}) });

/** The most this plan can still cost once it is approved. */
export const filmingAllowance = (plan: Pick<Production, "shots">, choice: VideoChoice) => FINISH + RESERVE.edit + plan.shots.reduce((sum, shot) => sum + RESERVE.picture + RESERVE.look + filmReserve(shot, choice), 0);

/** The same for a film of which some footage may exist already: only what is missing is made. */
export const remainingAllowance = (row: Pick<StudioRow, "shots">, plan: Pick<Production, "shots">, choice: VideoChoice) => FINISH + RESERVE.edit + plan.shots.reduce((sum, shot) => {
  const made = row.shots.find((item) => item.id === shot.id), look = made?.review ? 0 : RESERVE.look;
  return sum + look + (made?.stage === "done" || made?.stage === "wait" ? 0 : (made?.openingPath ? 0 : RESERVE.picture) + filmReserve(shot, choice));
}, 0);

/** Approves the plan exactly as shown. Nothing is filmed before this. */
export async function approveFilming(deps: StudioDeps, input: { id: string; actor: string; choice: unknown }): Promise<void> {
  if (!creativeLabAvailable(deps.env)) throw new StudioFailure("unavailable");
  const row = await readProduction(deps.admin, input.id, deps.owner), plan = row?.direction?.best?.production;
  if (!row || !plan || row.stage !== "plan" || !plan.shots.length || (input.choice !== "lite" && input.choice !== "fast")) throw new StudioFailure("invalid");
  // Not a warning someone can click past: a plan that would get the product or the facts wrong isn't filmed.
  if (bindingProblems(plan, briefOf(row)!).length || tooManyClips(plan, row.wish).length) throw new StudioFailure("product_rule");
  if (row.mode === "paid" && studioBlockers(deps.env).length) throw new StudioFailure("paid_off");
  if (row.mode === "paid") await keyCovers(deps, filmingAllowance(plan, input.choice));
  const changed = rows(await deps.admin.from("creative_studio_productions").update({ stage: "film", video_choice: input.choice, filming_approved_by: input.actor, filming_approved_at: new Date(deps.now()).toISOString(), claimed_at: null }).eq("id", row.id).eq("stage", "plan").select("id"));
  if (changed.length !== 1) throw new StudioFailure("invalid");
}

/** Whether a finished live film's clips can be checked and edited afresh. */
export const canRecut = (row: Pick<StudioRow, "mode" | "stage" | "shots" | "direction">) => row.mode === "paid" && row.stage === "ready" && Boolean(row.direction?.best) && row.shots.length > 0 && row.shots.every((shot) => shot.stage === "done" && shot.clipPath);
/** The most the last look can cost: watched, corrected at most twice, watched again each time, and at most two corrections for Voom's own checks. */
export const FINISH = (MAX_FIXES + 1) * RESERVE.watch + 2 * MAX_TRIES * RESERVE.edit;
export const recutCost = (row: Pick<StudioRow, "shots">) => FINISH + row.shots.length * RESERVE.look + MAX_EDITS * RESERVE.edit;
/**
 * Starts again from a film's finished clips and its approved plan. Everything
 * decided since is left behind: the checker looks afresh and the director cuts
 * afresh. Every shot arrives finished, so there is nothing that could be filmed.
 */
export async function recutProduction(deps: StudioDeps, input: { id: string; actor: string }): Promise<string> {
  if (!creativeLabAvailable(deps.env)) throw new StudioFailure("unavailable");
  const from = await readProduction(deps.admin, input.id, deps.owner); if (!from || !canRecut(from)) throw new StudioFailure("invalid");
  if (studioBlockers(deps.env).length) throw new StudioFailure("paid_off");
  await keyCovers(deps, recutCost(from));
  const id = await startProduction(deps, { briefKey: from.brief_key, mode: "paid", wish: from.wish, actor: input.actor });
  const best = from.direction!.best!, production = productionSchema.parse(best.production);
  await save(deps, id, { direction: { ...from.direction, best: { ...best, production } }, signature: signature(production), video_choice: from.video_choice, files: from.files, shots: from.shots.map((shot) => ({ id: shot.id, stage: "done", clipPath: shot.clipPath })), stage: "film", filming_approved_by: input.actor, filming_approved_at: new Date(deps.now()).toISOString() });
  return id;
}

/** Running out halfway would waste what was already filmed. */
export async function keyCovers(deps: StudioDeps, usd: number) {
  const [left, balance] = await Promise.all([deps.allowance(), deps.balance()]).catch((reason) => { throw Object.assign(new StudioFailure("unavailable"), { cause: reason }); });
  // In Production a key without a limit of its own isn't used: that limit is the last thing between a fault and the bill.
  if (left === null ? inProduction(deps.env) : left < usd + KEY_MARGIN) throw new StudioFailure("key_too_low");
  if (balance < usd + KEY_MARGIN) { console.error("[studio] the provider's account is too low for this film", { left: balance.toFixed(2), needed: (usd + KEY_MARGIN).toFixed(2) }); throw new StudioFailure("account_low"); }
}

const toFilm = (shot: ShotState) => shot.stage !== "done" && shot.stage !== "wait" && !shot.error, toCheck = (shot: ShotState) => shot.stage === "done" && !shot.review && !shot.error;
type Next = { do: "film" | "wait" | "check"; shot: ShotState } | { do: "listen" | "judge" | "pause" };
/** What comes next for a film being made. Everything that can be finished is finished before it pauses. */
export function nextStep(row: Pick<StudioRow, "shots" | "edit">): Next {
  const film = row.shots.find(toFilm), wait = row.shots.find((shot) => shot.stage === "wait"), check = row.shots.find(toCheck);
  if (film) return { do: "film", shot: film }; if (check) return { do: "check", shot: check }; if (wait) return { do: "wait", shot: wait };
  if (row.shots.some((shot) => shot.error) || row.edit?.error || (row.edit && !row.edit.done && row.edit.rounds >= MAX_EDITS)) return { do: "pause" };
  // The voice is measured where the clips can be played, so no cut is made on an estimate.
  if (!row.edit && row.shots.some((shot) => !shot.heard)) return { do: "listen" };
  return { do: "judge" };
}
/** Nothing left to try, and the best version still has a fault that matters. */
const stuck = (row: Pick<StudioRow, "final" | "direction" | "edit">) => { const state = row.final ?? FIRST_LOOK; return finalNext(state) === "settle" && musts(bestVersion(state, finalCut(row)!)?.report ?? null) > 0; };
export const isPaused = (row: Pick<StudioRow, "stage" | "shots" | "edit" | "final" | "direction">) => (row.stage === "film" && nextStep(row).do === "pause") || (row.stage === "review" && (Boolean(row.final?.error) || stuck(row)));
/** Why a paused film can't go on: what stopped it, if anything did, or else that its best version isn't good enough. */
export function pausedWhy(row: Pick<StudioRow, "shots" | "edit" | "final">): string {
  const stopped = [...row.shots, row.edit, row.final].filter((item) => item?.error) as { error: string; detail?: string; stage?: string }[];
  // Until 1 January 2027 a refusal because of other running requests was kept as a lack of money, with the provider's sentence beside it.
  const codes = stopped.map((item) => (item.error === "insufficient_credits" && saysHeld({ message: item.detail }) ? "credits_held" : item.error));
  const money = ["insufficient_credits", "credits_held", "budget_reached"].find((code) => codes.includes(code)); if (money) return money;
  if (!codes.length || codes.includes("cut_not_allowed")) return "not_good_enough";
  return row.shots.some((shot) => shot.error && shot.stage !== "done") ? "video_failed" : "check_failed";
}
/** What the page has to do before the work can go on: play the clips, or make a small copy of the film. Neither costs anything. */
export const needFrom = (row: Pick<StudioRow, "stage" | "shots" | "edit" | "final" | "direction">): "listen" | "render" | null => (row.stage === "film" && nextStep(row).do === "listen" ? "listen" : row.stage === "review" && !isPaused(row) && finalNext(row.final ?? FIRST_LOOK) === "render" ? "render" : null);
export const reviewsOf = (row: Pick<StudioRow, "shots">): Reviews => Object.fromEntries(row.shots.map((shot) => [shot.id, shot.review && withHeard(shot.review, shot.heard, shot.sound)]));
/** The cut that will be shown: the new one if there had to be one. */
export const finalCut = (row: Pick<StudioRow, "direction" | "edit">): Production | null => (row.edit?.best ?? row.direction?.best)?.production ?? null;

/** What going on would cost at most. Only what failed is sent again; finished shots are kept. */
export function resumeCost(row: Pick<StudioRow, "shots" | "direction" | "video_choice" | "stage" | "final">): number {
  const plan = row.direction!.best!.production;
  if (row.stage === "review") return (row.final?.error ? FINISH : RESERVE.edit + RESERVE.watch);
  return FINISH + RESERVE.edit + row.shots.filter((shot) => shot.error).reduce((sum, shot) => sum + RESERVE.look + (shot.stage === "done" ? 0 : (shot.stage === "opening" ? RESERVE.picture : 0) + filmReserve(plan.shots.find((item) => item.id === shot.id)!, row.video_choice)), 0);
}
export async function resumeFilming(deps: StudioDeps, id: string): Promise<void> {
  if (!creativeLabAvailable(deps.env)) throw new StudioFailure("unavailable");
  const row = await readProduction(deps.admin, id, deps.owner);
  if (!row?.direction?.best || row.claimed_at || !isPaused(row)) throw new StudioFailure("invalid");
  if (row.mode === "paid" && studioBlockers(deps.env).length) throw new StudioFailure("paid_off");
  if (row.mode === "paid") await keyCovers(deps, resumeCost(row));
  const edit = row.edit ? { ...row.edit, error: undefined, detail: undefined, rounds: Math.min(row.edit.rounds, MAX_EDITS - 1) } : null;
  // After a fault that wouldn't go away, going on means one more correction.
  const final = row.final ? { ...row.final, error: undefined, detail: undefined, ...(row.stage === "review" && !row.final.error ? (row.final.report?.by === "checks" ? { checks: { fixes: Math.min(spentOn(row.final).fixes, MAX_FIXES - 1), tries: MAX_TRIES - 1 } } : { fixes: Math.min(row.final.fixes, MAX_FIXES - 1), tries: MAX_TRIES - 1 }) : {}) } : null;
  const changed = rows(await deps.admin.from("creative_studio_productions").update({ shots: row.shots.map((shot) => ({ ...shot, error: undefined, detail: undefined })), edit, final }).eq("id", row.id).eq("stage", row.stage).is("claimed_at", null).select("id"));
  if (changed.length !== 1) throw new StudioFailure("invalid");
}

export interface StudioProgress { stage: StudioStage; waiting: boolean; paused?: boolean; /** The page has something to do first. */ needs?: "listen" | "render" }
export async function advanceProduction(deps: StudioDeps, id: string): Promise<StudioProgress> {
  if (!existsHere(deps)) throw new StudioFailure("unavailable");
  const row = await readProduction(deps.admin, id, deps.owner), brief = briefOf(row);
  if (!row || !brief) throw new StudioFailure("invalid");
  if (row.stage !== "direct" && row.stage !== "film" && row.stage !== "review") return { stage: row.stage, waiting: false };
  if (row.mode === "paid" && studioBlockers(deps.env).length) throw new StudioFailure("paid_off");
  if (isPaused(row)) return { stage: row.stage, waiting: false, paused: true };
  const needs = needFrom(row); if (needs) return { stage: row.stage, waiting: false, needs };
  const now = () => new Date(deps.now()).toISOString(), resting = deps.now() < restsUntil(row.requests), ordered = row.shots.find((shot) => shot.stage === "wait");
  // The provider holds money for what is still running. Nothing new is asked until it said so, but a clip already ordered is fetched: that is what sets the money free.
  if (resting && !(row.stage === "film" && ordered)) return { stage: row.stage, waiting: true };
  const next: Next | null = row.stage !== "film" ? null : resting ? { do: "wait", shot: ordered! } : nextStep(row);
  if (!(await claim(deps, row, row.stage === "direct" || next?.do === "wait"))) {
    if (row.mode === "paid" && row.stage === "review" && row.claimed_at && deps.now() - Date.parse(row.claimed_at) > STALE_MS) { await save(deps, row.id, { claimed_at: null, final: { ...(row.final ?? FIRST_LOOK), error: "outcome_unknown" } }); return { stage: "review", waiting: false, paused: true }; }
    // Filming that stopped halfway may have been charged, so it is never repeated.
    const stopped = row.mode === "paid" && next && next.do !== "wait" && row.claimed_at && deps.now() - Date.parse(row.claimed_at) > STALE_MS;
    // A check or an edit costs cents and the clips are safe, so that waits for a person instead of ending the film.
    if (stopped && next.do === "check") { await save(deps, row.id, { claimed_at: null, shots: row.shots.map((item) => (item.id === next.shot.id ? { ...item, error: "outcome_unknown" } : item)) }); return { stage: "film", waiting: false, paused: true }; }
    if (stopped && next.do === "judge") { await save(deps, row.id, { claimed_at: null, edit: { ...(row.edit ?? newEdit([])), error: "outcome_unknown" } }); return { stage: "film", waiting: false, paused: true }; }
    if (stopped) { await save(deps, row.id, { stage: "uncertain", error_code: "outcome_unknown", claimed_at: null, finished_at: now() }); return { stage: "uncertain", waiting: false }; }
    return { stage: row.stage, waiting: true };
  }
  const sent: LabRequest[] = [], record: LabRecorder = (request) => { sent.push({ ...request, ...(/^[0-9a-f]{7,40}$/.test(deps.env.VOOM_BUILD_COMMIT ?? "") ? { build: deps.env.VOOM_BUILD_COMMIT } : {}) }); };
  let patch: Record<string, unknown> & { stage?: StudioStage };
  try { patch = row.stage === "direct" ? await directing(deps, row, record) : row.stage === "review" ? await reviewing(deps, row, record) : next!.do === "judge" ? await judging(deps, row, record) : next!.do === "check" ? await checking(deps, row, next!.shot, record) : await filming(deps, row, (next as { shot: ShotState }).shot, record); }
  catch (reason) {
    // Someone pressed stop before this step sent anything: it is let go, and goes on when the Studio does.
    if (reason instanceof StudioFailure && reason.code === "paused" && !sent.length) { await save(deps, row.id, { claimed_at: null }); return { stage: row.stage, waiting: true }; }
    if (reason instanceof StudioFailure) throw reason;
    // Turned away for being busy costs nothing. The film keeps everything it has and goes on in a moment.
    if ((reason instanceof AiError && reason.code === "rate_limited") || tooBusy(reason) || (heldByOthers(reason) && mayWait(row.requests))) { await save(deps, row.id, { claimed_at: null, requests: [...row.requests, ...sent] }); return { stage: row.stage, waiting: true }; }
    patch = { stage: row.stage === "film" && row.mode === "paid" && unknownOutcome(reason) ? "uncertain" : "failed", error_code: codeOf(reason) };
  }
  const requests = (patch.requests as LabRequest[] | undefined) ?? [...row.requests, ...sent], stated = requests.map((request) => request.usd).filter((usd): usd is number => typeof usd === "number"), stage = patch.stage ?? row.stage;
  await save(deps, row.id, { ...patch, requests, ...(stated.length ? { reported_usd: Number(stated.reduce((a, b) => a + b, 0).toFixed(4)) } : {}), claimed_at: null, ...(["ready", "failed", "uncertain"].includes(stage) ? { finished_at: now() } : {}) });
  const later = { ...row, ...patch, stage } as StudioRow, need = needFrom(later);
  return { stage, waiting: resting || (stage === "film" && nextStep(later).do === "wait"), ...(isPaused(later) ? { paused: true } : {}), ...(need ? { needs: need } : {}) };
}

async function directing(deps: StudioDeps, row: StudioRow, record: LabRecorder) {
  const brief = briefOf(row)!, recent = await recentFor(deps, row.brief_key, row.id, row.mode === "paid" ? "paid" : undefined);
  const hold = row.mode === "paid" ? await reserve(deps, row.id, "director", RESERVE.director) : null;
  if (row.mode === "paid" && !hold) return { stage: "failed" as const, error_code: "budget_reached" };
  const ai = row.mode === "paid" ? deps.director(under(record, hold)) : simulatedDirector(brief, row.wish.register, recent);
  const direction = await directStep(ai, brief, row.wish, row.mode === "paid" ? recent : [], row.direction ?? START);
  if (!direction.done) return { direction };
  const { production } = direction.best!, shots: ShotState[] = production.shots.map((item) => ({ id: item.id, stage: "opening" }));
  if (tooManyClips(production, row.wish).length) return { direction, stage: "failed" as const, error_code: "too_many_clips" };
  if (!shots.length && bindingProblems(production, brief).length) return { direction, stage: "failed" as const, error_code: "product_rule" };
  return { direction, signature: signature(production), shots, stage: shots.length || row.owner_user_id ? "plan" as const : "review" as const };
}

async function filming(deps: StudioDeps, row: StudioRow, state: ShotState, record: LabRecorder): Promise<Record<string, unknown> & { stage?: StudioStage }> {
  const brief = briefOf(row)!, production = row.direction!.best!.production as Production, change = (patch: Partial<ShotState>) => row.shots.map((item) => (item.id === state.id ? { ...item, ...patch } : item));
  const finish = (shots: ShotState[]) => ({ shots, files: { ...row.files, clips: { ...row.files.clips, ...Object.fromEntries(shots.flatMap((item) => (item.clipPath ? [[item.id, item.clipPath]] : []))) } } });
  // A name of its own for each try: the same order sent twice is made once.
  const order = () => `voom-${row.id}-${state.id}-${row.requests.filter((request) => request.step === `film_${state.id}`).length + 1}`;
  const refused = (reason: unknown) => { if (waits(row, reason) || unknownOutcome(reason)) throw reason; return { shots: change(whyRefused(reason)) }; };
  if (row.mode === "simulated") {
    const sample = sampleNamed(production.title); // Footage that already exists. Nothing is filmed.
    return finish(row.shots.map((item) => ({ ...item, stage: "done", clipPath: `samples/${sample!.files.clips[item.id]}` })));
  }
  const shot = production.shots.find((item) => item.id === state.id)!, bucket = deps.admin.storage.from(STUDIO_BUCKET), over = { stage: "failed" as const, error_code: "budget_reached" };
  if (state.stage === "opening") {
    const product = shot.showsProduct && brief.assets.product ? await read(deps, brief.assets.product) : undefined;
    if (shot.showsProduct && !product) return { stage: "failed", error_code: "product_unreadable" };
    const cast = sameCast(shot, production.shots), castPath = cast && row.shots.find((item) => item.id === cast.shot.id)?.openingPath, person = castPath ? await read(deps, castPath) : null;
    if (cast && !person) return { stage: "failed", error_code: "cast_unreadable" };
    const hold = await reserve(deps, row.id, `opening_${shot.id}`, RESERVE.picture); if (!hold) return over;
    const prompt = openingPrompt(shot, brief, cast), note = timed(deps, under(record, hold), `opening_${shot.id}`, prompt); let made;
    try { made = await deps.makers().picture({ prompt, references: [product, person].filter((item) => item !== null && item !== undefined) }); } catch (reason) { note.refused(reason); return refused(reason); }
    note(made.reportedCostUsd, true);
    const seen = inspectImageBytes(made.bytes); if (!seen || !aspectMatches(seen.width, seen.height, "9:16")) return { stage: "failed", error_code: "invalid_picture" };
    const openingPath = `${folderOf(row)}/${shot.id}-opening.${seen.mimeType.split("/")[1]}`; await store(deps, openingPath, made.bytes, seen.mimeType);
    return { shots: change({ stage: "submit", openingPath }) };
  }
  if (state.stage === "submit") {
    const [frame, link] = await Promise.all([read(deps, state.openingPath!), bucket.createSignedUrl(state.openingPath!, 3600)]);
    if (!frame || link.error || !link.data) return { stage: "failed", error_code: "opening_unreadable" };
    const hold = await reserve(deps, row.id, `film_${shot.id}`, filmReserve(shot, row.video_choice)); if (!hold) return over;
    const extension = frame.mimeType === "image/png" ? "png" as const : frame.mimeType === "image/webp" ? "webp" as const : "jpg" as const, prompt = shotPrompt(shot, brief), note = timed(deps, under(record, hold), `film_${shot.id}`, prompt), sentAt = new Date(deps.now()).toISOString(); let job;
    try { job = await deps.makers().film({ prompt, shot, choice: row.video_choice, opening: { bytes: frame.bytes, mimeType: frame.mimeType, extension, name: `opening.${extension}`, url: link.data.signedUrl }, order: order() }); } catch (reason) { note.refused(reason); return refused(reason); }
    note(null, true); return { shots: change({ stage: "wait", jobId: job.providerJobId, pollingUrl: job.pollingUrl ?? null, sentAt }) };
  }
  let poll; try { poll = await deps.makers().poll(state.jobId!, state.pollingUrl ?? null); } catch { poll = { kind: "pending" as const }; }
  if (poll.kind === "pending") return deps.now() - Date.parse(state.sentAt!) > FILM_TIMEOUT_MS ? { stage: "uncertain", error_code: "video_timeout" } : { shots: row.shots };
  const cost = poll.reportedCostUsd, requests = row.requests.map((request) => (request.step !== `film_${shot.id}` || !request.ok ? request : { ...request, seconds: (deps.now() - Date.parse(request.at)) / 1000, ok: poll.kind === "complete", ...(typeof cost === "number" && cost >= 0 ? { usd: cost, costBasis: "stated_by_provider" as const } : {}) }));
  if (poll.kind === "failed") return { stage: "failed", error_code: "video_failed", requests };
  if (!inspectVideoBytes(poll.media.bytes)) return { stage: "failed", error_code: "invalid_video", requests };
  const clipPath = `${folderOf(row)}/${shot.id}.mp4`; await store(deps, clipPath, poll.media.bytes, "video/mp4");
  return { ...finish(change({ stage: "done", clipPath })), requests };
}

export const whyRefused = (reason: unknown) => ({ error: codeOf(reason), detail: reason instanceof MediaError ? (reason.diagnostic?.provider_message ?? "").slice(0, 300) : "" });
const newEdit = (why: string[]): EditState => ({ rounds: 0, why, lastVersion: null, problems: why, best: null, done: false });

/** Watches one finished clip beside the real product photo. A check that fails leaves the clip unusable, never assumed good. */
async function checking(deps: StudioDeps, row: StudioRow, state: ShotState, record: LabRecorder): Promise<Record<string, unknown>> {
  const brief = briefOf(row)!, plan = row.direction!.best!.production, shot = plan.shots.find((item) => item.id === state.id)!, change = (patch: Partial<ShotState>) => ({ shots: row.shots.map((item) => (item.id === state.id ? { ...item, ...patch } : item)) });
  if (row.mode === "simulated") { const review = recordedReview(state.clipPath!); return change(review ? { review } : { error: "not_checked" }); }
  const clip = await readBytes(deps, state.clipPath!), product = brief.assets.product ? await read(deps, brief.assets.product) : null;
  if (!clip || (brief.assets.product && !product)) return change({ error: "clip_unreadable" });
  const hold = await reserve(deps, row.id, `check_${shot.id}`, RESERVE.look); if (!hold) return change({ error: "budget_reached" });
  const prompt = lookRequest(shot, plan, brief), note = timed(deps, under(record, hold), `check_${shot.id}`, prompt);
  try {
    const { review, reportedCostUsd } = await deps.makers().look({ prompt, clip, seconds: shot.seconds, moments: mustShow(shot, plan), acts: soundActions(shot, plan), ...(product ? { product } : {}) }); note(reportedCostUsd, review !== null);
    // The length comes from the script, so a checker can't pass a clip by stopping early.
    return change(review ? { review: { ...review, seconds: shot.seconds } } : { error: "check_unreadable" });
  } catch (reason) { note.refused(reason); if (waits(row, reason)) throw reason; return change(unknownOutcome(reason) ? { error: "outcome_unknown" } : whyRefused(reason)); }
}

/** Decides whether the current cut may go out, and asks for a new one if it may not. */
async function judging(deps: StudioDeps, row: StudioRow, record: LabRecorder): Promise<Record<string, unknown> & { stage?: StudioStage }> {
  const brief = briefOf(row)!, plan = row.direction!.best!.production, reviews = reviewsOf(row);
  if (row.edit?.done && row.edit.best && !editProblems(row.edit.best.production, brief, reviews).length) return { stage: "review", signature: signature(row.edit.best.production) };
  const why = row.edit?.why ?? editProblems(plan, brief, reviews); if (!why.length) return { stage: "review" };
  const edit = row.edit ?? newEdit(why);
  const hold = row.mode === "paid" ? await reserve(deps, row.id, "edit", RESERVE.edit) : null;
  if (row.mode === "paid" && !hold) return { edit: { ...edit, error: "budget_reached" } };
  const recent = row.mode === "paid" ? await recentFor(deps, row.brief_key, row.id, "paid", plan.title) : [];
  try { return { edit: await editStep(row.mode === "paid" ? deps.director(under(record, hold)) : simulatedEditor(plan.title), brief, row.wish, recent, plan, reviews, edit) }; }
  catch (reason) { if (comesBack(row, reason)) throw reason; return { edit: { ...edit, error: codeOf(reason) } }; }
}

/** Watches the finished film, has it corrected, and lets it go only when nothing that matters is left. */
async function reviewing(deps: StudioDeps, row: StudioRow, record: LabRecorder): Promise<Record<string, unknown> & { stage?: StudioStage }> {
  const brief = briefOf(row)!, state = row.final ?? FIRST_LOOK, cut = finalCut(row)!, next: FinalNext = finalNext(state), paid = row.mode === "paid";
  if (next === "watch") {
    const film = state.film!;
    if (!paid) return { final: { ...state, report: recordedReport(cut, state.version) } };
    const bytes = await readBytes(deps, film.path), product = brief.assets.product ? await read(deps, brief.assets.product) : null;
    // What was measured has to be the file that is watched, to the last byte.
    if (!bytes || (brief.assets.product && !product) || (film.sha256 && createHash("sha256").update(bytes).digest("hex") !== film.sha256)) return { final: { ...state, error: "film_unreadable" } };
    const hold = await reserve(deps, row.id, "watch_film", RESERVE.watch); if (!hold) return { final: { ...state, error: "budget_reached" } };
    const prompt = finalRequest(cut, brief, film.movement, film.sound), note = timed(deps, under(record, hold), "watch_film", prompt);
    try { const { report, reportedCostUsd } = await deps.makers().watch({ prompt, film: bytes, seconds: film.seconds, drawn: drawingsAsked(cut), cues: film.sound?.cues ?? [], ...(product ? { product } : {}) }); note(reportedCostUsd, report !== null); return { final: report ? { ...state, report: withMeasured(report, cut, film.movement) } : { ...state, error: "check_unreadable" } }; }
    catch (reason) { note.refused(reason); if (waits(row, reason)) throw reason; return { final: { ...state, ...(unknownOutcome(reason) ? { error: "outcome_unknown" } : whyRefused(reason)) } }; }
  }
  if (next === "fix") {
    const report = state.report!, why = report.faults.map((fault) => faultLine(fault, cut)), fix = state.fix ?? newEdit(why), spent = spentOn(state), count = (fixes: number) => (report.by === "checks" ? { checks: { fixes, tries: spent.tries + 1 } } : { fixes, tries: spent.tries + 1 });
    const hold = paid ? await reserve(deps, row.id, "fix", RESERVE.edit) : null; if (paid && !hold) return { final: { ...state, error: "budget_reached" } };
    const recent = paid ? await recentFor(deps, row.brief_key, row.id, "paid", cut.title) : [], reviews = reviewsOf(row); let made: EditState;
    try { made = await editStep(paid ? deps.director(under(record, hold)) : simulatedFixer(cut), brief, row.wish, recent, cut, reviews, fix, true); }
    catch (reason) { if (comesBack(row, reason)) throw reason; return { final: { ...state, error: codeOf(reason) } }; }
    if (!made.done) return { final: { ...state, ...count(spent.fixes), fix: made } };
    return { edit: { ...(row.edit ?? newEdit([])), best: made.best, problems: [], done: true }, final: { ...state, version: state.version + 1, film: null, report: null, fix: null, ...count(spent.fixes + 1), history: [...state.history, { version: state.version, report, production: cut }] } };
  }
  const best = bestVersion(state, cut)!; if (musts(best.report)) return {};
  if (editProblems(best.production, brief, reviewsOf(row)).length) return { final: { ...state, error: "cut_not_allowed" } };
  // If a correction made things worse, the better version goes out.
  return { stage: "ready", signature: signature(best.production), final: { ...state, report: best.report }, ...(best.production === cut ? {} : { edit: { ...(row.edit ?? newEdit([])), best: { production: best.production, problems: [] }, done: true } }) };
}

export const copyPath = (row: Pick<StudioRow, "id" | "owner_user_id">, version: number) => `${folderOf(row)}/review-${version}.mp4`, COPY_LIMIT = 12_000_000;
/** A one-time address the page may put the small copy at. Only for the version that is waiting to be watched. */
export async function copyAddress(deps: StudioDeps, input: { id: string; version: unknown }): Promise<string> {
  const row = existsHere(deps) ? await readProduction(deps.admin, input.id, deps.owner) : null;
  if (!row || needFrom(row) !== "render" || input.version !== (row.final ?? FIRST_LOOK).version) throw new StudioFailure("invalid");
  const { data, error } = await deps.admin.storage.from(STUDIO_BUCKET).createSignedUploadUrl(copyPath(row, input.version as number), { upsert: true });
  if (error || !data) throw new StudioFailure("unavailable"); return data.signedUrl;
}
/** Takes what the page measured or made. It is checked here again; nothing the page says can make a film ready. */
export async function handIn(deps: StudioDeps, input: { id: string; version?: unknown; heard?: unknown; sound?: unknown; problems?: unknown }, /** From our own server only, never from a page. */ movement?: Movement[], facts?: SoundFacts): Promise<void> {
  const row = existsHere(deps) ? await readProduction(deps.admin, input.id, deps.owner) : null, need = row && !row.claimed_at ? needFrom(row) : null; if (!row || !need) throw new StudioFailure("invalid");
  let patch: Record<string, unknown>;
  if (need === "listen") {
    const heard = (typeof input.heard === "object" && input.heard !== null ? input.heard : {}) as Record<string, unknown>, plan = row.direction!.best!.production;
    const runs = (id: string) => { const list = Array.isArray(heard[id]) ? (heard[id] as unknown[]).slice(0, 20) : null, long = plan.shots.find((shot) => shot.id === id)!.seconds; if (!list) throw new StudioFailure("invalid"); return list.map((item) => { const { start, end } = (item ?? {}) as { start?: unknown; end?: unknown }; if (typeof start !== "number" || typeof end !== "number" || !(start >= 0 && end > start && end <= long + 0.5)) throw new StudioFailure("invalid"); return { start, end }; }); };
    const given = (typeof input.sound === "object" && input.sound !== null ? input.sound : {}) as Record<string, unknown>, spans = (id: string): Span[] | undefined => { const list = given[id]; if (!Array.isArray(list)) return undefined; return list.slice(0, 40).map((item) => { const { from, to } = (item ?? {}) as { from?: unknown; to?: unknown }; if (typeof from !== "number" || typeof to !== "number" || !(from >= 0 && to >= from && to <= 60)) throw new StudioFailure("invalid"); return { from, to }; }); };
    patch = { shots: row.shots.map((shot) => { const sound = spans(shot.id); return { ...shot, heard: runs(shot.id), ...(sound ? { sound } : {}) }; }) };
  } else {
    const state = row.final ?? FIRST_LOOK; if (input.version !== state.version) throw new StudioFailure("invalid");
    const problems = Array.isArray(input.problems) ? input.problems.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 20) : [];
    if (problems.length) patch = { final: { ...state, report: reportFromChecks(problems) } };
    else {
      const path = copyPath(row, state.version), film = await readBytes(deps, path), seconds = film ? movieSeconds(film) : null, long = finalCut(row)!.scenes.reduce((sum, scene) => sum + scene.seconds, 0);
      if (!film || film.length > COPY_LIMIT || !inspectVideoBytes(film) || !seconds || seconds > 60 || Math.abs(seconds - long) > Math.max(2, long * 0.35) || !slowPictures(film, FILM_SLOW)) throw new StudioFailure("invalid");
      patch = { final: { ...state, film: { path, seconds, ...(movement ? { sha256: createHash("sha256").update(film).digest("hex"), movement } : {}), ...(facts ? { sound: facts } : {}) } } };
    }
  }
  if (rows(await deps.admin.from("creative_studio_productions").update(patch).eq("id", row.id).eq("stage", row.stage).is("claimed_at", null).select("id")).length !== 1) throw new StudioFailure("invalid");
}

export function timed(deps: StudioDeps, record: LabRecorder, step: string, prompt: string) {
  const started = deps.now();
  const note = (usd: number | null | undefined, ok: boolean, refused?: string, free = false, held?: LabRequest["held"]) => record({ step, at: new Date(started).toISOString(), seconds: (deps.now() - started) / 1000, ok, usd: free ? 0 : typeof usd === "number" && usd >= 0 ? usd : null, ...(held ? { held } : {}), costBasis: free ? "not_charged" : typeof usd === "number" && usd >= 0 ? "stated_by_provider" : "unknown", ...(refused ? { refused } : {}), sent: { prompt } });
  return Object.assign(note, { refused: (reason: unknown, why?: string) => note(reason instanceof MediaError ? reason.reportedCostUsd : null, false, why, reason instanceof MediaError && reason.reportedCostUsd === null && FREE.includes(reason.code), heldByOthers(reason) ? { wait: askedToWait(reason) } : undefined) });
}
async function claim(deps: StudioDeps, row: StudioRow, repeatable: boolean) {
  let query = deps.admin.from("creative_studio_productions").update({ claimed_at: new Date(deps.now()).toISOString() }).eq("id", row.id).eq("stage", row.stage);
  const stale = row.claimed_at !== null && deps.now() - Date.parse(row.claimed_at) > STALE_MS;
  query = stale && (repeatable || row.mode === "simulated") ? query.eq("claimed_at", row.claimed_at) : query.is("claimed_at", null);
  return rows(await query.select("id")).length === 1;
}
async function save(deps: StudioDeps, id: string, patch: Record<string, unknown>) { if (rows(await deps.admin.from("creative_studio_productions").update(patch).eq("id", id).select("id")).length !== 1) throw new StudioFailure("unavailable"); }
/** Sets the most one request can cost aside before it is sent. Null means the budget can't cover it. */
export async function reserve(deps: StudioDeps, id: string, step: string, usd: number): Promise<string | null> {
  const { data, error } = await deps.admin.rpc("creative_studio_hold_spend", { p_production: id, p_step: step, p_usd: usd });
  if (error) throw new StudioFailure(error.message?.includes("creative_studio_stopped") ? "paused" : "unavailable"); return typeof data === "string" ? data : null;
}
/** Marks each request with the amount set aside for it. The database settles that amount when the request is saved with its cost. */
export const under = (record: LabRecorder, hold: string | null): LabRecorder => (request) => record(hold ? { ...request, hold } : request);
/** Turned away before anything ran, so nothing was charged. A provider that looked at a request and refused it may still charge. */
const FREE = ["not_configured", "unsupported_input", "rate_limited", "insufficient_credits"];
export async function store(deps: StudioDeps, path: string, bytes: Uint8Array, contentType: string) { const { error } = await deps.admin.storage.from(STUDIO_BUCKET).upload(path, bytes, { contentType, upsert: false }); if (error) throw new Error("not_stored"); }
export async function readBytes(deps: Pick<StudioDeps, "admin">, path: string) { const { data, error } = await deps.admin.storage.from(STUDIO_BUCKET).download(path); return error || !data ? null : new Uint8Array(await data.arrayBuffer()); }
async function read(deps: StudioDeps, path: string): Promise<{ bytes: Uint8Array; mimeType: "image/jpeg" | "image/png" | "image/webp" } | null> {
  const bytes = await readBytes(deps, path), seen = bytes && inspectImageBytes(bytes); return seen ? { bytes, mimeType: seen.mimeType as "image/jpeg" } : null;
}
const tooBusy = (reason: unknown) => reason instanceof MediaError && reason.code === "rate_limited" && !reason.reportedCostUsd;
/** Being busy is waited out, but not for ever: after this many free refusals the film ends and the credits go back. */
const MOST_WAITS = 60, waits = (row: Pick<StudioRow, "requests">, reason: unknown) => (heldByOthers(reason) ? mayWait(row.requests) : tooBusy(reason)) && row.requests.filter((request) => request.costBasis === "not_charged").length < MOST_WAITS;
/** The same for the director, whose own client already waits a little before it gives up. */
const comesBack = (row: Pick<StudioRow, "requests">, reason: unknown) => reason instanceof AiError && (reason.code === "rate_limited" || (heldByOthers(reason) && mayWait(row.requests)));
function unknownOutcome(reason: unknown) { return !(reason instanceof MediaError) || !["not_configured", "rejected", "rate_limited", "insufficient_credits", "unsupported_input"].includes(reason.code); }
function codeOf(reason: unknown) { const code = refusedForMoney(reason) ? heldByOthers(reason) ? "credits_held" : "insufficient_credits" : reason instanceof AiError || reason instanceof MediaError || reason instanceof DirectionError ? reason.code : reason instanceof Error ? reason.message : ""; return /^[a-z][a-z0-9_]{1,63}$/.test(code) ? code : "unexpected"; }

/** Short links to this production's own files, for the page that plays and exports it. */
export async function productionLinks(admin: SupabaseClient, files: StudioRow["files"]) {
  const link = async (path: string) => { const { data, error } = await admin.storage.from(STUDIO_BUCKET).createSignedUrl(path, 3600); if (error || !data) throw new StudioFailure("unavailable"); return data.signedUrl; };
  const each = async (list: Record<string, string> = {}) => Object.fromEntries(await Promise.all(Object.entries(list).map(async ([id, path]) => [id, await link(path)] as const))), [clips, photos] = await Promise.all([each(files.clips), each(files.photos)]);
  return { ...(files.product ? { product: await link(files.product) } : {}), ...(files.logo ? { logo: await link(files.logo) } : {}), photos, clips };
}
