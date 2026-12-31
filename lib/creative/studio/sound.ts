/**
 * The soundtrack, made here: original music and effects computed from the
 * production itself, so there is nothing to license and every cut has a sound.
 * Recorded voices are mixed on top and the music steps back while they speak.
 */
import { duration, HELD, timeline, type AIRS, type ClipLayer, type Production, type Scene, type SOUNDS } from "./language.ts";

export const RATE = 48_000;
/** One channel of a clip's own sound, at RATE. */
export type ClipSound = Record<string, Float32Array>;
export interface Track { left: Float32Array; right: Float32Array; /** How far the voice stands above everything else while someone speaks, in decibels. */ voiceOver?: number; /** How loud each source is in the mix, STEPS times a second. */ parts?: Parts }
export type Source = "voice" | "recorded" | "effect" | "ambience" | "music";
export type Parts = Record<Source, Float32Array>;
export const STEPS = 100;
/** When a scene's effect is heard: once, again and again, or held. */
export const strikes = (sound: Scene["sounds"][number], long: number): { at: number; long?: number }[] => {
  const until = Math.min(sound.until ?? long, long); if (sound.every === undefined) return [{ at: sound.at, ...(HELD.includes(sound.what) ? { long: Math.max(0.3, sound.until === undefined ? 1.2 : until - sound.at) } : {}) }];
  return Array.from({ length: Math.max(1, Math.min(400, Math.floor((until - sound.at - 0.001) / sound.every) + 1)) }, (_, n) => ({ at: sound.at + n * sound.every!, ...(HELD.includes(sound.what) ? { long: sound.every! * 0.8 } : {}) }));
};

const TAU = Math.PI * 2, hz = (note: number) => 440 * 2 ** ((note - 69) / 12);
type Mood = Production["music"]["mood"];
interface Feel { chords: number[][][]; kick: number[]; clap: number[]; hat: number[]; bass: number[]; notes: number[]; lead: "pluck" | "bell" | "soft"; pad: number; swing: number }
// Notes are steps above the key; rhythms are sixteenths of a bar.
const FEELS: Record<Exclude<Mood, "none">, Feel> = {
  playful: { chords: [[[0, 4, 7, 9], [5, 9, 12, 16], [2, 5, 9, 12], [7, 11, 14, 17]], [[0, 4, 7, 11], [9, 12, 16, 19], [5, 9, 12, 14], [7, 11, 14, 16]]], kick: [0, 7, 10], clap: [4, 12], hat: [2, 6, 10, 14, 15], bass: [0, 3, 7, 10], notes: [0, 3, 4, 7, 10, 12, 14], lead: "pluck", pad: 0.25, swing: 0.18 },
  driving: { chords: [[[0, 3, 7, 10], [8, 12, 15, 19], [3, 7, 10, 14], [10, 14, 17, 21]], [[0, 3, 7, 14], [5, 8, 12, 15], [8, 12, 15, 17], [7, 10, 14, 17]]], kick: [0, 4, 8, 12], clap: [4, 12], hat: [2, 6, 10, 14], bass: [2, 3, 6, 7, 10, 11, 14, 15], notes: [0, 3, 6, 8, 11, 14], lead: "pluck", pad: 0.7, swing: 0 },
  tender: { chords: [[[0, 7, 11, 16], [9, 16, 19, 24], [5, 12, 16, 19], [7, 14, 17, 21]], [[0, 7, 14, 16], [4, 11, 14, 19], [9, 16, 19, 23], [5, 12, 16, 21]]], kick: [], clap: [], hat: [], bass: [0], notes: [0, 4, 6, 10, 12], lead: "soft", pad: 0.8, swing: 0.05 },
  tense: { chords: [[[0, 7, 12, 13], [0, 7, 12, 15], [1, 8, 13, 15], [0, 6, 12, 15]]], kick: [0, 3], clap: [], hat: [0, 2, 4, 6, 8, 10, 12, 14], bass: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], notes: [6, 14], lead: "bell", pad: 0.55, swing: 0 },
  bright: { chords: [[[0, 4, 7, 14], [7, 11, 14, 19], [9, 12, 16, 19], [5, 9, 12, 19]], [[5, 9, 12, 16], [7, 11, 14, 17], [0, 4, 7, 14], [9, 12, 16, 21]]], kick: [0, 8, 11], clap: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14], bass: [0, 6, 8, 14], notes: [0, 2, 4, 7, 8, 11, 14], lead: "bell", pad: 0.6, swing: 0.04 },
  spare: { chords: [[[0, 7, 14, 16], [5, 12, 16, 19]], [[0, 7, 11, 14], [2, 9, 12, 17]]], kick: [], clap: [], hat: [8], bass: [0], notes: [0, 10], lead: "soft", pad: 0.28, swing: 0 },
  grand: { chords: [[[0, 7, 12, 15], [8, 15, 20, 24], [3, 10, 15, 19], [10, 17, 22, 26]], [[0, 7, 14, 15], [5, 12, 17, 20], [8, 15, 19, 24], [7, 14, 19, 23]]], kick: [0, 6, 8, 14], clap: [], hat: [], bass: [0, 8], notes: [0, 6, 8, 12], lead: "bell", pad: 1, swing: 0 },
};

