"use client";

import { useId, useRef, type ReactNode } from "react";
import { cx } from "@/lib/voom/cx";
import { formatCreditCost } from "@/lib/billing/credits";
import { ActionGlyph } from "./ActionGlyph";
import { useHoldToConfirm } from "./useHoldToConfirm";

export type HoldTone = "paid" | "paid-quiet" | "danger";

/**
 * Press and hold to confirm: paid generation and destructive actions.
 *
 * The exact credit cost is always part of the visible label. Completing the
 * hold hands over to `busy`; success is announced by the caller only after the
 * server has confirmed it.
 */
export function HoldButton({ children, cost, onConfirm, tone = "paid", busy = false, busyLabel = "Working…", disabled = false, hint, block, className }: {
  children: ReactNode;
  /** Credits this action uses. Comes from lib/billing/credits, never a literal. */
  cost?: number;
  onConfirm: () => unknown;
  tone?: HoldTone;
  busy?: boolean;
  busyLabel?: string;
  disabled?: boolean;
  /** Replaces "Hold to confirm" while the button is at rest. */
  hint?: string;
  block?: boolean;
  className?: string;
}) {
  const id = useId();
  const own = useRef<HTMLButtonElement | null>(null);
  const { phase, handlers } = useHoldToConfirm({ target: own, blocked: disabled || busy, onConfirm });
  const caption = busy ? "Waiting for Voom to confirm"
    : phase === "holding" ? "Keep holding"
    : phase === "released" ? cost ? "Let go early. Nothing was charged" : "Let go early. Nothing changed"
    : phase === "armed" ? "Press once more to confirm"
    : phase === "fired" ? "Sending your request"
    : hint ?? "Hold to confirm";
  return (
    <button
      type="button"
      ref={own}
      disabled={disabled || busy}
      data-hold={phase}
      data-busy={busy || undefined}
      aria-busy={busy || undefined}
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-caption`}
      className={cx("voom-hold", `voom-hold--${tone}`, block && "w-full", className)}
      {...handlers}
    >
      <span className="voom-hold__fill" aria-hidden="true" />
      <span className="voom-hold__text">
        <span id={`${id}-label`} className="voom-hold__label">
          {busy ? <><ActionGlyph phase="busy" />{busyLabel}</> : <><span className="voom-hold__what">{children}{cost ? " · " : null}</span>{cost ? <span className="voom-hold__cost">{formatCreditCost(cost)}</span> : null}</>}
        </span>
        <span id={`${id}-caption`} className="voom-hold__caption" aria-live="polite">{caption}</span>
      </span>
    </button>
  );
}
