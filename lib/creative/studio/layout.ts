/**
 * Where everything really is on screen, and where words may go.
 *
 * The director places type before anything is filmed, so it can't know where a
 * face will be. Once the footage exists, words that would cover a face, the
 * product, another line or the phone app's own buttons are moved by the least
 * that clears them: from where the director put them, not to a fixed spot, so
 * films don't start to look alike. Anything already clear is left alone.
 *
 * Boxes are [left, top, width, height] in percentages of the frame's WIDTH.
 */
import { contrast, FRAME, timeline, type Layer, type Production, type Scene, type TextLayer } from "./language.ts";

export type Box = readonly [number, number, number, number];
/** Something found in a clip. Its box is in percentages of the picture: [left, top, width, height]. */
export interface Seen { from: number; to: number; box: Box }
/** What is known about the material: who and what is in each clip, and the shape of each photo. */
export interface Facts {
  clips: Record<string, { faces: Seen[]; products: Seen[]; /** Never to be brought into view. */ bad: Seen[]; aspect?: number }>;
  /** Height over width, and where the product sits inside its photo, in percentages of it. */
  product?: { aspect: number; inside: Box };
}
/** Width of one line in ems. The browser measures the real typeface; the server estimates. */
export type Measure = (text: string, face: TextLayer["face"], weight: number) => number;
const NARROW = /[iIl.,'!:;|jftr ]/, WIDE = /[mwMWOQ@&%]/;
export const estimate: Measure = (text, face, weight) => face === "mono" ? text.length * 0.6 : [...text].reduce((sum, c) => sum + (NARROW.test(c) ? 0.3 : WIDE.test(c) ? 0.84 : /[A-Z0-9]/.test(c) ? 0.66 : 0.54), 0) * (0.93 + weight / 8000);

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mix = (a: number, b: number, k: number) => a + (b - a) * k;
const smooth = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2), outExpo = (k: number) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k));

/** Where a layer is, `t` seconds into its scene. */
export function along(item: Layer, t: number): { x: number; y: number; scale: number; rotate: number; opacity: number } {
  const base = { x: item.x, y: item.y, scale: 1, rotate: item.rotate, opacity: item.opacity }, keys = item.keys;
  if (!keys?.length) return base;
  const read = (name: "x" | "y" | "scale" | "rotate" | "opacity") => {
    const known = keys.filter((entry) => entry[name] !== undefined); if (!known.length) return base[name];
    // Something first named partway through, such as a fade at the end of a move, is as usual until then.
    const since = known[0] === keys[0] ? (keys.length === 1 && known[0].t > item.start ? item.start : null) : keys[keys.indexOf(known[0]) - 1].t;
    if (t <= known[0].t) return since === null ? known[0][name]! : mix(base[name], known[0][name]!, smooth(clamp((t - since) / Math.max(0.001, known[0].t - since))));
    for (let i = 1; i < known.length; i += 1) if (t < known[i].t) return mix(known[i - 1][name]!, known[i][name]!, smooth((t - known[i - 1].t) / Math.max(0.001, known[i].t - known[i - 1].t)));
    return known.at(-1)![name]!;
  };
  return { x: read("x"), y: read("y"), scale: read("scale"), rotate: read("rotate"), opacity: read("opacity") };
}
/** The camera's centre and zoom, `t` seconds into a scene `long` seconds long. */
export function cameraAt(scene: Scene, t: number, long: number): readonly [number, number, number] {
  if (!scene.camera) return [50, 50, 1];
  const { from, to, ease } = scene.camera, k = ease === "even" ? t / long : ease === "snap" ? outExpo(clamp(t / 0.55)) : smooth(clamp(t / long));
  return [mix(from[0], to[0], k), mix(from[1], to[1], k), Math.exp(mix(Math.log(from[2]), Math.log(to[2]), k))];
}
const outlines = new Map<string, Outline>();
export interface Outline { /** [left, top, right, bottom] in the drawing's own 100 by 100 box. */ box: readonly [number, number, number, number]; /** Its longest unbroken line. */ longest: number; /** Where its lines begin and end. */ tips: readonly (readonly [number, number])[] }
/** The real extent of a drawing's path, whatever box it was meant to fill. */
export function outline(d: string): Outline {
  const known = outlines.get(d); if (known) return known;
  const parts = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [], box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, was = "", command = "", length = 0, longest = 0; const tips: [number, number][] = [];
  const see = (a: number, b: number) => { box[0] = Math.min(box[0], a); box[1] = Math.min(box[1], b); box[2] = Math.max(box[2], a); box[3] = Math.max(box[3], b); };
  const to = (a: number, b: number) => { if (!Number.isFinite(a + b)) return; length += Math.hypot(a - x, b - y); longest = Math.max(longest, length); see(x, y); see(a, b); x = a; y = b; };
  const curve = (at: (k: number) => [number, number]) => { for (let n = 1; n <= 12; n += 1) to(...at(n / 12)); };
  const next = () => { const value = Number(parts[i]); i += 1; return value; }, number = () => i < parts.length && !/[a-zA-Z]/.test(parts[i][0]);
  while (i < parts.length) {
    if (!number()) { command = parts[i]; i += 1; } else if (command === "M") command = "L"; else if (command === "m") command = "l"; else if (!command || /z/i.test(command)) break;
    const kind = command.toUpperCase(), ox = command === kind ? 0 : x, oy = command === kind ? 0 : y, bx = x, by = y;
    if (kind === "Z") { to(sx, sy); was = kind; continue; }
    if (!number()) break;
    if (kind === "M") { if (tips.length) tips.push([x, y]); x = ox + next(); y = oy + next(); sx = x; sy = y; length = 0; tips.push([x, y]); }
    else if (kind === "L") to(ox + next(), oy + next());
    else if (kind === "H") to(ox + next(), y);
    else if (kind === "V") to(x, oy + next());
    else if (kind === "C" || kind === "S") {
      const [ax, ay] = kind === "C" ? [ox + next(), oy + next()] : /[CS]/.test(was) ? [2 * x - cx, 2 * y - cy] : [x, y]; cx = ox + next(); cy = oy + next(); const ex = ox + next(), ey = oy + next(), qx = cx, qy = cy;
      curve((k) => [(1 - k) ** 3 * bx + 3 * (1 - k) ** 2 * k * ax + 3 * (1 - k) * k * k * qx + k ** 3 * ex, (1 - k) ** 3 * by + 3 * (1 - k) ** 2 * k * ay + 3 * (1 - k) * k * k * qy + k ** 3 * ey]);
    } else if (kind === "Q" || kind === "T") {
      if (kind === "Q") { cx = ox + next(); cy = oy + next(); } else [cx, cy] = /[QT]/.test(was) ? [2 * x - cx, 2 * y - cy] : [x, y];
      const ex = ox + next(), ey = oy + next(), qx = cx, qy = cy; curve((k) => [(1 - k) ** 2 * bx + 2 * (1 - k) * k * qx + k * k * ex, (1 - k) ** 2 * by + 2 * (1 - k) * k * qy + k * k * ey]);
    } else if (kind === "A") {
      let rx = Math.abs(next()), ry = Math.abs(next()); const turn = (next() * Math.PI) / 180, large = next(), sweep = next(), ex = ox + next(), ey = oy + next();
      if (!rx || !ry || (ex === bx && ey === by)) to(ex, ey);
      else {
        const c = Math.cos(turn), s = Math.sin(turn), px = (c * (bx - ex) + s * (by - ey)) / 2, py = (-s * (bx - ex) + c * (by - ey)) / 2, grow = Math.sqrt(Math.max(1, (px / rx) ** 2 + (py / ry) ** 2)); rx *= grow; ry *= grow;
        const f = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - (rx * py) ** 2 - (ry * px) ** 2) / ((rx * py) ** 2 + (ry * px) ** 2))), mx = (f * rx * py) / ry, my = (-f * ry * px) / rx, a = Math.atan2((py - my) / ry, (px - mx) / rx); let b = Math.atan2((-py - my) / ry, (-px - mx) / rx) - a;
        if (sweep && b < 0) b += 2 * Math.PI; if (!sweep && b > 0) b -= 2 * Math.PI;
        curve((k) => { const q = a + b * k, u = rx * Math.cos(q) + mx, v = ry * Math.sin(q) + my; return [c * u - s * v + (bx + ex) / 2, s * u + c * v + (by + ey) / 2]; });
      }
    } else break;
    was = kind; if (![x, y].every(Number.isFinite)) break;
  }
  const found: Outline = { box: box[0] <= box[2] ? box : [0, 0, 100, 100], longest: longest || 100, tips: [...tips, [x, y] as [number, number]].filter((tip) => tip.every(Number.isFinite)) }; if (outlines.size > 500) outlines.clear(); outlines.set(d, found); return found;
}
/** The part of a picture that fills a box: [left, top, width, height] in the picture's own pixels. */
export function coverView(sw: number, sh: number, w: number, h: number, focus: readonly [number, number], zoom: number): Box {
  const z = Math.max(w / sw, h / sh) * zoom, vw = w / z, vh = h / z;
  return [clamp((focus[0] / 100) * sw - vw / 2, 0, sw - vw), clamp((focus[1] / 100) * sh - vh / 2, 0, sh - vh), vw, vh];
}

