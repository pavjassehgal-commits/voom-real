/**
 * Whether a film can be heard the way its director meant it. Nobody's word is
 * taken for it: a plan is held to what each source can really deliver, a clip
 * to what its recording holds, and the finished file is unpacked and measured.
 *
 * No film has to have music, talking or any sound at all. A silence only has to
 * be meant: one nobody asked for is a fault, one that was asked for is kept.
 */
import type { Reviews } from "./footage.ts";
import { duration, heardIn, MOST_SOUNDS, timeline, type ClipLayer, type Heard, type Layer, type Production, type Scene } from "./language.ts";
import { RATE, STEPS, strikes, type Source, type Track } from "./sound.ts";

export interface Span { from: number; to: number }
/** Longer than this with nothing to hear, and a viewer thinks their phone is broken. */
export const LONGEST_GAP = 1.2;
/** The last card may ring out a little longer. */
const most = (gap: Span, whole: number) => (gap.to >= whole - 0.05 && gap.from > 0 ? LONGEST_GAP + 0.8 : LONGEST_GAP);
const LATE = 0.3, cueSpan = (cue: Heard, long: number): Span => ({ from: Math.min(cue.at, long), to: Math.min(cue.until ?? (cue.by === "quiet" ? long : cue.at + 0.4), long) });
const both = (a: Span, b: Span) => Math.min(a.to, b.to) - Math.max(a.from, b.from);
const joined = (spans: Span[]) => [...spans].sort((a, b) => a.from - b.from).reduce<Span[]>((out, span) => { const last = out.at(-1); if (last && span.from <= last.to + 0.001) last.to = Math.max(last.to, span.to); else out.push({ ...span }); return out; }, []);
/** How much of a stretch is covered. */
const covered = (span: Span, by: Span[]) => joined(by).reduce((sum, one) => sum + Math.max(0, both(span, one)), 0);
const gaps = (long: number, sounding: Span[]) => { const out: Span[] = []; let at = 0; for (const span of joined(sounding)) { if (span.from > at) out.push({ from: at, to: span.from }); at = Math.max(at, span.to); } if (long > at) out.push({ from: at, to: long }); return out; };
const s = (value: number) => value.toFixed(1);

/** How long each effect can be heard, roughly. */
const RINGS: Partial<Record<Scene["sounds"][number]["what"], number>> = { boom: 1.3, shimmer: 1.2, chime: 1.2, hit: 0.5, slosh: 0.6, scrape: 0.4, heartbeat: 0.5, rattle: 0.25, knock: 0.35, whoosh: 0.25 };
/** Two of them begin before the moment they are placed at, because they lead up to it. */
const LEADS: Partial<Record<Scene["sounds"][number]["what"], number>> = { riser: 1.2, whoosh: 0.14 };
const playsOf = (scene: Scene, long: number) => scene.layers.filter((item): item is ClipLayer => item.kind === "clip" && item.volume > 0.02).map((item) => ({ item, from: item.start, to: Math.min(item.end ?? long, long) }));
const strikesOf = (scene: Scene, long: number) => scene.sounds.filter((sound) => sound.loud > 0.02).flatMap((sound) => strikes(sound, long).map((one) => ({ what: sound.what, from: one.at - (LEADS[sound.what] ?? 0), to: Math.min(long, one.at + (one.long ?? RINGS[sound.what] ?? 0.15)) })));
/** Seconds after it starts that something arriving on screen has visibly landed. */
const LANDS: Partial<Record<Layer["enter"], number>> = { drop: 0.13, pop: 0.09, from_left: 0.15, from_right: 0.15, unfold: 0.1, rise: 0.12 };

export const hasSoundPlan = (production: Production) => production.scenes.some((scene) => heardIn(scene).length > 0);
/**
 * What can't be heard as written. Before filming it goes by what each shot will
 * record; once clips exist, by what was measured in them.
 */
