/**
 * Stands in for the live director at no cost. It answers with one of the
 * hand-directed samples, so the screens, checks, sound, edit and export can be
 * used for real. It says nothing about how well the live director writes.
 */
import type { AiProvider, AiStructuredRequest } from "@/lib/ai/types";
import type { StudioBrief } from "./briefs.ts";
import { AREAS, type FilmReport } from "./final.ts";
import { productionSchema, REGISTERS, type Production } from "./language.ts";
import { RECORDED } from "./recorded.ts";
import { SAMPLES } from "./samples.ts";
import { alike, signature, type Signature } from "./variety.ts";

export const sampleFor = (brief: StudioBrief, register: string, recent: readonly Signature[]) => {
  const own = Object.entries(SAMPLES).filter(([, sample]) => sample.brief === (brief.standIn ?? brief.key)), wanted = own.filter(([, sample]) => register === "any" || sample.production.register === register);
  const worst = (name: string) => Math.max(0, ...recent.map((old) => alike(signature(productionSchema.parse(SAMPLES[name].production)), old)));
  return (wanted.length ? wanted : []).sort((a, b) => worst(a[0]) - worst(b[0]))[0] ?? null;
};
/** The sample a simulated plan came from. */
export const sampleNamed = (title: string) => Object.values(SAMPLES).find((sample) => sample.production.title === title) ?? null;
/** What was noted about a clip that already exists. */
export const recordedReview = (path: string) => RECORDED[path.split("/").at(-1)!] ?? null;
export const simulatedBriefs = [...new Set(Object.values(SAMPLES).map((sample) => sample.brief))];

/** Clips that already exist, by their contents. Anything else a customer adds has never been looked at, and a simulation can't look. */
const KNOWN: Record<string, string> = { "ade572d59833bda1cb426e970eb43c14360e82942d592ef16a5be0fb0db0acbb": "cafe_post2_B.mp4", "ec1104d66c90da39e2b9dbb10aadb735421fa31ddbeac92b249beb0ff163335d": "cafe_post2_A.mp4" };
export const recordedByContent = (sha256: string) => (KNOWN[sha256] ? RECORDED[KNOWN[sha256]] : null);
/** A sample made from an owner's clip uses this owner's instead. */
function withTheirClips(production: (typeof SAMPLES)[string]["production"], brief: StudioBrief) {
  const own = Object.keys(brief.assets.footage ?? {}), next = structuredClone(production); if (!brief.standIn || !own.length) return next;
  for (const scene of next.scenes) for (const item of scene.layers) if (item.kind === "clip" && item.clip.startsWith("own_") && !own.includes(item.clip)) item.clip = own[0];
  return next;
}

export function simulatedDirector(brief: StudioBrief, register: string, recent: readonly Signature[]): Pick<AiProvider, "structured"> {
  const found = sampleFor(brief, register, recent); if (!found) throw new Error("no_sample");
  const production = withTheirClips(found[1].production, brief), others = REGISTERS.filter((item) => item !== production.register);
  return {
    async structured<T>(request: AiStructuredRequest<T>): Promise<T> {
      const step = request.usage?.operationType;
      if (step === "studio_pitch") return request.parse({
        customerTruth: "Simulated: a live director would state what it found out about this customer here.",
        routes: [{ id: "a", name: production.title, register: production.register, idea: production.idea, opening: production.scenes[0].job, ending: production.scenes.at(-1)!.job, whyThem: "Hand-directed sample for this invented business.", film: production.shots?.some((shot) => shot.maker === "speaking") ? "speaking" : production.shots?.length ? "silent" : "none" },
          ...(["b", "c", "d"] as const).map((id, i) => ({ id, name: `Simulated alternative ${i + 1}`, register: register === "any" ? others[i] : production.register, idea: ["Nothing was written here.", "A live director fills this in.", "Left blank by simulation."][i], opening: ["Empty.", "Unwritten.", "Skipped."][i], ending: "Placeholder.", whyThem: "Placeholder.", film: "none" as const }))],
      });
      if (step === "studio_choice") return request.parse({ pick: "a", why: "Simulated: the sample is always chosen.", better: ["Simulated: no changes were asked for."] });
      return request.parse(structuredClone(production));
    },
  };
}

/** Stands in for the director's second cut with one that was made by hand. */
export function simulatedEditor(title: string): Pick<AiProvider, "structured"> {
  const cut = sampleNamed(title)?.recut; if (!cut) throw new Error("no_sample");
  return { async structured<T>(request: AiStructuredRequest<T>): Promise<T> { return request.parse(structuredClone(cut)); } };
}

/** The one fault noted by hand in a sample, and what stands in for its correction. */
const NOTED = { title: "The sink shake", what: "The presenter turns away from the camera while their line is still on screen.", fix: "Keep the line, and show the real product while it is said." };
const late = (production: Production) => (production.title === NOTED.title ? production.scenes.findIndex((scene) => scene.layers.some((item) => item.kind === "clip" && item.seen && item.clip === "bag" && item.from + scene.seconds > 5.1)) : -1);
/** Stands in for the reviewer. It repeats what a person noted; it says nothing about how well the live one sees. */
export function recordedReport(production: Production, version: number): FilmReport {
  const scene = version === 1 ? late(production) : -1, from = production.scenes.slice(0, Math.max(0, scene)).reduce((sum, item) => sum + item.seconds, 0);
  return { by: "watched", areas: Object.fromEntries(AREAS.map((area) => [area, { ok: scene < 0 || area !== "story", note: "Simulated: nobody watched this." }])), faults: scene < 0 ? [] : [{ area: "story", from, to: from + production.scenes[scene].seconds, what: NOTED.what, must: true, fix: NOTED.fix }] };
}
export function simulatedFixer(cut: Production): Pick<AiProvider, "structured"> {
  return { async structured<T>(request: AiStructuredRequest<T>): Promise<T> { const next = structuredClone(cut), scene = late(next); const product = next.scenes.at(-1)?.layers.find((item) => item.kind === "picture" && item.asset === "product");
    // The presenter's voice stays whole; the real product photo is seen instead of them.
    if (scene >= 0 && product) { for (const item of next.scenes[scene].layers) if (item.kind === "clip") item.seen = false; next.scenes[scene].layers.splice(1, 0, structuredClone(product)); }
    return request.parse(next); } };
}