export const tall = (shape: Production["shape"]) => (FRAME[shape][1] / FRAME[shape][0]) * 100;
/** Where phone apps put their own buttons, name and caption over a full-screen video. */
export const appAreas = (shape: Production["shape"]): Box[] => { const T = tall(shape); return shape === "9:16" ? [[0, 0, 100, T * 0.08], [0, T * 0.81, 100, T * 0.19], [87, T * 0.46, 13, T * 0.35]] : [[0, 0, 100, 4], [0, T - 4, 100, 4]]; };

const area = (b: Box) => Math.max(0, b[2]) * Math.max(0, b[3]);
const meet = (a: Box, b: Box) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
const around = (list: Box[]): Box => { const x = Math.min(...list.map((b) => b[0])), y = Math.min(...list.map((b) => b[1])); return [x, y, Math.max(...list.map((b) => b[0] + b[2])) - x, Math.max(...list.map((b) => b[1] + b[3])) - y]; };

type Clip = Extract<Layer, { kind: "clip" }>; type Picture = Extract<Layer, { kind: "picture" }>;
/** A box inside a layer, given from the layer's own middle, as it lands on screen. */
function onScreen(item: Layer, box: Box, scene: Scene, t: number, long: number, T: number): Box {
  const p = along(item, t), [cx, cy, z] = cameraAt(scene, t, long), a = (p.rotate * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const points = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => { const x = (box[0] + i * box[2]) * p.scale, y = (box[1] + j * box[3]) * p.scale; return [50 + (p.x + x * c - y * s - cx) * z, T / 2 + ((p.y / 100) * T + x * s + y * c - (cy / 100) * T) * z]; });
  const x = Math.min(...points.map((q) => q[0])), y = Math.min(...points.map((q) => q[1]));
  return [x, y, Math.max(...points.map((q) => q[0])) - x, Math.max(...points.map((q) => q[1])) - y];
}
const visible = (box: Box, T: number): Box => { const x = clamp(box[0], 0, 100), y = clamp(box[1], 0, T); return [x, y, clamp(box[0] + box[2], 0, 100) - x, clamp(box[1] + box[3], 0, T) - y]; };

/** A box in a clip's picture, as it lands on screen, or null when it's outside the crop. */
export function clipBox(item: Clip, box: Box, scene: Scene, t: number, long: number, shape: Production["shape"], aspect = 16 / 9): Box | null {
  const T = tall(shape), w = item.w, h = item.h ?? T * (item.w / 100), sw = 100, sh = 100 * aspect, [vx, vy, vw, vh] = coverView(sw, sh, w, h, item.focus, item.zoom);
  const left = clamp((box[0] - vx) / vw), top = clamp(((box[1] / 100) * sh - vy) / vh), right = clamp((box[0] + box[2] - vx) / vw), bottom = clamp((((box[1] + box[3]) / 100) * sh - vy) / vh);
  if (right - left < 0.004 || bottom - top < 0.004) return null;
  const out = visible(onScreen(item, [(left - 0.5) * w, (top - 0.5) * h, (right - left) * w, (bottom - top) * h], scene, t, long, T), T);
  return area(out) > 0.5 ? out : null;
}
const pictureBox = (item: Picture, facts: Facts, scene: Scene, t: number, long: number, T: number): Box | null => { const whole = wholePicture(item, facts, scene, t, long, T), out = whole && visible(whole, T); return out && area(out) > 0.5 ? out : null; };
/** Height over width of the product itself, whatever its photo looks like. */
export const productAspect = ({ aspect, inside }: NonNullable<Facts["product"]>) => (inside[3] * aspect) / Math.max(0.1, inside[2]);
/** The product inside its layer, from the layer's middle, before the layer is turned or moved. A cut-out's box is the product itself. */
function productIn(item: Picture, facts: Facts): Box | null {
  if (item.asset !== "product" || !facts.product) return null;
  const { aspect, inside } = facts.product, sw = 100, sh = 100 * aspect, h = item.h ?? item.w * aspect;
  if (item.cutout) { const tallness = productAspect(facts.product), w = Math.min(item.w, (item.h ?? item.w * tallness) / tallness); return [-w / 2, (-w * tallness) / 2, w, w * tallness]; }
  const [vx, vy, vw, vh] = coverView(sw, sh, item.w, h, item.focus, item.zoom), l = clamp((inside[0] - vx) / vw), u = clamp(((inside[1] / 100) * sh - vy) / vh), r = clamp((inside[0] + inside[2] - vx) / vw), d = clamp((((inside[1] + inside[3]) / 100) * sh - vy) / vh); return [(l - 0.5) * item.w, (u - 0.5) * h, (r - l) * item.w, (d - u) * h];
}
/** The product in its photo, including any part that is off the frame. */
function wholePicture(item: Picture, facts: Facts, scene: Scene, t: number, long: number, T: number): Box | null {
  const box = productIn(item, facts); return box && onScreen(item, box, scene, t, long, T);
}

const rowsOf = (item: TextLayer) => item.text.replace(/\*/g, "").split("\n");
/** The size the words are really drawn at, after any shrinking to fit their width. */
export function drawnSize(item: TextLayer, measure: Measure): { size: number; width: number } {
  const widest = Math.max(...rowsOf(item).map((row) => measure(row, item.face, item.weight))), size = Math.min(item.size, item.width / Math.max(0.01, widest));
  return { size, width: widest * size };
}
export function textBox(item: TextLayer, scene: Scene, t: number, long: number, T: number, measure: Measure): Box {
  if (item.fit) { const w = item.fit[0], h = (item.fit[1] / 100) * T; return onScreen(item, [item.align === "left" ? 0 : item.align === "right" ? -w : -w / 2, -h / 2, w, h], scene, t, long, T); }
  const { size, width } = drawnSize(item, measure), h = (rowsOf(item).length - 1) * size * item.leading + size * 0.9;
  return onScreen(item, [item.align === "left" ? 0 : item.align === "right" ? -width : -width / 2, -h / 2, width, h], scene, t, long, T);
}

/** Heads are a little bigger than faces; words touching the hair still look wrong. */
const AIR = 1.1, HEAD = 1.5, PRODUCT_FILLS = 0.55;
interface Block { kind: "face" | "product" | "app" | "words"; box: Box; at: number; /** Layers drawn after the words don't get covered by them. */ order: number }

