"use server";

import { requireAdminAction } from "@/lib/admin/guards";
import { isUuid } from "@/lib/admin/audit";
import { setAccess, setBudget, setStopped } from "@/lib/creative/studio/control";
import { advanceProduction, approveFilming, copyAddress, defaultStudioDeps, handIn, recutProduction, resumeFilming, startProduction, StudioFailure, type StudioError, type StudioProgress } from "@/lib/creative/studio/runner";

/*
 * The Studio writes only its own tables and private folder. Each
 * action re-authorizes as an OPERATOR with a recent second factor first.
 */
const record = (input: unknown): Record<string, unknown> => (typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {});
const targetOf = (value: unknown) => (isUuid(value) ? { targetType: "creative_studio_production", targetId: value } : {});
type Failed = { ok: false; error: StudioError | "not_allowed" };
const failed = (reason: unknown): Failed => ({ ok: false, error: reason instanceof StudioFailure ? reason.code : "unavailable" });

export async function startFilm(raw: unknown): Promise<{ ok: true; id: string } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.start", operator: true, metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  try {
    return { ok: true, id: await startProduction(defaultStudioDeps(), { briefKey: input.briefKey, mode: input.mode, wish: input.wish, actor: session.userId }) };
  } catch (reason) {
    return failed(reason);
  }
}

export async function continueFilm(raw: unknown): Promise<({ ok: true } & StudioProgress) | Failed> {
  const input = record(raw);
  try {
    await requireAdminAction({ action: "admin.creative_studio.continue", operator: true, ...targetOf(input.id), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  if (!isUuid(input.id)) return { ok: false, error: "invalid" };
  try {
    const deps = defaultStudioDeps(), started = deps.now();
    let progress = await advanceProduction(deps, input.id);
    while ((progress.stage === "direct" || progress.stage === "film" || progress.stage === "review") && !progress.needs && !progress.waiting && !progress.paused && deps.now() - started < 10_000) progress = await advanceProduction(deps, input.id);
    return { ok: true, ...progress };
  } catch (reason) {
    return failed(reason);
  }
}

export async function approvePlan(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.approve", operator: true, ...targetOf(input.id), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  if (!isUuid(input.id)) return { ok: false, error: "invalid" };
  try {
    await approveFilming(defaultStudioDeps(), { id: input.id, actor: session.userId, choice: input.choice });
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

export async function resumeFilm(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  try {
    await requireAdminAction({ action: "admin.creative_studio.resume", operator: true, ...targetOf(input.id), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  if (!isUuid(input.id)) return { ok: false, error: "invalid" };
  try {
    await resumeFilming(defaultStudioDeps(), input.id);
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

export async function recutFilm(raw: unknown): Promise<{ ok: true; id: string } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.recut", operator: true, ...targetOf(input.id), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  if (!isUuid(input.id)) return { ok: false, error: "invalid" };
  try {
    return { ok: true, id: await recutProduction(defaultStudioDeps(), { id: input.id, actor: session.userId }) };
  } catch (reason) {
    return failed(reason);
  }
}

/** Where the page may put its small copy of the finished film, so it can be watched. */
export async function copyFilm(raw: unknown): Promise<{ ok: true; url: string } | Failed> {
  const input = record(raw);
  try {
    await requireAdminAction({ action: "admin.creative_studio.copy", operator: true, ...targetOf(input.id), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  if (!isUuid(input.id)) return { ok: false, error: "invalid" };
  try {
    return { ok: true, url: await copyAddress(defaultStudioDeps(), { id: input.id, version: input.version }) };
  } catch (reason) {
    return failed(reason);
  }
}

/** What the page measured or made. The server checks it again and decides. */
export async function handInFilm(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  try {
    await requireAdminAction({ action: "admin.creative_studio.hand_in", operator: true, ...targetOf(input.id), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  if (!isUuid(input.id)) return { ok: false, error: "invalid" };
  try {
    await handIn(defaultStudioDeps(), { id: input.id, version: input.version, heard: input.heard, sound: input.sound, problems: input.problems });
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

/** Stops every film and every paid Studio request at once. */
export async function stopStudio(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.stop", operator: true, metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  try {
    await setStopped(defaultStudioDeps().admin, session.userId, true, input.reason);
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

/** Lets films go on again, for the customers who have them. */
export async function restartStudio(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.restart", operator: true, metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  try {
    await setStopped(defaultStudioDeps().admin, session.userId, false, input.reason);
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

/** Switches films on for one customer. */
export async function giveFilms(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.give_access", operator: true, ...(isUuid(input.businessId) ? { targetType: "business", targetId: input.businessId } : {}), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  try {
    await setAccess(defaultStudioDeps().admin, session.userId, { businessId: input.businessId, confirmation: input.confirmation, reason: input.reason }, true);
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

/** Switches films off for one customer. Their drafts stay. */
export async function takeFilms(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.take_access", operator: true, ...(isUuid(input.businessId) ? { targetType: "business", targetId: input.businessId } : {}), metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  try {
    await setAccess(defaultStudioDeps().admin, session.userId, { businessId: input.businessId, confirmation: input.confirmation, reason: input.reason }, false);
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

/** Opens a spending limit for customers' films. The one before is closed. */
export async function openBudget(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.open_budget", operator: true, metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  try {
    await setBudget(defaultStudioDeps().admin, session.userId, { usd: input.usd ?? "", days: input.days, reason: input.reason });
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}

/** Closes the spending limit, so no paid request can be sent. */
export async function closeBudget(raw: unknown): Promise<{ ok: true } | Failed> {
  const input = record(raw);
  let session;
  try {
    session = await requireAdminAction({ action: "admin.creative_studio.close_budget", operator: true, metadata: { stage: "requested" } });
  } catch {
    return { ok: false, error: "not_allowed" };
  }
  try {
    await setBudget(defaultStudioDeps().admin, session.userId, { usd: null, days: null, reason: input.reason });
    return { ok: true };
  } catch (reason) {
    return failed(reason);
  }
}