export function soundPlanProblems(production: Production, reviews: Reviews = {}, filmed = false): string[] {
  const out: string[] = [], shots = new Map(production.shots.map((shot) => [shot.id, shot])), used = new Set(production.scenes.flatMap((scene) => scene.layers.flatMap((item) => (item.kind === "clip" ? [item.clip] : []))));
  if (!filmed) for (const shot of production.shots) if (shot.maker === "silent" && shot.sound.trim() && !/^\s*(?:none|no sound|silent|silence)\b/i.test(shot.sound)) out.push(`Shot "${shot.id}" is filmed without sound, so "${shot.sound.slice(0, 60)}" would never be recorded. Make it "natural" to record it, or leave sound empty and use effects, ambience, music or a silence that is meant.`);
  // Films from before this existed could be promised sounds that nobody recorded, and say nothing about what matters.
  if (filmed && !hasSoundPlan(production)) {
    const lost = production.shots.filter((shot) => shot.maker === "silent" && shot.sound.trim() && used.has(shot.id));
    if (lost.length) out.push(`The film counts on sounds that were never recorded (${lost.map((shot) => `"${shot.id}": ${shot.sound.slice(0, 80)}`).join("; ")}). Make the ones the story needs with effects or ambience, and say in "hear" what should be heard.`);
  }
  const lines = timeline(production), sounding: Span[] = [], meant: Span[] = [], music = production.music.mood !== "none" && production.music.loud > 0.02;
  if (music) sounding.push({ from: 0, to: Math.min(duration(production), lines.length > 1 ? lines.at(-1)!.start + 3 : Infinity) });
  /** What is known to be audible in a clip, in its own time. null: nobody measured it. */
  const recorded = (id: string): Span[] | null => { const shot = shots.get(id); if (shot?.maker === "silent") return []; const found = reviews[id]?.sound; return found ? found.map((run) => ({ ...run })) : null; };
  lines.forEach(({ scene, start, end }, index) => {
    const n = `Scene ${index + 1}`, long = end - start, plays = playsOf(scene, long), hits = strikesOf(scene, long), add = (span: Span) => sounding.push({ from: start + span.from, to: start + span.to });
    const heardOf = ({ item, from, to }: (typeof plays)[number]) => { const runs = recorded(item.clip); return runs ? runs.map((run) => ({ from: Math.max(from, run.from - item.from + from), to: Math.min(to, run.to - item.from + from) })).filter((run) => run.to > run.from) : [{ from, to }]; };
    const real = plays.flatMap(heardOf); real.forEach(add); hits.forEach(add); if (scene.air && scene.air.loud > 0.02) add({ from: 0, to: long });
    for (const sound of scene.sounds) if (sound.at >= long) out.push(`${n}: the ${sound.what} would come after the scene is over.`);
    // The same clip seen in one place and heard from another is out of step with itself.
    for (const heard of plays) if (!heard.item.seen) for (const seen of scene.layers) if (seen.kind === "clip" && seen.seen && seen.clip === heard.item.clip && both(heard, { from: seen.start, to: Math.min(seen.end ?? long, long) }) > 0.2 && Math.abs((seen.from - seen.start) - (heard.item.from - heard.item.start)) > 0.08) out.push(`${n}: "${seen.clip}" is seen and heard at two different moments of itself, so its sound is out of step.`);
    // The recording holds something nobody asked for.
    for (const { item, from, to } of plays) for (const noise of reviews[item.clip]?.noise ?? []) if (Math.min(item.from + to - from, noise.to) - Math.max(item.from, noise.from) > 0.1) out.push(`${n} uses the sound of "${item.clip}" at ${s(Math.max(item.from, noise.from))}–${s(Math.min(item.from + to - from, noise.to))} s, where there is ${noise.what}. Turn its volume to 0 there and make the sound another way.`);
    for (const cue of heardIn(scene)) {
      const span = cueSpan(cue, long), name = `"${cue.what}"`; if (cue.at >= long) { out.push(`${n}: ${name} would come after the scene is over.`); continue; }
      if (cue.by === "quiet") {
        meant.push({ from: start + span.from, to: start + span.to });
        const loud = hits.find((hit) => hit.from > span.from + 0.05 && hit.from < span.to - 0.05);
        if (music) out.push(`${n} asks for quiet (${name}), but music plays through the whole film. Use music mood "none" and place sounds yourself, or don't call it quiet.`);
        else if (loud) out.push(`${n} asks for quiet (${name}), but a ${loud.what} is heard at ${s(loud.from)} s.`);
        continue;
      }
      if (cue.by === "music" && !music) out.push(`${n} counts on music (${name}), but the film has none.`);
      if (cue.by === "ambience" && !(scene.air && scene.air.loud > 0.02)) out.push(`${n} counts on ambience (${name}), but the scene has no air.`);
      if (cue.by === "voice" && !plays.some(({ item, from, to }) => item.lines.length && both({ from, to }, span) > 0.05)) out.push(`${n} counts on a voice (${name}), but nobody speaks there.`);
      if (cue.by === "effect" && !scene.sounds.some((sound) => { const same = scene.sounds.filter((one) => one.what === sound.what && one.loud > 0.02 && one.at >= sound.at).flatMap((one) => strikes(one, long).map((all) => all.at + (all.long ?? one.every ?? 0.4))); return sound.loud > 0.02 && Math.abs(sound.at - span.from) <= 0.12 && (cue.until === undefined || Math.max(...same) >= span.to - LATE); })) out.push(`${n} counts on an effect (${name}) at ${s(span.from)}${cue.until === undefined ? "" : `–${s(span.to)}`} s, but no effect in "sounds" starts there${cue.until === undefined ? "" : " and lasts that long"}.`);
      if (cue.by === "recorded") {
        const near = plays.filter((play) => both(play, span) > 0.05);
        if (!near.length) out.push(`${n} counts on recorded sound (${name}), but no clip is heard there.`);
        else if (near.every(({ item }) => shots.get(item.clip)?.maker === "silent")) out.push(`${n} counts on recorded sound (${name}), but "${near[0].item.clip}" is filmed without sound.${filmed ? " Make it with an effect or ambience, or tell the scene without it." : ' Make that shot "natural", or make the sound with an effect.'}`);
        else if (covered(span, real) < Math.min(0.15, (span.to - span.from) * 0.5)) out.push(`${n} counts on recorded sound (${name}), but there is nothing to hear in "${near[0].item.clip}" at that moment. Make it with an effect, use another moment, or tell the scene without it.`);
      }
      if (cue.on) out.push(...outOfStep(cue, span, scene, long, reviews, n, shots.has(cue.on) || cue.on in reviews));
    }
  });
  for (const gap of gaps(duration(production), sounding)) {
    const open = gap.to - gap.from - covered(gap, meant); if (open <= most(gap, duration(production))) continue;
    out.push(`Nothing can be heard from ${s(gap.from)} to ${s(gap.to)} s, and no scene says that is meant. Add a sound that belongs there, or say in "hear" that it is quiet on purpose.`);
  }
  return [...new Set(out)];
}
/** When an action is seen in a scene, in the scene's own time. null: nobody was asked, or the clip isn't seen. */
function seenAt(cue: Heard, scene: Scene, long: number, reviews: Reviews): Span[] | null {
  const seen = scene.layers.flatMap((item) => (item.kind === "clip" && item.seen && item.clip === cue.on ? [{ item, to: Math.min(item.end ?? long, long) }] : [])), acts = reviews[cue.on!]?.acts?.filter((act) => act.what === cue.what);
  // A recording is always in step with its own picture, and before filming nobody knows when things happen.
  return !seen.length || !acts || cue.by === "recorded" ? null : joined(acts.flatMap((act) => seen.map(({ item, to }) => ({ from: Math.max(item.start, act.from - item.from + item.start), to: Math.min(to, act.to - item.from + item.start) })).filter((one) => one.to - one.from > 0.04)));
}
/** Each landing that is seen in this scene, in the scene's own time. */
const beatsIn = (cue: Heard, scene: Scene, long: number, reviews: Reviews) => [...new Set(scene.layers.flatMap((item) => (item.kind === "clip" && item.seen && item.clip === cue.on ? (reviews[item.clip]?.acts ?? []).filter((act) => act.what === cue.what).flatMap((act) => act.beats ?? []).map((beat) => Number((beat - item.from + item.start).toFixed(2))).filter((at) => at >= item.start - 0.02 && at < Math.min(item.end ?? long, long) - 0.03).map((at) => Math.max(0, at)) : [])))].sort((a, b) => a - b);
/**
 * The director writes an effect before anything is filmed. Once the action can
 * be seen, the effect is moved to it, the way cuts are moved to the voice.
 */
