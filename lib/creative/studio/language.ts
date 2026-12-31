/**
 * What a finished video is made of. The director writes one of these; the
 * renderer draws it. It is a language, not a set of templates: any number of
 * scenes, any mix of type, drawings, real product photos and filmed clips.
 *
 * Positions are percentages of the frame (0,0 top left). Sizes are percentages
 * of the frame's width, so one production works in every shape.
 */
import { z } from "zod";

export const REGISTERS = ["minimalist", "maximalist", "cinematic", "humorous", "educational", "professional"] as const;
export const COLOURS = ["paper", "ink", "lead", "second", "accent"] as const;
export const ENTERS = ["cut", "fade", "rise", "drop", "slam", "from_left", "from_right", "pop", "type", "wipe", "gather", "unfold", "draw"] as const;
export const EXITS = ["none", "cut", "fade", "lift", "fall", "scatter", "shrink", "to_left", "to_right"] as const;
export const IDLES = ["none", "drift", "breathe", "sway", "tremble", "beat"] as const;
export const CUTS = ["cut", "dissolve", "wipe_up", "circle", "whip", "flash", "push"] as const;
/** In one scene. Enough for one sound on every step of a walk. */
export const MOST_SOUNDS = 40;
export const SOUNDS = ["hit", "boom", "whoosh", "pop", "tick", "click", "shimmer", "riser", "slosh", "scrape", "tap", "rattle", "purr", "knock", "rustle", "sizzle", "heartbeat", "chime"] as const;
/** Effects that can be held for as long as they are wanted. The others happen once, or again and again with "every". */
export const HELD: readonly (typeof SOUNDS)[number][] = ["purr", "rustle", "sizzle"];
/** The sound of a place, under everything else. */
export const AIRS = ["room", "rain", "wind", "sea", "hum", "crickets"] as const;
/** Where a sound comes from. "quiet" is a silence that is meant. */
export const SOURCES = ["recorded", "effect", "ambience", "music", "voice", "quiet"] as const;
export const MOODS = ["none", "playful", "driving", "tender", "tense", "bright", "spare", "grand"] as const;
export const TYPEFACES = ["bricolage", "dm_sans", "public_sans", "plex_mono"] as const;
/** Real files the owner supplied: their product, their logo and any other photos. They are placed as they are and never redrawn by AI. */
export const ASSET = /^(?:product|logo|photo_[a-z0-9]{1,16})$/;

/** Darkens part of a photo or clip so light words can be read over it. */
export const SHADES = ["none", "top", "bottom", "all"] as const;

const pct = z.number().min(-60).max(160), size = z.number().min(0.2).max(400), secs = z.number().min(0).max(30);
const key = z.object({ t: secs, x: pct.optional(), y: pct.optional(), scale: z.number().min(0).max(12).optional(), rotate: z.number().min(-1080).max(1080).optional(), opacity: z.number().min(0).max(1).optional() }).strict();
const moves = {
  /** Seconds after the scene begins. */
  start: secs.default(0), end: secs.optional(),
  enter: z.enum(ENTERS).default("cut"), exit: z.enum(EXITS).default("none"), idle: z.enum(IDLES).default("none"),
  /** An exact path, when none of the named moves is right. */
  keys: z.array(key).max(8).optional(), rotate: z.number().min(-360).max(360).default(0), opacity: z.number().min(0).max(1).default(1),
};
const place = { x: pct, y: pct };

