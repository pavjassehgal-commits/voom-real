/** Browser guard only; the database remains authoritative for admission. */
export const GOOGLE_CONNECT_WINDOW_MS = 10 * 60 * 1000;
export type WindowClock = {
  now: () => number;
  setTimeout: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
};
export function googleConnectBrowserClock(monotonic = () => performance.now(), wall = () => Date.now()): WindowClock {
  const monoStart = monotonic(), wallStart = wall();
  // Some browsers pause performance.now during system sleep. Wall time catches
  // that gap; monotonic time prevents a backwards clock change extending it.
  return { now: () => Math.max(0, monotonic() - monoStart, wall() - wallStart),
    // Browser timer methods require Window as their receiver. Storing the
    // methods directly makes clock.setTimeout call them with the clock object.
    setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
    clearTimeout: (timer) => globalThis.clearTimeout(timer),
  };
}
export function createGoogleConnectWindow(validForMs: number, onInvalid: () => void,
  clock: WindowClock = googleConnectBrowserClock()) {
  const deadline = clock.now() + Math.min(GOOGLE_CONNECT_WINDOW_MS, Math.max(0, Number.isFinite(validForMs) ? validForMs : 0));
  let valid = true, disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function invalidate() {
    if (disposed || !valid) return;
    valid = false;
    if (timer !== undefined) clock.clearTimeout(timer);
    onInvalid();
  }
  function check() {
    if (valid && clock.now() >= deadline) invalidate();
    return !disposed && valid;
  }
  function schedule() {
    if (!check()) return;
    timer = clock.setTimeout(() => { if (check()) schedule(); }, Math.max(0, deadline - clock.now()));
  }
  schedule();
  return { check, invalidate,
    remainingMs: () => check() ? Math.max(0, deadline - clock.now()) : 0,
    dispose() { disposed = true; if (timer !== undefined) clock.clearTimeout(timer); },
  };
}
export async function googleConnectRequestIsCurrent(id: string, fetcher: typeof fetch = fetch) {
  try {
    const response = await fetcher(`/api/auth/connect-google?request=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!response.ok) return false;
    return (await response.json()).valid === true;
  } catch { return false; }
}