export function fitToActs(production: Production, reviews: Reviews): Production {
  const next = structuredClone(production);
  timeline(next).forEach(({ scene, start, end }) => heardIn(scene).forEach((cue) => {
    if (cue.by !== "effect" || !cue.on) return; const times = seenAt(cue, scene, end - start, reviews); if (!times?.length) return;
    const near = [...times].sort((a, b) => Math.abs(a.from - cue.at) - Math.abs(b.from - cue.at))[0], from = Number(near.from.toFixed(2)), to = Number(times.at(-1)!.to.toFixed(2)), was = cue.at;
    // Feet and hands don't keep time like a machine. Where each landing was seen, each one gets its own sound.
    const beats = beatsIn(cue, scene, end - start, reviews), beating = scene.sounds.filter((sound) => Math.abs(sound.at - was) <= 0.12 && sound.every !== undefined);
    if (beats.length && beating.length && scene.sounds.length - beating.length + beats.length * beating.length <= MOST_SOUNDS) {
      scene.sounds = [...scene.sounds.filter((sound) => !beating.includes(sound)), ...beating.flatMap(({ what, loud }) => beats.map((at) => ({ what, loud, at })))];
      cue.at = beats[0]; if (cue.until !== undefined) cue.until = Number(Math.min(end - start, beats.at(-1)! + 0.1).toFixed(2)); return;
    }
    if (beats.length) {
      const nearest = (at: number) => beats.reduce((best, beat) => (Math.abs(beat - at) < Math.abs(best - at) ? beat : best)), kinds = scene.sounds.filter((sound) => Math.abs(sound.at - was) <= 0.12 && sound.every === undefined).map((sound) => sound.what), last = cue.until ?? was + 0.12;
      for (const sound of scene.sounds) if (kinds.includes(sound.what) && sound.at >= was - 0.12 && sound.at <= last) sound.at = nearest(sound.at);
      if (kinds.length) { cue.at = nearest(was); return; }
    }
    for (const sound of scene.sounds) if (Math.abs(sound.at - was) <= 0.12) { sound.at = from; if (sound.until !== undefined || sound.every !== undefined) sound.until = Math.max(from + 0.05, cue.until === undefined ? (sound.until ?? end - start) + from - was : to); }
    cue.at = from; if (cue.until !== undefined) cue.until = Math.max(from + 0.05, to);
  }));
  return next;
}
/** A sound belongs to the moment its cause is seen. */
function outOfStep(cue: Heard, span: Span, scene: Scene, long: number, reviews: Reviews, n: string, isClip: boolean): string[] {
  const name = `"${cue.what}"`, on = cue.on!.toLowerCase();
  if (isClip) {
    const times = seenAt(cue, scene, long, reviews); if (!times) return [];
    const beats = beatsIn(cue, scene, long, reviews); if (cue.by === "effect" && beats.length) { const off = scene.sounds.filter((sound) => sound.at >= span.from - 0.12 && sound.at <= span.to && sound.loud > 0.02 && scene.sounds.some((first) => first.what === sound.what && Math.abs(first.at - span.from) <= 0.12)).flatMap((sound) => strikes(sound, long)).find((one) => !beats.some((beat) => Math.abs(beat - one.at) <= 0.12)); return off ? [`${n}: ${name} is heard at ${s(off.at)} s, but it is seen landing at ${beats.map((beat) => beat.toFixed(2)).join(", ")} s. Put one sound on each landing.`] : []; }
    if (!times.length) return [`${n}: what makes ${name} isn't seen in this part of "${cue.on}", so the sound has no cause. Use the moment where it happens, or leave the sound out.`];
    const near = [...times].sort((a, b) => Math.abs(a.from - span.from) - Math.abs(b.from - span.from))[0], out: string[] = [];
    if (Math.abs(near.from - span.from) > LATE) out.push(`${n}: ${name} is heard from ${s(span.from)} s, but what makes it is seen from ${s(near.from)} s. Move the sound.`);
    if (cue.until !== undefined && Math.abs(times.at(-1)!.to - span.to) > LATE + 0.1) out.push(`${n}: ${name} is heard until ${s(span.to)} s, but what makes it stops at ${s(times.at(-1)!.to)} s.`);
    return out;
  }
  const lands = scene.layers.filter((item) => (item.kind === "drawing" && item.shows?.toLowerCase() === on) || (item.kind === "text" && item.text.replace(/[*\n]/g, " ").toLowerCase().includes(on)) || (item.kind === "picture" && item.asset === on)).map((item) => item.start + (LANDS[item.enter] ?? 0));
  if (!lands.length) return [`${n}: ${name} is tied to "${cue.on}", which isn't in the scene.`];
  // Something that keeps moving can sound at any time while it is there. Only an arrival has one right moment.
  const first = Math.min(...lands); return span.from < first - 0.15 ? [`${n}: ${name} is heard at ${s(span.from)} s, before "${cue.on}" is there at ${s(first)} s.`] : [];
}