export function composeSound(production: Production, clips: ClipSound = {}, /** Clips in which someone talks, besides the speaking shots. */ talks: readonly string[] = []): Track {
  const total = duration(production), size = Math.ceil(total * RATE), { music } = production;
  const buffer = () => new Float32Array(size), left = buffer(), right = buffer(), mLeft = buffer(), mRight = buffer(), send = buffer(), voice = buffer(), pump = buffer().fill(1), real = buffer(), air = buffer();
  let seed = music.seed * 7919 + 1;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; }, roll = () => (noise() + 1) / 2;
  const put = (i: number, v: number, pan: number, wet: number, inMusic: boolean) => {
    if (i < 0 || i >= size) return; const a = ((pan + 1) * Math.PI) / 4;
    (inMusic ? mLeft : left)[i] += v * Math.cos(a) * 1.41; (inMusic ? mRight : right)[i] += v * Math.sin(a) * 1.41; send[i] += v * wet;
  };
  const each = (at: number, long: number, make: (i: number, x: number, k: number) => void) => { const a = Math.round(at * RATE), n = Math.round(long * RATE); for (let i = 0; i < n; i += 1) make(a + i, i / RATE, i / n); };

  const thud = (at: number, g: number, top = 130, long = 0.6, inMusic = false) => { let ph = 0, lp = 0; each(at, long, (i, x) => { ph += (TAU * (40 + top * Math.exp(-x * 27))) / RATE; lp += 0.16 * (noise() - lp); put(i, g * (Math.sin(ph) * Math.exp(-x * (4.6 / long)) + lp * 1.8 * Math.exp(-x * 40)), 0, inMusic ? 0.03 : 0.16, inMusic); }); };
  const sweep = (at: number, long: number, g: number, a: number, b: number, shape = (k: number) => Math.sin(Math.PI * k) ** 1.5, drift = 0) => { let lo = 0, bd = 0; each(at, long, (i, _x, k) => { const f = 2 * Math.sin(Math.PI * Math.min(0.16, (a * (b / a) ** k) / RATE)); lo += f * bd; const hi = noise() - lo - 0.55 * bd; bd += f * hi; put(i, bd * g * shape(k), drift * (2 * k - 1), 0.28, false); }); };
  const bell = (at: number, note: number, g: number, pan = 0, long = 1.2, inMusic = false) => { const f = hz(note); each(at, long, (i, x, k) => put(i, g * (Math.sin(TAU * f * x + 1.5 * Math.exp(-x * 9) * Math.sin(TAU * f * 3.01 * x)) * Math.exp(-x * 5) + 0.2 * Math.sin(TAU * f * 2 * x) * Math.exp(-x * 9)) * Math.min(1, (1 - k) * 8), pan, 0.4, inMusic)); };
  const soft = (at: number, note: number, g: number, pan = 0) => { const f = hz(note); each(at, 2, (i, x, k) => { const hit = Math.min(1, x * 160) * Math.exp(-x * 2.1) * Math.min(1, (1 - k) * 6); put(i, g * hit * (Math.sin(TAU * f * x) + 0.32 * Math.sin(TAU * f * 2.001 * x) * Math.exp(-x * 4) + 0.12 * Math.sin(TAU * f * 3.003 * x) * Math.exp(-x * 7)), pan, 0.5, true); }); };
  const pluck = (at: number, note: number, g: number, pan = 0) => { const f = hz(note); let lp = 0; each(at, 0.32, (i, x) => { const s = 2 * ((f * x) % 1) - 1 + 0.6 * (2 * ((f * 1.006 * x) % 1) - 1); lp += (0.05 + 0.4 * Math.exp(-x * 22)) * (s - lp); put(i, lp * g * Math.exp(-x * 9.5) * Math.min(1, x * 600), pan, 0.28, true); }); };
  const pad = (at: number, long: number, notes: number[], g: number) => notes.forEach((note, q) => { let a = 0, b = 0; each(at, long, (i, x, k) => { let s = 0; for (const e of [-0.007, -0.002, 0.003, 0.008]) s += 2 * ((hz(note) * (1 + e) * x + q * 0.31 + e * 50 + 1) % 1) - 1; const c = 0.03 + 0.045 * k; a += c * (s - a); b += c * (a - b); put(i, b * g * Math.min(1, x * 9) * Math.min(1, (long - x) * 9), (q / Math.max(1, notes.length - 1) - 0.5) * 1.2, 0.32, true); }); });
  const bass = (at: number, long: number, note: number, g: number) => { let lp = 0; const f = hz(note); each(at, long, (i, x) => { const s = (2 * ((f * x) % 1) - 1) * 0.5 + Math.sin(TAU * f * x); lp += (0.03 + 0.12 * Math.exp(-x * 12)) * (s - lp); put(i, lp * g * Math.min(1, x * 250) * Math.min(1, (long - x) * 40), 0, 0, true); }); };
  const hat = (at: number, g: number) => { let p = 0; each(at, 0.12, (i, x) => { const n = noise(), h = n - p; p = n; put(i, h * g * Math.exp(-x * 42), 0.2, 0.04, true); }); };
  const clap = (at: number, g: number) => { let lp = 0; for (const o of [0, 0.011, 0.023]) each(at + o, 0.16, (i, x) => { const n = noise(); lp += 0.32 * (n - lp); put(i, (n - lp) * g * Math.exp(-x * (o > 0.02 ? 22 : 120)), -0.05, 0.3, true); }); };
  const tock = (at: number, g: number, f: number) => each(at, 0.035, (i, x) => put(i, (noise() * 0.5 + Math.sin(TAU * f * x)) * g * Math.exp(-x * 300), 0, 0.12, false));

  // Small struck things: a few tones that don't belong together, each dying at its own speed.
  const struck = (at: number, long: number, tones: readonly (readonly [number, number, number])[], g: number, pan: number, wet: number) => each(at, long, (i, x) => { let v = 0; for (const [f, loud, dies] of tones) v += loud * Math.sin(TAU * f * x) * Math.exp(-x * dies); put(i, v * g * Math.min(1, x * 2500), pan, wet, false); });
  const grain = (at: number, g: number, low: number, high: number, dies: number, long = 0.06, pan = 0) => { let a = 0, b = 0; each(at, long, (i, x) => { const n = noise(); a += high * (n - a); b += low * (n - b); put(i, (a - b) * g * Math.exp(-x * dies), pan, 0.08, false); }); };
  const swell = (k: number, long: number) => Math.min(1, (k * long) / 0.12, ((1 - k) * long) / 0.2);
  const effects: Record<(typeof SOUNDS)[number], (at: number, g: number, n: number, long: number) => void> = {
    // The sole meets a hard floor: a dull knock, a slap and a little grit. No two are quite alike.
    tap: (at, g, n) => { const v = g * (0.85 + 0.3 * roll()), up = 1 + 0.07 * (n % 3) + 0.05 * noise(); struck(at, 0.12, [[165 * up, 0.9, 48], [410 * up, 0.5, 70], [905 * up, 0.22, 110]], v * 0.75, 0, 0.1); grain(at, v * 0.95, 0.05, 0.42, 85); },
    rattle: (at, g, n) => { for (const [o, s] of [[0, 1], [0.028 + 0.012 * roll(), 0.55], [0.07 + 0.015 * roll(), 0.3]]) { const up = 1 + 0.05 * noise(); struck(at + o, 0.22, [[2310 * up, 0.6, 26], [3720 * up, 0.42, 34], [5480 * up, 0.25, 46], [6900 * up, 0.12, 60]], g * s * 0.2, n % 2 ? 0.25 : 0.12, 0.16); } },
    // Breathing in is lower and softer than breathing out.
    purr: (at, g, _n, long) => { let a = 0, b = 0, ph = 0; each(at, long, (i, x, k) => { const out = Math.sin(TAU * x * 0.42) > 0, f = out ? 26 : 23, beat = (ph += f / RATE) % 1, n = noise(); a += 0.075 * (n - a); b += 0.012 * (n - b); put(i, ((a - b) * 5.2 + 0.35 * Math.sin(TAU * f * 4 * x)) * Math.exp(-beat * 4.2) * (out ? 1 : 0.68) * g * 0.62 * swell(k, long), 0.05, 0.05, false); }); },
    knock: (at, g) => [0, 0.17].forEach((o, i) => { struck(at + o, 0.2, [[210, 1, 32], [520, 0.45, 52], [1130, 0.16, 90]], g * (i ? 0.62 : 0.72), -0.05, 0.16); }),
    rustle: (at, g, _n, long) => { let a = 0, b = 0, push = 0, to = 0; each(at, long, (i, _x, k) => { if (i % 2400 === 0) to = roll() ** 2; push += 0.0009 * (to - push); const n = noise(); a += 0.55 * (n - a); b += 0.16 * (n - b); put(i, (a - b) * push * g * 1.5 * swell(k, long), 0.1, 0.05, false); }); },
    sizzle: (at, g, _n, long) => { let p = 0, spit = 0; each(at, long, (i, _x, k) => { const n = noise(); if (roll() > 0.9993) spit = 1; spit *= 0.9975; const h = n - p; p = n; put(i, h * (0.16 + 0.5 * spit) * g * swell(k, long), -0.08, 0.04, false); }); },
    heartbeat: (at, g) => { thud(at, g * 0.7, 34, 0.24); thud(at + 0.23, g * 0.48, 26, 0.24); }, chime: (at, g) => bell(at, 76 + music.key, g * 0.42, 0, 1.6),
    hit: (at, g) => { thud(at, g * 0.95, 160); clapSound(at, g * 0.18); }, boom: (at, g) => { thud(at, g * 1.25, 200, 1.5); sweep(at, 1, g * 0.25, 900, 120, (k) => (1 - k) ** 2); },
    whoosh: (at, g, n) => sweep(at - 0.14, 0.36, g * 0.42, 600, 3600, undefined, n % 2 ? 0.8 : -0.8), pop: (at, g, n) => { let ph = 0; each(at, 0.09, (i, _x, k) => { ph += (TAU * (320 + 60 * (n % 5)) * 2.1 ** k) / RATE; put(i, Math.sin(ph) * g * 0.42 * Math.sin(Math.PI * k), n % 2 ? 0.3 : -0.3, 0.2, false); }); },
    tick: (at, g) => tock(at, g * 0.34, 3100), click: (at, g) => { tock(at, g * 0.5, 2400); tock(at + 0.07, g * 0.32, 1800); },
    shimmer: (at, g) => [0, 4, 7, 12, 16, 19].forEach((step, i) => bell(at + i * 0.05, 72 + music.key + step, g * 0.13, (i % 2 ? 1 : -1) * 0.5)), riser: (at, g) => sweep(at - 1.2, 1.2, g * 0.42, 220, 5200, (k) => k ** 2.6),
    slosh: (at, g) => [0, 0.16, 0.34].forEach((o, i) => sweep(at + o, 0.26, g * 0.5, i % 2 ? 900 : 380, i % 2 ? 340 : 1000, undefined, i % 2 ? 0.4 : -0.4)), scrape: (at, g) => sweep(at, 0.42, g * 0.3, 2400, 5200, (k) => Math.sin(Math.PI * k) * (0.6 + 0.4 * Math.sin(k * 90))),
  };
  function clapSound(at: number, g: number) { let lp = 0; each(at, 0.14, (i, x) => { const n = noise(); lp += 0.32 * (n - lp); put(i, (n - lp) * g * Math.exp(-x * 26), 0, 0.3, false); }); }

  const scenes = timeline(production), last = scenes.at(-1)!;
  if (music.mood !== "none") {
    const feel = FEELS[music.mood], step = 15 / music.bpm, chords = feel.chords[music.seed % feel.chords.length], root = 48 + music.key, wander = Array.from({ length: 64 }, roll);
    // The music lands with the last scene instead of being faded out under it.
    const end = scenes.length > 1 ? last.start : total, bars = Math.ceil(end / (step * 16));
    for (let bar = 0; bar < bars; bar += 1) {
      const chord = chords[bar % chords.length], t0 = bar * step * 16, long = Math.min(step * 16, end - t0); if (long <= 0.05) continue;
      // It opens thin and fills in, so there is somewhere to go.
      const full = scenes.length < 3 || t0 >= scenes[1].start - 0.01 || bar > 0;
      if (feel.pad > 0) pad(t0, long, chord.map((n) => root + n), 0.045 * feel.pad * (full ? 1 : 0.6));
      const play = (list: number[], fn: (at: number, s: number) => void) => list.forEach((s) => { const at = t0 + s * step + (s % 2 ? feel.swing * step : 0); if (at < end - 0.04) fn(at, s); });
      if (full) { play(feel.kick, (at) => { thud(at, 0.56, 118, 0.5, true); each(at, 0.26, (i, _x, k) => { if (i >= 0 && i < size) pump[i] = Math.min(pump[i], 0.4 + 0.6 * k ** 0.8); }); }); play(feel.clap, (at) => clap(at, 0.24)); }
      play(feel.hat, (at, s) => hat(at, 0.09 + 0.05 * wander[s]));
      play(feel.bass, (at, s) => bass(at, Math.min(end - at, feel.bass.length < 3 ? long * 0.8 : step * 1.7), root - 12 + chord[0] - (chord[0] > 6 ? 12 : 0) + (s % 8 === 7 ? 12 : 0), feel.bass.length > 9 ? 0.2 : 0.32));
      play(feel.notes, (at, s) => { const n = root + 12 + chord[Math.floor(wander[(s * 3 + (bar % 2) * 11) % 64] * chord.length)] + (wander[(s + 17) % 64] > 0.7 ? 12 : 0), pan = (wander[s + 20] - 0.5) * 1.1; if (feel.lead === "pluck") pluck(at, n, 0.12, pan); else if (feel.lead === "bell") bell(at, n, 0.085, pan, 1.1, true); else soft(at, n - 12, 0.17, pan * 0.5); });
    }
    if (scenes.length > 1) {
      const long = Math.min(3.4, total - last.start), home = chords[0].map((n) => root + n); pad(last.start, long, [...home, home[0] + 24], 0.05); bass(last.start, Math.min(1.8, long), root - 12, 0.34);
      home.forEach((n, i) => (feel.lead === "soft" ? soft : bell)(last.start + i * 0.05, n + 12, 0.1, (i - 1.5) * 0.4)); if (feel.kick.length) thud(last.start, 0.8, 170, 0.9, true);
    }
  }
  scenes.forEach(({ scene, start, end }, index) => scene.sounds.forEach((sound, n) => strikes(sound, end - start).forEach((one, k) => effects[sound.what](start + one.at, sound.loud, n + index + k, one.long ?? 0))));

  // Voices, and the real sound of each clip. A voice is brought to one level; the sound of a place or an action keeps its own, below it.
  const spoken = new Set([...talks, ...production.shots.filter((shot) => shot.maker === "speaking").map((shot) => shot.id)]);
  const pieces = scenes.flatMap(({ scene, start, end }) => scene.layers.flatMap((item) => (item.kind === "clip" && clips[item.clip] && item.volume > 0 ? [{ item, at: start + item.start, from: item.from, long: Math.min(item.end ?? end - start, end - start) - item.start }] : [])));
  // Where a clip simply runs on through a cut, its sound does too.
  const runsOn = (a: (typeof pieces)[number], b: (typeof pieces)[number]) => a !== b && a.item.clip === b.item.clip && a.item.volume === b.item.volume && Math.abs(a.at + a.long - b.at) < 0.01 && Math.abs(a.from + a.long - b.from) < 0.02;
  const gains = Object.fromEntries(Object.entries(clips).map(([id, sound]) => [id, steady(sound, 0.085, 8)]));
  for (const piece of pieces) {
    const { item } = piece, source = clips[item.clip], talk = item.lines.length > 0 || spoken.has(item.clip), into = talk ? voice : real, g = item.volume * (talk ? 1 : gains[item.clip]);
    const a = Math.round(piece.at * RATE), n = Math.min(Math.round(piece.long * RATE), size - a), skip = Math.round(item.from * RATE), soften = RATE * (talk ? 0.012 : 0.04), opens = !pieces.some((other) => runsOn(other, piece)), closes = !pieces.some((other) => runsOn(piece, other));
    for (let i = 0; i < n; i += 1) into[a + i] += (source[skip + i] ?? 0) * g * Math.min(1, opens ? i / soften : 1, closes ? (n - i) / soften : 1);
  }
  level(voice, 0.16);
  // The air of a place carries on through every scene that has the same one.
  for (let i = 0; i < scenes.length; ) {
    const { air: place } = scenes[i].scene; let to = i + 1; while (place && to < scenes.length && scenes[to].scene.air?.what === place.what) to += 1;
    if (place) breathe(place.what, scenes[i].start, scenes[to - 1].end, (t) => scenes.slice(i, to).findLast((one) => t >= one.start - 0.0001)!.scene.air!.loud); i = to;
  }
  const parts: Parts = { voice: buffer100(), recorded: buffer100(), effect: buffer100(), ambience: buffer100(), music: buffer100() }, each100 = RATE / STEPS;
  let follow = 0, said = 0, rest = 0;
  const wet = [room(send, 0), room(send, 23)], out: Track = { left, right };
  for (let i = 0; i < size; i += 1) {
    const loud = Math.abs(voice[i]); follow += (loud > follow ? 0.004 : 0.00004) * (loud - follow);
    const duck = 1 / (1 + follow * 16), g = music.loud * pump[i] * duck, under = 0.4 + 0.6 * duck, here = Math.min(parts.voice.length - 1, Math.floor(i / each100)), place = (real[i] + air[i]) * under;
    parts.voice[here] += voice[i] ** 2; parts.recorded[here] += (real[i] * under) ** 2; parts.ambience[here] += (air[i] * under) ** 2; parts.effect[here] += ((left[i] ** 2 + right[i] ** 2) / 2) * under ** 2; parts.music[here] += ((mLeft[i] ** 2 + mRight[i] ** 2) / 2) * g ** 2;
    left[i] = left[i] * under + mLeft[i] * g + wet[0][i] * 0.6 * duck + place; right[i] = right[i] * under + mRight[i] * g + wet[1][i] * 0.6 * duck + place;
    if (loud > 0.03) { said += voice[i] ** 2; rest += (left[i] ** 2 + right[i] ** 2) / 2; }
    left[i] += voice[i]; right[i] += voice[i];
  }
  if (said > 0) out.voiceOver = 10 * Math.log10(said / Math.max(rest, 1e-9));
  for (const part of Object.values(parts)) for (let i = 0; i < part.length; i += 1) part[i] = Math.sqrt(part[i] / each100);
  return { ...master(out), parts };

  function buffer100() { return new Float32Array(Math.max(1, Math.ceil(total * STEPS))); }
  function breathe(what: (typeof AIRS)[number], from: number, to: number, loud: (t: number) => number) {
    const long = to - from; let a = 0, b = 0, c = 0, now = loud(from), push = 0.5, aim = 0.5, drop = 0;
    each(from, long, (i, x) => {
      const n = noise(), edge = Math.min(1, x / 0.35, (long - x) / 0.35); now += 0.0002 * (loud(from + x) - now); if (i % 12000 === 0) aim = 0.25 + 0.75 * roll(); push += 0.00004 * (aim - push); let v = 0;
      if (what === "room") { a += 0.03 * (n - a); b += 0.004 * (n - b); v = (a - b) * 0.5; }
      if (what === "rain") { a += 0.5 * (n - a); b += 0.08 * (n - b); if (roll() > 0.9985) drop = 0.7 * roll(); drop *= 0.985; v = (a - b) * (0.13 + drop); }
      if (what === "wind") { const f = 0.012 + 0.05 * push; a += f * (n - a); b += f * (a - b); v = b * (0.6 + 2.2 * push); }
      if (what === "sea") { const wave = 0.5 + 0.5 * Math.sin(TAU * x * 0.13 - 1.2); a += (0.05 + 0.25 * wave) * (n - a); b += 0.01 * (n - b); v = (a - b) * (0.08 + 0.34 * wave ** 2); }
      if (what === "hum") { c += 0.02 * (n - c); v = 0.09 * Math.sin(TAU * 100 * x) + 0.045 * Math.sin(TAU * 200 * x + 1) + 0.018 * Math.sin(TAU * 300 * x) + c * 0.1; }
      if (what === "crickets") { const chirp = (x * 2.3) % 1; a += 0.02 * (n - a); v = a * 0.14 + (chirp < 0.42 ? 0.07 * Math.sin(TAU * 4350 * x) * Math.max(0, Math.sin(TAU * 34 * x)) * Math.sin((Math.PI * chirp) / 0.42) : 0); }
      if (i >= 0 && i < size) air[i] += v * edge * now;
    });
  }
  function room(x: Float32Array, off: number): Float32Array {
    const o = new Float32Array(size);
    for (const [d, f] of [[1557, 0.8], [1617, 0.79], [1491, 0.81], [1422, 0.82], [1277, 0.83], [1356, 0.82]]) { const n = d + off, b = new Float32Array(n); let p = 0, l = 0; for (let i = 0; i < size; i += 1) { const y = b[p]; l += 0.45 * (y - l); b[p] = x[i] + l * f; p = (p + 1) % n; o[i] += y / 6; } }
    for (const d of [225, 556]) { const n = d + off, b = new Float32Array(n); let p = 0; for (let i = 0; i < size; i += 1) { const y = b[p] - 0.5 * o[i]; b[p] = o[i] + 0.5 * y; p = (p + 1) % n; o[i] = y; } }
    return o;
  }
}