function moments(item: Layer, long: number): number[] { const a = Math.min(item.start + 0.2, long), b = Math.max(a, Math.min(item.end ?? long, long) - 0.02), n = Math.min(10, Math.max(1, Math.ceil((b - a) / 0.2))); return Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n); }
const live = (item: Layer, t: number, long: number) => t >= item.start && t < (item.end ?? long + 1) && along(item, t).opacity > 0.3;
export const readable = (item: Layer): item is TextLayer => item.kind === "text" && item.opacity > 0.4 && (item.size >= 2 || Boolean(item.fit));

function filmed(item: Clip, scene: Scene, t: number, long: number, shape: Production["shape"], facts: Facts, what: "faces" | "products" | "bad"): Box[] {
  const known = facts.clips[item.clip]; if (!known || !item.seen) return [];
  const at = item.from + t - item.start;
  const slack = what === "bad" ? -0.04 : 0.12;
  return known[what].filter((seen) => at >= seen.from - slack && at <= seen.to + slack).flatMap((seen) => { const box = clipBox(item, seen.box, scene, t, long, shape, known.aspect); return box ? [box] : []; });
}
/**
 * How much of each head in a clip a viewer gets to see, from 0 to 1, and how tall it is on screen. Except in a close-up
 * it is counted with the shoulders: a head resting on the edge of the picture looks cut off even when all of it is there.
 */
function headsIn(item: Clip, scene: Scene, t: number, long: number, shape: Production["shape"], facts: Facts): { part: number; tall: number }[] {
  const known = facts.clips[item.clip]; if (!known || !item.seen) return [];
  const T = tall(shape), order = scene.layers.indexOf(item), at = item.from + t - item.start, w = item.w, h = item.h ?? T * (item.w / 100), sh = 100 * (known.aspect ?? 16 / 9), [vx, vy, vw, vh] = coverView(100, sh, w, h, item.focus, item.zoom);
  const over = scene.layers.slice(order + 1).filter((other) => solid(other, t, long) && other.shape === "box" && !other.rotate).map((other) => shapeBox(other as Shape, scene, t, long, T));
  const now = known.faces.filter((face) => at >= face.from - 0.02 && at <= face.to + 0.02);
  return now.map(({ box: head }) => {
    const close = ((head[3] / 100) * sh * h) / vh > T * 0.3, box: Box = [head[0], head[1], head[2], close ? head[3] : Math.min(100 - head[1], head[3] * 1.8)];
    const whole = onScreen(item, [((box[0] - vx) / vw - 0.5) * w, (((box[1] / 100) * sh - vy) / vh - 0.5) * h, (box[2] / vw) * w, (((box[3] / 100) * sh) / vh) * h], scene, t, long, T), left = clipBox(item, box, scene, t, long, shape, known.aspect);
    return { part: left ? Math.max(0, area(left) - Math.max(0, ...over.map((cover) => meet(cover, left)))) / Math.max(0.01, area(whole)) : 0, tall: whole[3] };
  });
}
/** Seconds for which a head is cut through. A big face may lose its edges, as close-ups do, and one that is wholly out of the picture was left out on purpose. */
function headless(item: Clip, scene: Scene, long: number, shape: Production["shape"], facts: Facts): { cut: number; seen: number } {
  const from = item.start, to = Math.min(item.end ?? long, long), step = 0.1; let cut = 0, seen = 0;
  for (let t = from + 0.05; t < to; t += step) { if (!live(item, t, long)) continue; seen += step; const heads = headsIn(item, scene, t, long, shape, facts); if (heads.length && heads.every(({ part, tall: high }) => part > 0.04 && part < (high > tall(shape) * 0.3 ? 0.55 : 0.8))) cut += step; }
  return { cut, seen };
}
const isHeadless = ({ cut, seen }: { cut: number; seen: number }) => cut >= 0.45 || (cut >= 0.2 && cut > seen * 0.6);
/** The nearest framing that keeps the head whole and brings nothing unusable into view. */
function reframe(item: Clip, scene: Scene, long: number, shape: Production["shape"], facts: Facts): Pick<Clip, "focus" | "zoom"> | null {
  const was = headless(item, scene, long, shape, facts), bad = (one: Clip) => moments(item, long).reduce((sum, t) => sum + filmed(one, scene, t, long, shape, facts, "bad").reduce((n, b) => n + area(b), 0), 0), before = bad(item);
  let best: { cost: number; focus: [number, number]; zoom: number } | null = null;
  for (const zoom of new Set([item.zoom, ...[0.92, 0.85, 0.75, 0.65].map((k) => Math.max(1, item.zoom * k)), 1])) for (let dy = -48; dy <= 48; dy += 3) for (let dx = -36; dx <= 36; dx += 6) {
    const cost = Math.hypot(dx, dy) + Math.abs(item.zoom - zoom) * 30; if (best && cost >= best.cost) continue;
    const focus: [number, number] = [clamp(item.focus[0] + dx, 0, 100), clamp(item.focus[1] + dy, 0, 100)], next = { ...item, focus, zoom }, tried = { ...scene, layers: scene.layers.map((layer) => (layer === item ? next : layer)) };
    if (moments(item, long).some((t) => { const heads = headsIn(next, tried, t, long, shape, facts); return heads.length > 0 && heads.every(({ part }) => part < 0.97); }) || headless(next, tried, long, shape, facts).cut >= Math.min(0.1, was.cut) || bad(next) > before + 0.5) continue;
    best = { cost, focus, zoom };
  }
  return best && { focus: best.focus, zoom: Number(best.zoom.toFixed(2)) };
}
/** People whose heads are cut through by a crop, a panel or the frame, with a framing that would keep them whole. */
export function framingProblems(production: Production, facts: Facts): string[] {
  return timeline(production).flatMap(({ scene, start, end }, index) => scene.layers.flatMap((item) => {
    if (item.kind !== "clip" || !item.seen || !isHeadless(headless(item, scene, end - start, production.shape, facts))) return [];
    const better = reframe(item, scene, end - start, production.shape, facts);
    return [`Scene ${index + 1}: the way "${item.clip}" is framed cuts the person off at the head. ${better ? `Focus [${better.focus.map(Math.round)}] with zoom ${better.zoom} keeps their head and shoulders in. ` : ""}Or leave the person out of the picture altogether, or use another moment.`];
  }));
}
function blocks(production: Production, scene: Scene, long: number, facts: Facts, measure: Measure, except: ReadonlySet<Layer>, times: readonly number[]): Block[] {
  const T = tall(production.shape), out: Block[] = [];
  for (const at of times) {
    scene.layers.forEach((item, order) => {
      if (except.has(item) || !live(item, at, long)) return;
      if (item.kind === "clip") { for (const box of filmed(item, scene, at, long, production.shape, facts, "faces")) out.push({ kind: "face", box: [box[0] - HEAD, box[1] - HEAD, box[2] + HEAD * 2, box[3] + HEAD * 2], at, order }); for (const box of filmed(item, scene, at, long, production.shape, facts, "products")) out.push({ kind: "product", box, at, order }); }
      if (item.kind === "picture") { const box = pictureBox(item, facts, scene, at, long, T); if (box) out.push({ kind: "product", box, at, order }); }
      if (item.kind === "shape" && scene.layers.some((other) => readable(other) && !except.has(other) && live(other, at, long) && holders(other, scene, T).includes(item))) out.push({ kind: "words", box: onScreen(item, [-item.w / 2, -item.h / 2, item.w, item.h], scene, at, long, T), at, order });
      if (readable(item)) out.push({ kind: "words", box: textBox(item, scene, at, long, T, measure), at, order });
    });
    if (production.subtitles.look !== "none" && scene.layers.some((item) => item.kind === "clip" && item.lines.length)) out.push({ kind: "words", box: subtitleBox(production, scene, measure), at, order: 99 });
  }
  return out;
}
function subtitleBox(production: Production, scene: Scene, measure: Measure, y = production.subtitles.y): Box {
  const px = production.subtitles.look === "words" ? 7.4 : 5, widest = Math.max(1, ...scene.layers.flatMap((item) => (item.kind === "clip" ? item.lines : [])).map((line) => measure(line, "body", 800) * px)), rows = Math.min(3, Math.ceil(widest / 80)), w = Math.min(82, widest) + px * 0.84;
  return [50 - w / 2, (y / 100) * tall(production.shape) - px * 1.05, w, px * 1.45 + (rows - 1) * px * 1.5];
}

