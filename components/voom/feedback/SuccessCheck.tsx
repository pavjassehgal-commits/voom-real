import { cx } from "@/lib/voom/cx";

/**
 * Animated success checkmark for milestone confirmations (UX rule 8).
 * The ring pops and the tick draws once; `prefers-reduced-motion` and
 * Settings → Motion (data-motion="reduce") render it as a static check.
 */
export function SuccessCheck({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={cx("voom-success-check shrink-0", className)}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="10.25" stroke="currentColor" strokeWidth="1.6" opacity="0.35" />
      <path
        className="voom-success-check__mark"
        d="M7.2 12.4 10.4 15.6 16.8 8.9"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