/** What brings a clip's own sound to a usual level. Its quiet moments aren't counted, so one tap isn't blown up. */
function steady(x: Float32Array, target: number, most: number): number { let sum = 0, n = 0; for (const v of x) if (Math.abs(v) > 0.004) { sum += v * v; n += 1; } return n < RATE * 0.02 ? 1 : Math.min(most, target / Math.sqrt(sum / n)); }
/** Brings a recorded voice to a steady level, whatever the clip came with. */
function level(x: Float32Array, target: number) {
  let sum = 0, n = 0; for (const v of x) if (Math.abs(v) > 0.01) { sum += v * v; n += 1; }
  if (n < RATE * 0.1) return; const g = Math.min(6, target / Math.sqrt(sum / n)); for (let i = 0; i < x.length; i += 1) x[i] *= g;
}
function master(track: Track): Track {
  let peak = 0; const fade = RATE * 0.3;
  for (const channel of [track.left, track.right]) { let hp = 0, before = 0; for (let i = 0; i < channel.length; i += 1) { hp = 0.9968 * (hp + channel[i] - before); before = channel[i]; channel[i] = Math.tanh(hp * 1.3) * Math.min(1, (channel.length - i) / fade); peak = Math.max(peak, Math.abs(channel[i])); } }
  if (peak === 0) return track;
  // Every production ends up about as loud as the next: its fuller half is measured, then peaks are rounded off, never clipped. Packing a sharp knock into a file makes its peak about a quarter higher, so room is left for that.
  const block = RATE * 0.4, loud: number[] = []; for (let at = 0; at + block <= track.left.length; at += block) { let sum = 0; for (let i = at; i < at + block; i += 1) sum += track.left[i] ** 2 + track.right[i] ** 2; loud.push(Math.sqrt(sum / block / 2)); }
  loud.sort((a, b) => b - a); const half = loud.slice(0, Math.max(1, loud.length >> 1)), g = Math.min(3, 0.17 / Math.max(0.02, half.reduce((a, b) => a + b, 0) / half.length));
  for (const channel of [track.left, track.right]) for (let i = 0; i < channel.length; i += 1) { const v = channel[i] * g, a = Math.abs(v); channel[i] = a < 0.5 ? v : Math.sign(v) * (0.5 + 0.28 * Math.tanh((a - 0.5) / 0.28)); }
  return track;
}

