/**
 * MARA's last look at the finished film, before anyone else sees it.
 *
 * Everything before this checks parts. This watches and listens to the whole
 * film the way a customer would. A fault goes back to the director, who
 * corrects it with what already exists, and the new version is watched again.
 * An area nobody answered for counts as not checked, and nothing unchecked goes out.
 */
import { z } from "zod";
import type { StudioBrief } from "./briefs.ts";
import type { EditState } from "./director.ts";
import { timeline, type Production } from "./language.ts";
import { drawnThings } from "./layout.ts";
import type { SoundFacts } from "./listen.ts";
import type { Movement } from "./movement.ts";

export const AREAS = ["product", "words", "story", "sound", "picture", "brand"] as const;
export type Area = (typeof AREAS)[number];
export const AREA_NAMES: Record<Area, string> = { product: "Product accuracy and visibility", words: "Text readability and placement", story: "Storytelling and continuity", sound: "Dialogue timing and sound", picture: "Visual defects, cropping and overlaps", brand: "Brand and marketing quality" };
export interface FilmFault { area: Area; from: number; to: number; what: string; /** The film can't go out with it. */ must: boolean; fix: string; /** It says that something doesn't move, which can be measured. */ frozen?: boolean }
export interface FilmReport { /** "checks" cost nothing and were made by code; "watched" is the reviewer. */ by: "checks" | "watched"; areas: Partial<Record<Area, { ok: boolean; note: string }>>; faults: FilmFault[]; /** What was claimed about movement and measured to be otherwise. Kept for the record. */ disputed?: FilmFault[] }
export interface FinalState {
  version: number; film: { path: string; seconds: number; /** The exact file that was measured and is watched. */ sha256?: string; movement?: Movement[]; sound?: SoundFacts } | null; report: FilmReport | null;
  /** The correction being worked on, and how many were made and tried. */
  fix: EditState | null; fixes: number; tries: number;
  /** The same for faults Voom's own checks found before anyone watched. They never use up what the reviewer's faults need. */
  checks?: { fixes: number; tries: number };
  history: { version: number; report: FilmReport; production: Production }[]; error?: string; detail?: string;
}
export const FIRST_LOOK: FinalState = { version: 1, film: null, report: null, fix: null, fixes: 0, tries: 0, checks: { fixes: 0, tries: 0 }, history: [] };
/** Which of the two counts a report belongs to. */
export const spentOn = (state: FinalState) => (state.report?.by === "checks" ? state.checks ?? { fixes: 0, tries: 0 } : { fixes: state.fixes, tries: state.tries });
export const MAX_FIXES = 2, MAX_TRIES = 2;
/** The reviewer gets the pictures this many times slower, so a one-frame fault stays on screen. */
export const FILM_SLOW = 4;

export const musts = (report: FilmReport | null) => report?.faults.filter((fault) => fault.must).length ?? 0;
export type FinalNext = "render" | "watch" | "fix" | "settle";
export function finalNext(state: FinalState): FinalNext {
  if (!state.report) return state.film ? "watch" : "render";
  // The first time, even small things are put right. After that only what must be is worth another version.
  const wanted = musts(state.report) > 0 || (state.report.faults.length > 0 && state.fixes === 0), spent = spentOn(state);
  return wanted && spent.fixes < MAX_FIXES && spent.tries < MAX_TRIES ? "fix" : "settle";
}
/** The best version that was looked at: fewest faults that matter, then fewest at all, then the latest. */
export function bestVersion(state: FinalState, now: Production): { production: Production; report: FilmReport } | null {
  const all = [...state.history, ...(state.report ? [{ version: state.version, report: state.report, production: now }] : [])];
  return all.sort((a, b) => musts(a.report) - musts(b.report) || a.report.faults.length - b.report.faults.length || b.version - a.version)[0] ?? null;
}

const sceneAt = (production: Production, at: number) => Math.max(1, timeline(production).findLastIndex(({ start }) => at >= start - 0.02) + 1);
export const faultLine = (fault: FilmFault, production: Production) => `${fault.to > fault.from ? `Scene ${sceneAt(production, fault.from)}, ${fault.from.toFixed(1)}–${fault.to.toFixed(1)} s. ` : ""}${fault.what}${fault.fix ? ` ${fault.fix}` : ""}`;

