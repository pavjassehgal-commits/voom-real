/**
 * Finished productions for invented businesses, one in each register. They
 * stand in for the director in simulated runs and prove that the language can
 * hold very different work. They are hand-directed: NOT examples of what the
 * live director wrote, and never shown to it, so it can't copy them.
 *
 * One exception: the first cut of "The sink shake" is the live director's own
 * edit from its first real film. Its shots are described here as they would be
 * now, with the bottle standing still; the clips are the ones filmed then. Its
 * second cut was made by hand, to stand in for the director's.
 */
import type { z } from "zod";
import type { productionSchema } from "./language.ts";

export interface Sample { brief: string; production: z.input<typeof productionSchema>; files: { product?: string; logo?: string; clips: Record<string, string> };
  /** A second cut from the same clips, for when they turned out not to be usable as planned. */
  recut?: z.input<typeof productionSchema> }

const stitch = (y: number, start: number) => Array.from({ length: 11 }, (_, i) => ({ kind: "shape" as const, shape: "box" as const, x: 4 + i * 9.2, y: y + (i % 2 ? 0.5 : -0.5), w: 6, h: 1.5, round: 50, colour: "accent" as const, rotate: i % 2 ? 7 : -7, start: start + i * 0.045, enter: "pop" as const }));

const SINK = {
  title: "The sink shake",
  idea: "A presenter calls your private leak check one step ahead of you, as flatly as a safety briefing, then drops the bottle head first in beside a laptop and tells you to stop.",
  register: "humorous",
  palette: { accent: "#FF6A14", ink: "#17120F", lead: "#FF5B0A", paper: "#FFF3E6", second: "#5A514B" },
  type: { body: "public_sans", display: "public_sans", tight: -0.045 },
  music: { bpm: 90, key: 0, loud: 0, mood: "none", seed: 27 },
  subtitles: { behind: "ink", colour: "paper", look: "none", y: 82 },
  shots: [
    { action: "The bottle stands upright and closed on the worktop beside them, label to the camera, from start to end. They keep both hands flat on the edge of the sink and say each line to the lens without looking away", delivery: "Flat, even, unhurried, looking straight into the lens. A short clean pause after each sentence. No smile.", framing: "Vertical, locked-off camera, waist up, the person standing behind the sink and facing the lens. The bottle is on the worktop at the left. The top quarter of the frame is plain wall.", id: "ritual1", lines: ["You do this.", "Screw it shut. Over the sink. Shake."], maker: "speaking", person: "An invented adult in their mid thirties, short dark curly hair, round tortoiseshell glasses, a plain charcoal crew-neck jumper with sleeves pushed to the elbows. Completely straight-faced, the calm of a cabin crew member who has given this briefing a thousand times.", place: "A small real home kitchen in flat morning window light. A slightly scratched stainless steel sink, a drying rack with two mugs, a crumpled tea towel, plain off-white tiles, a bare stretch of wall above the person's head.", seconds: 6, showsProduct: true, sound: "Loud liquid sloshing inside a steel bottle from the very first frame, the squeak of the lid, quiet kitchen room tone." },
    { action: "The bottle stands still on the worktop beside them, closed, label to the camera. On the last line they hold the look for a beat too long", delivery: "Same flat safety-briefing voice, short pauses between sentences. 'All day' comes after a slightly longer beat, quieter.", framing: "Vertical, locked-off camera, waist up, facing the lens from behind the sink. The bottle is on the worktop at the left. The top quarter of the frame is plain wall.", id: "ritual2", lines: ["Check underneath. Shake again. Now carry it bolt upright. All day."], maker: "speaking", person: "The same invented adult in their mid thirties, short dark curly hair, round tortoiseshell glasses, plain charcoal crew-neck jumper with sleeves pushed to the elbows. Completely straight-faced, cabin crew calm.", place: "The same small kitchen in flat morning window light: scratched stainless sink, drying rack with two mugs, crumpled tea towel, off-white tiles, bare wall above.", seconds: 6, showsProduct: true, sound: "One hard slosh, a soft footstep, quiet kitchen room tone." },
    { action: "The bottle stands still on the worktop next to an open tote. They slide the laptop into the tote, put the tote on their shoulder, say the line to the lens and stay there", delivery: "Said once, gently and flatly, to the lens, after the bag is on the shoulder. Then silence.", framing: "Vertical, locked-off camera, waist up, tote bag large in the lower middle of the frame on the worktop. The top quarter of the frame is plain wall.", id: "bag", lines: ["You can stop now."], maker: "speaking", person: "The same invented adult in their mid thirties, short dark curly hair, round tortoiseshell glasses, plain charcoal crew-neck jumper with sleeves pushed to the elbows. Completely straight-faced.", place: "The same small kitchen in flat morning window light. On the worktop beside the sink stands an open, plain dark canvas tote bag, with a silver laptop with no markings next to it.", seconds: 8, showsProduct: true, sound: "Laptop sliding into canvas, a dull thud and one slosh as the bottle lands, the rustle of the bag going onto the shoulder, then quiet room tone." },
  ],
} satisfies Omit<z.input<typeof productionSchema>, "scenes">;
/** The real bottle, upside down and shaken hard. */
const shaken = (from: number, x = 50, y = 52, w = 43.6) => ({ kind: "picture" as const, asset: "product", cutout: true, x, y, w, rotate: 180, start: from, keys: [[0, 0, 180], [0.1, -7, 190], [0.21, 6, 171], [0.32, -6, 188], [0.43, 5, 173], [0.56, 0, 180]].map(([t, dy, rotate]) => ({ t: from + t, y: y + dy, rotate })) });
/** A drawn tote with the real bottle head first in it, beside a laptop. */
const tote = (drop: boolean) => [
  { kind: "shape" as const, shape: "box" as const, x: 34, y: 58, w: 36, h: 44, round: 6, colour: "second" as const, rotate: -3 },
  { kind: "picture" as const, asset: "product", cutout: true, x: 62, y: 56, w: 29, rotate: 184, shadow: false, ...(drop ? { keys: [{ t: 0.25, y: -40, rotate: 200 }, { t: 0.62, y: 57.5, rotate: 184 }, { t: 0.78, y: 56, rotate: 184 }] } : {}) },
  { kind: "drawing" as const, shows: "a tote bag", d: "M10 32 L90 32 L96 100 L4 100 Z", x: 50, y: 74, w: 88, fill: "ink" as const },
  { kind: "drawing" as const, shows: "a tote bag", d: "M30 34 Q28 78 50 80 Q72 78 70 34", x: 50, y: 74, w: 88, stroke: "paper" as const, line: 3 },
];
const SHIRT = "M34 6 Q50 20 66 6 L84 12 L104 34 L90 48 L80 40 L80 130 L20 130 L20 40 L10 48 L-4 34 L16 12 Z";
const bun = (i: number, end?: number) => ({ kind: "shape" as const, shape: "circle" as const, x: 26 + (i % 3) * 24, y: 47.5 + Math.floor(i / 3) * 12.5, w: 19, h: 19, colour: "lead" as const, ...(end === undefined ? {} : { end, exit: "shrink" as const }) });
const swirl = (i: number, end?: number) => { const { x, y } = bun(i); return { kind: "drawing" as const, shows: "mark: the bun's swirl", d: "M50 47 Q58 44 59 53 Q58 63 47 62 Q35 59 36 46 Q40 31 55 32 Q73 36 71 55 Q67 74 48 75", x, y, w: 19, stroke: "ink" as const, line: 5, ...(end === undefined ? {} : { end, exit: "shrink" as const }) }; };
const buns = (left: readonly (readonly [number, number?])[]) => left.flatMap(([i, end]) => [bun(i, end), swirl(i, end)]);
const tray = { kind: "shape" as const, shape: "box" as const, x: 50, y: 60, w: 78, h: 72, round: 14, colour: "ink" as const };

