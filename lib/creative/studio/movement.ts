/**
 * Whether the footage in a finished copy really moves. A model that watches a
 * film sometimes calls quiet footage frozen, and once threw a good film away for
 * it. This is measured on the very file it is sent: each picture in it is
 * compared with the one that belongs there, and with how it would look if the
 * footage had stopped at the start of the scene.
 */
import type { FilmFault, FilmReport } from "./final.ts";
import { timeline, type Production } from "./language.ts";

/** moves: it plays. still: the footage itself hardly moves there, so nothing is wrong. frozen: it should move and doesn't. unsure: it can't be told. */
export interface Movement { scene: number; clip: string; state: "moves" | "still" | "frozen" | "unsure"; /** How much of the picture should change, as a percentage. */ part: number; /** 1 when the copy plays along, 0 when it stopped. */ along: number | null }
const NOTICED = 12, ENOUGH = 0.4;
/** One moment. `right` is the picture that belongs there, `held` the same with this clip stopped, `copy` what the file really shows. Grey, same size. */
export function compare(right: Uint8Array, held: Uint8Array, copy: Uint8Array): { part: number; along: number } {
  let moved = 0, toRight = 0, toHeld = 0;
  for (let i = 0; i < right.length; i += 1) { if (Math.abs(right[i] - held[i]) <= NOTICED) continue; moved += 1; toRight += Math.abs(copy[i] - right[i]); toHeld += Math.abs(copy[i] - held[i]); }
  return { part: (moved / right.length) * 100, along: toRight + toHeld ? toHeld / (toRight + toHeld) : 0.5 };
}
export function judge(moments: { part: number; along: number }[]): Pick<Movement, "state" | "part" | "along"> {
  const part = Number(Math.max(0, ...moments.map((one) => one.part)).toFixed(2)), told = moments.filter((one) => one.part >= ENOUGH).map((one) => one.along).sort((a, b) => a - b);
  if (!moments.length) return { state: "unsure", part, along: null }; if (!told.length) return { state: "still", part, along: null };
  // Footage that plays and then stops is a fault too, so the worst moment decides that; "moves" needs every moment.
  const worst = told[0]; return { state: worst > 0.6 ? "moves" : worst < 0.35 ? "frozen" : "unsure", part, along: Number(worst.toFixed(2)) };
}

const SAYS = /\b(?:frozen|freez\w*|motionless|(?:zero|no) (?:motion|movement)|(?:not|never|isn't|aren't|doesn't|don't) mov\w+|(?:still|static) (?:frame|image|picture|photo|shot)s?)\b/i, ALSO = /\b(?:blur\w*|black|blank|empty|missing|distort\w*|stretch\w*|glitch\w*|cut off|cropped|extra|wrong|label|letter\w*|overlap\w*|artifact\w*|artefact\w*)\b/i;
const claimsFrozen = (fault: FilmFault) => fault.area !== "sound" && fault.area !== "product" && fault.area !== "words" && (fault.frozen === true || SAYS.test(fault.what)) && !ALSO.test(fault.what);
/**
 * Puts right what the reviewer got wrong about movement, and nothing else. A claim is only set aside when every scene it
 * is about was measured. Where the footage itself hardly moves it stays as advice, because a livelier part may exist.
 */
export function withMeasured(report: FilmReport, production: Production, movement: readonly Movement[] | undefined): FilmReport {
  if (report.by !== "watched" || !movement) return report;
  const scenes = timeline(production).map(({ scene, start, end }, index) => ({ start, end, clips: scene.layers.flatMap((item) => (item.kind === "clip" && item.seen ? [movement.find((one) => one.scene === index + 1 && one.clip === item.clip)?.state ?? "unsure" as const] : [])) }));
  const disputed: FilmFault[] = [], faults = report.faults.flatMap((fault): FilmFault[] => {
    if (!claimsFrozen(fault)) return [fault];
    const about = fault.to > fault.from ? scenes.filter((scene) => Math.min(fault.to, scene.end) - Math.max(fault.from, scene.start) > 0.25) : scenes, states = about.flatMap((scene) => scene.clips);
    if (!about.length || states.some((state) => state === "unsure" || state === "frozen")) return [fault];
    disputed.push(fault); return states.includes("still") ? [{ ...fault, must: false, what: `The footage plays, but hardly moves here. ${fault.what}`.slice(0, 300) }] : [];
  });
  if (!disputed.length) return report;
  const areas = { ...report.areas }; for (const { area } of disputed) if (areas[area] && !faults.some((fault) => fault.area === area && fault.must)) areas[area] = { ok: true, note: "Measured: the footage plays as it should." };
  return { ...report, areas, faults: faults.sort((a, b) => Number(b.must) - Number(a.must) || a.from - b.from), disputed };
}