/**
 * When each word is said, found from the recording itself. A line is placed on
 * the stretch of sound that best fits its length; words share it by length.
 * A transcript with real word times can replace this whenever one is available.
 */
export function wordTimes(lines: readonly string[], sound: Float32Array | undefined, from: number, to: number): { text: string; start: number; end: number; line: number }[] {
  if (!lines.length || to <= from) return [];
  const step = 0.03, count = Math.max(1, Math.floor((to - from) / step)), power = Array.from({ length: count }, (_, i) => { let sum = 0; const a = Math.floor((from + i * step) * RATE), n = Math.floor(step * RATE); for (let j = 0; j < n; j += 1) sum += (sound?.[a + j] ?? 0) ** 2; return Math.sqrt(sum / n); });
  const sorted = [...power].sort((a, b) => a - b), quiet = sorted[Math.floor(count * 0.2)] ?? 0, loud = sorted[Math.floor(count * 0.95)] ?? 0, gate = quiet + (loud - quiet) * 0.16, voiced = power.map((v) => (loud > 0.002 && v > gate ? 1 : -1)), sum = [0];
  voiced.forEach((v) => sum.push(sum.at(-1)! + v));
  const weights = lines.map((line) => line.split(/\s+/).reduce((n, word) => n + word.length + 1.6 + (/[.,!?]$/.test(word) ? 3 : 0), 0)), out: { text: string; start: number; end: number; line: number }[] = [];
  const wanted = weights.map((w) => w / 15.5), spare = Math.max(0, (to - from) - wanted.reduce((a, b) => a + b, 0));
  // best[l][i]: the best score with the first l lines finished by step i.
  let best = new Array<number>(count + 1).fill(0); const back: { a: number; b: number }[][] = [];
  lines.forEach((_line, l) => {
    const next = new Array<number>(count + 1).fill(-Infinity), pick: { a: number; b: number }[] = []; const natural = wanted[l] / step;
    for (let b = 1; b <= count; b += 1) {
      next[b] = next[b - 1]; pick[b] = pick[b - 1] ?? { a: 0, b };
      for (let n = Math.max(1, Math.floor(natural * 0.55)); n <= Math.min(b, Math.ceil(natural * 1.6)); n += 1) {
        const a = b - n, edges = (voiced[a] > 0 ? 3 : 0) + (voiced[b - 1] > 0 ? 3 : 0) + (a === 0 || voiced[a - 1] < 0 ? 4 : 0) + (b === count || voiced[b] < 0 ? 4 : 0);
        const score = best[a] + (sum[b] - sum[a]) + edges - (Math.abs(n - natural) / natural) * 14; if (score > next[b]) { next[b] = score; pick[b] = { a, b }; }
      }
    }
    back.push(pick); best = next;
  });
  const spans: { a: number; b: number }[] = []; let edge = count;
  for (let l = lines.length - 1; l >= 0; l -= 1) { const found = back[l][edge]; if (!found || !Number.isFinite(best[count])) { spans.length = 0; break; } spans.unshift(found); edge = found.a; }
  let at = from + spare * 0.15;
  lines.forEach((line, l) => {
    const span = spans[l], start = span ? from + span.a * step : at, long = span ? (span.b - span.a) * step : wanted[l]; at = start + long + spare / (lines.length + 1);
    let t = start; for (const word of line.split(/\s+/)) { const w = word.length + 1.6 + (/[.,!?]$/.test(word) ? 3 : 0), d = (w / weights[l]) * long; out.push({ text: word, start: t, end: t + d, line: l }); t += d; }
  });
  return out;
}