/** Steps that skip a number make a viewer think they missed something. */
export function countProblems(production: Production): string[] {
  const numbers = production.scenes.flatMap((scene, index) => { const found = scene.layers.flatMap((item) => { const number = item.kind === "text" ? item.text.replace(/\*/g, "").match(/^\s*(?:step\s+|no\.?\s*)?(\d{1,2})(?:[.):]?\s*$|[.):]\s+\D|\s{2,}\D|\n\D)/i) : null; return number ? [Number(number[1])] : []; }); return found.length === 1 ? [{ number: found[0], scene: index + 1 }] : []; });
  if (numbers.length < 3 || numbers[0].number !== 1 || !numbers.every((item, i) => i === 0 || item.number >= numbers[i - 1].number)) return [];
  const gap = numbers.findIndex((item, i) => i > 0 && item.number > numbers[i - 1].number + 1);
  return gap < 0 ? [] : [`The numbers on screen go ${[...new Set(numbers.map((item) => item.number))].join(", ")}. Scene ${numbers[gap].scene} jumps from ${numbers[gap - 1].number} to ${numbers[gap].number}. Number every step in order, or none.`];
}

/** Which of the six areas a problem found by code belongs to. */
export function reportFromChecks(problems: readonly string[]): FilmReport {
  const areaOf = (text: string): Area => (/words hidden|covers or touches|number|read|"[^"]+" (?:sits|runs off|is gone)/i.test(text) ? "words" : /product|bottle|lid|lettering/i.test(text) ? "product" : /said|hear|quiet|saying|voice|sound|music|ambience/i.test(text) ? "sound" : /was meant to show/i.test(text) ? "story" : "picture");
  const faults = problems.slice(0, 20).map((what): FilmFault => ({ area: areaOf(what), from: 0, to: 0, what: what.slice(0, 300), must: true, fix: "" }));
  return { by: "checks", areas: Object.fromEntries([...new Set(faults.map((fault) => fault.area))].map((area) => [area, { ok: false, note: "" }])), faults };
}

export const FINAL_PROMPT = `You run quality for an advertising agency. This film goes to the client next, and then to their customers. You didn't make it. Watch it from start to end, listen to it, and say what a careful viewer would notice. Be exact and fair: a fault you can't point to on screen isn't a fault, and a choice you would have made differently isn't one either.

You get the film twice. Video 1 is its pictures, ${FILM_SLOW} times slower and silent, so a fault that lasts a blink stays on screen. Video 2 is the film itself, with its sound. If a picture of the client's real product is attached, compare every appearance with it. scenes says what each scene is for and when; trust your eyes over it.

CHECK ALL SIX AREAS
- product: shape, lid, handle, parts, colour and lettering match the real one every time it appears, including while it moves; it is not cut off, hidden or too small to recognise when it matters; at least once it is clearly seen whole. It belongs where it is shown: a believable size against the hands and things near it, lit like the rest of the picture, resting on what it stands or lies on. Something that looks cut out and stuck onto footage must be put right. Beside drawn things, compare it with the largest one: a product that looks like a toy next to an everyday object must be put right, unless the size is plainly the joke. Follow every pointer to its end: it must touch the part it names, not empty space beside it.
- words: the most important line in a scene is plainly the most prominent; every line can be read in the time it has on a phone; nothing is cramped, tiny, faint, cut off, over a face, across someone's body where there was room beside them, over the product, over other words or under the app's own buttons (top 8%, bottom 19%, right edge); spelling.
- story: a stranger understands it the first time; each scene follows from the last; objects stay in the state they were left in (which way up, open or closed, where they are, what someone is holding); counts and steps don't skip; the ending pays off the opening; nobody turns away or stops while their line or their moment is still running.
- sound: every spoken line is whole, natural and in step with the lips when the speaker is seen; words on screen match what is said; the voice is easy to hear over music and effects; no clicks, sudden jumps, or dead air that isn't deliberate. Report only what you really hear: never say that a sound is there because the picture or the scene suggests it.
- picture: a head cut off by the edge of the picture or of a panel, unless it is plainly a close-up; a body or object cropped so that a scene's subject is squeezed to the edge or out of view; missing or frozen scenes, black or empty areas that look like a mistake, hard edges, stretched or blurry things, extra fingers or objects, things that appear, vanish or overlap wrongly; a sudden darkening of the same footage between scenes; drawings a stranger couldn't name.
- brand: it sounds and looks like this client and obeys mustAvoid and bannedWords; says only what the facts allow; it would stop someone scrolling, makes the product wanted, and tells them who it is and what to do.

Movement was measured on this very file before you got it. In scenes, footage says "plays" where the clip runs as it should and "plays, but hardly anything moves in it" where the client's own footage is that quiet: neither is frozen, however still it looks to you. If a livelier part would be better, say so with must false. "no footage" is a scene made of type, drawings or photos, which stand still on purpose.

SOUND
measuredSound was taken from this very file: silentAt lists every stretch with nothing to hear. Nothing can be heard there, so a note that describes a sound in it is wrong. A film may be quiet, or have no music or talking; that is only a fault when it feels like a mistake.
sounds lists, by number, the moments a viewer has to hear something. For each one listen to the film first and write what it sounds like, in soundsLike. Only then read meantToBeHeard, near the end of the request. right is true only if it could really be taken for that, comes at the moment its cause is seen, and is neither drowned nor harsh. If it is meant to be quiet, right means that the quiet feels deliberate.

DRAWINGS
drawings lists each thing that was drawn, by number, with when and roughly where it is on screen. For each one look at the film first and write what a stranger with no script would call it, in looksLike. Only then read meantToBe, at the end of the request. clear is true only if the two are the same thing, or if words beside it on screen say what it is. A vague shape is not clear.

must is true when the client would send it back or a viewer would notice something wrong. must is false for something that would only make it better.

Return JSON: { areas:[{area, ok, note}], faults:[{area, clock, from, to, what, must, fix, frozen}], drawings:[{number, looksLike, clear}], sounds:[{number, soundsLike, right}], ready, why }
- areas: exactly one entry for each of product, words, story, sound, picture, brand. note: one plain sentence on what you saw or heard.
- faults: clock is "slow" when from and to are seconds in video 1, "real" when they are seconds in video 2. what: what is wrong, concretely. fix: how to put it right using only what exists: the clips already filmed, the client's real photos, drawings, type, sound and the order and length of scenes. Never suggest filming or generating anything.
- frozen: true only if this fault is that something doesn't move. Put any other fault in its own entry.
- drawings: exactly one entry for each number in the request, or an empty list if there are none.
- sounds: exactly one entry for each number in the request, or an empty list if there are none.
- ready: true only if you would put your own name on it. why: one sentence.
Return the JSON object only.`;

