/**
 * The short way of writing a film. The director writes what repeats once, leaves
 * out what is usual, and on a second version writes only what changes. Here that
 * is turned into the full film the rest of the Studio works with, and back.
 *
 * An answer that ran out of room is recognised here too. Its finished scenes are
 * kept, so the next request asks for the rest instead of for everything again.
 */
import { layerDefaults, sceneDefaults } from "./language.ts";

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const without = (value: Obj, usual: Obj) => Object.fromEntries(Object.entries(value).filter(([key, item]) => item !== undefined && !(key in usual && same(item, usual[key]))));

/** Writes a film the short way, without losing anything. Tolerates a film that isn't valid yet. */
export function pack(film: unknown): unknown {
  if (!isObj(film) || !Array.isArray(film.scenes)) return film;
  const scenes = film.scenes.map((scene) => (isObj(scene) ? { ...without(scene, sceneDefaults), ...(Array.isArray(scene.layers) ? { layers: scene.layers.map((item) => (isObj(item) ? without(item, layerDefaults[String(item.kind)] ?? {}) : item)) } : {}) } : scene));
  // Layers that always appear together become one set.
  const rows = scenes.map((scene) => (isObj(scene) ? list(scene.layers).map((item) => JSON.stringify(item)) : [])), count = new Map<string, number>(), pairs = new Map<string, number>(), join = (a: string, b: string) => `${a}\n${b}`;
  for (const row of rows) row.forEach((item, i) => { count.set(item, (count.get(item) ?? 0) + 1); if (i) pairs.set(join(row[i - 1], item), (pairs.get(join(row[i - 1], item)) ?? 0) + 1); });
  const sets: Obj = {}, names = new Map<string, string>(), again = (item: string) => (count.get(item) ?? 0) > 1;
  const short = scenes.map((scene, index) => {
    if (!isObj(scene) || !Array.isArray(scene.layers)) return scene;
    const row = rows[index], layers: unknown[] = [];
    for (let i = 0; i < row.length; ) {
      if (!again(row[i])) { layers.push((scene.layers as unknown[])[i]); i += 1; continue; }
      let to = i + 1; while (to < row.length && again(row[to]) && count.get(row[to]) === count.get(row[i]) && pairs.get(join(row[to - 1], row[to])) === count.get(row[i])) to += 1;
      const run = row.slice(i, to), key = run.join("\n");
      if (key.length < 60) { layers.push(...(scene.layers as unknown[]).slice(i, to)); i = to; continue; }
      if (!names.has(key)) { const first = (scene.layers as Obj[])[i], base = String(first.shows ?? first.kind).toLowerCase().replace(/^(?:an?|the)\s+/, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24) || "set"; let name = base, n = 2; while (name in sets) { name = `${base}_${n}`; n += 1; } sets[name] = (scene.layers as unknown[]).slice(i, to); names.set(key, name); }
      layers.push({ use: names.get(key) }); i = to;
    }
    return { ...scene, layers };
  });
  const head = Object.fromEntries(Object.entries(film).filter(([key]) => key !== "scenes" && key !== "sets"));
  return { ...head, ...(Object.keys(sets).length ? { sets } : {}), scenes: short };
}

const moved = (value: unknown, by: unknown) => (typeof value === "number" && typeof by === "number" ? Number((value + by).toFixed(3)) : value);
/** Turns the short form into the whole film. `before` is the version that "same" and anything left out refer to. */
export function unpack(answer: unknown, before?: unknown): { film: unknown; problems: string[] } {
  if (!isObj(answer)) return { film: answer, problems: [] };
  const problems: string[] = [], old = before === undefined ? null : pack(before), base = isObj(old) ? old : null, oldSets = isObj(base?.sets) ? base.sets : {}, sets: Obj = { ...oldSets, ...(isObj(answer.sets) ? answer.sets : {}) };
  const layersOf = (value: unknown, from: Obj, n: number): unknown => (Array.isArray(value) ? value.flatMap((item): unknown[] => {
    if (!isObj(item) || !("use" in item)) return [item];
    const { use, move, ...change } = item, set = from[String(use)];
    if (!Array.isArray(set)) { problems.push(`Scene ${n} uses "${String(use).slice(0, 40)}", which isn't in sets.`); return []; }
    const [dx, dy] = Array.isArray(move) ? move : [0, 0];
    return set.map((one) => (isObj(one) ? { ...one, ...change, ...(move === undefined ? {} : { x: moved(one.x, dx), y: moved(one.y, dy), ...(Array.isArray(one.keys) ? { keys: one.keys.map((key) => (isObj(key) ? { ...key, ...("x" in key ? { x: moved(key.x, dx) } : {}), ...("y" in key ? { y: moved(key.y, dy) } : {}) } : key)) } : {}) }) } : one));
  }) : value);
  const scenes = Array.isArray(answer.scenes) ? answer.scenes.flatMap((scene, index): unknown[] => {
    if (!isObj(scene)) return [scene];
    const { same: kept, ...change } = scene, n = index + 1;
    if (kept === undefined) return [{ ...change, ...("layers" in change ? { layers: layersOf(change.layers, sets, n) } : {}) }];
    const was = list(base?.scenes)[Number(kept) - 1];
    if (!isObj(was)) { problems.push(`Scene ${n} is "same" as scene ${String(kept).slice(0, 10)}, which doesn't exist.`); return []; }
    return [{ ...was, ...change, layers: "layers" in change ? layersOf(change.layers, sets, n) : layersOf(was.layers, oldSets, n) }];
  }) : answer.scenes ?? (base ? list(base.scenes).map((scene, index) => (isObj(scene) ? { ...scene, layers: layersOf(scene.layers, oldSets, index + 1) } : scene)) : undefined);
  return { film: Object.fromEntries(Object.entries({ ...(base ?? {}), ...answer, scenes }).filter(([key, value]) => key !== "sets" && value !== undefined)), problems };
}