/** When a recording holds anything a viewer could hear. A clip without sound gives an empty list. */
export function audible(sound: Float32Array | null): Span[] {
  if (!sound) return [];
  const level = levels(sound, sound, RATE), top = quantile(level, 0.98), floor = Math.max(0.002, top * 0.035), out: Span[] = [];
  level.forEach((value, i) => { if (value < floor) return; const last = out.at(-1), at = i / STEPS; if (last && at - last.to < 0.25) last.to = at + 1 / STEPS; else out.push({ from: at, to: at + 1 / STEPS }); });
  return out.filter((run) => run.to - run.from >= 0.03).map((run) => ({ from: Number(run.from.toFixed(2)), to: Number(run.to.toFixed(2)) })).slice(0, 40);
}

const quantile = (values: ArrayLike<number>, share: number) => Array.from(values).sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? 0;
/** How loud the sound is, STEPS times a second. */
export function levels(left: Float32Array, right: Float32Array, rate = RATE): Float32Array {
  const step = rate / STEPS, out = new Float32Array(Math.max(1, Math.ceil(left.length / step)));
  for (let k = 0; k < out.length; k += 1) { const a = Math.floor(k * step), b = Math.min(left.length, Math.floor((k + 1) * step)); let sum = 0; for (let i = a; i < b; i += 1) sum += (left[i] ** 2 + right[i] ** 2) / 2; out[k] = Math.sqrt(sum / Math.max(1, b - a)); }
  return out;
}
const db = (value: number) => 20 * Math.log10(Math.max(value, 1e-6));
const loudness = (level: Float32Array, span: Span) => { const a = Math.max(0, Math.round(span.from * STEPS)), b = Math.min(level.length, Math.max(a + 1, Math.round(span.to * STEPS))); let sum = 0; for (let i = a; i < b; i += 1) sum += level[i] ** 2; return Math.sqrt(sum / Math.max(1, b - a)); };
/** Its loudest tenth of a second. A knock is heard however quiet the rest of its moment is. */
const loudest = (level: Float32Array, span: Span) => { let top = 0; for (let at = span.from; at < span.to - 0.02; at += 0.05) top = Math.max(top, loudness(level, { from: at, to: Math.min(span.to, at + 0.1) })); return top; };

