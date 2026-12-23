"use client";

import type { ReactNode } from "react";
import { cx } from "@/lib/voom/cx";
import { Icon } from "@/components/voom/icons";
import { useReveal } from "./useReveal";

/** What went wrong and what to do next. A new message nudges once. */
export function ErrorNote({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  const ref = useReveal<HTMLDivElement>(children);
  return (
    <div ref={ref} key={typeof children === "string" ? children : undefined} role="alert" className={cx("voom-m-nudge flex items-start gap-2.5 rounded-[14px] border border-red/35 bg-red/10 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-red", className)}>
      <Icon name="warn" size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">{children}{action ? <div className="mt-2 flex flex-wrap gap-2">{action}</div> : null}</div>
    </div>
  );
}
