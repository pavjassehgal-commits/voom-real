/** Shell badge cache only. No router refresh, cross-tab messages or count definitions. */
export type WorkflowCounts = { attention: number; approvals: number };
export const NO_WORKFLOW_COUNTS: WorkflowCounts = Object.freeze({ attention: 0, approvals: 0 });

export function createWorkflowCountStore(read: typeof fetch, timeoutMs = 15_000) {
  let owner: string | null = null;
  let generation = 0;
  let mutationRevision = 0;
  let value = NO_WORKFLOW_COUNTS;
  let loaded = false;
  let pendingChange = false;
  let flight: { controller: AbortController; promise: Promise<void> } | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach(listener => listener());

  function setOwner(next: string | null) {
    if (owner === next) return;
    generation += 1;
    flight?.controller.abort();
    flight = null;
    owner = next;
    loaded = false;
    pendingChange = false;
    value = NO_WORKFLOW_COUNTS;
    emit();
  }

  function refresh(afterChange = false): Promise<void> {
    if (!owner) return Promise.resolve();
    if (afterChange) mutationRevision++;
    if (flight) {
      pendingChange ||= afterChange;
      return flight.promise;
    }
    const requestOwner = owner;
    const requestGeneration = generation;
    const requestRevision = mutationRevision;
    const controller = new AbortController();
    const current = { controller, promise: Promise.resolve() };
    flight = current;
    current.promise = (async () => {
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await read("/api/voom/workflow?view=badges", { cache: "no-store", signal: controller.signal });
        const body = await response.json() as { ownerId?: string; attention?: { counts?: { needsYou: number; approvals: number } } };
        if (generation !== requestGeneration || requestRevision !== mutationRevision || controller.signal.aborted) return;
        if (response.status === 401 || (response.ok && body.ownerId !== requestOwner)) {
          value = NO_WORKFLOW_COUNTS;
          emit();
          return;
        }
        const counts = body.attention?.counts;
        if (response.ok && counts && Number.isSafeInteger(counts.needsYou) && counts.needsYou >= 0
            && Number.isSafeInteger(counts.approvals) && counts.approvals >= 0) {
          value = { attention: counts.needsYou, approvals: counts.approvals };
          emit();
        }
      } catch {
        // Same-account read errors keep the last confirmed value. Account changes clear it.
      } finally {
        clearTimeout(timer);
        if (generation === requestGeneration && flight === current) {
          loaded = true;
          flight = null;
          if (pendingChange) {
            pendingChange = false;
            void refresh();
          }
        }
      }
    })();
    return current.promise;
  }

  return {
    setOwner,
    refresh,
    snapshot: (expectedOwner: string | null) => owner === expectedOwner ? value : NO_WORKFLOW_COUNTS,
    subscribe(expectedOwner: string | null, listener: () => void) {
      setOwner(expectedOwner);
      listeners.add(listener);
      if (!loaded || listeners.size === 1) void refresh();
      return () => { listeners.delete(listener); };
    },
  };
}

export const workflowCountStore = createWorkflowCountStore((input, init) => fetch(input, init));
