import { Icon } from "@/components/voom/icons";
import { cx } from "@/lib/voom/cx";

/**
 * The publishing ladder: draft → approved → scheduled → publishing →
 * published, with the current step marked `aria-current="step"` (UX rule 4).
 * Static and motion-safe; every editor renders it at the top of its body so
 * state and progress are obvious before any button.
 */
export function StateLadder({
  steps,
  current,
  note,
  ariaLabel = "Publishing progress",
}: {
  steps: readonly string[];
  current: number;
  /** Optional amber flag beside the ladder (e.g. "Approval cancelled"). */
  note?: string;
  ariaLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5" role="group" aria-label={ariaLabel}>
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1.5">
        {steps.map((step, index) => {
          const done = index < current;
          const active = index === current;
          return (
            <li key={step} className="flex items-center gap-1" aria-current={active ? "step" : undefined}>
              <span
                className={cx(
                  "grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full text-[10px] font-bold",
                  done
                    ? "bg-[var(--green-soft)] text-[var(--green)]"
                    : active
                      ? "bg-[var(--brand)] text-white shadow-[0_0_0_3px_var(--brand-soft)]"
                      : "border border-line bg-surface-2 text-text-3",
                )}
              >
                {done ? <Icon name="check" size={11} /> : index + 1}
              </span>
              <span
                className={cx(
                  "text-[11.5px] font-semibold",
                  active ? "text-text" : done ? "text-[var(--green)]" : "text-text-3",
                )}
              >
                {step}
              </span>
              {index < steps.length - 1 ? (
                <span aria-hidden="true" className={cx("mx-0.5 h-px w-3.5", done ? "bg-[var(--green)]/50" : "bg-line-2")} />
              ) : null}
            </li>
          );
        })}
      </ol>
      {note ? (
        <span className="rounded-full bg-[var(--amber-soft)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--amber)]">{note}</span>
      ) : null}
    </div>
  );
}