/**
 * How badly these words sit: 0 means clear of everything. Also says what they
 * cover. A face or the product may never be covered, even briefly. Words that
 * a moving camera carries through the frame, or that a turning product passes
 * in front of, only have to be readable for most of their time.
 */
function clash(boxes: readonly { at: number; box: Box }[], order: number, against: readonly Block[], shape: Production["shape"], known: boolean, stretched: boolean): { cost: number; covers: Set<string> } {
  const T = tall(shape), covers = new Set<string>(), frame = 100 * T, passing: Record<string, number[]> = {}; let cost = 0;
  const brief = (what: string, price: number) => (passing[what] ??= []).push(price);
  for (const { at, box } of boxes) {
    const size = Math.max(1, area(box)), big = size > frame * 0.45;
    if (!known) {
      const inside = visible(box, T), out = stretched || big ? 1 - area(inside) / size : 1 - meet(box, [3, 0, 94, T]) / size; if (out > (stretched ? 0.1 : 0.02) && !big) brief("the edge of the frame", 4 + out * 20);
      if (!big) { const share = Math.max(...appAreas(shape).map((app) => meet(box, app) / size)); if (share > (stretched && size > frame * 0.1 ? 0.35 : 0.12)) brief("the phone app's own buttons", 1 + share * 8); }
    }
    for (const block of against) {
      if (block.at !== at) continue; const both = meet(box, block.box);
      // Closeness is the designer's choice and no fault. But words that are moved anyway don't end up tight against a line or the product.
      if (!known && both <= 0 && block.kind !== "face") { const air = block.kind === "words" ? AIR : AIR * 2; if (meet(box, [block.box[0], block.box[1] - air, block.box[2], block.box[3] + air * 2]) > 0) cost += 1; }
      if (both <= 0) continue;
      const share = both / Math.min(size, area(block.box));
      if (block.kind === "face" && order > block.order && both / area(block.box) > 0.03) { cost += 6 + (both / area(block.box)) * 40; covers.add("a face"); }
      if (block.kind === "product") {
        if (order < block.order) { if (!known && both / size > (big ? 0.6 : 0.45)) brief("words hidden by the product", 3 + (both / size) * 10); }
        // A close-up that fills the frame is the background; there is nowhere else for words to be.
        else if (area(block.box) < frame * PRODUCT_FILLS && share > 0.05) { cost += 5 + share * 30; covers.add("the product"); }
      }
      if (block.kind === "words" && share > 0.06) { cost += 4 + share * 20; covers.add("other words"); }
    }
  }
  for (const [what, prices] of Object.entries(passing)) if (prices.length > boxes.length / 2) { cost += prices.reduce((sum, price) => sum + price, 0); covers.add(what); }
  return { cost: cost / boxes.length, covers };
}
/** Words already read: the same line repeated, or carried over from the scene before. */
const isKnown = (item: TextLayer, before?: Scene) => { const rows = rowsOf(item); return (rows.length > 1 && new Set(rows).size === 1) || Boolean(before?.layers.some((other) => other.kind === "text" && other.text === item.text)); };
const holders = (item: TextLayer, scene: Scene, T: number) => scene.layers.slice(0, Math.max(0, scene.layers.indexOf(item))).filter((other): other is Extract<Layer, { kind: "shape" }> => other.kind === "shape" && (other.shape === "box" || other.shape === "circle") && other.w < 94 && other.h < T * 0.2 && Math.abs(other.x - item.x) <= other.w / 2 && (Math.abs(other.y - item.y) / 100) * T <= other.h / 2);
type Shape = Extract<Layer, { kind: "shape" }>;
/** A strip across the whole frame that words sit on. A shape much taller than that is the background. */
const isStrip = (item: Layer, T: number): item is Shape => item.kind === "shape" && item.shape === "box" && item.w >= 94 && item.h < T * 0.45;
const strips = (item: TextLayer, scene: Scene, T: number) => scene.layers.slice(0, Math.max(0, scene.layers.indexOf(item))).filter((other): other is Shape => isStrip(other, T) && (Math.abs(other.y - item.y) / 100) * T <= other.h / 2);
/** Words, with the button or label they sit on. */
const boxesOf = (item: TextLayer, scene: Scene, long: number, T: number, measure: Measure, times: readonly number[]) => { const on = holders(item, scene, T); return times.map((at) => ({ at, box: around([textBox(item, scene, at, long, T, measure), ...on.map((shape) => onScreen(shape, [-shape.w / 2, -shape.h / 2, shape.w, shape.h], scene, at, long, T))]) })); };

/** The same words over a different number of lines, as evenly as they'll go. */
function breaks(item: TextLayer): string[] {
  const words = item.text.split(/\s+/).filter(Boolean); if (item.fit || words.length < 2 || item.enter === "type") return [item.text];
  const out = new Set([item.text]);
  for (let n = 1; n <= Math.min(4, words.length); n += 1) { const goal = words.join(" ").length / n, rows: string[][] = [[]]; for (const word of words) { const row = rows.at(-1)!; if (row.length && rows.length < n && row.join(" ").length + word.length / 2 > goal) rows.push([word]); else row.push(word); } out.add(rows.map((row) => row.join(" ")).join("\n")); }
  return [...out];
}
/** Labels, buttons and highlights drawn behind words travel with them. */
function carried(item: TextLayer, scene: Scene, T: number): Layer[] {
  const holds = [...holders(item, scene, T), ...strips(item, scene, T)];
  return [...holds, ...scene.layers.filter((other) => other !== item && other.kind === "text" && holds.some((shape) => Math.abs(other.x - shape.x) <= shape.w / 2 && (Math.abs(other.y - shape.y) / 100) * T <= shape.h / 2))];
}
function shift(item: Layer, dx: number, dy: number, s: number, from: { x: number; y: number }) {
  const about = { x: from.x, y: from.y };
  const move = (x: number, y: number) => [about.x + (x - about.x) * s + dx, about.y + (y - about.y) * s + dy];
  if (item.kind === "shape" && item.w >= 94) dx = 0;
  item.keys?.forEach((entry) => { if (entry.x !== undefined) entry.x = clamp(move(entry.x, 0)[0], -60, 160); if (entry.y !== undefined) entry.y = clamp(move(0, entry.y)[1], -60, 160); });
  [item.x, item.y] = move(item.x, item.y);
  if (item.kind === "text") { item.size *= s; if (item.fit) item.fit = [Math.max(4, item.fit[0] * s), Math.max(1, item.fit[1] * s)]; }
  if (item.kind === "shape") { if (item.w < 94) item.w *= s; item.h *= s; }
}

export interface Placed { production: Production; /** What was moved, in plain words. */ moved: string[]; /** What could not be cleared. */ problems: string[] }
const quote = (item: TextLayer) => `"${item.text.replace(/[*]/g, "").replace(/\n/g, " ").slice(0, 40)}"`;

