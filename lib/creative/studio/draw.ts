/** Draws any moment of a production. Pure: the same time always gives the same picture. */
import { duration, FRAME, timeline, type Layer, type Production, type Scene, type TimedScene, type TYPEFACES } from "./language.ts";
import { along, cameraAt, coverView, outline } from "./layout.ts";

type Canvas = OffscreenCanvas | HTMLCanvasElement;
type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export type Source = CanvasImageSource & { width: number; height: number };
export interface SpokenWord { text: string; start: number; end: number; line: number }
export interface DrawAssets {
  product?: Source; productCutout?: Source; logo?: Source; photos?: Record<string, Source>;
  /** The current frame of each clip. The caller moves the clip to the right moment first. */
  clip(id: string): { source: CanvasImageSource; width: number; height: number } | null;
  fonts: Record<(typeof TYPEFACES)[number], string>; words: SpokenWord[];
}

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mix = (a: number, b: number, k: number) => a + (b - a) * k;
const outExpo = (k: number) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k)), inCubic = (k: number) => k ** 3, smooth = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
const spring = (t: number, f = 3, d = 0.5) => { if (t <= 0) return 0; const w = 2 * Math.PI * f, q = w * Math.sqrt(1 - d * d); return 1 - Math.exp(-d * w * t) * (Math.cos(q * t) + (d * w / q) * Math.sin(q * t)); };
const brightness = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255); return 0.2126 * r ** 2.2 + 0.7152 * g ** 2.2 + 0.0722 * b ** 2.2; };
const chance = (n: number) => { const x = Math.sin(n * 127.1 + 31.7) * 43758.5453; return x - Math.floor(x); };

interface Pose { x: number; y: number; sx: number; sy: number; r: number; a: number; show: number }
const still = (): Pose => ({ x: 0, y: 0, sx: 1, sy: 1, r: 0, a: 1, show: 1 });

/** How one piece looks `t` seconds after it starts arriving. Distances are in frame widths. */
function arrive(how: Layer["enter"], t: number, n: number): Pose {
  const p = still();
  if (how === "cut" || how === "type") { p.a = t >= 0 ? 1 : 0; return p; }
  if (t < 0 && how !== "slam") { p.a = 0; return p; }
  const s = spring(t, 2.8, 0.62), k = clamp(t / 0.5);
  if (how === "fade" || how === "draw") p.a = how === "draw" ? 1 : clamp(t / 0.45);
  if (how === "rise") { p.y = (1 - s) * 1.15; p.show = 2; }
  if (how === "drop") { p.y = -(1 - spring(t, 2.4, 0.42)) * 0.9; p.a = clamp(t / 0.08); }
  if (how === "slam") {
    if (t < -0.16) { p.a = 0; return p; }
    const near = clamp((t + 0.16) / 0.16); p.sx = p.sy = t < 0 ? mix(3.4, 1, inCubic(near)) : 1; p.a = near;
    if (t >= 0) { const hit = Math.exp(-t * 13) * Math.cos(t * 42); p.sy = 1 - hit * 0.14; p.sx = 1 + hit * 0.07; }
  }
  if (how === "from_left") p.x = -(1 - outExpo(k)) * 1.2;
  if (how === "from_right") p.x = (1 - outExpo(k)) * 1.2;
  if (how === "pop") { const b = spring(t, 3.2, 0.42); p.sx = p.sy = b; }
  if (how === "wipe") p.show = outExpo(k);
  if (how === "unfold") { p.sy = s; p.a = clamp(t / 0.05); }
  if (how === "gather") { const e = outExpo(clamp(t / 0.9)), angle = chance(n) * 6.28; p.x = Math.cos(angle) * (1 - e) * (0.5 + chance(n + 7)); p.y = Math.sin(angle) * (1 - e) * (0.7 + chance(n + 9)); p.r = (chance(n + 3) - 0.5) * 7 * (1 - e); p.a = clamp(t / 0.1); }
  return p;
}
/** `left` is the time until this piece must be gone. */
function leave(how: Layer["exit"], left: number, n: number, p: Pose): Pose {
  if (how === "none") return p;
  if (how === "cut") { if (left <= 0) p.a = 0; return p; }
  const k = 1 - clamp(left / 0.32), e = inCubic(k);
  if (how === "fade") p.a *= 1 - k;
  if (how === "lift") { p.y -= e * 1.3; p.a *= left <= 0 ? 0 : 1; }
  if (how === "fall") { p.y += e * 2; p.r += (chance(n) - 0.5) * 1.6 * e; }
  if (how === "scatter") { const angle = chance(n + 1) * 6.28; p.x += Math.cos(angle) * e * 1.3; p.y += Math.sin(angle) * e * 1.6; p.r += (chance(n + 2) - 0.5) * 8 * e; }
  if (how === "shrink") { p.sx *= 1 - e; p.sy *= 1 - e; }
  if (how === "to_left") p.x -= e * 1.4;
  if (how === "to_right") p.x += e * 1.4;
  if (left <= 0) p.a = 0;
  return p;
}
function idle(how: Layer["idle"], t: number, n: number, beat: number, p: Pose): Pose {
  if (how === "drift") { p.x += Math.sin(t * 0.7 + n) * 0.012; p.y += Math.cos(t * 0.55 + n * 2) * 0.014; }
  if (how === "breathe") { const b = 1 + Math.sin(t * 2.1 + n) * 0.018; p.sx *= b; p.sy *= b; }
  if (how === "sway") p.r += Math.sin(t * 2 + n) * 0.05;
  if (how === "tremble") { p.x += Math.sin(t * 91 + n) * 0.0028; p.y += Math.cos(t * 77 + n) * 0.002; }
  if (how === "beat") { const b = 1 + Math.exp(-((t % beat) / beat) * 5) * 0.06; p.sx *= b; p.sy *= b; }
  return p;
}

