"use client";

import { useEffect } from "react";
import Link from "next/link";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[app-error]", error?.digest ?? "unhandled");
  }, [error]);

  return (
    <div className="voom-shell flex min-h-dvh items-center justify-center bg-bg px-4 py-12 text-text">
      <div className="voom-card w-full max-w-md p-6 text-center sm:p-8" role="alert">
        <h1 className="text-[20px] font-bold tracking-[-0.02em] text-text">Something went wrong</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-text-2">
          Voom hit an unexpected error loading this page. Your saved content and schedules are safe.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2.5">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex h-10 items-center justify-center rounded-[12px] bg-[var(--brand)] px-4 text-[13.5px] font-semibold text-white transition hover:opacity-90"
          >
            Try again
          </button>
          <Link
            href="/app/home"
            className="inline-flex h-10 items-center justify-center rounded-[12px] border border-line bg-surface px-4 text-[13.5px] font-semibold text-text transition hover:bg-surface-2"
          >
            Back to Home
          </Link>
        </div>
      </div>
    </div>
  );
}