export const PASTED = "the product's photo is laid over footage or another photo, and always looks stuck on: wrong light, wrong size, touching nothing. Give the photo a scene or a solid panel of its own. If it belongs in the filmed place, it has to be filmed there, standing or lying still, with showsProduct.";
const solid = (item: Layer, t: number, long: number): item is Shape => item.kind === "shape" && (item.shape === "box" || item.shape === "circle") && live(item, t, long) && along(item, t).opacity > 0.9;
const shapeBox = (item: Shape, scene: Scene, t: number, long: number, T: number) => onScreen(item, [-item.w / 2, -item.h / 2, item.w, item.h], scene, t, long, T);
/** Shapes the colour of the background, in front of the product: nobody sees the shape, only a product with a piece missing. */
function hiding(production: Production, scene: Scene, long: number, facts: Facts): { shape: Shape; under: Picture }[] {
  const T = tall(production.shape), ground = production.palette[scene.ground.colour]; if (scene.ground.to) return [];
  return scene.layers.flatMap((under, order) => (under.kind !== "picture" ? [] : scene.layers.slice(order + 1).flatMap((shape) => {
    if (shape.kind !== "shape" || contrast(production.palette[shape.colour], ground) > 1.25) return [];
    const times = moments(under, long), cut = times.filter((at) => { const box = live(under, at, long) && solid(shape, at, long) ? pictureBox(under, facts, scene, at, long, T) : null; return box && meet(box, shapeBox(shape, scene, at, long, T)) / area(box) > 0.03; });
    return cut.length > times.length * 0.15 ? [{ shape, under }] : [];
  })));
}
/** Seconds in which the whole real product can be seen, big enough to recognise and with nothing over it. */
export function productSeen(production: Production, facts: Facts): number {
  const T = tall(production.shape), step = 0.1, big = 100 * T * 0.015; let seconds = 0;
  for (const { scene, start, end } of timeline(production)) for (let at = step / 2; at < end - start; at += step) {
    const long = end - start;
    if (scene.layers.some((item, order) => {
      if (!live(item, at, long)) return false;
      const over = (box: Box) => scene.layers.slice(order + 1).some((other) => solid(other, at, long) && meet(box, shapeBox(other, scene, at, long, T)) / area(box) > 0.05);
      if (item.kind === "picture") { const whole = wholePicture(item, facts, scene, at, long, T); return whole !== null && area(whole) >= big && area(visible(whole, T)) / area(whole) > 0.95 && !over(whole); }
      return item.kind === "clip" && filmed(item, scene, at, long, production.shape, facts, "products").some((box) => area(box) >= big && !over(box)) && !filmed(item, scene, at, long, production.shape, facts, "bad").length;
    })) seconds += step;
  }
  return seconds;
}

type Drawing = Extract<Layer, { kind: "drawing" }>;
const wholeLayer = (item: Clip | Picture, scene: Scene, t: number, long: number, T: number) => { const h = item.h ?? (item.kind === "clip" ? (T * item.w) / 100 : item.w * (4 / 3)); return visible(onScreen(item, [-item.w / 2, -h / 2, item.w, h], scene, t, long, T), T); };
/**
 * Scenes where the product's photo lies on top of footage or another photo. It has its own light, angle and size, so
 * it always looks stuck on. A photo that takes over the frame, or that has a solid panel to itself, is a scene of its own.
 */
export function pastedOn(production: Production, facts: Facts): number[] {
  const T = tall(production.shape);
  return timeline(production).flatMap(({ scene, start, end }, index) => {
    const long = end - start;
    return scene.layers.some((item, order) => item.kind === "picture" && item.asset === "product" && moments(item, long).some((at) => {
      if (!live(item, at, long)) return false;
      const box = pictureBox(item, facts, scene, at, long, T) ?? wholeLayer(item, scene, at, long, T), size = Math.max(0.01, area(box)); if (!item.cutout && area(wholeLayer(item, scene, at, long, T)) > 100 * T * 0.85) return false;
      return scene.layers.some((under, below) => below < order && ((under.kind === "clip" && under.seen) || (under.kind === "picture" && under.asset !== "logo" && !under.cutout && under.asset !== "product")) && live(under, at, long) && meet(box, wholeLayer(under, scene, at, long, T)) / size > 0.15
        && !scene.layers.slice(below + 1, order).some((panel) => solid(panel, at, long) && meet(box, shapeBox(panel, scene, at, long, T)) / size > 0.9));
    })) ? [index + 1] : [];
  });
}
const drawnBox = (item: Drawing, scene: Scene, t: number, long: number, T: number): Box => { const [l, u, r, d] = outline(item.d).box, z = item.w / 100; return onScreen(item, [(l - 50) * z, (u - 50) * z, (r - l) * z, (d - u) * z], scene, t, long, T); };
const isMark = (item: Drawing) => !item.shows || /^(?:a |the )?mark\b/i.test(item.shows);
/** The things a film draws, with where and how large each is at its clearest. Several layers with one name are one thing. */
export function drawnThings(production: Production): { shows: string; scene: number; from: number; to: number; size: number; box: Box; named: boolean }[] {
  const T = tall(production.shape);
  return timeline(production).flatMap(({ scene, start, end }, index) => {
    const long = end - start, names = new Map<string, Drawing[]>(); for (const item of scene.layers) if (item.kind === "drawing" && !isMark(item)) { const key = item.shows!.toLowerCase(); names.set(key, [...(names.get(key) ?? []), item]); }
    const words = scene.layers.flatMap((item) => (item.kind === "text" ? item.text.toLowerCase().replace(/[*]/g, "").match(/\p{L}{3,}/gu) ?? [] : []));
    return [...names.values()].map((parts) => {
      const best = [...new Set(parts.flatMap((part) => moments(part, long)))].map((at) => { const there = parts.filter((part) => live(part, at, long)); const box = there.length ? around(there.map((part) => drawnBox(part, scene, at, long, T))) : ([0, 0, 0, 0] as Box); return { box, size: Math.max(box[2], box[3]) }; }).sort((a, b) => b.size - a.size)[0];
      return { shows: parts[0].shows!, scene: index + 1, from: start + Math.min(...parts.map((part) => part.start)), to: start + Math.max(...parts.map((part) => Math.min(part.end ?? long, long))), size: best.size, box: best.box, named: (parts[0].shows!.toLowerCase().match(/\p{L}{3,}/gu) ?? []).some((word) => words.includes(word) || words.includes(`${word}s`) || words.includes(word.replace(/s$/, ""))) };
    });
  });
}
/** The least size, [wide, tall], at which a product of this shape counts as shown large: nearly half of the largest that fits clear of the app's buttons. */
export function largeEnough(shape: Production["shape"], product: NonNullable<Facts["product"]>): readonly [number, number] { const tallness = productAspect(product), w = Math.min(84, (tall(shape) * 0.62) / tallness) * 0.45; return [w, w * tallness]; }
const grown = (item: Layer, scene: Scene, t: number, long: number) => along(item, t).scale * cameraAt(scene, t, long)[2];
const isProduct = (item: Layer): item is Picture => item.kind === "picture" && item.asset === "product";
/** Each drawn thing seen beside the product, and how large the product looks next to it: 1 is true to life, 0.5 is half as large as it should be. */
export function besideProduct(production: Production, facts: Facts): { scene: number; shows: string; ratio: number | null; product: number; thing: number }[] {
  if (!facts.product) return []; const T = tall(production.shape);
  return timeline(production).flatMap(({ scene, start, end }, index) => {
    const long = end - start, products = scene.layers.filter(isProduct), names = new Map<string, Drawing[]>(); if (!products.length) return [];
    for (const item of scene.layers) if (item.kind === "drawing" && !isMark(item)) { const key = item.shows!.toLowerCase(); names.set(key, [...(names.get(key) ?? []), item]); }
    return [...names.values()].flatMap((parts) => {
      const cm = Math.max(-1, ...parts.map((part) => part.cm ?? -1)); if (cm === 0) return [];
      // Turning a thing doesn't change its size, so each part is measured the way up it was drawn.
      const seen = [...new Set(products.flatMap((item) => moments(item, long)))].flatMap((at) => {
        const there = parts.filter((part) => live(part, at, long)), shown = products.flatMap((item) => { const box = live(item, at, long) ? wholePicture(item, facts, scene, at, long, T) : null, own = productIn(item, facts); return box && own && area(visible(box, T)) > 0.3 * area(box) ? [Math.max(own[2], own[3]) * grown(item, scene, at, long)] : []; });
        if (!there.length || !shown.length) return []; const upright = there.every((part) => Math.abs(along(part, at).rotate % 90) < 2), whole = upright ? around(there.map((part) => drawnBox(part, scene, at, long, T))) : null;
        return [{ product: Math.max(...shown), thing: Math.max(whole ? Math.max(whole[2], whole[3]) : 0, ...there.map((part) => { const [l, u, r, d] = outline(part.d).box; return (Math.max(r - l, d - u) * part.w * grown(part, scene, at, long)) / 100; })) }];
      }).sort((a, b) => a.product / a.thing - b.product / b.thing); if (!seen.length) return [];
      const { product, thing } = seen[seen.length >> 1]; return [{ scene: index + 1, shows: parts[0].shows!, ratio: cm > 0 && production.productCm ? product / production.productCm / (thing / cm) : null, product, thing }];
    });
  });
}
const sized = ({ scene, shows, ratio, product }: ReturnType<typeof besideProduct>[number]) => `Scene ${scene}: beside ${shows} the product looks ${ratio! < 1 ? "far too small" : "far too large"}. By the centimetres given it should be about ${Math.round(product / ratio!)} on its longest side there, not ${Math.round(product)}. Change either one, and keep both whole.`;
/** Sizes nobody would believe. A product that looks like a toy is a wrong product, so this is never filmed. */
export const outOfProportion = (production: Production, facts: Facts) => besideProduct(production, facts).filter(({ ratio }) => ratio !== null && (ratio < 1 / 1.9 || ratio > 1.9)).map(sized);

