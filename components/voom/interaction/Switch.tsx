"use client";

import { useId, type ReactNode } from "react";
import { cx } from "@/lib/voom/cx";

/** A real checkbox with switch semantics and a spring thumb; the whole row is the target. */
export function Switch({ checked, onChange, label, hint, disabled, hideLabel, className }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
  /** The label is already printed beside the switch. */
  hideLabel?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <label className={cx("voom-switch-row", disabled && "voom-switch-row--off", className)}>
      <span className={hideLabel ? "sr-only" : "min-w-0 flex-1"}>
        <span className="block text-[13.5px] font-semibold text-text">{label}</span>
        {hint ? <span id={`${id}-hint`} className="block text-[12.5px] leading-relaxed text-text-2">{hint}</span> : null}
      </span>
      <input type="checkbox" role="switch" className="voom-switch" checked={checked} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} data-haptic="light" onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}