/** Every subtitle word on the finished video's own clock. */
export function subtitleWords(production: Production, clips: ClipSound = {}) {
  let line = 0;
  return timeline(production).flatMap(({ scene, start, end }) => scene.layers.filter((item): item is ClipLayer => item.kind === "clip" && item.lines.length > 0).flatMap((item) => {
    const long = Math.min(item.end ?? end - start, end - start) - item.start, words = wordTimes(item.lines, clips[item.clip], item.from, item.from + long).map((word) => ({ ...word, start: word.start - item.from + start + item.start, end: word.end - item.from + start + item.start, line: word.line + line }));
    line += item.lines.length; return words;
  }));
}

/** The stretches where someone is speaking: loud enough, and with the pitch of a voice. */
export function speech(sound: Float32Array): { start: number; end: number }[] {
  const step = 0.05, n = Math.floor(step * RATE), voiced: boolean[] = [], loud: number[] = [];
  for (let at = 0; at + n + 600 < sound.length; at += n) {
    let power = 0; for (let i = 0; i < n; i += 1) power += sound[at + i] ** 2;
    let best = 0; if (power / n > 6e-5) for (let lag = 120; lag < 600; lag += 3) { let cross = 0, other = 0; for (let i = 0; i < n; i += 3) { cross += sound[at + i] * sound[at + i + lag]; other += sound[at + i + lag] ** 2; } best = Math.max(best, cross / Math.sqrt((power / 3) * other + 1e-12)); }
    loud.push(Math.sqrt(power / n)); voiced.push(best > 0.6);
  }
  const top = [...loud].sort((a, b) => b - a)[Math.floor(loud.length * 0.1)] ?? 0, runs: { start: number; end: number }[] = [];
  voiced.forEach((yes, i) => { if (!yes || loud[i] < top * 0.12) return; const last = runs.at(-1); if (last && i * step - last.end < 0.32) last.end = (i + 1) * step; else runs.push({ start: i * step, end: (i + 1) * step }); });
  // Consonants at either edge have no pitch, so a little air is kept on both sides.
  return runs.filter((run) => run.end - run.start >= 0.15).map((run) => ({ start: Math.max(0, run.start - 0.08), end: Math.min(sound.length / RATE, run.end + 0.16) }));
}

