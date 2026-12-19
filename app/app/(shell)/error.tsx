"use client";

import { useEffect } from "react";
import Link from "next/link";

export default function ShellError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[shell-error]", error?.digest ?? "unhandled");
  }, [error]);

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 items-center justify-center py-12">
      <div className="voom-card w-full p-6 text-center sm:p-8" role="alert">
        <h1 className="text-[19px] font-bold tracking-[-0.02em] text-text">This page couldn&apos;t load</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-text-2">
          Nothing was changed or published. Try again, or jump back to another workspace section from the menu.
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
            Go to Home
          </Link>
        </div>
      </div>
    </div>
  );
}
