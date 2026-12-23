"use client";

import { useLayoutEffect, useRef } from "react";

/**
 * Dialogs put their messages at the top, but the action that caused one may sit
 * far below. When a message appears out of sight inside a dialog, bring it into
 * view. Messages already visible, and messages on ordinary pages, never move.
 */
export function useReveal<T extends HTMLElement>(message: unknown) {
  const ref = useRef<T | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !message || !node.closest('[role="dialog"]')) return;
    let scroller = node.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    if (!scroller) return;
    const box = node.getBoundingClientRect(), view = scroller.getBoundingClientRect();
    // Sticky title and action bars overlap the scroller, so ask what is really on top.
    const covered = (y: number) => !node.contains(document.elementFromPoint(box.left + box.width / 2, y));
    if (!covered(box.top + 3) && !covered(box.bottom - 3)) return;
    const still = document.documentElement.dataset.motion === "reduce" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + (box.top + box.bottom) / 2 - (view.top + view.bottom) / 2), behavior: still ? "auto" : "smooth" });
  }, [message]);
  return ref;
}