export interface Renderer { width: number; height: number; seconds: number; frame(target: Ctx, t: number): void; clipsAt(t: number): { id: string; at: number }[] }

export function createRenderer(production: Production, assets: DrawAssets, make: (w: number, h: number) => Canvas): Renderer {
  const [W, H] = FRAME[production.shape], scenes = timeline(production), total = duration(production), beat = 60 / production.music.bpm, { palette } = production;
  const canvases = [make(W, H), make(W, H)], ctxs = canvases.map((item) => item.getContext("2d") as Ctx);
  const family = (face: "display" | "body" | "mono") => (face === "mono" ? assets.fonts.plex_mono : assets.fonts[production.type[face]]);
  const grain = production.finish === "clean" ? null : noise(make, production.finish === "print" ? 0.16 : 0.1);

  function measure(g: Ctx, face: "display" | "body" | "mono", weight: number, px: number) { g.font = `${weight} ${px}px ${family(face)}`; g.letterSpacing = `${(face === "display" ? production.type.tight : 0) * px}px`; }

  function drawText(g: Ctx, item: Extract<Layer, { kind: "text" }>, t: number, end: number) {
    const marks = [...item.text.matchAll(/\*([^*]+)\*/g)].map((m) => m[1]), rows = item.text.replace(/\*/g, "").split("\n");
    let px = (item.size / 100) * W; measure(g, item.face, item.weight, px);
    const widest = Math.max(...rows.map((row) => g.measureText(row).width)), limit = (item.width / 100) * W;
    if (!item.fit && widest > limit) { px *= limit / widest; measure(g, item.face, item.weight, px); }
    g.textBaseline = "alphabetic"; g.textAlign = "left";
    const lineH = px * item.leading, blockH = lineH * rows.length;
    let fx = 1, fy = 1;
    if (item.fit) { const m = rows.map((row) => g.measureText(row)), w = Math.max(...m.map((x) => x.width)), h = blockH - lineH + m[0].actualBoundingBoxAscent + Math.max(...m.map((x) => x.actualBoundingBoxDescent)); fx = ((item.fit[0] / 100) * W) / w; fy = ((item.fit[1] / 100) * H) / h; }
    g.save(); g.scale(fx, fy);
    let n = 0;
    const units = rows.reduce((sum, row) => sum + (item.by === "letter" ? [...row.replace(/\s/g, "")].length : item.by === "word" ? row.split(/\s+/).length : 1), 0);
    rows.forEach((row, line) => {
      const rowW = g.measureText(row).width, x0 = item.align === "center" ? -rowW / 2 : item.align === "right" ? -rowW : 0;
      const m = g.measureText("Hx"), y0 = -blockH / 2 + lineH * line + lineH / 2 + m.actualBoundingBoxAscent / 2;
      const pieces = item.by === "letter" ? [...row].map((c, i) => ({ c, at: g.measureText(row.slice(0, i)).width })).filter((p) => p.c.trim())
        : item.by === "word" ? [...row.matchAll(/\S+/g)].map((hit) => ({ c: hit[0], at: g.measureText(row.slice(0, hit.index)).width })) : [{ c: row, at: 0 }];
      let typed = item.enter === "type" ? Math.floor((t - rows.slice(0, line).join("").length * 0.034) / 0.034) : Infinity;
      for (const piece of pieces) {
        const step = item.by === "all" ? 0 : n * item.stagger, p = idle(item.idle, t, n, beat, leave(item.exit, end - t - (units - 1 - n) * Math.min(item.stagger, 0.02), n, arrive(item.enter, t - step, n)));
        n += 1;
        if (p.a <= 0) continue;
        const word = typed === Infinity ? piece.c : piece.c.slice(0, Math.max(0, typed)); typed -= piece.c.length;
        const w = g.measureText(piece.c).width, cx = x0 + piece.at + w / 2, cy = y0 - m.actualBoundingBoxAscent / 2, unit = p.show === 2 ? lineH : W;
        g.save(); g.globalAlpha *= p.a;
        if (p.show !== 1) { g.beginPath(); if (p.show === 2) g.rect(cx - w, cy - lineH * 0.62, w * 2, lineH * 1.24); else g.rect(cx - w / 2 - px * 0.1, cy - lineH, (w + px * 0.2) * p.show, lineH * 2); g.clip(); }
        g.translate(cx + p.x * unit, cy + p.y * unit); g.rotate(p.r); g.scale(p.sx, p.sy);
        g.fillStyle = marks.some((mark) => mark === piece.c || mark.split(/\s+/).includes(piece.c.replace(/[.,!?]+$/, "")) || mark === row) ? palette.accent : palette[item.colour];
        g.fillText(word, -w / 2, m.actualBoundingBoxAscent / 2); g.restore();
      }
    });
    g.restore(); g.letterSpacing = "0px";
  }

  function drawShape(g: Ctx, item: Extract<Layer, { kind: "shape" }>, t: number) {
    const w = (item.w / 100) * W, h = (item.h / 100) * W, c = palette[item.colour], line = (item.line / 100) * W;
    g.fillStyle = c; g.strokeStyle = c; g.lineWidth = line; g.rotate(item.spin * t * 6.283);
    if (item.shape === "box") { g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, (item.round / 100) * Math.min(w, h)); g.fill(); return; }
    if (item.shape === "circle") { g.beginPath(); g.ellipse(0, 0, w / 2, h / 2, 0, 0, 7); g.fill(); return; }
    if (item.shape === "ring") { g.beginPath(); g.ellipse(0, 0, Math.max(0, w / 2 - line / 2), Math.max(0, h / 2 - line / 2), 0, 0, 7); g.stroke(); return; }
    if (item.shape === "rays") { for (let i = 0; i < 12; i += 1) { g.save(); g.rotate((i / 12) * 6.283); g.beginPath(); g.moveTo(w * 0.02, 0); g.lineTo(w, -h * 0.13); g.lineTo(w, h * 0.13); g.fill(); g.restore(); } return; }
    g.beginPath(); g.rect(-w / 2, -h / 2, w, h); g.clip();
    const s = line * 2, across = Math.ceil(w / s) + 2, down = Math.ceil(h / s) + 2;
    if (item.shape === "stripes") { for (let i = -down; i < across; i += 1) { const x = -w / 2 + i * s + ((t * s) % s); g.beginPath(); g.moveTo(x, h / 2); g.lineTo(x + line, h / 2); g.lineTo(x + line + h, -h / 2); g.lineTo(x + h, -h / 2); g.fill(); } return; }
    for (let i = 0; i < across; i += 1) for (let j = 0; j < down; j += 1) {
      const x = -w / 2 + i * s, y = -h / 2 + j * s;
      if (item.shape === "dots") { g.beginPath(); g.arc(x + line, y + line, line * 0.42, 0, 7); g.fill(); } else { g.fillRect(x, y, line, line); g.fillRect(x + line, y + line, line, line); }
    }
  }

  function drawPath(g: Ctx, item: Extract<Layer, { kind: "drawing" }>, t: number) {
    const z = ((item.w / 100) * W) / 100, path = new Path2D(item.d); g.scale(z, z); g.translate(-50, -50); g.lineCap = "round"; g.lineJoin = "round";
    const k = item.enter === "draw" ? smooth(clamp(t / item.drawFor)) : 1;
    if (item.fill) { g.save(); g.globalAlpha *= item.stroke && item.enter === "draw" ? clamp((k - 0.75) / 0.25) : 1; g.fillStyle = palette[item.fill]; g.fill(path); g.restore(); }
    if (item.stroke && k > 0) { g.strokeStyle = palette[item.stroke]; g.lineWidth = item.line; if (k < 1) { const long = outline(item.d).longest * 1.03; g.setLineDash([k * long, long + 5000]); }; g.stroke(path); g.setLineDash([]); }
  }

  function cover(g: Ctx, source: CanvasImageSource, sw: number, sh: number, w: number, h: number, focus: readonly [number, number], zoom: number, round: number) {
    const [sx, sy, vw, vh] = coverView(sw, sh, w, h, focus, zoom);
    g.save(); if (round) { g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, (round / 100) * Math.min(w, h)); g.clip(); }
    g.drawImage(source, sx, sy, vw, vh, -w / 2, -h / 2, w, h); g.restore();
  }

  /** The outermost points of the cut-out product, from its middle, as shares of its width. */
  let edge: [number, number][] | null = null;
  function edgeOf(source: Source): [number, number][] {
    if (edge) return edge;
    const w = 120, h = Math.max(1, Math.round((w * source.height) / source.width)), g = make(w, h).getContext("2d", { willReadFrequently: true }) as Ctx; g.drawImage(source, 0, 0, w, h);
    const { data } = g.getImageData(0, 0, w, h), at: [number, number][] = [], solid = (x: number, y: number) => data[(y * w + x) * 4 + 3] > 128;
    for (let y = 0; y < h; y += 1) { let a = -1, b = -1; for (let x = 0; x < w; x += 1) if (solid(x, y)) { if (a < 0) a = x; b = x; } if (a >= 0) at.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]); }
    return (edge = at.map(([x, y]) => [x / w - 0.5, (y - h / 2) / w]));
  }
  /** Where the product meets what it rests on: dark and narrow at the contact, soft and wide around it, and fainter the higher it is. */
  function contact(g: Ctx, source: Source, w: number, angle: number, lift: number, light: boolean) {
    const c = Math.cos(angle), s = Math.sin(angle), points = edgeOf(source).map(([x, y]) => [(x * c - y * s) * w, (x * s + y * c) * w]); if (!points.length) return;
    const floor = Math.max(...points.map((p) => p[1])), top = Math.min(...points.map((p) => p[1])), touching = points.filter((p) => p[1] > floor - (floor - top) * 0.035).map((p) => p[0]), a = Math.min(...touching), b = Math.max(...touching), wide = Math.max(b - a, w * 0.15), high = clamp(lift / Math.max(1, floor - top)), tone = light ? "0,0,0" : "255,255,255";
    const spot = (rx: number, ry: number, y: number, strength: number) => { g.save(); g.translate((a + b) / 2, floor + lift + y); g.scale(rx, ry); const glow = g.createRadialGradient(0, 0, 0, 0, 0, 1); for (let i = 0; i <= 6; i += 1) glow.addColorStop(i / 6, `rgba(${tone},${strength * (1 - i / 6) ** 1.6})`); g.fillStyle = glow; g.beginPath(); g.arc(0, 0, 1, 0, 7); g.fill(); g.restore(); };
    const size = Math.sqrt((w * w * source.height) / source.width) * 1.7; g.save(); g.rotate(-angle); const alpha = g.globalAlpha, share = light ? 1 : 0.28;
    spot(wide * 0.95 + size * 0.12, Math.min(wide * 0.16, size * 0.12) * (1 + high), size * 0.012, 0.3 * share * (1 - high * 0.6)); if (high < 0.5) spot(wide * 0.56, Math.max(3, Math.min(wide * 0.035, size * 0.03)), 0, 0.75 * share * (1 - high * 2));
    g.globalAlpha = alpha; g.restore();
  }

  function drawPicture(g: Ctx, item: Extract<Layer, { kind: "picture" }>, t: number, pose: { angle: number; lift: number; light: boolean }) {
    const source = item.asset === "logo" ? assets.logo : item.asset !== "product" ? assets.photos?.[item.asset] : item.cutout ? assets.productCutout ?? assets.product : assets.product;
    if (!source) return;
    // A cut-out product or a logo is fitted inside its box, never stretched to it.
    const whole = item.cutout || item.asset === "logo", box = (item.w / 100) * W, tall = item.h ? (item.h / 100) * W : (box * source.height) / source.width;
    const fit = Math.min(box / source.width, tall / source.height), w = whole ? source.width * fit : box, h = whole ? source.height * fit : tall;
    g.save();
    const rests = item.sits === "surface" && item.asset === "product" && item.cutout && source === assets.productCutout; if (rests) contact(g, source, w, pose.angle, pose.lift, pose.light);
    else if (item.shadow && item.asset === "product") { g.shadowColor = "rgba(0,0,0,.32)"; g.shadowBlur = W * 0.05; g.shadowOffsetY = W * 0.025; }
    if (whole) g.drawImage(source, -w / 2, -h / 2, w, h); else cover(g, source, source.width, source.height, w, h, item.focus, item.zoom, item.round);
    g.restore();
    if (item.sweep && item.cutout && source !== assets.product) {
      // One slow band of light, kept inside the product's own outline.
      const s = make(Math.ceil(w), Math.ceil(h)), q = s.getContext("2d") as Ctx, x = mix(-0.5, 1.5, clamp((t - 0.3) / 1.5)) * w, light = q.createLinearGradient(x - w * 0.22, 0, x + w * 0.22, h * 0.12);
      light.addColorStop(0, "rgba(255,255,255,0)"); light.addColorStop(0.5, "rgba(255,255,255,.5)"); light.addColorStop(1, "rgba(255,255,255,0)");
      q.drawImage(source, 0, 0, w, h); q.globalCompositeOperation = "source-in"; q.fillStyle = light; q.fillRect(0, 0, w, h); g.save(); g.globalCompositeOperation = "soft-light"; g.drawImage(s, -w / 2, -h / 2); g.globalAlpha *= 0.35; g.globalCompositeOperation = "screen"; g.drawImage(s, -w / 2, -h / 2); g.restore();
    }
  }

  function drawScene(g: Ctx, { scene, start, end }: TimedScene, now: number) {
    const t = clamp(now - start, 0, end - start), long = end - start;
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = "source-over"; g.shadowColor = "transparent";
    g.fillStyle = ground(g, scene); g.fillRect(0, 0, W, H);
    g.save();
    if (scene.camera) {
      const [cx, cy, z] = cameraAt(scene, t, long);
      g.translate(W / 2, H / 2); g.scale(z, z); g.translate((-cx / 100) * W, (-cy / 100) * H);
    }
    scene.layers.forEach((item, n) => {
      const last = Math.min(item.end ?? long, long), lt = t - item.start;
      if (item.kind === "clip" && !item.seen) return;
      if (lt < (item.enter === "slam" ? -0.16 : 0) || (item.end !== undefined && item.end < long && t >= item.end)) return;
      const p = along(item, t), leaving = item.exit === "none" ? Infinity : last - t;
      g.save(); g.globalAlpha = p.opacity; g.translate((p.x / 100) * W, (p.y / 100) * H); g.rotate((p.rotate * Math.PI) / 180); g.scale(p.scale, p.scale);
      if (item.kind === "text") drawText(g, item, lt, leaving === Infinity ? Infinity : last - item.start);
      else {
        const q = idle(item.idle, lt, n, beat, leave(item.exit, leaving, n, arrive(item.enter, lt, n)));
        g.globalAlpha *= q.a;
        if (q.show < 1) { g.beginPath(); g.rect(-W, -H, W * 2, H * 2 * q.show); g.clip(); }
        g.translate(q.x * W, (q.show === 2 ? q.y * 0.35 : q.y) * W); if (q.show === 2) g.globalAlpha *= clamp(lt / 0.15); g.rotate(q.r); g.scale(Math.max(0.0001, q.sx), Math.max(0.0001, q.sy));
        const shaded = (item.kind === "clip" || item.kind === "picture") && item.shade !== "none" ? item : null;
        if (item.kind === "shape") drawShape(g, item, lt);
        else if (item.kind === "drawing") drawPath(g, item, lt);
        else if (item.kind === "picture") {
          // Something in the air on its way down leaves its shadow where it is going to land.
          const rest = along(item, long).y, grown = Math.max(0.01, p.scale * Math.abs(q.sy)), lift = Math.max(0, ((rest - p.y) / 100) * H - q.y * W) / grown;
          drawPicture(g, item, lt, { angle: (p.rotate * Math.PI) / 180 + q.r, lift, light: brightness(palette[scene.ground.colour]) > 0.12 });
        }
        else { const now2 = assets.clip(item.clip); if (now2) cover(g, now2.source, now2.width, now2.height, (item.w / 100) * W, item.h ? (item.h / 100) * W : H * (item.w / 100), item.focus, item.zoom, item.round); }
        if (shaded) {
          const { shade } = shaded, file = shaded.kind === "picture" ? (shaded.asset === "product" ? assets.product : shaded.asset === "logo" ? assets.logo : assets.photos?.[shaded.asset]) : null, w = (shaded.w / 100) * W, h = shaded.h ? (shaded.h / 100) * W : file ? (w * file.height) / file.width : H * (shaded.w / 100), dark = g.createLinearGradient(0, -h / 2, 0, h / 2);
          // Eased at both ends, so nobody sees where the darkening starts.
          if (shade === "all") { dark.addColorStop(0, "rgba(0,0,0,.45)"); dark.addColorStop(1, "rgba(0,0,0,.45)"); }
          else for (let i = 0; i <= 8; i += 1) { const k = i / 8, deep = 0.72 * (1 - k * k * (3 - 2 * k)); dark.addColorStop(shade === "top" ? k * 0.55 : 1 - k * 0.52, `rgba(0,0,0,${deep})`); }
          g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, (shaded.round / 100) * Math.min(w, h)); g.clip();
          g.fillStyle = dark; g.fillRect(-w / 2, -h / 2, w, h);
        }
      }
      g.restore();
    });
    g.restore();
  }
  function ground(g: Ctx, scene: Scene) {
    if (!scene.ground.to) return palette[scene.ground.colour];
    const a = (scene.ground.angle * Math.PI) / 180, dx = (Math.sin(a) * W) / 2, dy = (-Math.cos(a) * H) / 2, f = g.createLinearGradient(W / 2 - dx, H / 2 - dy, W / 2 + dx, H / 2 + dy);
    f.addColorStop(0, palette[scene.ground.colour]); f.addColorStop(1, palette[scene.ground.to]); return f;
  }

  function subtitles(g: Ctx, t: number) {
    const { look, y, colour, behind } = production.subtitles; if (look === "none") return;
    const now = assets.words.find((word) => t >= word.start - 0.04 && t < word.end) ?? assets.words.findLast((word) => t >= word.end && t < word.end + 0.35);
    if (!now) return;
    const line = assets.words.filter((word) => word.line === now.line), px = W * (look === "words" ? 0.074 : 0.05);
    g.save(); g.font = `800 ${px}px ${assets.fonts[production.type.body]}`; g.textBaseline = "alphabetic"; g.textAlign = "left";
    const gap = px * 0.26, rows: SpokenWord[][] = [[]]; let used = 0;
    for (const word of line) { const w = g.measureText(word.text).width; if (used + w > W * 0.8 && rows.at(-1)!.length) { rows.push([]); used = 0; } rows.at(-1)!.push(word); used += w + gap; }
    rows.forEach((row, r) => {
      const width = row.reduce((sum, word) => sum + g.measureText(word.text).width, 0) + gap * (row.length - 1), top = (y / 100) * H + r * px * 1.5;
      let x = W / 2 - width / 2;
      g.fillStyle = palette[behind]; g.globalAlpha = 0.94; g.beginPath(); g.roundRect(x - px * 0.42, top - px * 1.02, width + px * 0.84, px * 1.42, px * 0.34); g.fill(); g.globalAlpha = 1;
      for (const word of row) { const w = g.measureText(word.text).width, live = word === now, z = live && look === "words" ? 1 + 0.1 * Math.exp(-(t - word.start) * 9) : 1; g.save(); g.translate(x + w / 2, top); g.scale(z, z); g.globalAlpha = t >= word.start - 0.04 ? 1 : 0.45; g.fillStyle = live && look === "words" ? palette.accent : palette[colour]; g.fillText(word.text, -w / 2, 0); g.restore(); x += w + gap; }
    });
    g.restore();
  }

  function finish(g: Ctx, t: number) {
    if (!grain) return;
    if (production.finish === "film") { const v = g.createRadialGradient(W / 2, H / 2, W * 0.5, W / 2, H / 2, H * 0.68); v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,.5)"); g.fillStyle = v; g.fillRect(0, 0, W, H); }
    const n = Math.floor(t * 12); g.save(); g.globalCompositeOperation = "overlay"; for (let x = -Math.floor(chance(n) * 256); x < W; x += 256) for (let y = -Math.floor(chance(n + 5) * 256); y < H; y += 256) g.drawImage(grain as CanvasImageSource, x, y); g.restore();
  }

  return {
    width: W, height: H, seconds: total,
    clipsAt(t) {
      const live = scenes.find((item) => t < item.end) ?? scenes.at(-1)!;
      return live.scene.layers.flatMap((item) => (item.kind !== "clip" || !item.seen || t - live.start < item.start - 0.001 ? [] : [{ id: item.clip, at: item.from + clamp(t - live.start - item.start, 0, live.end - live.start) }]));
    },
    frame(target, time) {
      const t = clamp(time, 0, total - 0.0001), index = Math.max(0, scenes.findIndex((item) => t < item.end)), live = scenes[index], before = scenes[index - 1], since = t - live.start;
      target.setTransform(1, 0, 0, 1, 0, 0); target.globalAlpha = 1; target.globalCompositeOperation = "source-over";
      drawScene(ctxs[0], live, t);
      const long = { cut: 0, dissolve: 0.4, wipe_up: 0.42, circle: 0.45, whip: 0.26, flash: 0.22, push: 0.42 }[live.scene.cut];
      if (!before || since >= long) target.drawImage(canvases[0], 0, 0);
      else {
        const k = since / long, e = smooth(k); drawScene(ctxs[1], before, before.end - 0.0001);
        target.save();
        if (live.scene.cut === "push" || live.scene.cut === "whip") { const q = live.scene.cut === "whip" ? outExpo(k) : e, side = live.scene.cut === "whip"; target.drawImage(canvases[1], side ? -q * W : 0, side ? 0 : -q * H); target.drawImage(canvases[0], side ? (1 - q) * W : 0, side ? 0 : (1 - q) * H); }
        else if (live.scene.cut === "flash") { target.drawImage(canvases[0], 0, 0); target.globalAlpha = 1 - k; target.fillStyle = "#fff"; target.fillRect(0, 0, W, H); }
        else {
          target.drawImage(canvases[1], 0, 0);
          if (live.scene.cut === "dissolve") target.globalAlpha = e;
          else { target.beginPath(); if (live.scene.cut === "circle") target.arc(W / 2, H / 2, e * Math.hypot(W, H) * 0.52, 0, 7); else { const y = H * (1 - e), bow = 220 * Math.sin(Math.PI * e); target.moveTo(0, y + bow); target.quadraticCurveTo(W / 2, y - bow, W, y + bow); target.lineTo(W, H); target.lineTo(0, H); } target.clip(); }
          target.drawImage(canvases[0], 0, 0);
        }
        target.restore();
      }
      finish(target, t); subtitles(target, t);
    },
  };
}

