"use client";

import { useLayoutEffect, type RefObject } from "react";
import { reducedMotionPreferred } from "@/lib/voom/haptics";

/** Where the last opened card sat on screen, so its preview can grow out of it. */
let origin: { x: number; y: number; width: number; at: number } | null = null;
const FRESH_MS = 1500;

export function rememberOrigin(card: Element | null | undefined) {
  if (!card) return;
  const box = card.getBoundingClientRect();
  origin = { x: box.left + box.width / 2, y: box.top + box.height / 2, width: box.width, at: performance.now() };
}

/** Plays once on mount, compositor-only. Without a recent card it does nothing. */
export function useGrowFromCard(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const from = origin;
    origin = null;
    const node = ref.current;
    if (!node || !from || performance.now() - from.at > FRESH_MS || reducedMotionPreferred() || typeof node.animate !== "function") return;
    const box = node.getBoundingClientRect();
    if (!box.width) return;
    const x = from.x - (box.left + box.width / 2), y = from.y - (box.top + box.height / 2);
    const scale = Math.min(1, Math.max(0.4, from.width / box.width));
    const motion = node.animate(
      [{ transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: 0.2 }, { opacity: 1, offset: 0.45 }, { transform: "none", opacity: 1 }],
      { duration: 340, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    return () => motion.cancel();
  }, [ref]);
}