/** An answer that stopped because there was no more room, with the scenes that were finished. */
export class CutOff { readonly cutOff = true; readonly kept: Obj | null; constructor(kept: Obj | null) { this.kept = kept; } }
/**
 * Keeps the finished scenes of an answer that was cut off. A provider may close
 * the brackets itself, which makes half a scene look whole, so the last scene of
 * an answer that still reads as complete isn't trusted.
 */
export function cutOff(text: string): CutOff {
  const start = text.indexOf("{"); if (start < 0) return new CutOff(null);
  let whole: unknown; try { whole = JSON.parse(text.slice(start).replace(/\s*```\s*$/, "")); } catch { whole = undefined; }
  if (isObj(whole)) { const scenes = list(whole.scenes).slice(0, -1); return new CutOff(scenes.length ? { ...whole, scenes } : null); }
  // Where each finished scene ends: an object that closes inside the "scenes" list of the outermost object.
  const open: string[] = []; let key = "", inScenes = false, end = -1;
  for (let i = start; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') { let to = i + 1; while (to < text.length && text[to] !== '"') to += text[to] === "\\" ? 2 : 1; if (to >= text.length) break; if (open.length === 1 && /^\s*:/.test(text.slice(to + 1, to + 20))) key = text.slice(i + 1, to); i = to; continue; }
    if (c === "{" || c === "[") { open.push(c); if (c === "[" && open.length === 2 && key === "scenes") inScenes = true; }
    if (c === "}" || c === "]") { open.pop(); if (inScenes && c === "}" && open.length === 2) end = i; if (open.length < 2) inScenes = false; }
  }
  if (end < 0) return new CutOff(null);
  try { const kept: unknown = JSON.parse(`${text.slice(start, end + 1)}]}`); return new CutOff(isObj(kept) ? kept : null); } catch { return new CutOff(null); }
}
/** For a provider that doesn't say why it stopped: everything that is missing belongs to the very last thing written. */
export function stopsShort(film: unknown, issues: readonly { path: PropertyKey[]; message: string }[]): boolean {
  if (!issues.length || !isObj(film)) return false;
  const scenes = list(film.scenes), scene = scenes.at(-1), at = [scenes.length - 1, isObj(scene) ? list(scene.layers).length - 1 : -1];
  return issues.every(({ path, message }) => path[0] === "scenes" && path[1] === at[0] && /received undefined/.test(message) && (path[2] !== "layers" || path.length === 3 || path[3] === at[1]));
}

/** The finished scenes with the rest that was written afterwards. An answer that starts over is taken as it is. */
export function continued(kept: Obj, rest: unknown): unknown {
  if (!isObj(rest)) return kept;
  const first = list(rest.scenes)[0], begun = list(kept.scenes)[0];
  if (isObj(first) && isObj(begun) && first.job !== undefined && first.job === begun.job) return { ...kept, ...rest, sets: { ...(isObj(kept.sets) ? kept.sets : {}), ...(isObj(rest.sets) ? rest.sets : {}) } };
  return { ...rest, ...kept, sets: { ...(isObj(kept.sets) ? kept.sets : {}), ...(isObj(rest.sets) ? rest.sets : {}) }, scenes: [...list(kept.scenes), ...list(rest.scenes)] };
}