export interface CueFact extends Span { scene: number; what: string; by: Heard["by"]; heard: boolean; /** Loudness in the finished sound, in dB below full. */ level: number }
export interface SoundFacts { cues: CueFact[]; /** Stretches with nothing to hear, and whether that was asked for. */ silent: (Span & { meant: boolean })[]; loudest: number; /** The highest peak. Above 1 a phone would crackle. */ peak: number }
const HUSH = -52, PLAIN = -44, SOURCE: Partial<Record<Heard["by"], Source>> = { recorded: "recorded", effect: "effect", ambience: "ambience", music: "music", voice: "voice" };
/**
 * What is really in this sound, against what the film counts on. `left` and
 * `right` may be the mix or the sound unpacked from the finished file.
 */
export function listenTo(production: Production, sound: Pick<Track, "left" | "right">, parts?: Track["parts"], rate = RATE): { problems: string[]; facts: SoundFacts } {
  const level = levels(sound.left, sound.right, rate), problems: string[] = [], cues: CueFact[] = [], meant: Span[] = [], whole = duration(production), top = quantile(level, 0.95), /* In a film that is mostly quiet, the usual level is the quiet itself. */ highest = loudest(level, { from: 0, to: whole }), quiets: Span[] = [];
  timeline(production).forEach(({ scene, start, end }, index) => heardIn(scene).forEach((cue) => {
    const local = cueSpan(cue, end - start), lead = cue.by === "effect" ? Math.max(0, ...scene.sounds.filter((one) => Math.abs(one.at - cue.at) <= 0.12).map((one) => LEADS[one.what] ?? 0)) : 0, span = { from: Math.max(0, start + local.from - lead), to: start + local.to }, n = `Scene ${index + 1}`;
    if (cue.by === "quiet") {
      meant.push(span); quiets.push(span); const settled = { from: Math.min(span.to, span.from + 0.45), to: span.to }, now = settled.to - settled.from > 0.1 ? loudness(level, settled) : 0, others = parts ? Math.hypot(loudness(parts.voice, settled), loudness(parts.music, settled)) : 0, held = db(now) < PLAIN || (db(now) < db(highest) - 14 && db(others) < -36);
      if (!held) problems.push(`${n} should be quiet (${`"${cue.what}"`}), but the sound there is nearly as loud as the rest of the film.`);
      cues.push({ scene: index + 1, what: cue.what, by: cue.by, ...span, heard: held, level: Math.round(db(now)) }); return;
    }
    const now = loudest(level, span), part = parts?.[cue.by === "recorded" && parts.recorded.length && loudest(parts.recorded, span) < loudest(parts.voice, span) ? "voice" : SOURCE[cue.by]!], own = part ? loudest(part, span) : null;
    let heard = db(now) >= PLAIN;
    if (!heard) problems.push(`${n} needs a viewer to hear "${cue.what}" at ${s(span.from)}–${s(span.to)} s, but ${db(now) < HUSH ? "there is no sound" : "it is too faint to notice"}. ${cue.by === "recorded" ? "Raise the clip's volume, or make the sound with an effect." : "Make it louder, or place it again."}`);
    else if (own !== null && parts) {
      const rest = Math.sqrt((Object.keys(parts) as Source[]).filter((one) => parts[one] !== part).reduce((sum, one) => sum + loudness(parts[one], span) ** 2, 0));
      if (db(own) < -58) { heard = false; problems.push(`${n} needs a viewer to hear "${cue.what}" at ${s(span.from)}–${s(span.to)} s, but it isn't in the sound there.`); }
      else if (db(own) < db(rest) - 8) { heard = false; problems.push(`${n}: "${cue.what}" is buried ${Math.round(db(rest) - db(own))} dB under the rest of the sound. Make the music or the other sounds quieter there.`); }
    }
    cues.push({ scene: index + 1, what: cue.what, by: cue.by, ...span, heard, level: Math.round(db(now)) });
  }));
  // Very short dips between two sounds aren't silences.
  const sounding: Span[] = []; level.forEach((value, i) => { if (db(value) > HUSH) sounding.push({ from: i / STEPS, to: (i + 1) / STEPS + 0.15 }); });
  const silent = gaps(whole, sounding).filter((gap) => gap.to - gap.from > 0.4).map((gap) => ({ from: Number(gap.from.toFixed(2)), to: Number(gap.to.toFixed(2)), meant: gap.to - gap.from - covered(gap, meant) <= most(gap, whole) }));
  for (const gap of silent) if (!gap.meant) problems.push(`Nothing is heard from ${s(gap.from)} to ${s(gap.to)} s, and no scene says that is meant. Add a sound that belongs there, or say in "hear" that it is quiet on purpose.`);
  // A place or an action that is switched off like a lamp. Fine where quiet begins on purpose, and at the very end.
  if (parts) for (let i = 30; i < Math.min(level.length, parts.recorded.length) - 35; i += 1) {
    const at = i / STEPS, bed = (span: Span) => Math.hypot(loudness(parts.recorded, span), loudness(parts.ambience, span)), before = bed({ from: at - 0.3, to: at - 0.02 });
    if (db(before) < -40 || db(loudness(level, { from: at - 0.3, to: at - 0.02 })) < -40 || db(loudness(level, { from: at + 0.02, to: at + 0.3 })) > -58 || at > whole - 0.45 || quiets.some((span) => at >= span.from - 0.3 && at <= span.to)) continue;
    problems.push(`The sound is cut off dead at ${s(at)} s. Let it carry on under the next scene, or say in "hear" that quiet begins there on purpose.`); i += 100;
  }
  return { problems: [...new Set(problems)], facts: { cues, silent, loudest: Math.round(db(top)), peak: Number([sound.left, sound.right].reduce((most, side) => side.reduce((high, value) => Math.max(high, Math.abs(value)), most), 0).toFixed(2)) } };
}