export const SAMPLES: Record<string, Sample> = {
  tumble_dare: {
    brief: "tumble", files: { product: "tumble_product.jpg", clips: { car: "tumble_lite.mp4" } },
    production: {
      title: "White shirt", idea: "She proves the bottle can't leak by risking the one thing you would never risk: a clean white shirt.", register: "humorous",
      palette: { paper: "#FFF3E2", ink: "#1D1410", lead: "#F26A21", second: "#FFC9A3", accent: "#FFD84A" }, type: { display: "bricolage", body: "bricolage", tight: -0.04 },
      music: { mood: "playful", bpm: 112, key: 5, seed: 12, loud: 0.62 }, subtitles: { look: "words", y: 74, colour: "paper", behind: "ink" },
      shots: [{ id: "car", maker: "speaking", seconds: 8, person: "A woman of about 32 in a plain white cotton shirt", place: "The driver's seat of an ordinary parked car", framing: "Arm's length phone selfie, waist up", lines: ["This is full. This shirt is white.", "And I'm not even nervous."], delivery: "Dry, quick, quietly amused", action: "She holds the bottle still beside her face, upright, label to the phone. She looks down at her shirt, then back at the phone", showsProduct: true }],
      scenes: [
        { job: "Set the stakes in one breath", seconds: 0.85, ground: { colour: "ink" }, layers: [{ kind: "clip", clip: "car", x: 50, y: 50, from: 0, focus: [50, 46], zoom: 1.12, lines: ["This is full."] }], sounds: [] },
        { job: "Show what is at risk, on the word", seconds: 1.27, ground: { colour: "lead" }, layers: [
          { kind: "clip", clip: "car", x: 50, y: 50, from: 0.85, seen: false, lines: ["This shirt is white."] },
          { kind: "drawing", shows: "a white shirt", cm: 0, d: SHIRT, x: 50, y: 66, w: 92, fill: "paper", enter: "rise" }, { kind: "drawing", shows: "mark", d: "M50 20 L50 130", x: 50, y: 66, w: 92, stroke: "second", line: 1.2 },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 24, w: 30.4, keys: [{ t: 0, rotate: 0 }, { t: 0.85, rotate: 138 }] },
        ], sounds: [{ at: 0, what: "whoosh", loud: 0.4 }, { at: 0.6, what: "slosh", loud: 0.6 }] },
        { job: "The dare, close enough to look for a leak", seconds: 1.87, ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "car", x: 50, y: 50, from: 2.12, focus: [48, 46], zoom: 1.45 },
          { kind: "shape", shape: "box", x: 50, y: 15.5, w: 62, h: 15, round: 50, colour: "accent", start: 0.3, enter: "pop" },
          { kind: "text", text: "Drops: 0", x: 50, y: 15.5, size: 10.5, colour: "ink", start: 0.36, enter: "pop", idle: "breathe" },
        ], sounds: [{ at: 0.05, what: "slosh", loud: 0.5 }, { at: 0.3, what: "pop", loud: 0.7 }, { at: 0.8, what: "tick" }, { at: 1.2, what: "tick" }, { at: 1.6, what: "tick" }] },
        { job: "The product itself takes the dare further", seconds: 1.07, cut: "whip", ground: { colour: "lead" }, layers: [
          { kind: "text", text: "T", x: 21, y: 50, fit: [34, 40], colour: "paper", enter: "slam" }, { kind: "text", text: "P", x: 80, y: 50, fit: [34, 40], colour: "paper", enter: "slam" },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 50, w: 31.7, keys: [{ t: 0.1, rotate: 0 }, { t: 0.5, rotate: -180 }] },
        ], sounds: [{ at: 0, what: "whoosh" }, { at: 0.42, what: "hit", loud: 0.7 }] },
        { job: "And further", seconds: 1.07, ground: { colour: "accent" }, layers: [
          { kind: "text", text: "SHAKE\nSHAKE\nSHAKE", x: 50, y: 50, fit: [98, 92], leading: 0.8, colour: "ink", enter: "slam", idle: "tremble" },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 50, w: 34.3, rotate: 180, keys: [{ t: 0, y: 50, rotate: 180 }, { t: 0.13, y: 40, rotate: 192 }, { t: 0.27, y: 59, rotate: 170 }, { t: 0.4, y: 41, rotate: 190 }, { t: 0.54, y: 58, rotate: 172 }, { t: 0.72, y: 50, rotate: 180 }] },
        ], sounds: [{ at: 0.05, what: "slosh", loud: 0.9 }, { at: 0.4, what: "slosh", loud: 0.7 }] },
        { job: "Hold it over the shirt and wait", seconds: 0.85, ground: { colour: "lead" }, layers: [
          { kind: "clip", clip: "car", x: 50, y: 50, from: 4.55, seen: false, lines: ["And"] },
          { kind: "drawing", shows: "a white shirt", cm: 0, d: SHIRT, x: 50, y: 82, w: 120, fill: "paper" }, { kind: "drawing", shows: "mark", d: "M50 20 L50 130", x: 50, y: 82, w: 120, stroke: "second", line: 1.2 },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 24, w: 40.9, rotate: 180 },
        ] },
        { job: "Her verdict", seconds: 2.1, ground: { colour: "ink" }, layers: [{ kind: "clip", clip: "car", x: 50, y: 50, from: 5.76, focus: [56, 40], zoom: 1.6, lines: ["I'm not even nervous."] }] },
        { job: "Name it and stop", seconds: 3.2, cut: "circle", ground: { colour: "paper" }, layers: [
          { kind: "shape", shape: "circle", x: 50, y: 45, w: 92, h: 92, colour: "accent", enter: "pop" },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 45, w: 32.3, enter: "drop", start: 0.1, sweep: true },
          { kind: "text", text: "Stays in the bottle.", x: 50, y: 85, size: 10.4, colour: "ink", start: 0.55, enter: "rise", by: "word", stagger: 0.09 },
        ], sounds: [{ at: 0.42, what: "hit", loud: 0.6 }, { at: 0.6, what: "shimmer", loud: 0.7 }] },
      ],
    },
  },

  sink_shake: {
    brief: "tumble", files: { product: "tumble_product.jpg", clips: { ritual1: "ritual1.mp4", ritual2: "ritual2.mp4", bag: "bag.mp4" } },
    production: { ...SINK, scenes: [
        { job: "Catch them mid-shake and tell them it's about them.", seconds: 1.6, ground: { colour: "ink" }, layers: [{ clip: "ritual1", focus: [50, 55], from: 0, kind: "clip", lines: ["You do this."], shade: "top", x: 50, y: 50, zoom: 1.12 }, { colour: "paper", kind: "text", leading: 0.94, size: 25, text: "You do\n*this.*", weight: 900, width: 94, x: 50, y: 17 }], sounds: [{ at: 0, loud: 1, what: "slosh" }, { at: 0.45, loud: 0.8, what: "slosh" }] },
        { job: "Step one of the briefing.", seconds: 1.3, ground: { colour: "ink" }, layers: [{ clip: "ritual1", focus: [50, 62], from: 1.6, kind: "clip", lines: ["Screw it shut."], shade: "top", x: 50, y: 50, zoom: 1.4 }, { colour: "paper", kind: "text", leading: 0.98, size: 18, text: "Screw it\nshut.", weight: 900, width: 90, x: 50, y: 15 }], sounds: [{ at: 0, loud: 0.6, what: "tick" }] },
        { job: "Step two.", seconds: 1.4, ground: { colour: "ink" }, layers: [{ clip: "ritual1", focus: [50, 55], from: 2.9, kind: "clip", lines: ["Over the sink."], shade: "top", x: 50, y: 50, zoom: 1.05 }, { colour: "paper", kind: "text", leading: 0.98, size: 18, text: "Over the\nsink.", weight: 900, width: 90, x: 50, y: 15 }], sounds: [{ at: 0, loud: 0.6, what: "tick" }] },
        { job: "The shake they know.", seconds: 1.7, ground: { colour: "ink" }, layers: [{ clip: "ritual1", focus: [50, 60], from: 4.3, kind: "clip", lines: ["Shake."], shade: "top", x: 50, y: 50, zoom: 1.3 }, { colour: "accent", idle: "tremble", kind: "text", size: 27, text: "Shake.", weight: 900, width: 96, x: 50, y: 15 }], sounds: [{ at: 0.1, loud: 0.8, what: "slosh" }] },
        { job: "Step four, the inspection.", seconds: 1.6, ground: { colour: "ink" }, layers: [{ clip: "ritual2", focus: [50, 45], from: 0, kind: "clip", lines: ["Check underneath."], shade: "top", x: 50, y: 50, zoom: 1.25 }, { colour: "paper", kind: "text", leading: 0.98, size: 15, text: "Check\nunderneath.", weight: 900, width: 94, x: 50, y: 15 }], sounds: [{ at: 0, loud: 0.6, what: "tick" }] },
        { job: "They were already about to do it again.", seconds: 1.3, ground: { colour: "ink" }, layers: [{ clip: "ritual2", focus: [50, 60], from: 1.6, kind: "clip", lines: ["Shake again."], shade: "top", x: 50, y: 50, zoom: 1.45 }, { colour: "paper", idle: "tremble", kind: "text", leading: 0.95, size: 23, text: "Shake\n*again.*", weight: 900, width: 94, x: 50, y: 16 }], sounds: [{ at: 0.1, loud: 0.9, what: "slosh" }] },
        { job: "The careful carry.", seconds: 1.8, ground: { colour: "ink" }, layers: [{ clip: "ritual2", focus: [50, 52], from: 2.9, kind: "clip", lines: ["Now carry it bolt upright."], shade: "top", x: 50, y: 50, zoom: 1.05 }, { colour: "paper", kind: "text", size: 13.5, text: "Now carry it\nbolt upright.", weight: 900, width: 94, x: 50, y: 15 }], sounds: [{ at: 0, loud: 0.6, what: "tick" }] },
        { job: "Let the absurdity of the whole day sit.", seconds: 1.3, ground: { colour: "ink" }, layers: [{ clip: "ritual2", focus: [50, 40], from: 4.7, kind: "clip", lines: ["All day."], shade: "top", x: 50, y: 50, zoom: 1.4 }, { colour: "paper", kind: "text", size: 21, text: "All day.", weight: 900, width: 94, x: 50, y: 14 }], sounds: [] },
        { job: "Give them something to lose: the laptop goes in.", seconds: 1.9, ground: { colour: "ink" }, layers: [{ clip: "bag", focus: [50, 60], from: 0, kind: "clip", x: 50, y: 50, zoom: 1.15 }], sounds: [{ at: 1.2, loud: 0.4, what: "scrape" }] },
        { job: "Head first, right beside it, no check.", seconds: 2.4, ground: { colour: "ink" }, layers: [{ clip: "bag", focus: [50, 58], from: 1.9, kind: "clip", x: 50, y: 50, zoom: 1.25 }], sounds: [{ at: 0.9, loud: 0.6, what: "hit" }, { at: 1, loud: 0.6, what: "slosh" }] },
        { job: "Release them from the ritual.", seconds: 1.5, ground: { colour: "ink" }, layers: [{ clip: "bag", focus: [50, 45], from: 4.3, kind: "clip", lines: ["You can stop now."], shade: "top", x: 50, y: 50, zoom: 1.05 }, { colour: "paper", kind: "text", leading: 0.98, size: 18, start: 0.1, text: "You can\nstop now.", weight: 900, width: 92, x: 50, y: 15 }], sounds: [] },
        { job: "Hold on the upside-down bottle and make the promise.", hear: [{ what: "nothing drips", by: "quiet", at: 0.4 }], seconds: 2.4, ground: { colour: "ink" }, layers: [{ clip: "bag", focus: [50, 52], from: 5.6, kind: "clip", shade: "top", volume: 0.5, x: 50, y: 50, zoom: 1.65 }, { colour: "paper", kind: "text", size: 15.5, start: 0.25, text: "It stays in\nthe *bottle.*", weight: 900, width: 92, x: 50, y: 16 }], sounds: [{ at: 0.25, loud: 0.7, what: "click" }], camera: { ease: "even", from: [50, 50, 1], to: [50, 50, 1.05] } },
        { job: "Say who it is and where to get it.", hear: [{ what: "the briefing is over", by: "quiet", at: 0.8 }], seconds: 3, ground: { colour: "paper" }, layers: [{ asset: "product", cutout: true, kind: "picture", w: 15.2, x: 50, y: 37 }, { colour: "ink", kind: "text", size: 23, text: "tumble", weight: 900, width: 92, x: 50, y: 70 }, { colour: "second", enter: "fade", face: "body", kind: "text", size: 4.1, start: 0.3, text: "Steel body. Sealed screw lid. Carry handle.", weight: 500, width: 92, x: 50, y: 78.5 }, { colour: "lead", h: 12, kind: "shape", round: 6, shape: "box", start: 0.6, w: 62, x: 50, y: 86 }, { colour: "ink", face: "body", kind: "text", size: 5.6, start: 0.6, text: "Order it online", width: 58, x: 50, y: 86 }], sounds: [{ at: 0, loud: 0.5, what: "click" }, { at: 0.6, loud: 0.5, what: "tick" }] },
    ] },
    recut: { ...SINK, scenes: [
        { job: "Catch them mid-shake and tell them it's about them.", seconds: 1.35, ground: { colour: "lead" }, layers: [
          { kind: "clip", clip: "ritual1", x: 50, y: 50, from: 0, end: 0.5, focus: [50, 55], zoom: 1.12, shade: "top", lines: ["You do this."] }, { kind: "clip", clip: "ritual1", x: 50, y: 50, from: 0.5, start: 0.5, end: 0.7, seen: false },
          { kind: "text", text: "You do", x: 50, y: 17, size: 20, weight: 900, colour: "paper", end: 0.5 },
          { kind: "text", text: "THIS", x: 50, y: 50, fit: [97, 78], weight: 900, colour: "ink", start: 0.5 }, shaken(0.5),
        ], sounds: [{ at: 0, what: "slosh", loud: 0.7 }, { at: 0.5, what: "slosh", loud: 1 }, { at: 0.85, what: "slosh", loud: 0.8 }] },
        { job: "Step one, drawn like a safety card.", seconds: 1.15, ground: { colour: "paper" }, layers: [
          { kind: "clip", clip: "ritual1", x: 50, y: 50, from: 1.0, seen: false, lines: ["Screw it shut."] },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 78, w: 62.7, shadow: false },
          { kind: "drawing", shows: "mark", d: "M12 46 Q50 78 88 46 M88 46 L86 62 M88 46 L72 50", x: 50, y: 53, w: 74, stroke: "ink", line: 4, start: 0.15, enter: "draw", drawFor: 0.45 },
          { kind: "text", text: "Screw it shut.", x: 50, y: 17, size: 13.5, weight: 900, colour: "ink" },
        ], sounds: [{ at: 0, what: "tick", loud: 0.6 }, { at: 0.3, what: "scrape", loud: 0.35 }] },
        { job: "Step two. They have given this briefing before.", seconds: 0.88, ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "ritual1", x: 50, y: 50, from: 2.32, end: 0.88, focus: [50, 27], zoom: 2, shade: "bottom", lines: ["Over the sink."] },
          { kind: "text", text: "Over the sink.", x: 50, y: 73, size: 13.5, weight: 900, colour: "paper" },
        ], sounds: [{ at: 0, what: "tick", loud: 0.6 }] },
        { job: "The shake they know, with the real bottle.", seconds: 1.1, ground: { colour: "accent" }, layers: [
          { kind: "clip", clip: "ritual1", x: 50, y: 50, from: 3.85, end: 0.7, seen: false, lines: ["Shake."] },
          { kind: "text", text: "SHAKE", x: 50, y: 50, fit: [97, 78], weight: 900, colour: "paper", idle: "tremble" }, shaken(0.1),
        ], sounds: [{ at: 0.1, what: "slosh", loud: 1 }, { at: 0.42, what: "slosh", loud: 0.8 }] },
        { job: "The inspection.", seconds: 1.75, ground: { colour: "paper" }, layers: [
          { kind: "clip", clip: "ritual2", x: 50, y: 50, from: 0, end: 0.68, focus: [50, 45], zoom: 1.12, shade: "top", lines: ["Check underneath."] }, { kind: "clip", clip: "ritual2", x: 50, y: 50, from: 0.68, start: 0.68, end: 1.05, seen: false },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 8, w: 69.3, rotate: 180, start: 0.68, shadow: false },
          { kind: "shape", shape: "ring", x: 50, y: 41, w: 62, h: 62, line: 4, colour: "ink", start: 0.68, keys: [{ t: 0.68, x: 26 }, { t: 1.2, x: 68 }, { t: 1.7, x: 50 }] },
          { kind: "text", text: "Nothing.", x: 50, y: 76, size: 14, weight: 900, colour: "ink", start: 1.15 },
        ], sounds: [{ at: 0, what: "tick", loud: 0.6 }, { at: 0.68, what: "whoosh", loud: 0.3 }] },
        { job: "They were already about to do it again.", seconds: 1.1, ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "ritual2", x: 50, y: 50, from: 1.5, end: 1, seen: false, lines: ["Shake again."] },
          { kind: "text", text: "AGAIN", x: 50, y: 50, fit: [97, 78], weight: 900, colour: "accent", idle: "tremble" }, shaken(0.35),
        ], sounds: [{ at: 0.35, what: "slosh", loud: 1 }, { at: 0.68, what: "slosh", loud: 0.8 }] },
        { job: "The careful carry, measured with a spirit level.", seconds: 1.75, ground: { colour: "paper" }, layers: [
          { kind: "clip", clip: "ritual2", x: 50, y: 16.6, w: 100, h: 59, from: 2.45, focus: [50, 28], zoom: 1.2, lines: ["Now carry it bolt upright."] },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 62, w: 26.4, keys: [{ t: 0, x: 22 }, { t: 1.75, x: 42 }] },
          { kind: "shape", shape: "box", x: 50, y: 93, w: 100, h: 26, colour: "accent" }, { kind: "shape", shape: "box", x: 50, y: 90.5, w: 44, h: 10, round: 50, colour: "paper" }, { kind: "shape", shape: "circle", x: 50, y: 90.5, w: 11, h: 7.5, colour: "ink", idle: "drift" },
          { kind: "text", text: "Bolt\nupright.", x: 77, y: 44, size: 9, width: 38, weight: 900, colour: "ink" },
        ], sounds: [{ at: 0, what: "tick", loud: 0.6 }] },
        { job: "Let the absurdity of the whole day sit.", seconds: 1.1, ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "ritual2", x: 50, y: 16.6, w: 100, h: 59, from: 4.5, focus: [50, 28], zoom: 1.2, lines: ["All day."] },
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 62, w: 26.4, keys: [{ t: 0, x: 60 }, { t: 1.1, x: 74 }] },
          { kind: "shape", shape: "box", x: 50, y: 93, w: 100, h: 26, colour: "accent" }, { kind: "shape", shape: "box", x: 50, y: 90.5, w: 44, h: 10, round: 50, colour: "paper" }, { kind: "shape", shape: "circle", x: 50, y: 90.5, w: 11, h: 7.5, colour: "ink", idle: "drift" },
          { kind: "text", text: "All\nday.", x: 26, y: 47, size: 13, width: 40, weight: 900, colour: "paper" },
        ] },
        { job: "Give them something to lose: the laptop goes in.", seconds: 1.7, ground: { colour: "ink" }, layers: [{ kind: "clip", clip: "bag", x: 50, y: 50, from: 0, focus: [56, 62], zoom: 1.15 }], sounds: [{ at: 1.1, what: "scrape", loud: 0.4 }] },
        { job: "Head first, right beside it, no check.", seconds: 1.7, ground: { colour: "paper" }, layers: [...tote(true), { kind: "text", text: "Head first.", x: 50, y: 20, size: 14, weight: 900, colour: "ink", start: 0.7 }], sounds: [{ at: 0.3, what: "whoosh", loud: 0.5 }, { at: 0.6, what: "hit", loud: 0.8 }, { at: 0.66, what: "slosh", loud: 0.7 }] },
        { job: "Release them from the ritual.", seconds: 1.55, ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "bag", x: 50, y: 50, from: 3.65, focus: [50, 28], zoom: 2, shade: "bottom", lines: ["You can stop now."] },
          { kind: "text", text: "You can\nstop now.", x: 50, y: 71, size: 16, weight: 900, leading: 0.96, colour: "paper", start: 0.1 },
        ] },
        { job: "Hold on the upside-down bottle and make the promise.", hear: [{ what: "nothing drips", by: "quiet", at: 0.4 }], seconds: 2.2, ground: { colour: "paper" }, camera: { from: [50, 50, 1], to: [50, 50, 1.05], ease: "even" }, layers: [...tote(false), { kind: "text", text: "It stays in\nthe *bottle.*", x: 50, y: 20, size: 14.5, weight: 900, colour: "ink", start: 0.2 }], sounds: [{ at: 0.2, what: "click", loud: 0.7 }] },
        { job: "Say who it is and where to get it.", hear: [{ what: "the briefing is over", by: "quiet", at: 0.8 }], seconds: 3, ground: { colour: "paper" }, layers: [
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 32, w: 27.7 },
          { kind: "text", text: "tumble", x: 50, y: 63.5, size: 21, weight: 900, colour: "ink" },
          { kind: "text", text: "Steel body. Sealed screw lid. Carry handle.", x: 50, y: 70, size: 4.1, weight: 500, face: "body", colour: "second", start: 0.3, enter: "fade" },
          { kind: "shape", shape: "box", x: 50, y: 76.5, w: 62, h: 11, round: 6, colour: "lead", start: 0.6 }, { kind: "text", text: "Order it online", x: 50, y: 76.5, size: 5.6, width: 58, weight: 700, face: "body", colour: "ink", start: 0.6 },
        ], sounds: [{ at: 0, what: "click", loud: 0.5 }, { at: 0.6, what: "tick", loud: 0.5 }] },
    ] },
  },

  tumble_object: {
    brief: "tumble", files: { product: "tumble_product.jpg", clips: {} },
    production: {
      title: "Three parts", idea: "Treat a drinks bottle with the calm confidence of a watch film: three parts, named once each, nothing else.", register: "professional",
      palette: { paper: "#EFEAE2", ink: "#23201D", lead: "#D9D2C7", second: "#B9AFA1", accent: "#E4631C" }, type: { display: "public_sans", body: "public_sans", tight: -0.035 }, finish: "clean",
      music: { mood: "spare", bpm: 84, key: 2, seed: 5, loud: 0.95 }, subtitles: { look: "none" },
      scenes: [
        { job: "Arrive on the material before the object", seconds: 2.86, ground: { colour: "paper" }, camera: { from: [50, 55, 1.3], to: [50, 49, 1.06], ease: "smooth" }, layers: [
          { kind: "picture", asset: "product", x: 50, y: 50, w: 100, h: 178, focus: [50, 60], zoom: 2.6, shadow: false },
          { kind: "text", text: "Steel.", x: 13, y: 82, size: 13, weight: 600, align: "left", colour: "paper", start: 0.7, enter: "rise" },
        ], sounds: [{ at: 0.7, what: "tick", loud: 0.5 }] },
        { job: "The join that does the work", seconds: 2.86, ground: { colour: "paper" }, camera: { from: [44, 50, 1.12], to: [56, 50, 1.12], ease: "even" }, layers: [
          { kind: "picture", asset: "product", x: 50, y: 50, w: 116, h: 207, focus: [50, 31], zoom: 3, shadow: false },
          { kind: "text", text: "A seal.", x: 14, y: 80, size: 13, weight: 600, align: "left", colour: "paper", start: 0.5, enter: "rise" },
        ], sounds: [{ at: 0.5, what: "tick", loud: 0.5 }] },
        { job: "The part you hold", seconds: 2.14, ground: { colour: "paper" }, camera: { from: [50, 44, 1.02], to: [50, 47, 1.12], ease: "smooth" }, layers: [
          { kind: "picture", asset: "product", x: 50, y: 50, w: 112, h: 200, focus: [50, 14], zoom: 2.1, shadow: false },
          { kind: "text", text: "A handle.", x: 14, y: 80, size: 13, weight: 600, align: "left", colour: "paper", start: 0.4, enter: "rise" },
        ], sounds: [{ at: 0.4, what: "tick", loud: 0.5 }] },
        { job: "The whole of it", seconds: 4.3, cut: "dissolve", ground: { colour: "paper", to: "lead", angle: 180 }, layers: [
          { kind: "picture", asset: "product", cutout: true, x: 50, y: 42, w: 30.4, sweep: true, sits: "surface" },
          { kind: "text", text: "That's all it needs.", x: 50, y: 86, size: 7.6, weight: 600, colour: "ink", start: 1.2, enter: "fade" },
        ], sounds: [{ at: 0.3, what: "shimmer", loud: 0.5 }] },
      ],
    },
  },

  saltgrain_return: {
    brief: "cafe", files: { clips: { own_bun: "cafe_post2_B.mp4" } },
    production: {
      title: "The return", idea: "A bun that is only back for a few days gets the entrance of a film hero. The seriousness is the joke.", register: "cinematic",
      palette: { paper: "#F3E6CF", ink: "#0C0907", lead: "#8A4B1F", second: "#C98B4A", accent: "#F0B65A" }, type: { display: "bricolage", body: "public_sans", tight: 0.02 }, finish: "film",
      music: { mood: "grand", bpm: 76, key: 9, seed: 3, loud: 0.9 }, subtitles: { look: "none" },
      scenes: [
        { job: "A threat, or a promise", seconds: 2.4, ground: { colour: "ink" }, layers: [{ kind: "text", text: "Some things leave.", x: 50, y: 48, size: 8.4, weight: 500, colour: "paper", start: 0.3, enter: "fade", exit: "fade", keys: [{ t: 0, scale: 0.96 }, { t: 2.4, scale: 1.04 }] }], sounds: [{ at: 0.25, what: "boom", loud: 0.55 }] },
        { job: "First glimpse", seconds: 1.6, ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "own_bun", x: 50, y: 50, w: 100, h: 100, from: 0.2, focus: [55, 76], zoom: 1.7 },
        ], sounds: [{ at: 0, what: "boom", loud: 0.7 }] },
        { job: "Hold the breath", seconds: 1.6, ground: { colour: "ink" }, layers: [{ kind: "text", text: "This one\ncame back.", x: 50, y: 48, size: 11, weight: 600, leading: 1.05, colour: "paper", start: 0.1, enter: "fade", keys: [{ t: 0, scale: 0.96 }, { t: 1.6, scale: 1.03 }] }], sounds: [{ at: 1.55, what: "riser", loud: 0.8 }] },
        { job: "The hero, lit from behind", seconds: 3.9, cut: "flash", ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "own_bun", x: 50, y: 50, from: 2.05, focus: [50, 50], shade: "bottom" },
          { kind: "text", text: "THE DATE &\nTAHINI BUN", x: 50, y: 79, fit: [84, 13], weight: 800, leading: 0.92, colour: "paper", start: 0.8, enter: "fade", keys: [{ t: 0.8, scale: 0.97 }, { t: 3.9, scale: 1.03 }] },
        ], sounds: [{ at: 0, what: "boom", loud: 1 }] },
        { job: "The catch, and where", seconds: 3.4, ground: { colour: "ink" }, layers: [
          { kind: "text", text: "Weekdays only.\nUntil it runs out.", x: 50, y: 45, size: 8.6, weight: 600, leading: 1.2, colour: "paper", start: 0.15, enter: "fade" },
          { kind: "shape", shape: "box", x: 50, y: 55.5, w: 12, h: 0.5, colour: "accent", start: 0.6, enter: "unfold" },
          { kind: "text", text: "Saltgrain Coffee", x: 50, y: 60, size: 5.4, weight: 600, colour: "accent", start: 0.9, enter: "fade" },
        ], sounds: [{ at: 0, what: "hit", loud: 0.7 }] },
      ],
    },
  },

  saltgrain_count: {
    brief: "cafe", files: { clips: { own_bun: "cafe_post2_B.mp4" } },
    production: {
      title: "There goes one", idea: "The owner's own clip of a hand taking a bun is the whole joke: every time it plays, the drawn tray behind it gets emptier.", register: "humorous",
      palette: { paper: "#FBF3E4", ink: "#33200F", lead: "#D98A3D", second: "#F6C9B8", accent: "#1F7A63" }, type: { display: "dm_sans", body: "dm_sans", tight: -0.05 },
      music: { mood: "playful", bpm: 124, key: 10, seed: 44, loud: 0.7 }, subtitles: { look: "none" },
      scenes: [
        { job: "Catch someone taking the bun", seconds: 1.94, ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "own_bun", x: 50, y: 50, from: 0.4, focus: [50, 60], zoom: 1.1, shade: "top" },
          { kind: "text", text: "There goes one.", x: 50, y: 20, size: 15, width: 90, colour: "paper", start: 0.25, enter: "drop" },
        ], sounds: [{ at: 0.3, what: "pop" }] },
        { job: "Say what it is and show it missing", seconds: 2.42, cut: "push", ground: { colour: "second" }, layers: [
          tray, ...buns([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => [i, i === 4 ? 0.7 : undefined] as const)),
          { kind: "text", text: "The date and\ntahini bun\nis back.", x: 12, y: 25, size: 12.5, align: "left", leading: 0.98, colour: "ink", enter: "rise", by: "line", stagger: 0.12 },
        ], sounds: [{ at: 0.45, what: "pop", loud: 0.8 }] },
        { job: "It keeps happening", seconds: 0.97, ground: { colour: "accent" }, layers: [
          { kind: "clip", clip: "own_bun", x: 50, y: 56, w: 84, h: 84, round: 50, from: 2.4, focus: [58, 56], zoom: 1.3, enter: "pop" }, { kind: "text", text: "And another.", x: 50, y: 20, size: 14, colour: "paper" },
        ], sounds: [{ at: 0, what: "pop" }] },
        { job: "The tray empties faster than you can plan", seconds: 2.42, ground: { colour: "second" }, layers: [
          tray, ...buns([0, 1, 2, 3, 5, 6, 7, 8].map((i, n) => [i, i === 7 ? undefined : 0.5 + n * 0.19] as const)),
          { kind: "text", text: "Weekdays only.", x: 12, y: 25, size: 12.5, align: "left", colour: "ink", enter: "rise" },
        ], sounds: Array.from({ length: 7 }, (_, n) => ({ at: 0.4 + n * 0.19, what: "pop" as const, loud: 0.5 + n * 0.05 })) },
        { job: "One left. Everyone looks at it.", seconds: 1.94, ground: { colour: "second" }, camera: { from: [50, 62, 1], to: [50, 70, 2.1], ease: "smooth" }, layers: [tray, ...buns([[7]])], sounds: [{ at: 0.2, what: "tick" }, { at: 0.7, what: "tick" }, { at: 1.2, what: "tick" }] },
        { job: "The last one goes, and where to be next time", seconds: 3.39, cut: "whip", ground: { colour: "ink" }, layers: [
          { kind: "clip", clip: "own_bun", x: 50, y: 50, from: 2.5, focus: [50, 50], shade: "top" },
          { kind: "text", text: "Until it runs out.", x: 50, y: 21, size: 13, colour: "paper", enter: "slam", start: 0.2 },
          { kind: "shape", shape: "box", x: 50, y: 74, w: 58, h: 12, round: 50, colour: "accent", start: 1, enter: "pop" }, { kind: "text", text: "Saltgrain Coffee", x: 50, y: 74, size: 6, weight: 700, colour: "paper", start: 1.05, enter: "fade" },
        ], sounds: [{ at: 0.2, what: "hit" }, { at: 1, what: "pop" }] },
      ],
    },
  },

  plain_nothing: {
    brief: "skincare", files: { clips: {} },
    production: {
      title: "Smells like", idea: "Perfume adverts describe a scent. This one is for a brand that doesn't have one, so the description never arrives.", register: "minimalist",
      palette: { paper: "#F4F0E6", ink: "#2F3529", lead: "#7C8B6F", second: "#DDD8C7", accent: "#A8573A" }, type: { display: "public_sans", body: "public_sans", tight: -0.045 },
      music: { mood: "none", bpm: 60, key: 0, seed: 1, loud: 0 }, subtitles: { look: "none" },
      scenes: [
        { job: "Sound like every perfume advert", hear: [{ what: "the pause of a perfume advert", by: "quiet", at: 0.3 }], seconds: 1.7, ground: { colour: "paper" }, layers: [{ kind: "text", text: "Smells like", x: 9, y: 46, size: 13, weight: 500, align: "left" }], sounds: [{ at: 0.05, what: "tick", loud: 0.45 }] },
        { job: "Leave the space where the lie would go", seconds: 2.1, ground: { colour: "paper" }, layers: [
          { kind: "text", text: "Smells like", x: 9, y: 46, size: 13, weight: 500, align: "left" },
          { kind: "shape", shape: "box", x: 10, y: 54.2, w: 0.9, h: 11.5, colour: "accent", start: 0, end: 0.5 }, { kind: "shape", shape: "box", x: 10, y: 54.2, w: 0.9, h: 11.5, colour: "accent", start: 1, end: 1.5 },
        ], sounds: [{ at: 0, what: "tick", loud: 0.25 }, { at: 1, what: "tick", loud: 0.25 }] },
        { job: "Try to think of something", hear: [{ what: "nothing comes to mind", by: "quiet", at: 0.7 }], seconds: 2.5, ground: { colour: "paper" }, layers: [
          { kind: "text", text: "Smells like", x: 9, y: 46, size: 13, weight: 500, align: "left" },
          { kind: "text", text: "nothing.", x: 9, y: 54, size: 13, weight: 500, align: "left", colour: "lead", start: 0.2, enter: "type" },
        ], sounds: Array.from({ length: 8 }, (_, i) => ({ at: 0.23 + i * 0.034, what: "tick" as const, loud: 0.35 })) },
        { job: "The reason, for skin that reacts to everything", hear: [{ what: "an ordinary silence", by: "quiet" }], seconds: 3, ground: { colour: "paper" }, layers: [{ kind: "text", text: "No perfume.\nIn anything\nwe make.", x: 9, y: 50, size: 13, weight: 500, align: "left", leading: 1.12, start: 0.2, enter: "rise", by: "line", stagger: 0.3 }], sounds: [] },
        { job: "Say who, quietly", hear: [{ what: "an ordinary silence", by: "quiet", at: 0.7 }], seconds: 2.8, ground: { colour: "lead" }, cut: "wipe_up", layers: [{ kind: "text", text: "Plain Ritual", x: 9, y: 88, size: 6.4, weight: 600, align: "left", colour: "paper", start: 0.5, enter: "fade" }], sounds: [{ at: 0.45, what: "tick", loud: 0.45 }] },
      ],
    },
  },

  stitch_rip: {
    brief: "clothing", files: { clips: {} },
    production: {
      title: "Bring one broken thing", idea: "The film tears itself in half and is mended in front of you with the shop's own orange thread.", register: "maximalist",
      palette: { paper: "#F5EFE0", ink: "#14213F", lead: "#2B4C8C", second: "#9DB6DE", accent: "#FF6A13" }, type: { display: "bricolage", body: "bricolage", tight: -0.05 }, finish: "print",
      music: { mood: "driving", bpm: 128, key: 7, seed: 8, loud: 0.8 }, subtitles: { look: "none" },
      scenes: [
        { job: "A statement worth ruining", seconds: 1.17, ground: { colour: "lead" }, layers: [
          { kind: "shape", shape: "stripes", x: 50, y: 50, w: 120, h: 200, line: 1.2, colour: "ink", opacity: 0.25 },
          { kind: "text", text: "PERFECT", x: 50, y: 34, fit: [96, 26], colour: "paper", enter: "slam", start: 0.02 }, { kind: "text", text: "JEANS", x: 50, y: 66, fit: [96, 30], colour: "paper", enter: "slam", start: 0.24 },
        ], sounds: [{ at: 0.02, what: "hit", loud: 0.8 }, { at: 0.24, what: "hit", loud: 0.8 }] },
        { job: "Tear it", seconds: 0.94, ground: { colour: "accent" }, layers: [
          { kind: "text", text: "BORING", x: 50, y: 50, fit: [92, 15], colour: "ink" },
          { kind: "drawing", shows: "mark: torn paper", d: "M-4 -120 L104 -120 L104 44 L93 49 L84 42 L74 52 L62 45 L51 55 L40 44 L30 53 L19 46 L9 54 L-4 47 Z", x: 50, y: 50, w: 100, fill: "lead", keys: [{ t: 0, y: 50, rotate: 0 }, { t: 0.36, y: 36, rotate: -4 }] },
          { kind: "drawing", shows: "mark: torn paper", d: "M-4 47 L9 54 L19 46 L30 53 L40 44 L51 55 L62 45 L74 52 L84 42 L93 49 L104 44 L104 220 L-4 220 Z", x: 50, y: 50, w: 100, fill: "lead", keys: [{ t: 0, y: 50, rotate: 0 }, { t: 0.36, y: 64, rotate: 3 }] },
          { kind: "text", text: "PERFECT", x: 50, y: 34, fit: [96, 26], colour: "paper", keys: [{ t: 0, y: 34, rotate: 0 }, { t: 0.36, y: 20, rotate: -4 }] }, { kind: "text", text: "JEANS", x: 50, y: 66, fit: [96, 30], colour: "paper", keys: [{ t: 0, y: 66, rotate: 0 }, { t: 0.36, y: 80, rotate: 3 }] },
        ], sounds: [{ at: 0, what: "scrape", loud: 1 }, { at: 0.02, what: "whoosh", loud: 0.7 }] },
        { job: "Catch it with orange thread", seconds: 1.41, ground: { colour: "lead" }, layers: [
          { kind: "text", text: "A RIP", x: 50, y: 25, fit: [92, 28], colour: "paper", enter: "drop" }, { kind: "text", text: "IS A START", x: 50, y: 72, fit: [94, 24], colour: "paper", enter: "slam", start: 0.47 },
          ...stitch(48.5, 0.2),
        ], sounds: [{ at: 0.1, what: "hit" }, ...[0.2, 0.29, 0.38, 0.47, 0.56, 0.65].map((at) => ({ at, what: "click" as const, loud: 0.5 }))] },
        { job: "What comes in", seconds: 0.47, ground: { colour: "second" }, layers: [{ kind: "text", text: "KNEES", x: 50, y: 50, fit: [96, 60], colour: "ink", enter: "slam" }], sounds: [{ at: 0, what: "hit", loud: 0.5 }] },
        { job: "What comes in", seconds: 0.47, ground: { colour: "paper" }, layers: [{ kind: "text", text: "POCKETS", x: 50, y: 50, fit: [96, 34], colour: "lead", enter: "slam", rotate: -8 }], sounds: [{ at: 0, what: "hit", loud: 0.5 }] },
        { job: "What comes in", seconds: 0.94, ground: { colour: "ink" }, layers: [{ kind: "text", text: "THAT\nBIT", x: 50, y: 50, fit: [90, 62], leading: 0.86, colour: "accent", enter: "slam", idle: "tremble" }], sounds: [{ at: 0, what: "boom", loud: 0.7 }] },
        { job: "Invite them, with the one thing to do", seconds: 1.88, cut: "push", ground: { colour: "accent" }, layers: [
          { kind: "shape", shape: "dots", x: 50, y: 50, w: 110, h: 196, line: 2.2, colour: "ink", opacity: 0.12, idle: "drift" },
          { kind: "text", text: "Bring\none\nbroken\nthing.", x: 7, y: 45, size: 25, align: "left", leading: 0.9, colour: "ink", enter: "from_left", by: "line", stagger: 0.12, width: 90 },
        ], sounds: [0, 0.12, 0.24, 0.36].map((at) => ({ at, what: "hit" as const, loud: 0.45 })) },
        { job: "When, and who", seconds: 3.05, ground: { colour: "lead" }, layers: [
          { kind: "text", text: "Repair evening", x: 50, y: 28, size: 12, colour: "second", enter: "rise" }, { kind: "text", text: "THURSDAY", x: 50, y: 46, fit: [94, 22], colour: "paper", enter: "slam", start: 0.24, idle: "beat" },
          ...stitch(61.5, 0.5), { kind: "text", text: "Second Stitch", x: 50, y: 73, size: 13, colour: "accent", start: 0.9, enter: "pop" },
        ], sounds: [{ at: 0.24, what: "boom", loud: 0.7 }, ...[0.5, 0.6, 0.7, 0.8].map((at) => ({ at, what: "click" as const, loud: 0.4 })), { at: 0.9, what: "pop" }] },
      ],
    },
  },

  clearway_look: {
    brief: "services", files: { clips: {} },
    production: {
      title: "Before anyone digs", idea: "Follow the camera down the drain in one unbroken move, so the owner sees that finding the problem comes before breaking the garden.", register: "educational",
      palette: { paper: "#EAF3EE", ink: "#12302B", lead: "#8C6A4A", second: "#6FAE8B", accent: "#FFB000" }, type: { display: "bricolage", body: "bricolage", tight: -0.03 },
      music: { mood: "bright", bpm: 104, key: 4, seed: 21, loud: 0.62 }, subtitles: { look: "none" },
      scenes: [
        { job: "The fear, named", seconds: 2.3, ground: { colour: "paper" }, layers: [
          { kind: "text", text: "Slow drain?", x: 50, y: 22, size: 15.5, enter: "drop" }, { kind: "text", text: "Don't dig yet.", x: 50, y: 31, size: 11, colour: "lead", start: 0.75, enter: "rise" },
          { kind: "shape", shape: "box", x: 50, y: 84, w: 110, h: 60, colour: "lead" }, { kind: "shape", shape: "box", x: 50, y: 67.5, w: 110, h: 3.4, colour: "second" },
          { kind: "drawing", shows: "a spade", d: "M50 4 L50 62 M38 4 L62 4 M36 62 L64 62 L62 84 Q50 100 38 84 Z", x: 68, y: 53, w: 44, fill: "ink", stroke: "ink", line: 5, rotate: 14, start: 0.2, enter: "drop" },
          { kind: "drawing", shows: "mark", d: "M8 8 L92 92 M92 8 L8 92", x: 68, y: 53, w: 50, stroke: "accent", line: 11, start: 1.15, enter: "draw", drawFor: 0.3 },
        ], sounds: [{ at: 0.35, what: "hit", loud: 0.6 }, { at: 1.15, what: "scrape", loud: 0.7 }, { at: 1.3, what: "scrape", loud: 0.7 }] },
        { job: "Go down the pipe with the camera", seconds: 5.2, cut: "push", ground: { colour: "lead" }, camera: { from: [50, 20, 1], to: [50, 122, 1], ease: "smooth" }, layers: [
          { kind: "shape", shape: "box", x: 50, y: -8, w: 130, h: 60, colour: "paper" }, { kind: "shape", shape: "box", x: 50, y: 9.4, w: 130, h: 3.4, colour: "second" },
          { kind: "shape", shape: "box", x: 50, y: 107.6, w: 32, h: 350, colour: "ink" }, { kind: "shape", shape: "box", x: 50, y: 107.6, w: 25, h: 352, colour: "paper" },
          { kind: "drawing", shows: "mark", d: "M50 0 L50 100", x: 50, y: 11, w: 120, stroke: "ink", line: 1.1, keys: [{ t: 0, y: -14 }, { t: 5.2, y: 90 }] },
          { kind: "text", text: "First we send\na camera.", x: 16.5, y: 38, size: 6, colour: "paper", width: 30, leading: 1.15, start: 0.5, enter: "fade" },
          { kind: "text", text: "Roots?", x: 83.5, y: 62, size: 7.4, colour: "paper", width: 28, start: 1.6, enter: "pop" }, { kind: "drawing", shows: "roots", d: "M100 40 Q70 44 58 30 M82 42 Q70 60 50 58 M100 62 Q80 60 66 76", x: 58, y: 66, w: 21, stroke: "lead", line: 8, start: 1.5, enter: "draw", drawFor: 0.6 },
          { kind: "text", text: "Grease?", x: 16.5, y: 88, size: 7.4, colour: "paper", width: 28, start: 2.4, enter: "pop" }, { kind: "drawing", shows: "grease", d: "M0 0 L22 0 Q44 20 30 42 Q52 62 24 82 Q18 96 0 100 Z", x: 48.5, y: 92, w: 22, fill: "second", start: 2.3, enter: "pop" },
          { kind: "drawing", shows: "a drain camera", d: "M20 0 L80 0 L80 58 L60 74 L40 74 L20 58 Z M34 74 L66 74 L66 86 L34 86 Z", x: 50, y: 16, w: 17, fill: "ink", stroke: "ink", line: 3, keys: [{ t: 0, y: 16 }, { t: 5.2, y: 118 }] },
          { kind: "shape", shape: "circle", x: 50, y: 21, w: 7, h: 7, colour: "accent", keys: [{ t: 0, y: 20 }, { t: 5.2, y: 122 }], idle: "breathe" },
          { kind: "drawing", shows: "mark: the blockage", d: "M4 18 Q30 -4 52 14 Q84 2 98 26 Q92 60 66 56 Q40 74 18 54 Q-2 44 4 18 Z", x: 50, y: 134, w: 27, fill: "ink" },
        ], sounds: [{ at: 0, what: "whoosh", loud: 0.5 }, { at: 1.6, what: "pop" }, { at: 2.4, what: "pop" }, { at: 4.6, what: "click" }] },
        { job: "The moment it pays off", seconds: 1.75, ground: { colour: "accent" }, layers: [
          { kind: "shape", shape: "ring", x: 50, y: 50, w: 150, h: 150, line: 9, colour: "paper", enter: "pop", opacity: 0.5 },
          { kind: "text", text: "Found it.", x: 50, y: 50, size: 21, colour: "ink", enter: "slam" },
        ], sounds: [{ at: 0, what: "hit", loud: 0.8 }, { at: 0.05, what: "shimmer", loud: 0.8 }] },
        { job: "What to ask for, and from whom", seconds: 3.4, cut: "wipe_up", ground: { colour: "ink" }, layers: [
          { kind: "text", text: "Now you know\nwhat needs fixing.", x: 9, y: 34, size: 10, align: "left", leading: 1.08, colour: "paper", start: 0.15, enter: "rise", by: "line", stagger: 0.15 },
          { kind: "shape", shape: "box", x: 38, y: 57, w: 58, h: 12.5, round: 50, colour: "accent", start: 0.8, enter: "pop" }, { kind: "text", text: "Camera drain survey", x: 38, y: 57, size: 5.2, weight: 700, colour: "ink", start: 0.88, enter: "fade" },
          { kind: "text", text: "Clearway Drains", x: 9, y: 84, size: 7.4, align: "left", colour: "second", start: 1.2, enter: "fade" },
        ], sounds: [{ at: 0.8, what: "pop" }] },
      ],
    },
  },
};
