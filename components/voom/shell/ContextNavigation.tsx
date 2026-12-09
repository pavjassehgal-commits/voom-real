"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { navPath } from "@/lib/voom/store";
import { contextualNav, contextualNavId, primaryNavId } from "./nav";
import { cx } from "../ui/primitives";

/** Keep existing tools reachable within their blueprint destination, including on deep links. */
export function ContextNavigation() {
  const pathname = usePathname();
  const items = contextualNav(pathname);
  if (!items.length) return null;
  const active = contextualNavId(pathname);
  return (
    <nav aria-label={primaryNavId(pathname) === "plan" ? "Plan tools" : "Library views"}
      className="mb-5 flex flex-wrap gap-2">
      {items.map((item) => (
        <Link key={item.id} href={item.href ?? navPath(item.id)} aria-current={active === item.id ? "page" : undefined}
          className={cx("inline-flex min-h-11 items-center rounded-full border px-4 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-line)]",
            active === item.id ? "border-[var(--brand-line)] bg-[var(--brand-soft)] text-[var(--brand-ink)]" : "border-line bg-surface text-text-2 hover:text-text")}>
          {item.n}
        </Link>
      ))}
    </nav>
  );
}
