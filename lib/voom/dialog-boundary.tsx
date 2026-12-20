"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { focusableWithin, isPlainEscape, nextFocusIndex } from "./focus-trap";
import { acquirePageScrollLock } from "./scroll-lock";

export type DialogBoundaryOptions = {
  active: boolean;
  onRequestClose?: () => void;
  initialFocus?: (root: HTMLElement) => HTMLElement | null;
  /** Page/editor scroll is locked by default while the surface is open. */
  lockScroll?: boolean;
  /** Return keyboard focus to the element that opened this surface. */
  restoreFocus?: boolean;
  /** Keep Tab/Shift+Tab and programmatic focus inside the topmost surface. */
  trapFocus?: boolean;
  escapeToClose?: boolean;
  backdropDismiss?: boolean;
};

type ActiveBoundary = { root: HTMLElement; doc: Document; lastFocused: HTMLElement | null };
type InertSnapshot = { count: number; inert: boolean; ariaHidden: string | null };

const activeBoundaries: ActiveBoundary[] = [];
const isolatedElements = new Map<HTMLElement, InertSnapshot>();

function topBoundary(doc: Document): ActiveBoundary | undefined {
  for (let index = activeBoundaries.length - 1; index >= 0; index -= 1) {
    if (activeBoundaries[index].doc === doc) return activeBoundaries[index];
  }
  return undefined;
}

/** Non-focus keyboard controls (such as a game canvas) must yield to a newer dialog. */
export function isDialogBoundaryTopmost(root: HTMLElement | null): boolean {
  return Boolean(root && topBoundary(root.ownerDocument)?.root === root);
}

function lockInert(element: HTMLElement) {
  const saved = isolatedElements.get(element);
  if (saved) saved.count += 1;
  else isolatedElements.set(element, {
    count: 1,
    inert: element.inert,
    ariaHidden: element.getAttribute("aria-hidden"),
  });
  element.inert = true;
  element.setAttribute("aria-hidden", "true");
}

function unlockInert(element: HTMLElement) {
  const saved = isolatedElements.get(element);
  if (!saved) return;
  saved.count -= 1;
  if (saved.count > 0) return;
  element.inert = saved.inert;
  if (saved.ariaHidden === null) element.removeAttribute("aria-hidden");
  else element.setAttribute("aria-hidden", saved.ariaHidden);
  isolatedElements.delete(element);
}

/**
 * Isolates the active surface from its DOM siblings without hiding an ancestor
 * that contains the dialog itself. Reference counts make nested dialogs safe:
 * closing the child restores only the state it added, not the parent lock.
 */
function isolateOutside(root: HTMLElement, doc: Document): () => void {
  const affected = new Set<HTMLElement>();
  const liveRegionSelector = "[data-dialog-live-region]";
  const htmlElement = doc.defaultView?.HTMLElement ?? HTMLElement;

  const isolateSibling = (sibling: Element) => {
    if (sibling.hasAttribute("data-dialog-dismiss-area") || sibling.hasAttribute("data-dialog-live-region")) return;
    if (!(sibling instanceof htmlElement)) return;
    const element = sibling as HTMLElement;
    // A toast/live announcer can live inside the application root that the
    // topmost overlay must otherwise isolate. Descend through that wrapper and
    // isolate its unrelated branches instead of hiding the live region too.
    if (element.querySelector(liveRegionSelector)) {
      for (const child of element.children) isolateSibling(child);
      return;
    }
    if (affected.has(element)) return;
    affected.add(element);
    lockInert(element);
  };

  let branch: Element = root;
  while (branch.parentElement) {
    const parent = branch.parentElement;
    for (const sibling of parent.children) {
      if (sibling !== branch) isolateSibling(sibling);
    }
    if (parent === doc.body) break;
    branch = parent;
  }
  return () => { for (const element of affected) unlockInert(element); };
}

function preferredFocus(root: HTMLElement, choose?: (root: HTMLElement) => HTMLElement | null): HTMLElement {
  const chosen = choose?.(root);
  if (chosen?.isConnected && root.contains(chosen)) return chosen;
  const explicit = root.querySelector<HTMLElement>("[data-dialog-initial-focus]");
  if (explicit) return explicit;
  const focusables = focusableWithin(root);
  const safeControl = focusables.find((element) => element.matches("[data-modal-close], [data-plan-dialog-close]"))
    ?? focusables.find((element) => !element.matches("input, textarea, select, [contenteditable='true']"));
  return safeControl ?? focusables[0] ?? root;
}

function focusWithoutScroll(element: HTMLElement) {
  element.focus({ preventScroll: true });
}

/**
 * Shared focus, background-isolation, viewport and scroll-lock behavior for
 * dialogs and drawers. Only the topmost open boundary owns keyboard focus.
 */
