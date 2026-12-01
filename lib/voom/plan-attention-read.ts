import type { WorkflowSnapshot } from "./workflow/read";
import type { AttentionSummary } from "./attention";
import { marketingPlanSnapshot } from "./workflow/marketing-plan";

export type PlanAttention = { snapshot: WorkflowSnapshot; counts: AttentionSummary["counts"] };

/** One page's read ordering. No router cache, writes, polling or cross-tab bus. */
export function createPlanAttentionReader(ownerId: string, apply: (data: PlanAttention) => void,
  status: (pending: boolean, error: string) => void, read: typeof fetch = fetch, timeoutMs = 15_000) {
  let generation = 0, disposed = false;
  let flight: { controller: AbortController; promise: Promise<void> } | null = null;
  function invalidate() { generation++; flight?.controller.abort(); flight = null; }
  function refresh(passive = false): Promise<void> {
    if (disposed || !ownerId) return Promise.resolve();
    if (passive && flight) return flight.promise;
    invalidate();
    const ticket = generation, controller = new AbortController();
    const current = { controller, promise: Promise.resolve() }; flight = current;
    status(true, "");
    current.promise = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const body = await Promise.race([
          (async () => {
            const response = await read("/api/voom/workflow?view=badges", { cache: "no-store", signal: controller.signal });
            if (!response.ok) throw Error();
            return await response.json() as { ownerId?: string; snapshot?: WorkflowSnapshot; attention?: AttentionSummary };
          })(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(Error()); }, timeoutMs); }),
        ]);
        if (disposed || ticket !== generation || controller.signal.aborted) return;
        const counts = body.attention?.counts;
        if (body.ownerId !== ownerId || !body.snapshot || !Array.isArray(body.snapshot.items) || !counts
          || ![counts.approvals, counts.problems, counts.mediaWaits, counts.needsYou].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error();
        apply({ snapshot: marketingPlanSnapshot(body.snapshot), counts });
        status(false, "");
      } catch {
        if (!disposed && ticket === generation) status(false, "Plan attention couldn't refresh. Retry to get current counts.");
      } finally { clearTimeout(timer); if (flight === current) flight = null; }
    })();
    return current.promise;
  }
  return { refresh, invalidate, activate() { disposed = false; }, alive: () => !disposed, dispose() { disposed = true; invalidate(); } };
}
