type SavedScrollStyles = {
  rootOverflow: string;
  bodyOverflow: string;
  rootOverscrollBehavior: string;
  bodyOverscrollBehavior: string;
};

let activeLocks = 0;
let lockedDocument: Document | null = null;
let savedStyles: SavedScrollStyles | null = null;

/**
 * Locks page scrolling for modal surfaces, including mobile viewport/root
 * scrolling. The reference count lets nested editors share the lock without
 * one overlay accidentally unlocking the page while another is still open.
 */
export function acquirePageScrollLock(doc?: Document): () => void {
  const target = doc ?? (typeof document === "undefined" ? null : document);
  if (!target?.body) return () => {};

  if (activeLocks === 0) {
    lockedDocument = target;
    savedStyles = {
      rootOverflow: target.documentElement.style.overflow,
      bodyOverflow: target.body.style.overflow,
      rootOverscrollBehavior: target.documentElement.style.overscrollBehavior,
      bodyOverscrollBehavior: target.body.style.overscrollBehavior,
    };
    target.documentElement.style.overflow = "hidden";
    target.body.style.overflow = "hidden";
    target.documentElement.style.overscrollBehavior = "none";
    target.body.style.overscrollBehavior = "none";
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
      target.documentElement.style.overflow = previous.rootOverflow;
      target.body.style.overflow = previous.bodyOverflow;
      target.documentElement.style.overscrollBehavior = previous.rootOverscrollBehavior;
      target.body.style.overscrollBehavior = previous.bodyOverscrollBehavior;
    }
    savedStyles = null;
    lockedDocument = null;
  };
}
