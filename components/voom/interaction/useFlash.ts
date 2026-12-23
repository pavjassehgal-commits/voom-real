"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Remembers which action the server just confirmed, for a moment, so its
 * button can show a checkmark. Call `flash(key)` only after a confirmed
 * response, never when the request is sent.
 */
export function useFlash<K extends string>(ms = 1800): [K | null, (key: K) => void] {
  const [key, setKey] = useState<K | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const flash = useCallback((next: K) => {
    if (timer.current) clearTimeout(timer.current);
    setKey(next);
    timer.current = setTimeout(() => setKey(null), ms);
  }, [ms]);
  return [key, flash];
}
