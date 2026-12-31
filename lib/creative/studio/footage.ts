/**
 * What is really in each clip, and whether this edit may use it.
 *
 * A clip is looked at once, against the owner's product photo and the script.
 * Anything not clearly right counts as wrong: a moment nobody vouched for can't
 * be shown. The sound of a clip may still be used where its picture can't.
 */
import { z } from "zod";
import { timeline, type ClipLayer, type Production, type Scene } from "./language.ts";
import { clipBox, type Box, type Facts, type Seen } from "./layout.ts";

const at = z.number().min(0).max(60), box = z.tuple([z.number(), z.number(), z.number(), z.number()]).transform((b): Box => { const x = Math.min(100, Math.max(0, b[0])), y = Math.min(100, Math.max(0, b[1])); return [x, y, Math.min(100 - x, Math.max(0, b[2])), Math.min(100 - y, Math.max(0, b[3]))]; });
export const reviewSchema = z.object({
  seconds: at,
  /** Whole heads, hair included. */
  faces: z.array(z.object({ from: at, to: at, box })).max(120),
  product: z.array(z.object({ from: at, to: at, state: z.enum(["right", "wrong", "unsure", "absent"]), box: box.nullish(), why: z.string().max(400).nullish() })).max(120),
  /** Things that couldn't happen: a hand with six fingers, a bag that fades in. */
  glitches: z.array(z.object({ from: at, to: at, what: z.string().max(300), box: box.nullish() })).max(40),
  /** Where an owner's own clip shows something their brand rules never allow. Clips checked before this existed have none noted. */
  breaks: z.array(z.object({ from: at, to: at, rule: z.string().max(300), box: box.nullish() })).max(40).optional(),
  said: z.array(z.object({ line: z.string().max(200), from: at, to: at, whole: z.boolean() })).max(20),
  moments: z.array(z.object({ what: z.string().max(300), seen: z.boolean(), why: z.string().max(300).nullish() })).max(20),
  /** When a viewer sees what makes a sound the film counts on. */
  acts: z.array(z.object({ what: z.string().max(100), from: at, to: at, /** Each moment something lands or strikes, when it does so again and again. */ beats: z.array(at).max(40).optional() })).max(40).optional(),
  /** Talking, music or a fault in the recording that nobody asked for. */
  noise: z.array(z.object({ what: z.string().max(200), from: at, to: at })).max(20).optional(),
  /** Where there is anything to hear, measured from the recording itself. Empty: it has no sound. Missing: not measured. */
  sound: z.array(z.object({ from: at, to: at })).max(40).optional(),
});
export type ClipReview = z.output<typeof reviewSchema>;
/** Owner footage is real, so its product isn't questioned. Only filmed-by-AI clips are. */
export type Reviews = Record<string, ClipReview | undefined>;
export const isOwn = (id: string) => id.startsWith("own_");

/** What the checker sends back: picture times from the slow copy, sound times from the clip itself, boxes by their sides. */
const side = z.number().min(0).max(1000), sides = z.object({ left: side, top: side, right: side, bottom: side }), slow = z.number().min(0).max(120);
const answerSchema = z.object({
  faces: z.array(z.object({ from: slow, to: slow, box: sides })).max(200),
  product: z.array(z.object({ from: slow, to: slow, state: z.enum(["right", "wrong", "unsure", "absent"]), box: sides.nullish(), why: z.string().nullish() })).max(200),
  glitches: z.array(z.object({ from: slow, to: slow, what: z.string(), box: sides.nullish() })).max(60),
  breaks: z.array(z.object({ from: slow, to: slow, rule: z.string(), box: sides.nullish() })).max(60).nullish(),
  said: z.array(z.object({ line: z.string(), from: at, to: at, whole: z.boolean() })).max(20),
  moments: z.array(z.object({ number: z.number(), seen: z.boolean(), why: z.string().nullish() })).max(20),
  acts: z.array(z.object({ number: z.number(), from: slow, to: slow, beats: z.array(slow).max(80).nullish() })).max(60).nullish(),
  noise: z.array(z.object({ what: z.string(), from: at, to: at })).max(20).nullish(),
});
/**
 * How much earlier and later than the checker says a product fault really is.
 * Measured on the first three live clips: a lid began to change 0.45 s before
 * the first moment it was called wrong. While the product isn't there, there is
 * nothing to guard.
 */