const text = z.object({
  kind: z.literal("text"), text: z.string().trim().min(1).max(160), ...place, ...moves,
  size: size.max(60).default(12), weight: z.number().min(200).max(900).default(800), face: z.enum(["display", "body", "mono"]).default("display"),
  colour: z.enum(COLOURS).default("ink"), align: z.enum(["left", "center", "right"]).default("center"),
  /** Widest the words may run before they are made smaller. */
  width: z.number().min(8).max(100).default(88),
  /** Stretch the words to fill this exact box: [width, height in % of the frame's height]. */
  fit: z.tuple([z.number().min(4).max(120), z.number().min(1).max(100)]).optional(),
  leading: z.number().min(0.7).max(1.8).default(1), by: z.enum(["all", "line", "word", "letter"]).default("all"), stagger: z.number().min(0).max(1).default(0.06),
}).strict();
const shape = z.object({
  kind: z.literal("shape"), shape: z.enum(["box", "circle", "ring", "rays", "dots", "stripes", "checks"]), ...place, ...moves,
  w: size, h: size, round: z.number().min(0).max(100).default(0), line: z.number().min(0.1).max(20).default(1), colour: z.enum(COLOURS).default("lead"), spin: z.number().min(-2).max(2).default(0),
}).strict();
/** A drawing made from a path in a 100 by 100 box, so anything can be illustrated. */
const drawing = z.object({
  kind: z.literal("drawing"), d: z.string().min(4).max(2400).regex(/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s-]+$/), ...place, ...moves,
  /** What a viewer should recognise, in plain words, or "mark" for a line, arrow or other graphic. */
  shows: z.string().trim().min(2).max(60).optional(),
  /** The longest side of the real thing, so it can be drawn in proportion to the product beside it. 0: its size is wrong on purpose. */
  cm: z.number().min(0).max(1_000_000).optional(),
  /** A pointer: the spot on the upright product its end has to touch, in percent across and down the product. */
  pointsTo: z.tuple([z.number().min(0).max(100), z.number().min(0).max(100)]).optional(),
  w: size, fill: z.enum(COLOURS).optional(), stroke: z.enum(COLOURS).optional(), line: z.number().min(0.1).max(40).default(3),
  /** Seconds the line takes to draw itself, with enter "draw". */
  drawFor: z.number().min(0.1).max(10).default(0.8),
}).strict();
const picture = z.object({
  kind: z.literal("picture"), asset: z.string().regex(ASSET), ...place, ...moves, w: size, h: size.optional(),
  /** Lift the product off its plain background: w and h are then the product itself, not its photo. Or show the whole photo. */
  cutout: z.boolean().default(false), round: z.number().min(0).max(50).default(0), focus: z.tuple([z.number().min(0).max(100), z.number().min(0).max(100)]).default([50, 50]), zoom: z.number().min(1).max(8).default(1),
  shade: z.enum(SHADES).default("none"), shadow: z.boolean().default(true), sweep: z.boolean().default(false),
  /** "surface": a cut-out product rests on something and gets a contact shadow where it really touches. */
  sits: z.enum(["floats", "surface"]).default("floats"),
}).strict();
const footage = z.object({
  kind: z.literal("clip"), clip: z.string().regex(/^[a-z][a-z0-9_]{0,20}$/), ...place, ...moves, w: size.default(100), h: size.optional(), round: z.number().min(0).max(50).default(0),
  /** Where in the clip this piece begins. */
  from: z.number().min(0).max(30).default(0), focus: z.tuple([z.number().min(0).max(100), z.number().min(0).max(100)]).default([50, 50]), zoom: z.number().min(1).max(4).default(1),
  shade: z.enum(SHADES).default("none"),
  /** False: only its sound is used, while something else is on screen. */
  seen: z.boolean().default(true),
  /** What is said during this piece. Becomes the subtitles. */
  lines: z.array(z.string().trim().min(1).max(160)).max(4).default([]), volume: z.number().min(0).max(1).default(1),
}).strict();
const layer = z.discriminatedUnion("kind", [text, shape, drawing, picture, footage]);

