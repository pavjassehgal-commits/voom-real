type SavedScrollStyles = {
  rootOverflow: string;
  bodyOverflow: string;
  rootOverscrollBehavior: string;
  bodyOverscrollBehavior: string;
  bodyPosition: string;
  bodyTop: string;
  bodyLeft: string;
  bodyRight: string;
  bodyWidth: string;
  bodyPaddingRight: string;
  scrollX: number;
  scrollY: number;
};

let activeLocks = 0;
let lockedDocument: Document | null = null;
let savedStyles: SavedScrollStyles | null = null;
let preventBackgroundTouchMove: ((event: Event) => void) | null = null;

/**
 * Locks page scrolling for modal surfaces, including iOS-style body scrolling.
 * A fixed body preserves the viewport on WebKit; the non-passive touch guard
 * prevents gestures on the backdrop from reaching the page. Mark the modal's
 * own scroll container with `data-page-scroll-lock-scrollable` so it remains
 * usable. The reference count keeps nested editors from unlocking each other.
 */
export function acquirePageScrollLock(doc?: Document): () => void {
  const target = doc ?? (typeof document === "undefined" ? null : document);
  if (!target?.body) return () => {};

  if (activeLocks === 0) {
    const view = target.defaultView;
    const body = target.body;
    const scrollbarWidth = Math.max(0, (view?.innerWidth ?? 0) - target.documentElement.clientWidth);
    const computedPaddingRight = Number.parseFloat(view?.getComputedStyle(body).paddingRight ?? "0") || 0;
    lockedDocument = target;
    savedStyles = {
      rootOverflow: target.documentElement.style.overflow,
      bodyOverflow: body.style.overflow,
      rootOverscrollBehavior: target.documentElement.style.overscrollBehavior,
      bodyOverscrollBehavior: body.style.overscrollBehavior,
      bodyPosition: body.style.position,
      bodyTop: body.style.top,
      bodyLeft: body.style.left,
      bodyRight: body.style.right,
      bodyWidth: body.style.width,
      bodyPaddingRight: body.style.paddingRight,
      scrollX: view?.scrollX ?? 0,
      scrollY: view?.scrollY ?? 0,
    };

    target.documentElement.style.overflow = "hidden";
    target.documentElement.style.overscrollBehavior = "none";
    body.style.position = "fixed";
    body.style.top = `${-savedStyles.scrollY}px`;
    body.style.left = "0";
    body.style.right = "0";
    body.style.width = "100%";
    if (scrollbarWidth > 0) body.style.paddingRight = `${computedPaddingRight + scrollbarWidth}px`;
    body.style.overflow = "hidden";
    body.style.overscrollBehavior = "none";

    preventBackgroundTouchMove = (event: Event) => {
      const eventTarget = event.target as { closest?: (selector: string) => Element | null } | null;
      if (eventTarget?.closest?.("[data-page-scroll-lock-scrollable]")) return;
      if (event.cancelable) event.preventDefault();
    };
    target.addEventListener("touchmove", preventBackgroundTouchMove, { capture: true, passive: false });
  }
  activeLocks += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (lockedDocument !== target || activeLocks === 0) return;
    activeLocks -= 1;
    if (activeLocks > 0) return;

    const previous = savedStyles;
    if (previous) {
      const body = target.body;
      if (preventBackgroundTouchMove) target.removeEventListener("touchmove", preventBackgroundTouchMove, true);
      target.documentElement.style.overflow = previous.rootOverflow;
      target.documentElement.style.overscrollBehavior = previous.rootOverscrollBehavior;
      body.style.overflow = previous.bodyOverflow;
      body.style.overscrollBehavior = previous.bodyOverscrollBehavior;
      body.style.position = previous.bodyPosition;
      body.style.top = previous.bodyTop;
      body.style.left = previous.bodyLeft;
      body.style.right = previous.bodyRight;
      body.style.width = previous.bodyWidth;
      body.style.paddingRight = previous.bodyPaddingRight;
      target.defaultView?.scrollTo(previous.scrollX, previous.scrollY);
    }
    preventBackgroundTouchMove = null;
    savedStyles = null;
    lockedDocument = null;
  };
}
