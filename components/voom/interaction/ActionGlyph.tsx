import { cx } from "@/lib/voom/cx";

export type ActionPhase = "idle" | "busy" | "done";

/**
 * One mark that turns from a spinner into a drawn checkmark. `done` may only
 * be passed once the server has confirmed the change.
 */
export function ActionGlyph({ phase, size = 16, className }: { phase: ActionPhase; size?: number; className?: string }) {
  if (phase === "idle") return null;
  return (
    <svg className={cx("voom-glyph shrink-0", `voom-glyph--${phase}`, className)} data-action-glyph={phase} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <circle className="voom-glyph__ring" cx="12" cy="12" r="9.5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path className="voom-glyph__tick" d="M7.4 12.4 10.6 15.6 16.6 9" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