const scene = z.object({
  /** Why the scene exists. If this is hard to fill in, the scene should go. */
  job: z.string().trim().min(3).max(200), seconds: z.number().min(0.3).max(12),
  ground: z.object({ colour: z.enum(COLOURS), to: z.enum(COLOURS).optional(), angle: z.number().min(0).max(360).default(180) }).strict(),
  camera: z.object({ from: z.tuple([pct, pct, z.number().min(0.5).max(8)]), to: z.tuple([pct, pct, z.number().min(0.5).max(8)]), ease: z.enum(["even", "smooth", "snap"]).default("smooth") }).strict().optional(),
  cut: z.enum(CUTS).default("cut"), layers: z.array(layer).min(1).max(24),
  /** every: again and again, this many seconds apart, up to until. A held sound lasts up to until. */
  sounds: z.array(z.object({ at: secs, what: z.enum(SOUNDS), loud: z.number().min(0).max(1).default(0.6), every: z.number().min(0.06).max(5).optional(), until: secs.optional() }).strict()).max(MOST_SOUNDS).default([]),
  air: z.object({ what: z.enum(AIRS), loud: z.number().min(0).max(1).default(0.4) }).strict().optional(),
  /** What the story needs a viewer to hear here, and where it comes from. Checked in the plan, the footage and the finished file. */
  hear: z.array(z.object({ what: z.string().trim().min(3).max(100), by: z.enum(SOURCES), at: secs.default(0), until: secs.optional(), /** What makes it: a shot's id, a drawing's "shows" or words on screen. */ on: z.string().trim().min(1).max(80).optional() }).strict()).max(6).default([]),
}).strict();

/** A filmed shot to be made by a video model. The owner's own footage is never listed here; its clips start with own_. */
const shot = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,20}$/), /** natural: nobody talks, and the real sound of what happens is recorded. silent: no sound is recorded at all. */ maker: z.enum(["speaking", "natural", "silent"]), seconds: z.union([z.literal(4), z.literal(6), z.literal(8)]),
  person: z.string().max(400).default(""), place: z.string().min(3).max(400), framing: z.string().min(3).max(300),
  lines: z.array(z.string().trim().min(1).max(160)).max(3).default([]), delivery: z.string().max(200).default(""),
  action: z.string().min(3).max(500), sound: z.string().max(200).default(""), showsProduct: z.boolean().default(false),
}).strict();

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const productionSchema = z.object({
  title: z.string().trim().min(2).max(80), idea: z.string().trim().min(10).max(400), register: z.enum(REGISTERS), shape: z.enum(["9:16", "4:5", "1:1"]).default("9:16"),
  palette: z.object({ paper: hex, ink: hex, lead: hex, second: hex, accent: hex }).strict(),
  type: z.object({ display: z.enum(TYPEFACES), body: z.enum(TYPEFACES), tight: z.number().min(-0.08).max(0.3).default(-0.02) }).strict(),
  finish: z.enum(["clean", "film", "print"]).default("clean"),
  /** The longest side of the real product, in centimetres. Only used to keep things in proportion; never shown. */
  productCm: z.number().min(0.1).max(1_000_000).optional(),
  music: z.object({ mood: z.enum(MOODS), bpm: z.number().min(60).max(170), key: z.number().int().min(0).max(11), seed: z.number().int().min(1).max(9999), loud: z.number().min(0).max(1).default(0.7) }).strict(),
  subtitles: z.object({ look: z.enum(["none", "words", "lines"]), y: z.number().min(10).max(85).default(72), colour: z.enum(COLOURS).default("paper"), behind: z.enum(COLOURS).default("ink") }).strict(),
  shots: z.array(shot).max(3).default([]), scenes: z.array(scene).min(1).max(14),
}).strict();

export type Production = z.output<typeof productionSchema>;
/** What each kind of layer, and a scene, has when nothing is said. Read from the language itself, so it can't drift. */
const usual = (schema: { shape: Record<string, z.ZodType> }) => Object.fromEntries(Object.entries(schema.shape).flatMap(([key, field]) => { const found = field.safeParse(undefined); return found.success && found.data !== undefined ? [[key, found.data]] : []; })) as Record<string, unknown>;
export const layerDefaults: Record<string, Record<string, unknown>> = { text: usual(text), shape: usual(shape), drawing: usual(drawing), picture: usual(picture), clip: usual(footage) };
export const sceneDefaults = usual(scene);
export type Scene = Production["scenes"][number];
export type Layer = Scene["layers"][number];
export type Shot = Production["shots"][number];
export type Heard = Scene["hear"][number];
/** What a scene needs heard. A film saved before this existed has nothing written down. */
export const heardIn = (scene: { hear?: Heard[] }): Heard[] => scene.hear ?? [];
/** Whether this shot comes with any sound of its own. */
export const records = (shot: Pick<Shot, "maker">) => shot.maker !== "silent";
export type ClipLayer = Extract<Layer, { kind: "clip" }>;
export type TextLayer = Extract<Layer, { kind: "text" }>;