interface Aim { /** From the pointer's end to its spot, in percent of the width. */ dx: number; dy: number; tip: readonly [number, number]; spot: readonly [number, number]; zoom: number }
/** How far a pointer's nearest end is from the spot it names on the product, once it has been drawn. Null when the two are never seen together. */
function aims(item: Drawing, scene: Scene, long: number, facts: Facts, T: number): Aim[] {
  if (!item.pointsTo) return []; const ready = item.start + (item.enter === "draw" ? item.drawFor : 0.3), all = moments(item, long), times = all.filter((at) => at >= ready);
  return (times.length ? times : all.slice(-1)).flatMap((at) => {
    const product = scene.layers.filter(isProduct).findLast((other) => live(other, at, long)), own = product && productIn(product, facts); if (!product || !own) return [];
    const point = (layer: Layer, x: number, y: number) => onScreen(layer, [x, y, 0, 0], scene, at, long, T), [sx, sy] = point(product, own[0] + (own[2] * item.pointsTo![0]) / 100, own[1] + (own[3] * item.pointsTo![1]) / 100), z = item.w / 100;
    const ends = outline(item.d).tips.map(([x, y]) => point(item, (x - 50) * z, (y - 50) * z)).sort((a, b) => Math.hypot(a[0] - sx, a[1] - sy) - Math.hypot(b[0] - sx, b[1] - sy)); if (!ends.length) return [];
    return [{ dx: sx - ends[0][0], dy: sy - ends[0][1], tip: [ends[0][0], ends[0][1]] as const, spot: [sx, sy] as const, zoom: cameraAt(scene, at, long)[2] }];
  });
}
/** A line from words towards the product that stops just short of it, without saying what it points at. */
function straysNear(item: Drawing, scene: Scene, long: number, facts: Facts, T: number, measure: Measure): boolean {
  if (item.pointsTo || !item.stroke || item.fill || !isMark(item)) return false; const at = moments(item, long).at(-1)!, z = item.w / 100, product = scene.layers.filter(isProduct).findLast((other) => live(other, at, long)), box = product && wholePicture(product, facts, scene, at, long, T); if (!box || !live(item, at, long)) return false;
  const away = ([x, y]: readonly number[], b: Box) => Math.hypot(Math.max(b[0] - x, 0, x - b[0] - b[2]), Math.max(b[1] - y, 0, y - b[1] - b[3])), tips = outline(item.d).tips.map(([x, y]) => onScreen(item, [(x - 50) * z, (y - 50) * z, 0, 0], scene, at, long, T)), words = scene.layers.filter(readable).filter((other) => live(other, at, long)).map((other) => textBox(other, scene, at, long, T, measure));
  return tips.some((tip) => words.some((word) => away(tip, word) < 14) && tips.some((end) => end !== tip && away(end, box) > 1 && away(end, box) < 16 && words.every((word) => away(end, word) > 6)));
}

/**
 * Composition a professional would send back. None of it is about style: any look can pass. It is said to the
 * director while there is still a round to put it right, and it never stops a film by itself.
 */
export function compositionProblems(production: Production, facts: Facts, measure: Measure = estimate): string[] {
  const T = tall(production.shape), out: string[] = [], unnamed: number[] = []; let largest: readonly [number, number] = [0, 0], pictured = false; const need = facts.product ? largeEnough(production.shape, facts.product) : ([0, 0] as const);
  timeline(production).forEach(({ scene, start, end }, index) => {
    const long = end - start, n = `Scene ${index + 1}`;
    scene.layers.forEach((item, order) => {
      if (item.kind === "picture" && item.asset === "product" && facts.product) for (const at of moments(item, long)) { const box = live(item, at, long) ? wholePicture(item, facts, scene, at, long, T) : null; if (!box) continue; pictured = true; const own = productIn(item, facts)!, z = grown(item, scene, at, long); if (area(visible(box, T)) / area(box) > 0.95 && own[2] * z > largest[0]) largest = [own[2] * z, own[3] * z]; }
      if (item.kind === "drawing" && !item.shows) unnamed.push(index + 1);
      if (item.kind === "drawing") {
        const far = aims(item, scene, long, facts, T), worst = [...far].sort((a, b) => Math.hypot(b.dx, b.dy) - Math.hypot(a.dx, a.dy))[0], spot = ([x, y]: readonly [number, number]) => `x ${Math.round(x)}, y ${Math.round((y / T) * 100)}`;
        if (worst && Math.hypot(worst.dx, worst.dy) > 4) out.push(`${n}: the pointer ends at ${spot(worst.tip)}, but the spot it names on the product is at ${spot(worst.spot)}. End it there${far.some((one) => Math.hypot(one.spot[0] - worst.spot[0], one.spot[1] - worst.spot[1]) > 4) ? ", and only while the product stands still" : ""}.`);
        if (straysNear(item, scene, long, facts, T, measure)) out.push(`${n}: a line leads from the words towards the product and stops beside it. If it points at something, name the spot with pointsTo; if not, keep it clear of the product.`);
      }
      const over = scene.layers[order + 1]; if (((item.kind === "drawing" && (/shadow/i.test(item.shows ?? "") || (!item.shows && item.opacity <= 0.5))) || (item.kind === "shape" && item.shape === "circle" && item.opacity <= 0.5 && item.h < item.w * 0.5)) && over?.kind === "picture" && over.asset === "product") out.push(`${n}: a shadow is drawn by hand under the product and won't meet it. Leave it out and set sits:"surface" on the product instead.`);
    });
    const words = scene.layers.filter(readable).filter((item) => !item.fit), sizeOf = (item: TextLayer, at: number) => drawnSize(item, measure).size * along(item, at).scale * cameraAt(scene, at, long)[2];
    for (const item of words) if (Math.max(...moments(item, long).map((at) => sizeOf(item, at))) < 3.4) out.push(`${n}: ${quote(item)} is too small to read on a phone. Make it at least 4, or cut it.`);
    // Small print all at one size gives the eye nowhere to start. A wall of large type is a choice.
    const at = long * 0.85, there = scene.layers.filter(readable).filter((item) => live(item, at, long)), sizes = there.map((item) => (item.fit ? 40 : sizeOf(item, at))), texts = new Set(there.map((item) => item.text));
    if (texts.size >= 3 && Math.max(...sizes) < 9 && Math.max(...sizes) < Math.min(...sizes) * 1.3) out.push(`${n}: ${texts.size} pieces of text are all about the same size, so nothing leads. Make the most important one clearly the largest.`);
  });
  out.push(...new Set(framingProblems(production, facts)));
  if (unnamed.length) out.push(`Scene ${[...new Set(unnamed)].join(", ")}: say in "shows" what each drawing is, or "mark" for a plain line or arrow.`);
  for (const thing of drawnThings(production)) if (thing.size < (thing.named ? 8 : 13)) out.push(`Scene ${thing.scene}: the drawing of ${thing.shows} is only ${Math.round(thing.size)} across. Nobody will recognise it. Draw it at least 16 across with the details that give it away, or leave it out.`);
  if (pictured && largest[0] < need[0] * 0.97) out.push(`The product is never shown whole and larger than ${Math.round(largest[0])} wide and ${Math.round(largest[1])} tall. For its shape, give it one moment at ${Math.ceil(need[0])} wide and ${Math.ceil(need[1])} tall or more.`);
  const beside = besideProduct(production, facts), unsized = beside.filter(({ ratio }) => ratio === null); out.push(...beside.filter(({ ratio }) => ratio !== null && ((ratio < 1 / 1.45 && ratio >= 1 / 1.9) || (ratio > 1.45 && ratio <= 1.9))).map(sized));
  if (unsized.length) out.push(`Scene ${[...new Set(unsized.map(({ scene }) => scene))].join(", ")}: ${[...new Set(unsized.map(({ shows }) => shows))].join(", ")} ${new Set(unsized.map(({ shows }) => shows)).size > 1 ? "are" : "is"} drawn beside the product. Give productCm and each thing's cm so their sizes can be compared, or cm 0 if the size is wrong on purpose.`);
  return out;
}

