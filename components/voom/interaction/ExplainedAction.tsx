"use client";

import { useId, useState } from "react";
import { cx } from "@/lib/voom/cx";
import { Icon } from "@/components/voom/icons";

/**
 * An action that is not available right now. It stays reachable by touch and
 * keyboard, and pressing it says why instead of doing nothing.
 */
export function ExplainedAction({ label, reason, className }: { label: string; reason: string; className?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className={cx("inline-flex min-w-0 max-w-full flex-col items-start gap-1.5", className)}>
      <button type="button" aria-disabled="true" aria-expanded={open} aria-describedby={id} onClick={() => setOpen((value) => !value)} className="voom-explained">
        <Icon name="lock" size={13} />{label}
      </button>
      <span id={id} className={open ? "voom-m-pop voom-explained__why" : "sr-only"}>{reason}</span>
    </span>
  );
}

/** One line beside a disabled primary button. */
export function DisabledReason({ children, className }: { children: string | null | undefined; className?: string }) {
  if (!children) return null;
  return <p role="status" className={cx("flex items-start gap-1.5 text-[12.5px] leading-relaxed text-text-2", className)}><Icon name="info" size={14} className="mt-[3px] shrink-0 text-text-3" /><span className="min-w-0">{children}</span></p>;
}
