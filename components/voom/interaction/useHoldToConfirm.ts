"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import { beginHapticGesture, haptic, type HapticGesture } from "@/lib/voom/haptics";

/** Long enough to be deliberate, short enough not to be a chore. */
export const HOLD_MS = 900;
/** An assistive-technology activation must be repeated, but not as one double activation. */
const ARM_MIN_GAP_MS = 350;
const ARM_TTL_MS = 8000;
/** How far a finger may drift off the control before the hold is abandoned. */
const SLOP_PX = 18;
const FLASH_MS = 520;

/**
 * idle      nothing pressed
 * holding   progress is filling; letting go cancels
 * released  let go early: nothing happened, and the control says so
 * armed     a screen reader or switch pressed it once; a second press confirms
 * fired     the hold completed and the request was handed to the caller. This
 *           never means the work succeeded: only the caller knows that.
 */
export type HoldPhase = "idle" | "holding" | "released" | "armed" | "fired";

/**
 * One deliberate-confirmation gesture shared by HoldButton and SlideToConfirm.
 *
 * Progress is written to `--hold` on the element from a clock, not from a CSS
 * animation, so reduced-motion rules that shorten animations can never shorten
 * the hold itself. onConfirm runs at most once per press.
 */
export function useHoldToConfirm<T extends HTMLElement>({ target, blocked, onConfirm, pointer = true }: {
  target: RefObject<T | null>;
  blocked: boolean;
  onConfirm: () => unknown;
  /** SlideToConfirm owns pointer input itself and uses only keyboard and assistive activation. */
  pointer?: boolean;
}) {
  const [phase, setPhase] = useState<HoldPhase>("idle");
  const latest = useRef({ blocked, onConfirm });
  useLayoutEffect(() => { latest.current = { blocked, onConfirm }; });

  const frame = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holding = useRef(false);
  const heldFrom = useRef(0);
  const armedAt = useRef(0);
  /** A real press just happened, so the click that follows it is not an activation. */
  const pressed = useRef(false);
  const gesture = useRef<HapticGesture>(null);

  const paint = useCallback((value: number) => target.current?.style.setProperty("--hold", String(value)), [target]);
  const settle = useCallback((next: HoldPhase, after: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setPhase((current) => current === next ? "idle" : current), after);
  }, []);

  const fire = useCallback(() => {
    if (latest.current.blocked) return;
    armedAt.current = 0;
    haptic("light", gesture.current);
    setPhase("fired");
    settle("fired", FLASH_MS);
    void latest.current.onConfirm();
  }, [settle]);

  const cancel = useCallback((announce = true) => {
    if (!holding.current) return;
    holding.current = false;
    cancelAnimationFrame(frame.current);
    paint(0);
    setPhase(announce ? "released" : "idle");
    if (announce) settle("released", 2600);
  }, [paint, settle]);

  const start = useCallback(() => {
    if (holding.current || latest.current.blocked) return;
    holding.current = true;
    heldFrom.current = performance.now();
    if (timer.current) clearTimeout(timer.current);
    setPhase("holding");
    const step = () => {
      if (!holding.current) return;
      if (latest.current.blocked) return cancel(false);
      const progress = Math.min(1, (performance.now() - heldFrom.current) / HOLD_MS);
      paint(progress);
      if (progress < 1) { frame.current = requestAnimationFrame(step); return; }
      holding.current = false;
      fire();
      // The fill drains once the caller's own busy state has taken over.
      setTimeout(() => paint(0), FLASH_MS);
    };
    frame.current = requestAnimationFrame(step);
  }, [cancel, fire, paint]);

  useEffect(() => {
    const stop = () => cancel(false);
    const hidden = () => { if (document.hidden) cancel(false); };
    // The control may be replaced or disabled mid-press and never see its click.
    let clear: ReturnType<typeof setTimeout> | undefined;
    const pressing = () => clearTimeout(clear);
    const lifted = () => { clearTimeout(clear); clear = setTimeout(() => { pressed.current = false; }, 500); };
    window.addEventListener("pointerdown", pressing, true);
    window.addEventListener("pointerup", lifted, true);
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pointerdown", pressing, true);
      window.removeEventListener("pointerup", lifted, true);
      clearTimeout(clear);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", hidden);
      holding.current = false;
      cancelAnimationFrame(frame.current);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [cancel]);

  const pointerHandlers = pointer ? {
    onPointerDown: (event: PointerEvent<T>) => {
      if (event.button !== 0 || !event.isPrimary) return;
      pressed.current = true;
      gesture.current = beginHapticGesture(event);
      start();
    },
    onPointerMove: (event: PointerEvent<T>) => {
      if (!holding.current) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left - SLOP_PX || event.clientX > box.right + SLOP_PX || event.clientY < box.top - SLOP_PX || event.clientY > box.bottom + SLOP_PX) cancel();
    },
    onPointerUp: () => cancel(),
    // Scrolling the page with a finger that started here arrives as a cancel.
    onPointerCancel: () => { pressed.current = false; cancel(false); },
    onPointerLeave: (event: PointerEvent<T>) => { if (event.pointerType === "mouse") cancel(); },
    onContextMenu: (event: MouseEvent<T>) => { if (holding.current || pressed.current) event.preventDefault(); },
  } : {};

  const handlers = {
    ...pointerHandlers,
    onKeyDown: (event: KeyboardEvent<T>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (event.repeat) return;
      gesture.current = beginHapticGesture(event);
      start();
    },
    onKeyUp: (event: KeyboardEvent<T>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      cancel();
    },
    onBlur: () => cancel(false),
    onClick: (event: MouseEvent<T>) => {
      event.preventDefault();
      if (pressed.current) { pressed.current = false; return; }
      // Only screen readers, switches and voice control click without pressing.
      // They cannot hold, so they confirm with a second, separate activation.
      if (latest.current.blocked || holding.current) return;
      gesture.current = beginHapticGesture(event);
      const now = performance.now();
      const since = armedAt.current ? now - armedAt.current : Infinity;
      if (since < ARM_MIN_GAP_MS) return;
      if (since < ARM_TTL_MS) return fire();
      armedAt.current = now;
      setPhase("armed");
      settle("armed", ARM_TTL_MS);
    },
  };

  return { phase, handlers, fire };
}