export function layoutProblems(production: Production, facts: Facts, measure: Measure = estimate): string[] {
  const T = tall(production.shape), seen = facts.product ? productSeen(production, facts) : 1;
  return [...pastedOn(production, facts).map((scene) => `Scene ${scene}: ${PASTED}`), ...(seen < 0.8 ? ["The whole product is never clearly seen. Show all of it, large enough to recognise and with nothing over it, for at least a second."] : []), ...timeline(production).flatMap(({ scene, start, end }, index) => hiding(production, scene, end - start, facts).map(() => `Scene ${index + 1}: the product is cut off by a shape the same colour as the background.`)), ...timeline(production).flatMap(({ scene, start, end }, index) => scene.layers.flatMap((item, order) => {
    const long = end - start;
    // Words can be moved. A picture or shape over someone's face is the director's to fix.
    if (item.kind === "picture" || (item.kind === "shape" && item.opacity > 0.5 && item.shape !== "ring" && item.w < 94)) {
      const over = moments(item, long).some((at) => { const box = !live(item, at, long) ? null : item.kind === "shape" ? onScreen(item, [-item.w / 2, -item.h / 2, item.w, item.h], scene, at, long, T) : pictureBox(item, facts, scene, at, long, T); return box && scene.layers.slice(0, order).some((under) => under.kind === "clip" && live(under, at, long) && filmed(under, scene, at, long, production.shape, facts, "faces").some((face) => meet(box, face) / area(face) > 0.08)); });
      return over ? [`Scene ${index + 1}: ${item.kind === "shape" ? "a shape" : `the ${item.asset} picture`} covers a face.`] : [];
    }
    if (!readable(item)) return [];
    const times = moments(item, long), { covers } = clash(boxesOf(item, scene, long, T, measure, times), order, blocks(production, scene, long, facts, measure, new Set<Layer>([item, ...carried(item, scene, T)]), times), production.shape, isKnown(item, production.scenes[index - 1]), Boolean(item.fit));
    return covers.size ? [`Scene ${index + 1}: ${quote(item)} covers or touches ${[...covers].join(" and ")}.`] : [];
  }))];
}

