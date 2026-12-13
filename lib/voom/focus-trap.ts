/**
 * Small, framework-free helpers for keyboard focus inside dialogs and the
 * mobile navigation drawer. Kept pure so the wrapping rules are unit-tested.
 */
export const FOCUSABLE_SELECTOR = [
  "a[href]", "button:not([disabled])", "input:not([disabled]):not([type=hidden])", "select:not([disabled])",
  "textarea:not([disabled])", "[tabindex]:not([tabindex='-1'])", "[contenteditable='true']",
].join(",");

/** Index Tab / Shift+Tab should move to; wraps at both ends. -1 means "no focusable element". */
export function nextFocusIndex(current: number, count: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (current < 0) return backwards ? count - 1 : 0;
  return backwards ? (current - 1 + count) % count : (current + 1) % count;
}

/** Visible, enabled, focusable descendants in document order. */
export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
    .filter((el) => !el.closest("[inert]") && el.getClientRects().length > 0);
}

/** Escape should be honoured: not already handled, and not mid-IME composition. */
export function isPlainEscape(event: Pick<KeyboardEvent, "key" | "defaultPrevented" | "isComposing">): boolean {
  return event.key === "Escape" && !event.defaultPrevented && !event.isComposing;
}
