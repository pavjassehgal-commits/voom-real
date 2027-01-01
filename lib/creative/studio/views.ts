import "server-only";
import { creativeLabAvailable } from "../lab/access.ts";
import type { LabRequest } from "../lab/records.ts";
import { STUDIO_BRIEFS, studioBrief } from "./briefs.ts";
import { loadControl, type StudioControl } from "./control.ts";
import { bindingProblems, ownReviews, type Choice, type Route } from "./director.ts";
import type { Facts } from "./layout.ts";
import type { Reviews } from "./footage.ts";
import { faultLine, type FilmReport } from "./final.ts";
import { duration, type Production } from "./language.ts";
import { filmingCost, RESERVE } from "./makers.ts";
import { briefOf, canRecut, defaultStudioDeps, FINISH, finalCut, isPaused, listProductions, needFrom, productionLinks, readProduction, recutCost, resumeCost, reviewsOf, studioBlockers, type StudioMode, type StudioStage } from "./runner.ts";
import { simulatedBriefs } from "./simulate.ts";
import { SAMPLES } from "./samples.ts";

export interface StudioHome {
  briefs: { key: string; name: string; kind: string; goal: string; simulated: string[] }[]; blockers: string[]; budget: { reservedUsd: number; capUsd: number; expiresAt: string } | null; control: StudioControl;
  /** Tests with invented businesses. Not in Production. */ staff: boolean;
  /** What is left in the provider's account, which every part of Voom that uses it shares. */ account: number | "unknown" | null;
  films: { id: string; business: string; title: string; register: string; mode: StudioMode; stage: StudioStage; createdAt: string }[];
}
export async function loadStudioHome(deps = defaultStudioDeps()): Promise<StudioHome> {
  const staff = creativeLabAvailable(deps.env), [films, control, account, budget] = await Promise.all([staff ? listProductions(deps.admin) : [], loadControl(deps.admin), studioBlockers(deps.env).length ? null : deps.balance().catch(() => "unknown" as const), deps.admin.from("creative_lab_budgets").select("cap_usd,reserved_usd,expires_at").is("closed_at", null).gt("expires_at", new Date(deps.now()).toISOString()).limit(1)]);
  if (budget.error) throw new Error("budget_unreadable");
  const open = budget.data?.[0], blockers = studioBlockers(deps.env); if (!open) blockers.push("No spending budget has been approved."); if (control.stopped) blockers.push("The Studio is stopped.");
  return {
    briefs: (staff ? STUDIO_BRIEFS : []).map((brief) => ({ key: brief.key, name: brief.business.name, kind: brief.kind, goal: brief.business.goal, simulated: simulatedBriefs.includes(brief.key) ? Object.values(SAMPLES).filter((sample) => sample.brief === brief.key).map((sample) => sample.production.register) : [] })),
    staff, control, account, blockers, budget: open ? { reservedUsd: Number(open.reserved_usd), capUsd: Number(open.cap_usd), expiresAt: String(open.expires_at) } : null,
    films: films.map((row) => ({ id: row.id, business: studioBrief(row.brief_key)?.business.name ?? row.brief_key, title: row.signature?.title ?? "Not directed yet", register: row.signature?.register ?? "", mode: row.mode, stage: row.stage, createdAt: row.created_at })),
  };
}

export interface FilmView {
  id: string; mode: StudioMode; stage: StudioStage; error: string | null; business: string; goal: string; wish: string; customerTruth: string | null; routes: Route[]; choice: Choice | null;
  refused: { id: string; reason: string }[]; /** What this page has to do before the work goes on, and for which version. */ needs: "listen" | "render" | null; version: number; /** What was found when the film was watched, version by version. */ looks: { version: number; report: FilmReport; lines: string[] }[]; finishUsd: number; resumeUsd: number; /** Why it can't be filmed as written. */ binding: string[]; /** Why the approved cut couldn't be used, when a new one was made. */ recutWhy: string[]; reeditUsd: number; /** What a fresh edit of these clips could cost, when there is one to make. */ recutUsd: number | null; production: Production | null; seconds: number; problems: string[]; costs: { lite: number; fast: number } | null; keyLeft: number | null | "unknown"; videoChoice: "lite" | "fast"; requests: LabRequest[]; reservedUsd: number; reportedUsd: number | null;
  files: { product?: string; logo?: string; photos?: Record<string, string>; clips: Record<string, string>; reviews: Reviews; productShape?: Facts["product"] } | null;
}
export async function loadFilmView(id: string, deps = defaultStudioDeps()): Promise<FilmView | null> {
  const row = await readProduction(deps.admin, id), brief = briefOf(row); if (!row || !brief) return null;
  const { direction, wish } = row, production = finalCut(row), paused = isPaused(row), needs = needFrom(row), final = row.final, looks = final && production ? [...final.history, ...(final.report ? [{ version: final.version, report: final.report, production }] : [])] : [];
  return {
    id: row.id, mode: row.mode, stage: row.stage, error: row.error_code, business: brief.business.name, goal: brief.business.goal,
    wish: [wish.register === "any" ? "Any style" : wish.register, wish.people === "yes" ? "someone speaking" : wish.people === "no" ? "nobody on screen" : "", wish.note].filter(Boolean).join("; "),
    refused: !paused ? [] : [...row.shots.flatMap((shot) => (shot.error ? [{ id: shot.stage === "done" ? `Checking ${shot.id}` : shot.id, reason: shot.detail || shot.error }] : [])), ...(row.edit && !row.edit.done ? (row.edit.error ? [row.edit.error] : row.edit.problems).map((reason) => ({ id: "New cut", reason })) : []), ...(row.stage === "review" ? (final?.error ? [{ id: "Final check", reason: final.detail || final.error }] : (looks.at(-1)?.report.faults ?? []).filter((fault) => fault.must).map((fault) => ({ id: "Final check", reason: faultLine(fault, looks.at(-1)!.production) }))) : [])],
    needs, version: final?.version ?? 1, looks: looks.map(({ version, report, production: made }) => ({ version, report, lines: report.faults.map((fault) => faultLine(fault, made)) })), finishUsd: FINISH,
    resumeUsd: paused ? resumeCost(row) : 0, binding: row.stage === "plan" && production ? bindingProblems(production, brief) : [], recutWhy: row.edit?.why ?? [], reeditUsd: RESERVE.edit, recutUsd: canRecut(row) && !studioBlockers(deps.env).length ? recutCost(row) : null,
    customerTruth: direction?.pitch?.customerTruth ?? null, routes: direction?.pitch?.routes ?? [], choice: direction?.choice ?? null, production, seconds: production ? duration(production) : 0, problems: direction?.done && !row.edit && row.stage !== "ready" ? direction.best!.problems : [],
    costs: production?.shots.length ? { lite: filmingCost(production, "lite"), fast: filmingCost(production, "fast") } : null, keyLeft: ["plan", "film", "review"].includes(row.stage) && row.mode === "paid" ? await deps.allowance().catch(() => "unknown" as const) : null, videoChoice: row.video_choice, requests: row.requests, reservedUsd: Number(row.reserved_usd), reportedUsd: row.reported_usd === null ? null : Number(row.reported_usd),
    files: row.stage === "ready" || needs ? { ...await productionLinks(deps.admin, row.files), reviews: { ...ownReviews(brief), ...reviewsOf(row) }, productShape: brief.assets.productShape } : null,
  };
}