/** Moves only what is in the way. The result never covers a face, a product or the app's buttons unless `problems` says so. */
export function place(planned: Production, facts: Facts, measure: Measure = estimate): Placed {
  const production = structuredClone(planned), T = tall(production.shape), moved: string[] = [];
  if (production.subtitles.look !== "none") {
    const spoken = timeline(production).filter(({ scene }) => scene.layers.some((item) => item.kind === "clip" && item.lines.length)), was = production.subtitles.y;
    const cost = (y: number) => spoken.reduce((sum, { scene, start, end }) => { const times = moments(scene.layers.find((item) => item.kind === "clip" && item.lines.length)!, end - start), box = subtitleBox(production, scene, measure, y); return sum + blocks({ ...production, subtitles: { ...production.subtitles, look: "none" } }, scene, end - start, facts, measure, new Set(scene.layers.filter((item) => item.kind === "text")), times).reduce((n, block) => n + (block.kind === "face" ? 3 : 1) * (meet(box, block.box) / Math.min(area(box), area(block.box))), 0) / times.length + appAreas(production.shape).reduce((n, app) => n + (meet(box, app) / area(box)) * 4, 0); }, 0) + Math.abs(y - was) * 0.004;
    const best = [was, 76, 73, 70, 66, 62, 58, 54, 50, 20, 16].filter((y) => y <= 85).sort((a, b) => cost(a) - cost(b))[0];
    if (best !== was && cost(best) < cost(was) - 0.05) { production.subtitles.y = best; moved.push("The subtitles were moved to where they cover nobody."); }
  }
  production.scenes.forEach((scene, index) => {
    // The same footage going suddenly darker from one scene to the next looks like a fault, not a cut.
    const full = (one?: Scene) => one?.layers.find((item): item is Clip => item.kind === "clip" && item.seen && item.w >= 95), now = full(scene), before = full(production.scenes[index - 1]), words = scene.layers.filter(readable);
    if (now && before && now.clip === before.clip && now.shade === "all" && (before.shade === "top" || before.shade === "bottom") && words.length && words.every((item) => !item.keys && !scene.camera && (before.shade === "top" ? item.y <= 24 : item.y >= 74))) { now.shade = before.shade; moved.push(`Scene ${index + 1}: the footage keeps the light it had in the scene before.`); }
  });
  timeline(production).forEach(({ scene, start, end }, index) => {
    const long = end - start;
    // A pointer that nearly reaches its spot is brought to it. One that is far off belongs to the director.
    for (const item of scene.layers) if (item.kind === "drawing" && item.pointsTo) {
      const found = aims(item, scene, long, facts, T), aim = found[found.length >> 1]; if (!aim) continue; const far = Math.hypot(aim.dx, aim.dy); if (far < 0.8 || far > 25) continue;
      const dx = aim.dx / aim.zoom, dy = ((aim.dy / aim.zoom) / T) * 100; item.x += dx; item.y += dy; for (const key of item.keys ?? []) { if (key.x !== undefined) key.x += dx; if (key.y !== undefined) key.y += dy; }
      moved.push(`Scene ${index + 1}: a pointer now ends on the spot it names.`);
    }
    // A head cut through by the crop is brought back into the picture, as long as nothing unusable comes with it.
    for (const item of scene.layers) if (item.kind === "clip" && item.seen && isHeadless(headless(item, scene, long, production.shape, facts))) {
      const better = reframe(item, scene, long, production.shape, facts); if (better) { Object.assign(item, better); moved.push(`Scene ${index + 1}: the footage was framed so that nobody's head is cut off.`); }
    }
    // Words too long for their width are made smaller. Over more lines they keep the size, and the weight, they were given.
    for (const item of scene.layers.filter(readable)) {
      const { size } = drawnSize(item, measure); if (item.fit || size > item.size * 0.75) continue;
      const order = scene.layers.indexOf(item), times = moments(item, long), group = new Set<Layer>([item, ...carried(item, scene, T)]), against = blocks(production, scene, long, facts, measure, group, times), was = item.text;
      const better = breaks(item).map((text) => ({ text, size: drawnSize({ ...item, text }, measure).size })).filter((option) => option.size > size * 1.2).sort((a, b) => Math.round(b.size) - Math.round(a.size) || a.text.split("\n").length - b.text.split("\n").length);
      for (const option of better) { item.text = option.text; if (group.size === 1 && !clash(boxesOf(item, scene, long, T, measure, times), order, against, production.shape, false, false).covers.size) { moved.push(`Scene ${index + 1}: ${quote(item)} runs over more lines, so it keeps its size.`); break; } item.text = was; }
    }
    // A composed card is moved as one, so its spacing survives.
    const loose = scene.layers.filter((item) => !(item.kind === "shape" && item.w >= 94 && !isStrip(item, T))), words = loose.filter(readable);
    if (words.length > 1 && !scene.camera && !scene.layers.some((item) => item.kind === "clip" && item.seen)) {
      const faults = (dy: number) => { const trial: Scene = { ...scene, layers: scene.layers.map((item) => { if (!loose.includes(item)) return item; const copy = structuredClone(item); shift(copy, 0, dy, 1, copy); return copy; }) }; return trial.layers.reduce((sum, item) => { if (!readable(item)) return sum; const times = moments(item, long); const found = clash(boxesOf(item, trial, long, T, measure, times), trial.layers.indexOf(item), blocks(production, trial, long, facts, measure, new Set<Layer>([item, ...carried(item, trial, T)]), times), production.shape, isKnown(item, production.scenes[index - 1]), Boolean(item.fit)); return sum + (found.covers.size ? found.cost : 0); }, 0); };
      if (faults(0) > 0) { const dy = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12].flatMap((n) => [-n, n]).find((n) => faults(n) <= 0); if (dy !== undefined) { for (const item of loose) shift(item, 0, dy, 1, item); moved.push(`Scene ${index + 1} was moved ${dy < 0 ? "up" : "down"} a little, clear of the phone app's own buttons.`); } }
    }
    for (let pass = 0; pass < 2; pass += 1) for (const item of scene.layers.filter(readable).sort((a, b) => b.size - a.size)) {
      const order = scene.layers.indexOf(item), times = moments(item, long), group = carried(item, scene, T), except = new Set<Layer>([item, ...group]);
      const before = clash(boxesOf(item, scene, long, T, measure, times), order, blocks(production, scene, long, facts, measure, except, times), production.shape, isKnown(item, production.scenes[index - 1]), Boolean(item.fit));
      if (!before.covers.size) continue;
      const under = scene.layers.slice(0, order).findLast((other): other is Clip => other.kind === "clip" && other.seen && other.w >= 95), about = { x: item.x, y: item.y }, full = drawnSize(item, measure).size;
      type Option = { cost: number; text: string; s: number; dx: number; dy: number; frame: Partial<Clip> | null; panel: boolean }; let best: Option = { cost: before.cost * 1000, text: item.text, s: 1, dx: 0, dy: 0, frame: null, panel: false };
      const lines = group.length ? [item.text] : breaks(item);
      const search = (frame: Partial<Clip> | null, extra: number, panel = false) => {
        const old = under ? { ...under, h: under.h } : null; if (under && frame) Object.assign(under, frame);
        try {
          if (under && frame) {
            // A new crop may not bring anything wrong into view, or cut into the presenter's face.
            for (const at of moments(under, long)) { if (filmed(under, scene, at, long, production.shape, facts, "bad").length > filmed({ ...under, ...old }, scene, at, long, production.shape, facts, "bad").length) return; const known = facts.clips[under.clip], face = known?.faces.find((seen) => under.from + at - under.start >= seen.from - 0.12 && under.from + at - under.start <= seen.to + 0.12); if (face) { const now = clipBox(under, face.box, scene, at, long, production.shape, known.aspect), [vx, vy, vw, vh] = coverView(100, 1600 / 9, under.w, under.h ?? (T * under.w) / 100, under.focus, under.zoom), top = (face.box[1] * 16) / 9, tallest = (face.box[3] * 16) / 9; if (!now || face.box[0] < vx - 1 || face.box[0] + face.box[2] > vx + vw + 1 || top < vy - 1 || top + tallest > vy + vh + 1) return; } }
          }
          const against = blocks(production, scene, long, facts, measure, except, times);
          for (const text of lines) for (const s of [1, 0.9, 0.8, 0.7, 0.6]) {
            const trial = structuredClone(item); trial.text = text; shift(trial, 0, 0, s, about); const size = drawnSize(trial, measure).size, base = boxesOf(trial, scene, long, T, measure, times); if (size < Math.min(full, 5)) continue;
            const cheap = extra + (text === item.text ? 0 : 3) + (1 - Math.min(1, size / full)) * 45; if (cheap >= best.cost) continue;
            for (let dy = -T; dy <= T; dy += 2) for (const dx of item.fit ? [0] : [0, -6, 6, -12, 12, -20, 20, -30, 30, -40, 40]) {
              const far = cheap + Math.abs(dy) * 0.18 + Math.abs(dx) * 0.4; if (far >= best.cost) continue;
              const { cost } = clash(base.map(({ at, box }) => ({ at, box: [box[0] + dx, box[1] + dy, box[2], box[3]] as Box })), order, against, production.shape, isKnown(item, production.scenes[index - 1]), Boolean(item.fit)), total = far + cost * 1000;
              if (total < best.cost) best = { cost: total, text, s, dx, dy, frame, panel };
            }
          }
        } finally { if (under && old) Object.assign(under, old); }
      };
      search(null, 0);
      if (best.cost > 18 && under && !scene.camera) {
        for (const zoom of new Set([under.zoom, Math.max(1, under.zoom * 0.85), Math.max(1, under.zoom * 0.7), 1])) for (const y of [0, -8, -16, -26, -40, 12, 24]) if (zoom !== under.zoom || y) search({ zoom, focus: [under.focus[0], clamp(under.focus[1] + y, 0, 100)] }, 6 + Math.abs(y) * 0.1);
        // Last resort: the footage gives up the top of the frame, and the words get their own ground.
        for (const y of [-40, -20, 0]) search({ h: T * 0.64, y: 68, x: 50, shade: "none", zoom: 1, focus: [50, clamp(under.focus[1] + y, 0, 100)] }, 40, true);
      }
      if (best.cost >= before.cost * 1000) continue;
      item.text = best.text; for (const one of [item, ...group]) shift(one, best.dx, (best.dy / T) * 100, best.s, about);
      if (under && best.frame) Object.assign(under, best.frame);
      if (best.panel) { const ground = production.palette[scene.ground.colour]; if (contrast(production.palette[item.colour], ground) < 4) item.colour = (["ink", "paper", "lead", "second", "accent"] as const).toSorted((a, b) => contrast(production.palette[b], ground) - contrast(production.palette[a], ground))[0]; }
      else if (under && under.shade !== "all" && !group.length) under.shade = item.y < 50 ? "top" : "bottom";
      moved.push(`Scene ${index + 1}: ${quote(item)} was moved off ${[...before.covers].join(" and ")}.`);
    }
    for (const { shape, under } of hiding(production, scene, long, facts)) { scene.layers.splice(scene.layers.indexOf(shape), 1); scene.layers.splice(scene.layers.indexOf(under), 0, shape); moved.push(`Scene ${index + 1}: the product was brought in front of a shape that was cutting it off.`); }
  });
  return { production, moved: [...new Set(moved)], problems: layoutProblems(production, facts, measure) };
}
