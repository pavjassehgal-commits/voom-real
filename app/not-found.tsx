import Link from "next/link";

export default function NotFound() {
  return (
    <main className="voom-public flex min-h-dvh items-center justify-center bg-bg px-4 py-12 text-text">
      <div className="w-full max-w-md rounded-[22px] border border-line bg-surface p-6 text-center shadow-[var(--shadow)] sm:p-8">
        <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[var(--brand-ink)]">404</p>
        <h1 className="mt-2 text-[22px] font-bold tracking-[-0.03em] text-text">Page not found</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-text-2">
          The page you&apos;re looking for doesn&apos;t exist or may have moved.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2.5">
          <Link
            href="/app/home"
            className="inline-flex h-10 items-center justify-center rounded-[12px] bg-[var(--brand)] px-4 text-[13.5px] font-semibold text-white transition hover:opacity-90"
          >
            Open workspace
          </Link>
          <Link
            href="/"
            className="inline-flex h-10 items-center justify-center rounded-[12px] border border-line bg-surface px-4 text-[13.5px] font-semibold text-text transition hover:bg-surface-2"
          >
            Go to homepage
          </Link>
        </div>
      </div>
    </main>
  );
}