export const GUARD = 0.45;
/** Turns that into clip time. A fault is stretched to where it could have begun, and a scene it didn't mention counts as not there. */
export function readReview(raw: unknown, input: { seconds: number; moments: readonly string[]; times: number; acts?: readonly string[] }): ClipReview | null {
  const parsed = answerSchema.safeParse(raw); if (!parsed.success) return null;
  const { faces, product, glitches, said, moments } = parsed.data, breaks = parsed.data.breaks ?? [], step = 1 / input.times, clamp = (value: number) => Math.min(input.seconds, Math.max(0, value));
  const all = [...faces, ...product, ...glitches, ...breaks].flatMap((item) => (item.box ? [Math.max(item.box.left, item.box.top, item.box.right, item.box.bottom)] : [])), unit = all.some((value) => value > 100) ? 10 : 1;
  const area = (item: z.output<typeof sides>): Box => [Math.min(item.left, item.right) / unit, Math.min(item.top, item.bottom) / unit, Math.abs(item.right - item.left) / unit, Math.abs(item.bottom - item.top) / unit];
  const wide = (item: { from: number; to: number }) => ({ from: clamp(item.from * step - step), to: clamp(item.to * step + step) });
  const gone = product.filter((item) => item.state === "absent"), guard = (item: { from: number; to: number }) => { const near = wide(item), before = gone.filter((other) => other.to <= item.from + 1.05).map((other) => clamp(other.to * step)), after = gone.filter((other) => other.from >= item.to - 1.05).map((other) => clamp(other.from * step)); return { from: Math.min(near.from, Math.max(near.from - GUARD, 0, ...before)), to: Math.max(near.to, Math.min(near.to + GUARD, input.seconds, ...after)) }; };
  const inOrder = [...product].sort((a, b) => a.from - b.from), next = (index: number) => { const from = inOrder[index].to, until = inOrder[index + 1]?.from ?? input.seconds * input.times; return until > from && until - from <= 1.05 ? until : from; };
  const done = reviewSchema.safeParse({
    seconds: input.seconds, faces: faces.map((item) => ({ ...wide(item), box: area(item.box) })),
    product: inOrder.map((item, index) => ({ ...(item.state === "wrong" || item.state === "unsure" ? guard(item) : { from: clamp(item.from * step), to: clamp(next(index) * step) }), state: item.state, box: item.box ? area(item.box) : null, why: item.why?.slice(0, 400) })),
    glitches: glitches.map((item) => ({ ...wide(item), what: item.what.slice(0, 300), box: item.box ? area(item.box) : null })),
    ...(breaks.length ? { breaks: breaks.map((item) => ({ ...wide(item), rule: item.rule.slice(0, 300), box: item.box ? area(item.box) : null })) } : {}),
    said: said.map((item) => ({ ...item, line: item.line.slice(0, 200) })),
    moments: input.moments.map((what, index) => { const found = moments.find((item) => item.number === index + 1); return { what: what.slice(0, 300), seen: found?.seen ?? false, why: found ? found.why?.slice(0, 300) : "the checker didn't confirm it" }; }),
    ...(input.acts?.length ? { acts: (parsed.data.acts ?? []).flatMap((act) => (input.acts![act.number - 1] === undefined ? [] : [{ what: input.acts![act.number - 1], from: clamp(act.from * step), to: clamp(act.to * step), ...(act.beats?.length ? { beats: [...new Set(act.beats.map((beat) => clamp(beat * step)))].sort((a, b) => a - b).slice(0, 40) } : {}) }])).slice(0, 40) } : {}),
    ...(parsed.data.noise?.length ? { noise: parsed.data.noise.map((item) => ({ ...item, what: item.what.slice(0, 200) })) } : {}),
  });
  return done.success ? done.data : null;
}

/** The voice's exact times, measured from the sound itself, in place of the checker's estimate. */
export function withHeard(given: ClipReview, heard: readonly { start: number; end: number }[] | undefined, sound?: readonly { from: number; to: number }[]): ClipReview {
  const review = sound ? { ...given, sound: [...sound] } : given;
  if (!heard || heard.length !== review.said.length) return review;
  const inOrder = [...review.said].sort((a, b) => a.from - b.from); return { ...review, said: inOrder.map((said, i) => ({ ...said, from: heard[i].start, to: heard[i].end })) };
}