const PLAYS = { moves: "plays", still: "plays, but hardly anything moves in it" } as Record<string, string>;
const PLACE = (at: number, whole: number, names: readonly [string, string, string]) => names[at < whole * 0.38 ? 0 : at > whole * 0.62 ? 2 : 1];
/** What the reviewer is asked to name: each drawn thing once, in the scene where it is smallest and hardest to make out. */
export const drawingsAsked = (production: Production) => { const once = new Map<string, ReturnType<typeof drawnThings>[number]>(); for (const thing of drawnThings(production)) { const key = thing.shows.toLowerCase(), old = once.get(key); if (!old || thing.size < old.size) once.set(key, thing); } return [...once.values()].sort((a, b) => a.from - b.from).slice(0, 12); };
export function finalRequest(production: Production, brief: StudioBrief, movement?: readonly Movement[], sound?: SoundFacts): string {
  const drawn = drawingsAsked(production);
  return JSON.stringify({
    client: { ...brief.business, description: brief.business.description.slice(0, 800) }, products: brief.products.slice(0, 20), ...(brief.brandKit ? { brandKit: brief.brandKit } : {}), productPictureAttached: Boolean(brief.assets.product), idea: production.idea, style: production.register,
    scenes: timeline(production).map(({ scene, start, end }, index) => ({
      scene: index + 1, from: Number(start.toFixed(2)), to: Number(end.toFixed(2)), isFor: scene.job,
      words: scene.layers.flatMap((item) => (item.kind === "text" ? [item.text.replace(/[*]/g, "").replace(/\n/g, " ")] : [])), said: scene.layers.flatMap((item) => (item.kind === "clip" ? item.lines : [])),
      ...(movement ? { footage: movement.filter((one) => one.scene === index + 1).map((one) => PLAYS[one.state] ?? "not measured").join("; ") || (scene.layers.some((item) => item.kind === "clip" && item.seen) ? "not measured" : "no footage") } : {}),
      madeOf: [...new Set(scene.layers.flatMap((item) => (item.kind === "clip" ? (item.seen ? [item.clip.startsWith("own_") ? "the client's own clip" : "filmed clip"] : ["voice only"]) : item.kind === "picture" ? [`real ${item.asset} photo`] : item.kind === "drawing" ? ["drawing"] : [])))],
    })),
    ...(sound ? { measuredSound: { silentAt: sound.silent.map((one) => ({ from: one.from, to: one.to })) }, sounds: sound.cues.map((cue, index) => ({ number: index + 1, from: Number(cue.from.toFixed(1)), to: Number(cue.to.toFixed(1)) })) } : {}),
    drawings: drawn.map(({ from, to, box }, index) => ({ number: index + 1, from: Number(from.toFixed(1)), to: Number(to.toFixed(1)), where: `${PLACE(box[1] + box[3] / 2, 178, ["top", "middle", "bottom"])}, ${PLACE(box[0] + box[2] / 2, 100, ["left", "centre", "right"])}` })),
    meantToBe: drawn.map(({ shows }, index) => ({ number: index + 1, meantToBe: shows })),
    ...(sound?.cues.length ? { meantToBeHeard: sound.cues.map((cue, index) => ({ number: index + 1, meantToBe: cue.by === "quiet" ? `quiet: ${cue.what}` : cue.what })) } : {}),
  });
}

