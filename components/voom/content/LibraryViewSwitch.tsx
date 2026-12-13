import Link from "next/link";
import { cx } from "@/lib/voom/cx";
import { LIBRARY_VIEWS, libraryHref, type LibraryView } from "@/lib/voom/library-view";

/**
 * Track A8b: the one Library's view switch (Content list ⇄ Calendar).
 * Plain links rendered on the server from the URL the page received, so the
 * active view is always the one on screen and each view keeps a shareable URL.
 */
export function LibraryViewSwitch({ view }: { view: LibraryView }) {
  return (
    <nav aria-label="Library views" className="mb-5 flex flex-wrap gap-2">
      {LIBRARY_VIEWS.map((entry) => (
        <Link key={entry.id} href={libraryHref(entry.id)} aria-current={view === entry.id ? "page" : undefined}
          className={cx("inline-flex min-h-11 items-center rounded-full border px-4 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]",
            view === entry.id ? "border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand-ink)]" : "border-line bg-surface text-text-2 hover:text-text")}>
          {entry.label}
        </Link>
      ))}
    </nav>
  );
}
