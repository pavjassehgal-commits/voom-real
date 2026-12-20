"use client";

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { useModal } from "@/lib/voom/modal";
import { focusableWithin, isPlainEscape, nextFocusIndex } from "@/lib/voom/focus-trap";
import { acquirePageScrollLock } from "@/lib/voom/scroll-lock";
import { Icon } from "../icons";
import { IconBtn, cx } from "./primitives";

/** The id ModalHead gives its title, so the dialog is announced by name. */
const ModalTitleId = createContext<string | undefined>(undefined);

/**
 * The single host every Voom dialog renders into. It is announced as a modal
 * dialog, moves focus inside on open, keeps Tab / Shift+Tab inside, returns
 * focus to whatever opened it, and closes on Escape — except in dialogs whose
 * ModalShell opts out (the content editors, where Escape could lose unsaved
 * work). Escape presses the dialog's own × button when it has one, so it
 * closes exactly the way that button already does; otherwise it closes like a
 * backdrop click. Backdrop behaviour itself is unchanged.
 */
export function ModalHost() {
  const { content, close } = useModal();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const isOpen = Boolean(content);

  // Lock both viewport scrolling surfaces before paint while a dialog is open.
  // The shared lock is reference-counted so nested editors cannot unlock one another.
  useLayoutEffect(() => {
    if (!isOpen) return;
    return acquirePageScrollLock();
  }, [isOpen]);

  // Remember the opener before focus moves, and give it back on close.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [isOpen]);

  // Move focus inside whenever new dialog content appears (unless it already has focus).
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!content || !dialog) return;
    if (!document.getElementById(titleId)) {
      const heading = dialog.querySelector<HTMLElement>("h1, h2, h3");
      if (heading) dialog.setAttribute("aria-labelledby", heading.id || (heading.id = `${titleId}-h`));
    } else dialog.setAttribute("aria-labelledby", titleId);
    if (dialog.contains(document.activeElement)) return;
    const focusables = focusableWithin(dialog);
    const field = focusables.find((el) => el.matches("input, textarea, select, [contenteditable='true']"));
    (field ?? focusables.find((el) => !el.hasAttribute("data-modal-close")) ?? focusables[0] ?? dialog).focus({ preventScroll: true });
  }, [content, titleId]);

  useEffect(() => {
    if (!isOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (event.key === "Tab") {
        // Only the edges are handled, so native Tab inside a field (date-input
        // segments, rich text) keeps working; focus never leaves the dialog.
        const focusables = focusableWithin(dialog);
        const current = focusables.indexOf(document.activeElement as HTMLElement);
        const outside = !dialog.contains(document.activeElement) || document.activeElement === dialog;
        const atEdge = current === (event.shiftKey ? 0 : focusables.length - 1);
        if (!outside && !atEdge) return;
        event.preventDefault();
        const index = outside ? nextFocusIndex(-1, focusables.length, event.shiftKey) : nextFocusIndex(current, focusables.length, event.shiftKey);
        (index < 0 ? dialog : focusables[index]).focus();
        return;
      }
      if (!isPlainEscape(event)) return;
      if (dialog.querySelector("[data-escape-close='false']")) return;
      event.preventDefault();
      const closeButton = dialog.querySelector<HTMLButtonElement>("[data-modal-close]:not([disabled])");
      if (closeButton) closeButton.click();
      else close();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, close]);

  if (!content) return null;
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="voom-portal voom-m-backdrop fixed inset-0 z-[100] grid place-items-center bg-[rgba(10,14,13,0.52)] p-4 outline-none backdrop-blur-[6px] sm:p-5"
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const dialog = dialogRef.current;
        if (dialog?.querySelector("[data-escape-close='false']")) {
          const closeButton = dialog.querySelector<HTMLButtonElement>("[data-modal-close]:not([disabled])");
          if (closeButton) closeButton.click();
          // Never force-close a guarded editor when its close button is disabled or absent (e.g. mid-save/upload).
          return;
        }
        close();
      }}
    >
      <ModalTitleId.Provider value={titleId}>{content}</ModalTitleId.Provider>
    </div>
  );
}

export function ModalShell({
  wide,
  maxWidth,
  escapeToClose = true,
  children,
}: {
  wide?: boolean;
  maxWidth?: number;
  /** False for content editors: Escape must never discard unsaved work. */
  escapeToClose?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="max-h-[88dvh] w-full overflow-y-auto overscroll-contain rounded-[20px] border border-line bg-surface shadow-[var(--shadow-lg)]"
      data-page-scroll-lock-scrollable=""
      style={{ maxWidth: maxWidth ?? (wide ? 640 : 480) }}
      data-escape-close={escapeToClose ? undefined : "false"}
    >
      {children}
    </div>
  );
}

export function ModalHead({ title, sub, onClose }: { title: ReactNode; sub?: ReactNode; onClose: () => void }) {
  const titleId = useContext(ModalTitleId);
  // Sticky inside the shell's scroll area: context (title, state tags, close)
  // stays reachable while a long editor body scrolls beneath it.
  return (
    // Opaque and theme-aware: body copy scrolling beneath a sticky head must
    // never bleed through the title and state tags, in light or dark.
    <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-line/60 bg-[var(--surface-solid)] px-6 pb-3 pt-6">
      <div className="min-w-0">
        <h2 id={titleId} className="font-display text-[18px] font-semibold tracking-tight">{title}</h2>
        {sub && <p className="mt-1 text-[13px] leading-relaxed text-text-2">{sub}</p>}
      </div>
      <IconBtn onClick={onClose} aria-label="Close" data-modal-close="" className="!h-8 !w-8 rounded-[9px] border border-line bg-surface-2">
        <Icon name="x" size={14} />
      </IconBtn>
    </div>
  );
}

export function ModalBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("px-6 py-4", className)}>{children}</div>;
}

/**
 * Sticky action bar: the primary actions stay on screen while the body scrolls
 * (UX rule 6). Opaque so content never shows through under the buttons.
 */
export function ModalFoot({ className, children }: { className?: string; children: ReactNode }) {
  // Opaque, theme-aware siblings of surface / surface-2: content would show
  // through a sticky bar otherwise. Tokens follow light and dark with the shell.
  return <div className={cx("sticky bottom-0 z-10 flex flex-col items-stretch justify-end gap-2.5 border-t border-line bg-[var(--surface-2-solid)] px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4 shadow-[0_-8px_20px_-18px_rgba(32,42,68,0.45)] sm:flex-row sm:flex-wrap sm:items-center sm:px-6 sm:pb-4", className)}>{children}</div>;
}