const answerSchema = z.object({
  areas: z.array(z.object({ area: z.enum(AREAS), ok: z.boolean(), note: z.string().nullish() })).max(20),
  faults: z.array(z.object({ area: z.enum(AREAS), clock: z.enum(["slow", "real"]).default("slow"), from: z.number().min(0).max(400), to: z.number().min(0).max(400), what: z.string().min(3), must: z.boolean(), fix: z.string().nullish(), frozen: z.boolean().nullish() })).max(60),
  drawings: z.array(z.object({ number: z.number().int(), looksLike: z.string().nullish(), clear: z.boolean() })).max(40).nullish(),
  sounds: z.array(z.object({ number: z.number().int(), soundsLike: z.string().nullish(), right: z.boolean() })).max(100).nullish(),
  ready: z.boolean(), why: z.string().nullish(),
});
export function readReport(raw: unknown, seconds: number, drawn: readonly Pick<ReturnType<typeof drawnThings>[number], "shows" | "from" | "to">[] = [], cues: SoundFacts["cues"] = []): FilmReport | null {
  const parsed = answerSchema.safeParse(raw); if (!parsed.success) return null;
  const { areas, ready, why } = parsed.data, clamp = (value: number) => Number(Math.min(seconds, Math.max(0, value)).toFixed(2));
  // Every area has to be answered for. One left out means the film wasn't really checked.
  if (AREAS.some((area) => !areas.some((item) => item.area === area))) return null;
  const faults = parsed.data.faults.map((fault): FilmFault => { const scale = fault.clock === "slow" ? 1 / FILM_SLOW : 1, a = clamp(fault.from * scale), b = clamp(fault.to * scale); return { area: fault.area, from: Math.min(a, b), to: Math.max(a, b, Math.min(seconds, a + 0.1)), what: fault.what.slice(0, 300), must: fault.must, fix: (fault.fix ?? "").slice(0, 300), ...(fault.frozen ? { frozen: true } : {}) }; });
  // A drawing nobody can name is a fault even when the reviewer forgot to list it as one. The things it skipped are left to its own faults.
  if (drawn.length && !parsed.data.drawings) return null;
  drawn.forEach((thing, index) => { const seen = parsed.data.drawings?.find((item) => item.number === index + 1); if (seen && !seen.clear) faults.push({ area: "picture", from: clamp(thing.from), to: clamp(thing.to), what: `The drawing of ${thing.shows} can't be recognised${seen.looksLike ? `. It looks like ${seen.looksLike}` : ""}.`.slice(0, 300), must: true, fix: "Draw it larger and plainer with the features that give it away, name it on screen, or leave it out." }); });
  // The same for a sound nobody can hear as what it is meant to be.
  if (cues.length && !parsed.data.sounds) return null;
  cues.forEach((cue, index) => { const heard = parsed.data.sounds?.find((item) => item.number === index + 1); if (heard && !heard.right) faults.push({ area: "sound", from: clamp(cue.from), to: clamp(cue.to), what: `${cue.by === "quiet" ? `The quiet ("${cue.what}") doesn't feel meant` : `"${cue.what}" can't be heard as that`}${heard.soundsLike ? `. It sounds like ${heard.soundsLike}` : ""}.`.slice(0, 300), must: true, fix: "Place or choose the sound again, change how loud it is, or tell the scene without it." }); });
  // An area marked wrong without a fault, or a film not ready without a reason to fix, still has to be put right.
  for (const item of areas) if (!item.ok && !faults.some((fault) => fault.area === item.area)) faults.push({ area: item.area, from: 0, to: 0, what: (item.note || `${AREA_NAMES[item.area]} isn't right.`).slice(0, 300), must: true, fix: "" });
  if (!ready && !faults.some((fault) => fault.must)) faults.push({ area: "brand", from: 0, to: 0, what: (why || "It isn't good enough to go out yet.").slice(0, 300), must: true, fix: "" });
  return { by: "watched", faults: faults.sort((a, b) => Number(b.must) - Number(a.must) || a.from - b.from).slice(0, 24), areas: Object.fromEntries(AREAS.map((area) => { const all = areas.filter((item) => item.area === area); return [area, { ok: all.every((item) => item.ok) && !faults.some((fault) => fault.area === area && fault.must), note: (all[0].note ?? "").slice(0, 300) }]; })) };
}