type Run = { start: number; end: number };
/** The checker sometimes hears words in background noise. In the owner's clip a line counts only if a voice is really there. The rest is the sound of the room, which a film may use. */
export const onlyHeard = (review: ClipReview, heard: readonly Run[]): ClipReview => ({ ...review, said: review.said.filter((said) => heard.some((run) => Math.min(said.to, run.end) - Math.max(said.from, run.start) > 0.1)) });
/** When someone speaks in each clip. A room full of people sounds like speech all the time, so for the owner's clips only confirmed lines count. */
export const speaking = (measured: Record<string, Run[]>, reviews: Reviews, /** Shots in which nobody is meant to talk: a tapping foot has a pitch too. */ wordless: readonly string[] = []): Record<string, Run[]> => ({ ...measured, ...Object.fromEntries(Object.entries(reviews).flatMap(([id, review]) => ((isOwn(id) || wordless.includes(id)) && review ? [[id, review.said.filter((said) => said.whole).map((said) => ({ start: said.from, end: said.to }))]] : []))) });

export interface BadSpan extends Partial<Pick<Seen, "box">> { from: number; to: number; kind: "product" | "glitch" | "rule"; why: string }
export function badSpans(review: ClipReview, checkProduct: boolean): BadSpan[] {
  const out: BadSpan[] = review.glitches.map((item) => ({ from: item.from, to: item.to, kind: "glitch", why: item.what, ...(item.box ? { box: item.box } : {}) }));
  for (const item of review.breaks ?? []) out.push({ from: item.from, to: item.to, kind: "rule", why: `the client never shows this: ${item.rule}`, ...(item.box ? { box: item.box } : {}) });
  if (!checkProduct) return out;
  let known = 0;
  for (const item of [...review.product].sort((a, b) => a.from - b.from)) {
    if (item.from > known + 0.12) out.push({ from: known, to: item.from, kind: "product", why: "nobody checked this moment" });
    known = Math.max(known, item.to);
    if (item.state === "wrong" || item.state === "unsure") out.push({ from: item.from, to: item.to, kind: "product", why: item.why || (item.state === "unsure" ? "it isn't clearly the real product" : "it isn't the real product"), ...(item.box ? { box: item.box } : {}) });
  }
  if (known < review.seconds - 0.12) out.push({ from: known, to: review.seconds, kind: "product", why: "nobody checked this moment" });
  return out;
}

const pieces = (production: Production) => timeline(production).flatMap(({ scene, start, end }, index) => scene.layers.filter((item): item is ClipLayer => item.kind === "clip").map((item) => ({ scene, item, index, start, long: end - start, from: item.from, to: item.from + Math.min(item.end ?? end - start, end - start) - item.start })));
function inView(item: ClipLayer, scene: Scene, span: BadSpan, long: number, shape: Production["shape"]): boolean {
  if (!span.box) return true;
  const first = Math.max(0, span.from - item.from) + item.start, last = Math.min(long, span.to - item.from + item.start);
  return [0, 0.25, 0.5, 0.75, 1].some((k) => clipBox(item, span.box!, scene, first + (last - first) * k, long, shape) !== null);
}

export interface CutProblem { kind: "product" | "glitch" | "rule" | "missing" | "speech" | "unchecked"; text: string }
/** Everything that makes this edit unusable with the footage that exists. An empty list is the only pass. */
export function cutProblems(production: Production, reviews: Reviews): CutProblem[] {
  const out: CutProblem[] = [], all = pieces(production);
  for (const { scene, item, index, long, from, to } of all) {
    const review = reviews[item.clip], n = `Scene ${index + 1}`;
    if (!review) { out.push({ kind: "unchecked", text: `${n} uses "${item.clip}", which hasn't been checked.` }); continue; }
    if (item.seen) {
      for (const span of badSpans(review, !isOwn(item.clip))) if (Math.min(to, span.to) - Math.max(from, span.from) > 0.045 && inView(item, scene, span, long, production.shape)) out.push({ kind: span.kind, text: `${n} shows "${item.clip}" at ${Math.max(from, span.from).toFixed(2)}–${Math.min(to, span.to).toFixed(2)} s. ${span.kind === "product" ? "The product is wrong there" : span.kind === "rule" ? "It breaks a brand rule there" : "Something impossible happens there"}: ${span.why}.` });
      const gone = review.moments.find((moment) => !moment.seen && moment.what === scene.job); if (gone) out.push({ kind: "missing", text: `${n} was meant to show: ${scene.job} It isn't in the footage${gone.why ? `: ${gone.why}` : ""}.` });
    }
  }
  out.push(...speechProblems(production, Object.fromEntries(Object.entries(reviews).flatMap(([id, review]) => (review ? [[id, review.said.map((said) => ({ start: said.from, end: said.to }))]] : [])))));
  for (const [id, review] of Object.entries(reviews)) for (const said of review?.said ?? []) if (!said.whole && all.some((piece) => piece.item.clip === id && piece.item.volume > 0 && piece.from < said.to && piece.to > said.from)) out.push({ kind: "speech", text: `"${said.line}" is cut off or garbled in clip "${id}" itself. Don't use its sound there.` });
  return out;
}