/** Whether a finished file holds the sound that was made for it: all of it, on time, and the same. Null means it does. */
export function encodedWrong(made: Pick<Track, "left" | "right">, file: Pick<Track, "left" | "right"> | null, rate = RATE): string | null {
  const want = levels(made.left, made.right); if (quantile(want, 1) < 0.002) return null; // Silent on purpose: there is nothing to compare.
  if (!file || !file.left.length) return "the file has no sound that can be opened";
  const got = levels(file.left, file.right, rate); if (got.length < want.length - 0.15 * STEPS) return `its sound stops after ${(got.length / STEPS).toFixed(1)} of ${(want.length / STEPS).toFixed(1)} s`;
  if (quantile(got, 1) < 0.002) return "its sound is empty";
  const log = (level: Float32Array) => Float32Array.from(level, (value) => Math.max(-60, db(value)) + 60), a = log(want), b = log(got), alike = (shift: number) => { let ab = 0, aa = 0, bb = 0, sa = 0, sb = 0, n = 0; for (let i = 0; i < a.length; i += 1) { const y = b[i + shift]; if (y === undefined) continue; sa += a[i]; sb += y; n += 1; } const ma = sa / n, mb = sb / n; for (let i = 0; i < a.length; i += 1) { const y = b[i + shift]; if (y === undefined) continue; ab += (a[i] - ma) * (y - mb); aa += (a[i] - ma) ** 2; bb += (y - mb) ** 2; } return aa < 1e-3 * n ? 1 : ab / Math.sqrt(aa * bb + 1e-9); };
  let best = 0, most = -1; for (let shift = -40; shift <= 40; shift += 1) { const now = alike(shift); if (now > most + 1e-6) { most = now; best = shift; } }
  if (most < 0.8) return `its sound isn't the one that was made (${Math.round(most * 100)}% alike)`;
  if (Math.abs(best) > 8) return `its sound is ${Math.abs(best) * 10} ms ${best > 0 ? "late" : "early"}`;
  const off = db(loudness(got, { from: 0, to: got.length / STEPS })) - db(loudness(want, { from: 0, to: want.length / STEPS })); return Math.abs(off) > 3 ? `its sound is ${Math.abs(off).toFixed(0)} dB too ${off > 0 ? "loud" : "quiet"}` : null;
}