/** What a listener would complain about, measured on the finished mix. Cut-off words are found separately. */
export function soundProblems(production: Production, track: Track): string[] {
  const out: string[] = [], speaks = production.scenes.some((scene) => scene.layers.some((item) => item.kind === "clip" && item.lines.length > 0)); let peak = 0, stuck = 0, run = 0;
  for (const channel of [track.left, track.right]) for (const value of channel) { const a = Math.abs(value); peak = Math.max(peak, a); if (a > 0.985) { run += 1; if (run > 3) stuck += 1; } else run = 0; }
  if (peak < 0.01 && (speaks || production.music.mood !== "none" || production.scenes.some((scene) => scene.sounds.length))) out.push("The sound is missing.");
  if (stuck > 40) out.push("The sound is so loud that it crackles.");
  if (speaks && track.voiceOver !== undefined && track.voiceOver < 10) out.push(`The voice is hard to hear: only ${track.voiceOver.toFixed(0)} dB above the music and effects. Make the music or the effects under it quieter.`);
  return out;
}

type Runs = Record<string, { start: number; end: number }[]>;
/**
 * The director plans cuts before anything is filmed. Once a clip exists, each
 * cut is moved to where the person really starts and stops speaking. Where the
 * voice runs straight on into the next piece, the cut stays where it was put.
 */