function noise(make: (w: number, h: number) => Canvas, strength: number): Canvas {
  const canvas = make(256, 256), g = canvas.getContext("2d") as Ctx, data = g.createImageData(256, 256);
  for (let i = 0; i < 65536; i += 1) { const v = Math.floor(chance(i) * 255); data.data.set([v, v, v, strength * 255], i * 4); }
  g.putImageData(data, 0, 0); return canvas;
}

/** How many pixels are completely surrounded by this area, as letters are by the label they are printed on. */
function holds(area: number[], w: number): number {
  let left = w, right = 0, top = Infinity, bottom = 0; for (const i of area) { const x = i % w, y = (i / w) | 0; left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
  const W = right - left + 3, H = bottom - top + 3, met = new Uint8Array(W * H), queue = [0]; met[0] = 1; for (const i of area) met[(((i / w) | 0) - top + 1) * W + (i % w) - left + 1] = 1;
  let reached = 1; while (queue.length) { const i = queue.pop()!, x = i % W; for (const j of [x ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) if (j >= 0 && j < met.length && !met[j]) { met[j] = 1; reached += 1; queue.push(j); } }
  return W * H - reached - area.length;
}

/** The part of a cut-out that isn't empty, as [left, top, width, height] in pixels. */
export function filled(px: ArrayLike<number>, w: number, h: number): readonly [number, number, number, number] | null {
  let left = w, right = -1, top = h, bottom = -1; for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (px[(y * w + x) * 4 + 3] > 60) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = y; }
  return right < 0 ? null : [left, top, right - left + 1, bottom - top + 1];
}
/** A cut-out without the empty space its photo had around it, so its size on screen is the product's own. */
export function trimmed(cut: Canvas, make: (w: number, h: number) => Canvas): Canvas {
  const box = filled((cut.getContext("2d", { willReadFrequently: true }) as Ctx).getImageData(0, 0, cut.width, cut.height).data, cut.width, cut.height); if (!box) return cut;
  const canvas = make(box[2], box[3]); (canvas.getContext("2d") as Ctx).drawImage(cut, ...box, 0, 0, box[2], box[3]); return canvas;
}

/**
 * Lifts a product off a plain studio background. The backdrop is worked out
 * from the photo's own left and right edges, row by row, so a wall that fades
 * into a floor is still "plain". A darker patch of the same tint near the bottom is its shadow.
 * The product's own pixels are never changed. Returns null when the background
 * isn't plain, and the whole photo is shown instead.
 */
export function cutOut(source: Source, make: (w: number, h: number) => Canvas): Canvas | null {
  const w = source.width, h = source.height, canvas = make(w, h), g = canvas.getContext("2d", { willReadFrequently: true }) as Ctx;
  g.drawImage(source, 0, 0); const image = g.getImageData(0, 0, w, h), px = image.data;
  for (let i = 3; i < px.length; i += 4 * 97) if (px[i] < 20) return canvas; // The owner already supplied a cut-out.
  const band = Math.max(4, Math.round(w * 0.03)), edges = new Float32Array(h * 6);
  for (let y = 0; y < h; y += 1) for (let side = 0; side < 2; side += 1) for (let c = 0; c < 3; c += 1) { let sum = 0; for (let k = 0; k < band; k += 1) sum += px[(y * w + (side ? w - 1 - k : k)) * 4 + c]; edges[y * 6 + side * 3 + c] = sum / band; }
  /** How bright this pixel is against the backdrop, and how far its tint is from it. */
  const against = (i: number): [number, number] => {
    const x = i % w, y = (i / w) | 0, k = x / w, m = [0, 1, 2].map((c) => edges[y * 6 + c] * (1 - k) + edges[y * 6 + 3 + c] * k), p = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
    const bright = (p[0] * m[0] + p[1] * m[1] + p[2] * m[2]) / Math.max(1, m[0] ** 2 + m[1] ** 2 + m[2] ** 2); return [bright, Math.abs(p[0] - bright * m[0]) + Math.abs(p[1] - bright * m[1]) + Math.abs(p[2] - bright * m[2])];
  };
  const step = (a: number, b: number) => Math.abs(px[a * 4] - px[b * 4]) + Math.abs(px[a * 4 + 1] - px[b * 4 + 1]) + Math.abs(px[a * 4 + 2] - px[b * 4 + 2]);
  const out = new Uint8Array(w * h), near = (i: number) => { const x = i % w, y = (i / w) | 0; return [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y ? i - w : -1, y < h - 1 ? i + w : -1]; };
  const flood = (from: number[], fits: (i: number, before: number) => boolean) => { const queue = from, seen: number[] = [...from]; while (queue.length) { const i = queue.pop()!; for (const j of near(i)) if (j >= 0 && !out[j] && fits(j, i)) { out[j] = 1; queue.push(j); seen.push(j); } } return seen; };
  const rim: number[] = []; for (let x = 0; x < w; x += 1) rim.push(x, (h - 1) * w + x); for (let y = 0; y < h; y += 1) rim.push(y * w, y * w + w - 1);
  const start = rim.filter((i) => { const [b, d] = against(i); return b > 0.8 && b < 1.12 && d < 24; }); if (start.length < rim.length * 0.8) return null;
  start.forEach((i) => { out[i] = 1; });
  const bare = (j: number, i: number) => { const [b, d] = against(j); return d < 8 && b > 0.94 && b < 1.08 && step(i, j) < 24; }; flood([...start], bare);
  const first = new Uint8Array(out), rimmed: number[] = []; for (let i = 0; i < out.length; i += 1) if (out[i]) rimmed.push(i);
  flood(rimmed, (j, i) => { const [b, d] = against(j); const s = step(i, j); return (d < 8 && b > 0.94 && b < 1.08 && s < 24) || (j > out.length * 0.7 && d < 30 && b > 0.35 && b < 1.09 && s < 16); });
  // A grey product can look just like its own shadow. If "shadow" was taken from deep beneath the product, it may have been the product: the photo is used whole.
  let across = 0, eaten = 0; for (let x = 0; x < w; x += 1) { let y = 0; while (y < h && out[y * w + x]) y += 1; if (y === h) continue; across += 1; let end = h - 1; while (end > y && out[end * w + x]) end -= 1; let taken = 0; for (let n = end + 1; n < h && !first[n * w + x]; n += 1) taken += 1; if (taken > h * 0.08) eaten += 1; }
  if (across && eaten > across * 0.15) return null;
  // A shiny product colours its own shadow, so a sliver of floor stays stuck to its base. Where the product is plainly
  // more colourful than that sliver the two can be told apart. Anywhere else nothing more is taken.
  const tints: number[] = []; let last = h - 1; while (last > 0 && !out.subarray(last * w, last * w + w).some((v) => !v)) last -= 1;
  for (let y = Math.max(0, Math.round(last - h * 0.12)); y <= last; y += 2) for (let x = 0; x < w; x += 2) if (!out[y * w + x]) tints.push(against(y * w + x)[1]);
  if (tints.sort((a, b) => a - b)[Math.floor(tints.length / 2)] > 92) {
    const rims: number[] = [], from = Math.round(last - h * 0.12) * w; for (let i = Math.max(0, from); i < out.length; i += 1) if (out[i] && near(i).some((j) => j >= 0 && !out[j])) rims.push(i);
    const floor = flood([...rims], (j, i) => { const [b, d] = against(j); return j > from && d < 48 && b > 0.18 && b < 1.02 && step(i, j) < 30; }).slice(rims.length); if (floor.length > w * h * 0.012) floor.forEach((j) => { out[j] = 0; });
  }
  // Gaps the backdrop shows through, such as inside a handle. A white label on a white backdrop looks much the
  // same, but a label is printed on. Showing part of a product missing is worse than leaving a patch of backdrop,
  // so one printed area, or one too large to be a gap, means none of them are taken out.
  const gaps: number[][] = []; let printed = false; const product = out.reduce((sum, v) => sum + 1 - v, 0);
  for (let i = 0; i < out.length; i += 7) if (!out[i]) { const [b, d] = against(i); if (b > 0.96 && b < 1.06 && d < 5) { out[i] = 1; const found = flood([i], (j) => { const [q, e] = against(j); return e < 8 && q > 0.94 && q < 1.08; }); if (found.length < out.length * 0.002) found.forEach((j) => { out[j] = 0; }); else { gaps.push(found); if (found.length > product * 0.25 || holds(found, w) > found.length * 0.004) printed = true; } } }
  if (printed) for (const gap of gaps) for (const j of gap) out[j] = 0;
  const gone = out.reduce((sum, v) => sum + v, 0) / out.length; if (gone < 0.15 || gone > 0.97) return null;
  // Specks left behind by a shadow are not part of the product.
  const seen = new Uint8Array(out), pieces: number[][] = [];
  for (let i = 0; i < out.length; i += 1) if (!seen[i]) { seen[i] = 1; const queue = [i], piece = [i]; while (queue.length) for (const j of near(queue.pop()!)) if (j >= 0 && !seen[j]) { seen[j] = 1; queue.push(j); piece.push(j); } pieces.push(piece); }
  const most = Math.max(...pieces.map((piece) => piece.length)); pieces.forEach((piece) => { if (piece.length < most * 0.04) piece.forEach((j) => { out[j] = 1; }); });
  // Take one pixel more, so no rim of the old backdrop is left, then draw the edge as a smooth line instead of steps.
  const wide = new Uint8Array(out); for (let i = 0; i < out.length; i += 1) if (out[i]) for (const j of near(i)) if (j >= 0) wide[j] = 1;
  let soft = Float32Array.from(wide, (v) => 1 - v); const reach = w >= 600 ? 2 : 1;
  for (let pass = 0; pass < 2; pass += 1) for (const [stride, many, lines, hop] of [[1, w, h, w], [w, h, w, 1]]) { const next = new Float32Array(soft.length); for (let line = 0; line < lines; line += 1) for (let n = 0; n < many; n += 1) { let sum = 0; for (let k = -reach; k <= reach; k += 1) sum += soft[line * hop + Math.min(many - 1, Math.max(0, n + k)) * stride]; next[line * hop + n * stride] = sum / (reach * 2 + 1); } soft = next; }
  for (let i = 0; i < soft.length; i += 1) { const k = clamp((soft[i] - 0.34) / 0.36); px[i * 4 + 3] = Math.round(255 * k * k * (3 - 2 * k)); }
  g.putImageData(image, 0, 0); return canvas;
}