export const FRAME = { "9:16": [1080, 1920], "4:5": [1080, 1350], "1:1": [1080, 1080] } as const;
export const MAX_SECONDS = 45;

export interface TimedScene { scene: Scene; start: number; end: number }
/**
 * Cuts land on the beat. Scenes with someone speaking keep their exact length,
 * so nobody is cut off mid-word.
 */
export function timeline(production: Production): TimedScene[] {
  const half = 30 / production.music.bpm, onBeat = production.music.mood !== "none";
  let at = 0;
  return production.scenes.map((scene) => {
    const speaks = scene.layers.some((item) => item.kind === "clip" && item.lines.length);
    const seconds = onBeat && !speaks ? Math.max(half, Math.round(scene.seconds / half) * half) : scene.seconds;
    const start = at; at += seconds;
    return { scene, start, end: at };
  });
}
export const duration = (production: Production) => timeline(production).at(-1)!.end;

const lum = (value: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(value.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

/** The film's typefaces are the Latin set. Anything else would come out as empty boxes. */
const DRAWABLE = /^[\u0000-\u00FF\u0131\u0152\u0153\u02BB\u02BC\u02C6\u02DA\u02DC\u0304\u0308\u0329\u2000-\u206F\u20AC\u2122\u2191\u2193\u2212\u2215]*$/;
export const undrawable = (production: Production): string[] => production.scenes.flatMap((scene, index) => scene.layers.flatMap((item) => (item.kind === "text" && !DRAWABLE.test(item.text) ? [`Scene ${index + 1}: "${item.text.slice(0, 40)}" uses characters these typefaces don't have. Use plain Latin letters, and write currencies as words or codes.`] : [])));

/** Craft problems a viewer would notice, written so the director can fix them. */
export interface Material { product: boolean; logo: boolean; photos?: readonly string[]; /** The owner's own clips and their length. */ footage?: Readonly<Record<string, number>>; /** Filming is over: this is a new edit of what exists. */ filmed?: boolean }
export function craftProblems(production: Production, has: Material): string[] {
  const out: string[] = [], shots = new Map(production.shots.map((item) => [item.id, item])), total = duration(production), own = has.footage ?? {};
  if (total > MAX_SECONDS) out.push(`It runs ${total.toFixed(1)} seconds. The limit is ${MAX_SECONDS}.`);
  if (shots.size !== production.shots.length) out.push("Two shots share an id.");
  for (const id of shots.keys()) if (id.startsWith("own_")) out.push(`Shot "${id}": ids that start with own_ are the owner's footage.`);
  const used = new Set<string>();
  production.scenes.forEach((scene, index) => {
    const n = `Scene ${index + 1}`, readable: TextLayer[] = [];
    for (const item of scene.layers) {
      const last = item.end ?? scene.seconds;
      if (item.start >= scene.seconds || last <= item.start) out.push(`${n}: a ${item.kind} never appears.`);
      if (item.kind === "picture" && !(item.asset === "product" || item.asset === "logo" ? has[item.asset] : has.photos?.includes(item.asset))) out.push(`${n} uses the ${item.asset}, but the owner has not supplied one.`);
      if ((item.kind === "clip" || (item.kind === "picture" && !item.cutout)) && item.w >= 95 && scene.camera && [scene.camera.from, scene.camera.to].some(([cx, , zoom]) => item.w / 2 < Math.abs(item.x - cx) + 50 / zoom - 0.01)) out.push(`${n}: the camera moves past the edge of the ${item.kind}. Make it wider or move less.`);
      if (item.kind === "clip") {
        const made = shots.get(item.clip); used.add(item.clip);
        const seconds = made?.seconds ?? own[item.clip];
        if (seconds === undefined) out.push(`${n} uses clip "${item.clip}", which is not one of the shots or the owner's clips.`);
        else if (item.from + (last - item.start) > seconds + 0.05) out.push(`${n} runs past the end of clip "${item.clip}".`);
        else if (made && item.lines.some((line) => !made.lines.some((said) => said.includes(line)))) out.push(`${n}: a subtitle is not one of the lines spoken in "${item.clip}".`);
      }
      if (item.kind === "text") {
        const words = item.text.replace(/\*/g, "").split(/\s+/).length, shown = Math.min(last, scene.seconds) - item.start;
        if (item.size >= 4 || item.fit) readable.push(item);
        if (words > 2 && shown < 0.35 + words * 0.17) out.push(`${n}: "${item.text.slice(0, 40)}" is gone before it can be read.`);
        const settled = item.keys?.at(-1), x = settled?.x ?? item.x, y = settled?.y ?? item.y;
        if (item.opacity > 0.4 && (x < 3 || x > 97 || y < 4 || y > 92)) out.push(`${n}: "${item.text.slice(0, 40)}" sits where phone buttons cover it or outside the frame.`);
        // A rough width is enough to catch words that run off the side once the camera is moving.
        const wide = item.fit ? item.fit[0] : Math.min(item.width, Math.max(...item.text.replace(/\*/g, "").split("\n").map((row) => row.length)) * item.size * 0.5), left = item.align === "left" ? x : item.align === "right" ? x - wide : x - wide / 2;
        for (const [cx, , zoom] of scene.camera ? [scene.camera.from, scene.camera.to] : [[50, 50, 1]]) if (50 + (left - cx) * zoom < 0.5 || 50 + (left + wide - cx) * zoom > 99.5) { out.push(`${n}: "${item.text.slice(0, 40)}" runs off the side of the frame.`); break; }
        const photo = scene.layers.slice(0, scene.layers.indexOf(item)).findLast((other) => ((other.kind === "clip" && other.seen) || other.kind === "picture") && !("cutout" in other && other.cutout) && other.w >= 60);
        if (photo?.kind === "clip" && Math.abs(item.y - photo.y) < (photo.h ? (photo.h / FRAME[production.shape][1]) * FRAME[production.shape][0] : photo.w) / 2 && photo.shade === "none" && !scene.layers.slice(scene.layers.indexOf(photo), scene.layers.indexOf(item)).some((other) => other.kind === "shape")) out.push(`${n}: "${item.text.slice(0, 40)}" sits on filmed footage with nothing behind it. Use shade, or put a shape behind the words.`);
        const behind = scene.layers.slice(0, scene.layers.indexOf(item)).some((other) => other.kind !== "text");
        if (!behind && contrast(production.palette[item.colour], production.palette[scene.ground.colour]) < 2.4) out.push(`${n}: "${item.text.slice(0, 40)}" is too close in colour to its background.`);
      }
    }
    if (readable.reduce((sum, item) => sum + item.text.split(/\s+/).length, 0) > 26) out.push(`${n} has too many words on screen.`);
  });
  for (const item of production.shots) {
    if (has.filmed) continue;
    if (!used.has(item.id)) out.push(`Shot "${item.id}" would be paid for but never shown.`);
    const words = item.lines.join(" ").split(/\s+/).filter(Boolean).length;
    if (item.maker === "speaking" && !words) out.push(`Shot "${item.id}" is a speaking shot with nothing to say.`);
    if (item.maker !== "speaking" && words) out.push(`Shot "${item.id}" is ${item.maker} but has lines.`);
    if (words > item.seconds * 2.3) out.push(`Shot "${item.id}" has ${words} words. ${Math.floor(item.seconds * 2.3)} is the most that sounds natural in ${item.seconds} seconds.`);
    if (item.maker === "speaking" && !item.person) out.push(`Shot "${item.id}" does not say who is speaking.`);
    if (item.showsProduct && !has.product) out.push(`Shot "${item.id}" shows a product, but there is no product photo to copy it from.`);
  }
  const first = production.scenes[0];
  if (!first.layers.some((item) => item.start <= 0.4 && item.kind !== "shape")) out.push("Nothing happens in the first moments. People scroll on.");
  return out;
}
