"use client";

import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { useModal } from "@/lib/voom/modal";
import { DialogBoundary } from "@/lib/voom/dialog-boundary";
import { Icon } from "../icons";
import { IconBtn, cx } from "./primitives";

/** The id ModalHead gives its title, so the dialog is announced by name. */
const ModalTitleId = createContext<string | undefined>(undefined);

/**
 * The single host every Voom dialog renders into. Shared behavior lives in
 * DialogBoundary so Plan sheets and navigation drawers use the same focus,
 * background-isolation, viewport and nested-scroll rules.
 */
export function ModalHost() {
  const { content, close } = useModal();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!content || !dialog) return;
    if (!document.getElementById(titleId)) {
      const heading = dialog.querySelector<HTMLElement>("h1, h2, h3");
      if (heading) dialog.setAttribute("aria-labelledby", heading.id || (heading.id = `${titleId}-h`));
    } else dialog.setAttribute("aria-labelledby", titleId);
    // The boundary focuses a safe close/heading control on open. If one modal
    // replaces another in the same host, move focus into the new content too.
    const closeButton = dialog.querySelector<HTMLElement>("[data-modal-close]:not([disabled])");
    const target = closeButton ?? dialog.querySelector<HTMLElement>("[data-dialog-initial-focus]") ?? dialog;
    target.focus({ preventScroll: true });
  }, [content, titleId]);

  if (!content) return null;
  return (
    <DialogBoundary
      rootRef={dialogRef}
      ariaLabelledBy={titleId}
      initialFocus={(root) => root.querySelector<HTMLElement>("[data-modal-close]") ?? root.querySelector<HTMLElement>("[data-dialog-initial-focus]") ?? root}
      onRequestClose={close}
      className="voom-portal voom-m-backdrop fixed inset-0 z-[100] grid place-items-center bg-[rgba(10,14,13,0.52)] p-4 outline-none backdrop-blur-[6px] sm:p-5"
    >
      <ModalTitleId.Provider value={titleId}>{content}</ModalTitleId.Provider>
    </DialogBoundary>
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
      className="voom-dialog-shell max-h-[calc(var(--voom-visual-viewport-height,100dvh)-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] w-full min-w-0 overflow-y-auto overscroll-contain rounded-[20px] border border-line bg-surface shadow-[var(--shadow-lg)]"
      data-page-scroll-lock-scrollable=""
      style={{ maxWidth: maxWidth ?? (wide ? 640 : 480) }}
      data-escape-close={escapeToClose ? undefined : "false"}
    >
      {children}
    </div>
  );
}

export function ModalHead({ title, sub, onClose, className, titleClassName, subClassName }: {
  title: ReactNode;
  sub?: ReactNode;
  onClose: () => void;
  className?: string;
  titleClassName?: string;
  subClassName?: string;
}) {
  const titleId = useContext(ModalTitleId);
  // Sticky inside the shell's scroll area: context (title, state tags, close)
  // stays reachable while a long editor body scrolls beneath it.
  return (
    // Opaque and theme-aware: body copy scrolling beneath a sticky head must
    // never bleed through the title and state tags, in light or dark.
    <div className={cx("sticky top-0 z-10 flex min-w-0 items-start justify-between gap-3 border-b border-line/60 bg-[var(--surface-solid)] px-4 pb-3 pt-4 sm:gap-4 sm:px-6 sm:pt-6", className)}>
      <div className="min-w-0">
        <h2 id={titleId} className={cx("break-words font-display text-[18px] font-semibold tracking-tight", titleClassName)}>{title}</h2>
        {sub && <p className={cx("mt-1 text-[13px] leading-relaxed text-text-2", subClassName)}>{sub}</p>}
      </div>
      <IconBtn onClick={onClose} aria-label="Close" data-modal-close="" className="!h-11 !w-11 shrink-0 rounded-[9px] border border-line bg-surface-2 sm:!h-9 sm:!w-9">
        <Icon name="x" size={14} />
      </IconBtn>
    </div>
  );
}

export function ModalBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("min-w-0 px-4 py-4 sm:px-6", className)}>{children}</div>;
}

/**
 * Sticky action bar: the primary actions stay on screen while the body scrolls
 * (UX rule 6). Opaque so content never shows through under the buttons.
 */
export function ModalFoot({ className, children }: { className?: string; children: ReactNode }) {
  // Opaque, theme-aware siblings of surface / surface-2: content would show
  // through a sticky bar otherwise. Tokens follow light and dark with the shell.
  return <div className={cx("sticky bottom-0 z-10 flex min-w-0 flex-col items-stretch justify-end gap-2.5 border-t border-line bg-[var(--surface-2-solid)] px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4 shadow-[0_-8px_20px_-18px_rgba(32,42,68,0.45)] sm:flex-row sm:flex-wrap sm:items-center sm:px-6 sm:pb-4", className)}>{children}</div>;
}
