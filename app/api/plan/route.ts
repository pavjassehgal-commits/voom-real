import { brandKitFailureResponse } from "@/lib/brand/context";
import { getCurrentUser } from "@/lib/voom/server-data";
import { mediaSpendRunNotice } from "@/lib/mara/media-spend";
import { loadWorkflowSnapshot } from "@/lib/voom/workflow/read";
import {
  failedPlanReplenishOutcome,
  marketingPlanSnapshot,
  planReplenishOutcome,
  replenishFailureMessage,
  PLAN_UNCHANGED_MESSAGE,
} from "@/lib/voom/workflow/marketing-plan";
import { runOwnerWorkflow } from "@/lib/voom/workflow/service";
import { normalizeCadence, CADENCES } from "@/lib/voom/cadence";
import { createAdminClient } from "@/utils/supabase/admin";
import { consumeAiRateLimit, rateLimitedResponse } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * The Marketing Plan is a view over the ONE executable content workflow: the
 * rolling, cadence-aware horizon of real workflow items starting on the
 * account's real current local date. There is no separate plan state machine
 * and no stale demo content.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  const snapshot = marketingPlanSnapshot(await loadWorkflowSnapshot(createAdminClient(), user.id));
  return Response.json({ snapshot }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * Builds or replenishes the rolling plan on demand ("Build plan" /
 * "Replenish plan" / a posting-frequency change).
 *
 * The run executes under the account's SAVED automation mode — the route never
 * chooses a mode, so a Manual account is never coerced into an Assisted-style
 * run. The central policy (`mayAutomaticallyGeneratePaidMedia`) then decides
 * what an explicit Replenish may do:
 *   Manual    → planning-only: drafts + copy, NO paid media, approval,
 *               scheduling or queueing. Media starts only from Create with MARA.
 *   Assisted  → drafts + copy, then waits for the owner to produce media
 *               before approval; no automatic paid media.
 *   Autopilot → may generate media within the existing budget/permission
 *               guards, then safety-checks before approval and scheduling.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Please log in again." }, { status: 401 });
  if (request.headers.has("X-VOOM-Owner") && request.headers.get("X-VOOM-Owner") !== user.id) return Response.json({ error: "Your account changed. Refresh before building a plan." }, { status: 409 });
  if (!(await consumeAiRateLimit(user.id, "plan_run"))) return rateLimitedResponse();
  const admin = createAdminClient();

  let cadence: ReturnType<typeof normalizeCadence> | undefined;
  // Planning-only execution: the owner runs the real cadence-aware rolling
  // planner and persists the upcoming drafts, but the run stops before paid
  // media generation, approval, scheduling and Instagram queueing. Only the
  // exact "planning_only" value narrows the run; anything else keeps the
  // existing full behaviour for Assisted/Autopilot (a Manual account is
  // planning-only either way — the body can only narrow a run, never widen
  // it past the mode's policy). No owner identity is ever read from the body —
  // the run always operates on the authenticated owner below.
  let stage: "planning_only" | undefined;
  let retryExhausted = false;
  let weeklyNote: string | undefined;
  let weeklyNoteWeek: string | undefined;
  try {
    const body = await request.json() as { cadence?: unknown; stage?: unknown; weeklyNote?: unknown; weeklyNoteWeek?: unknown; retryExhausted?: unknown };
    if (body.weeklyNoteWeek !== undefined) {
      if (typeof body.weeklyNoteWeek !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.weeklyNoteWeek)) return Response.json({error: 'Reload the weekly note before building.'}, {status: 400});
      weeklyNoteWeek = body.weeklyNoteWeek;
    }
    if (typeof body.cadence === "string" && (CADENCES as readonly string[]).includes(body.cadence)) {
      cadence = normalizeCadence(body.cadence);
    }
    if (body.stage === "planning_only") stage = "planning_only";
    retryExhausted = body.retryExhausted === true;
    if (body.weeklyNote !== undefined) {
      if (typeof body.weeklyNote !== "string" || body.weeklyNote.length > 800) return Response.json({error: "Shorten this week's note to 800 characters."}, {status: 400});
      weeklyNote = body.weeklyNote.trim();
    }
  } catch { /* an empty body is fine */ }

  // Modest rate limit: plan building calls MARA and media providers.
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { count } = await admin.from("mara_media_generations")
    .select("id", { count: "exact", head: true }).eq("owner_user_id", user.id).gte("created_at", since);
  if ((count ?? 0) >= 30) {
    return Response.json({
      outcome: failedPlanReplenishOutcome(),
      error: PLAN_UNCHANGED_MESSAGE,
    }, { status: 429 });
  }

  try {
    // An explicit owner request is the "replenish" trigger. The service reads
    // the account's saved mode itself; Manual stays Manual throughout.
    if (retryExhausted) {
      const retry = await admin.rpc("retry_exhausted_plan_slots", { p_owner: user.id });
      if (retry.error) throw new Error("plan_retry_unavailable");
    }
    const run = await runOwnerWorkflow(admin, { ownerId: user.id, cadence, stage, weeklyNote, weeklyNoteWeek, trigger: "replenish" });
    const snapshot = marketingPlanSnapshot(await loadWorkflowSnapshot(admin, user.id));
    const outcome = planReplenishOutcome(run, snapshot);
    // AI Media Spend Control: a refused automatic generation is NOT a failed
    // run — the plan, copy and drafts were created and only the media waits.
    // The owner is told the truthful reason (disabled / budget reached).
    const mediaSpendNotice = mediaSpendRunNotice(run.failures);
    const response = { run, snapshot, outcome, mediaSpendNotice, retryExhaustedAvailable: run.failures.some((failure) => failure.code === "slot_retry_exhausted") };
    if (outcome.state === "failed") {
      return Response.json({ ...response, error: replenishFailureMessage(run) }, { status: 503 });
    }
    return Response.json(response);
  } catch (reason) {
    const failure = brandKitFailureResponse(reason);
    if (failure) return failure;
    return Response.json({
      outcome: failedPlanReplenishOutcome(),
      error: PLAN_UNCHANGED_MESSAGE,
    }, { status: 503 });
  }
}
