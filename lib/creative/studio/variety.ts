/** Measures how alike two finished films are to watch, whatever they are about. */
import { contrast, timeline, type Production } from "./language.ts";

export interface Signature { title: string; register: string; mood: string; face: string; finish: string; pace: string; ground: string; opens: string; film: string; arrives: string; /** Which kinds of material it mixes. Missing on older films. */ mix?: string }
const common = (values: string[]) => { const count = new Map<string, number>(); values.forEach((value) => count.set(value, (count.get(value) ?? 0) + 1)); return [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "none"; };

export function signature(production: Production): Signature {
  const scenes = timeline(production), average = scenes.at(-1)!.end / scenes.length, layers = production.scenes.flatMap((scene) => scene.layers), words = layers.filter((item) => item.kind === "text");
  const light = contrast(production.palette[production.scenes[0].ground.colour], "#000000");
  return {
    title: production.title, register: production.register, mood: production.music.mood, face: production.type.display, finish: production.finish,
    pace: average < 1.3 ? "fast" : average < 2.6 ? "steady" : "slow", ground: light > 12 ? "light" : light > 4 ? "colour" : "dark",
    opens: common(production.scenes[0].layers.map((item) => item.kind)), film: production.shots.length ? common(production.shots.map((shot) => shot.maker)) : "none", arrives: common(words.map((item) => item.enter)),
    mix: [["presenter", production.shots.some((shot) => shot.maker === "speaking")], ["filmed", production.shots.some((shot) => shot.maker !== "speaking")], ["footage", layers.some((item) => item.kind === "clip" && item.clip.startsWith("own_"))], ["photo", layers.some((item) => item.kind === "picture")], ["drawing", layers.some((item) => item.kind === "drawing")]].flatMap(([name, yes]) => (yes ? [name] : [])).join("+") || "type",
  };
}
const KEYS = ["register", "mood", "face", "finish", "pace", "ground", "opens", "film", "arrives", "mix"] as const;
export const alike = (a: Signature, b: Signature) => KEYS.filter((key) => a[key] === b[key]).length / KEYS.length;
export const TOO_ALIKE = 0.7;
export function repeatProblem(production: Production, recent: readonly Signature[]): string | null {
  const now = signature(production), [closest] = [...recent].sort((a, b) => alike(now, b) - alike(now, a));
  return closest && alike(now, closest) >= TOO_ALIKE ? `It would look like "${closest.title}", made recently. Same ${KEYS.filter((key) => now[key] === closest[key]).join(", ")}. Change how it looks, moves and sounds, not only the words.` : null;
}
