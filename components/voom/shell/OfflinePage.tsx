"use client";

import { useEffect } from "react";

/** Registers the offline page (public/sw.js). Without support, or if it fails, Voom works exactly as before. */
export function OfflinePage() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/app/", updateViaCache: "none" }).catch(() => undefined);
  }, []);
  return null;
}