/** Words that this edit starts or stops in the middle of. Two pieces that follow straight on count as one. */
export function speechProblems(production: Production, spoken: Record<string, { start: number; end: number }[]>): CutProblem[] {
  const heard: { clip: string; from: number; to: number; ends: number }[] = [];
  for (const { item, from, to, start } of pieces(production)) if (item.volume > 0) { const at0 = start + item.start, last = heard.findLast((one) => one.clip === item.clip); if (last && Math.abs(last.to - from) < 0.06 && Math.abs(last.ends - at0) < 0.06) { last.to = to; last.ends = at0 + to - from; } else heard.push({ clip: item.clip, from, to, ends: at0 + to - from }); }
  const silent = pieces(production).flatMap(({ item, from, to, index }): CutProblem[] => (item.volume > 0 && item.lines.length && spoken[item.clip] && !spoken[item.clip].some((run) => Math.min(to, run.end) - Math.max(from, run.start) > 0.1) ? [{ kind: "speech", text: `Scene ${index + 1} should have someone saying "${item.lines.join(" ")}", but nothing is heard there.` }] : []));
  return silent.concat(heard.flatMap(({ clip, from, to }) => (spoken[clip] ?? []).flatMap((run): CutProblem[] => {
    const both = Math.min(to, run.end) - Math.max(from, run.start); if (both < 0.15) return [];
    return from > run.start + 0.22 || to < run.end - 0.22 ? [{ kind: "speech", text: `The edit cuts into what is said at ${run.start.toFixed(1)}–${run.end.toFixed(1)} s of "${clip}".` }] : [];
  })));
}

export function factsFrom(reviews: Reviews, product?: Facts["product"]): Facts {
  return { ...(product ? { product } : {}), clips: Object.fromEntries(Object.entries(reviews).flatMap(([id, review]) => (review ? [[id, { faces: review.faces, products: review.product.flatMap((item) => (item.box && item.state !== "absent" ? [{ from: item.from, to: item.to, box: item.box }] : [])), bad: badSpans(review, !isOwn(id)).flatMap((span) => (span.box ? [{ from: span.from, to: span.to, box: span.box }] : [])) }]] : []))) };
}

const sidesOf = (b: Box) => ({ left: Math.round(b[0]), top: Math.round(b[1]), right: Math.round(b[0] + b[2]), bottom: Math.round(b[1] + b[3]) });
/** The same facts, written for the director. */
export function describeFootage(reviews: Reviews) {
  return Object.entries(reviews).flatMap(([clip, review]) => {
    if (!review) return [];
    const bad = badSpans(review, !isOwn(clip)).sort((a, b) => a.from - b.from), clean: string[] = []; let at0 = 0;
    for (const span of bad) { if (span.from - at0 >= 0.4) clean.push(`${at0.toFixed(2)}–${span.from.toFixed(2)}`); at0 = Math.max(at0, span.to); } if (review.seconds - at0 >= 0.4) clean.push(`${at0.toFixed(2)}–${review.seconds.toFixed(2)}`);
    return [{ clip, seconds: review.seconds, pictureUsableAt: clean, pictureNotUsable: bad.map((span) => ({ from: span.from, to: span.to, why: span.why, ...(span.box ? { onlyInThisArea: sidesOf(span.box) } : {}) })), ...(review.faces.length ? { people: review.faces.map((face) => ({ from: Number(face.from.toFixed(1)), to: Number(face.to.toFixed(1)), head: sidesOf(face.box) })) } : {}), sound: review.sound === undefined ? "not measured" : review.sound.length ? review.sound.map((run) => `${run.from.toFixed(2)}–${run.to.toFixed(2)}`) : "none: this clip has no sound", ...(review.noise?.length ? { soundNotUsable: review.noise } : {}), ...(review.acts?.length ? { happensAt: review.acts } : {}), said: review.said.map((said) => ({ line: said.line, from: said.from, to: said.to, usable: said.whole })), neverFilmed: review.moments.filter((moment) => !moment.seen).map((moment) => moment.what) }];
  });
}
