"use client";

import { useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { cx } from "@/lib/voom/cx";
import { Icon } from "@/components/voom/icons";
import { ActionGlyph } from "./ActionGlyph";
import { useHoldToConfirm } from "./useHoldToConfirm";

/** How much of the track must be covered at release. */
const CONFIRM_AT = 0.92;

/**
 * Slide to confirm: used only where an action publishes immediately.
 *
 * The owner can slide back any time before letting go. Keyboard users hold
 * Enter or Space on the handle; assistive technology confirms with two
 * separate activations. It returns to rest unless the caller reports busy.
 */
export function SlideToConfirm({ children, onConfirm, busy = false, busyLabel = "Sending…", disabled = false, className }: {
  children: string;
  onConfirm: () => unknown;
  busy?: boolean;
  busyLabel?: string;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  const track = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; travel: number; progress: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const blocked = disabled || busy;
  const { phase, handlers, fire } = useHoldToConfirm<HTMLElement>({ target: track, blocked, onConfirm, pointer: false });
  const slid = useRef(false);

  const paint = (value: number) => track.current?.style.setProperty("--hold", String(value));
  useEffect(() => { if (blocked) { drag.current = null; track.current?.style.setProperty("--hold", "0"); } }, [blocked]);

  function finish(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    paint(0);
    if (commit && state.progress >= CONFIRM_AT && !blocked) fire();
  }

  const caption = busy ? busyLabel : phase === "armed" ? "Press once more to confirm" : phase === "holding" ? "Keep holding" : children;
  return (
    <div ref={track} className={cx("voom-slide", className)} data-dragging={dragging || undefined} data-busy={busy || undefined} data-disabled={disabled || undefined} data-hold={phase}>
      <span className="voom-slide__fill" aria-hidden="true" />
      <span className="voom-slide__label" aria-hidden="true">{busy ? <ActionGlyph phase="busy" /> : null}{caption}</span>
      <button
        type="button"
        className="voom-slide__thumb"
        disabled={blocked}
        aria-label={busy ? busyLabel : children}
        aria-describedby={`${id}-help`}
        aria-busy={busy || undefined}
        {...handlers}
        onPointerDown={(event) => {
          if (blocked || event.button !== 0 || !event.isPrimary || !track.current) return;
          slid.current = true;
          // Throws when the finger has already lifted; the drag then simply never starts.
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* handled by pointerup */ }
          drag.current = { x: event.clientX, travel: Math.max(1, track.current.clientWidth - event.currentTarget.offsetWidth - 8), progress: 0 };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const state = drag.current;
          if (!state) return;
          state.progress = Math.min(1, Math.max(0, (event.clientX - state.x) / state.travel));
          paint(state.progress);
        }}
        onPointerUp={(event) => finish(event, true)}
        onPointerCancel={(event) => { slid.current = false; finish(event, false); }}
        onClick={(event) => { if (slid.current) { slid.current = false; event.preventDefault(); return; } handlers.onClick(event); }}
      >
        <Icon name="arrow" size={18} />
      </button>
      <span id={`${id}-help`} className="sr-only" aria-live="polite">{phase === "armed" ? "Press once more to confirm." : "Slide to the end, or hold Enter, to confirm."}</span>
    </div>
  );
}