export function useDialogBoundary(ref: RefObject<HTMLElement | null>, options: DialogBoundaryOptions) {
  const latest = useRef(options);
  latest.current = options;
  const { active, lockScroll = true, restoreFocus = true, trapFocus = true } = options;

  useLayoutEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const doc = root.ownerDocument;
    const view = doc.defaultView;
    const activeElement = doc.activeElement;
    const opener = activeElement instanceof (view?.HTMLElement ?? HTMLElement) && activeElement !== doc.body
      ? activeElement as HTMLElement
      : null;
    const record: ActiveBoundary = { root, doc, lastFocused: null };
    activeBoundaries.push(record);
    const releaseScroll = lockScroll ? acquirePageScrollLock(doc) : () => {};
    const releaseIsolation = isolateOutside(root, doc);

    const focusInside = (target?: HTMLElement | null) => {
      const fallback = preferredFocus(root, latest.current.initialFocus);
      const next = target && target.isConnected && root.contains(target) ? target : fallback;
      record.lastFocused = next;
      focusWithoutScroll(next);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (topBoundary(doc) !== record) return;
      if (event.key === "Tab" && trapFocus) {
        const focusables = focusableWithin(root);
        const current = focusables.indexOf(doc.activeElement as HTMLElement);
        const outside = !root.contains(doc.activeElement) || doc.activeElement === root;
        const atEdge = current === (event.shiftKey ? 0 : focusables.length - 1);
        if (!outside && !atEdge && focusables.length > 0) return;
        event.preventDefault();
        const index = nextFocusIndex(outside ? -1 : current, focusables.length, event.shiftKey);
        focusInside(index < 0 ? root : focusables[index]);
        return;
      }
      if (!isPlainEscape(event)) return;
      const config = latest.current;
      if (config.escapeToClose === false || root.querySelector("[data-escape-close='false']")) return;
      event.preventDefault();
      config.onRequestClose?.();
    };

    const onFocusIn = (event: FocusEvent) => {
      if (topBoundary(doc) !== record || !trapFocus) return;
      const target = event.target;
      if (target instanceof (view?.Node ?? Node) && root.contains(target)) {
        if (target instanceof (view?.HTMLElement ?? HTMLElement)) record.lastFocused = target as HTMLElement;
        return;
      }
      focusInside(record.lastFocused);
    };

    const syncVisualViewport = () => {
      const visual = view?.visualViewport;
      const height = visual?.height || view?.innerHeight || 0;
      const top = visual?.offsetTop ?? 0;
      if (height > 0) root.style.setProperty("--voom-visual-viewport-height", `${height}px`);
      root.style.setProperty("--voom-visual-viewport-top", `${top}px`);
    };

    doc.addEventListener("keydown", onKeyDown);
    doc.addEventListener("focusin", onFocusIn, true);
    view?.addEventListener("resize", syncVisualViewport);
    view?.visualViewport?.addEventListener("resize", syncVisualViewport);
    view?.visualViewport?.addEventListener("scroll", syncVisualViewport, { passive: true });
    syncVisualViewport();
    focusInside();

    return () => {
      doc.removeEventListener("keydown", onKeyDown);
      doc.removeEventListener("focusin", onFocusIn, true);
      view?.removeEventListener("resize", syncVisualViewport);
      view?.visualViewport?.removeEventListener("resize", syncVisualViewport);
      view?.visualViewport?.removeEventListener("scroll", syncVisualViewport);
      const index = activeBoundaries.indexOf(record);
      if (index >= 0) activeBoundaries.splice(index, 1);
      releaseIsolation();
      releaseScroll();
      root.style.removeProperty("--voom-visual-viewport-height");
      root.style.removeProperty("--voom-visual-viewport-top");
      if (!restoreFocus) return;
      const parent = topBoundary(doc);
      const openerIsUsable = opener?.isConnected
        && !opener.closest("[inert]")
        && (!parent || parent.root.contains(opener));
      if (openerIsUsable) {
        focusWithoutScroll(opener);
        return;
      }
      // The opener can legitimately disappear when its job settles while a
      // nested surface is open. Return to a safe control in the surviving
      // parent dialog instead of dropping focus onto the inert page body.
      if (parent) {
        const lastFocused = parent.lastFocused;
        const target = lastFocused?.isConnected
          && parent.root.contains(lastFocused)
          && !lastFocused.closest("[inert]")
          ? lastFocused
          : preferredFocus(parent.root);
        focusWithoutScroll(target);
      }
    };
  }, [active, lockScroll, ref, restoreFocus, trapFocus]);
}

export type DialogBoundaryProps = Omit<DialogBoundaryOptions, "active"> & {
  active?: boolean;
  children: React.ReactNode;
  rootRef?: RefObject<HTMLDivElement | null>;
  className?: string;
  id?: string;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  style?: React.CSSProperties;
};

/** Shared, labelled modal backdrop/panel boundary used by non-host dialogs too. */
export function DialogBoundary({
  active = true,
  onRequestClose,
  initialFocus,
  lockScroll,
  restoreFocus,
  trapFocus,
  escapeToClose,
  backdropDismiss,
  children,
  className,
  id,
  ariaLabelledBy,
  ariaLabel,
  style,
  rootRef,
}: DialogBoundaryProps) {
  const localRef = useRef<HTMLDivElement>(null);
  const ref = rootRef ?? localRef;
  const options: DialogBoundaryOptions = {
    active,
    onRequestClose,
    initialFocus,
    lockScroll,
    restoreFocus,
    trapFocus,
    escapeToClose,
    backdropDismiss,
  };
  useDialogBoundary(ref, options);

  return (
    <div
      ref={ref}
      id={id}
      role="dialog"
      aria-modal="true"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
      tabIndex={-1}
      data-dialog-layer=""
      className={["voom-dialog-boundary", className].filter(Boolean).join(" ")}
      style={{
        top: "var(--voom-visual-viewport-top, 0px)",
        height: "var(--voom-visual-viewport-height, 100dvh)",
        ...style,
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || backdropDismiss === false) return;
        const root = ref.current;
        if (!root) return;
        if (root.querySelector("[data-escape-close='false']")) {
          root.querySelector<HTMLButtonElement>("[data-modal-close]:not([disabled])")?.click();
          return;
        }
        onRequestClose?.();
      }}
    >
      {children}
    </div>
  );
}