export function fitTo(production: Production, spoken: Runs, longs: Record<string, number>): Production {
  const next = structuredClone(production);
  for (const [id, runs] of Object.entries(spoken)) {
    if (!next.shots.find((shot) => shot.id === id)?.lines.length) continue;
    const uses = next.scenes.flatMap((scene) => scene.layers.filter((item): item is ClipLayer => item.kind === "clip" && item.clip === id).map((item) => ({ scene, item })));
    const edges = uses.map(({ scene, item }) => [item.from, item.from + (item.end ?? scene.seconds) - item.start]), joined = (at: number, side: 0 | 1, self: number) => edges.some((edge, i) => i !== self && Math.abs(edge[side] - at) < 0.06);
    uses.forEach(({ scene, item }, index) => {
      if (!item.lines.length || item.start > 0 || item.end !== undefined) return;
      const [from, to] = edges[index], opening = joined(from, 1, index) ? undefined : runs.find((run) => run.start < from && run.end > from + 0.05), closing = joined(to, 0, index) ? undefined : runs.find((run) => run.start < to - 0.05 && run.end > to);
      const a = opening && from - opening.start < 0.8 ? opening.start : from, b = Math.min(longs[id] - 0.02, closing && closing.end - to < 0.9 ? closing.end : to);
      item.from = a; scene.seconds = b - a;
    });
  }
  return next;
}
export const spokenIn = (clips: ClipSound): Runs => Object.fromEntries(Object.entries(clips).map(([id, sound]) => [id, speech(sound)]));
/** The same, from the sound itself. Also says what was filmed but not used. */
export function fitToSpeech(production: Production, clips: ClipSound): { production: Production; notes: string[] } {
  const spoken = spokenIn(clips), next = fitTo(production, spoken, Object.fromEntries(Object.entries(clips).map(([id, sound]) => [id, sound.length / RATE])));
  const pieces = next.scenes.flatMap((scene) => scene.layers.flatMap((item) => (item.kind === "clip" ? [{ id: item.clip, from: item.from, to: item.from + (item.end ?? scene.seconds) - item.start }] : [])));
  const notes = Object.entries(spoken).flatMap(([id, runs]) => (next.shots.find((shot) => shot.id === id)?.lines.length ? runs.filter((run) => !pieces.some((piece) => piece.id === id && Math.min(piece.to, run.end) - Math.max(piece.from, run.start) > 0.15)).map((run) => `Something is said at ${run.start.toFixed(1)}–${run.end.toFixed(1)} s of "${id}" that this edit leaves out.`) : []));
  return { production: next, notes };
}
