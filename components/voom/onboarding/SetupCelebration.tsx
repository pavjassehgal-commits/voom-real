'use client';

import { useEffect } from 'react';
import { Icon } from '@/components/voom/icons';
import { SuccessCheck } from '@/components/voom/feedback/SuccessCheck';
import { successChime } from '@/lib/voom/sound';
import { beginHapticGesture, haptic } from '@/lib/voom/haptics';

/**
 * Workspace-ready completion moment for setup (B2 / UX rule 8): the animated
 * check draws in, the optional confirmation chime plays, and the owner gets
 * one clear next action. Presentational only — the owning screen owns the
 * redirect, so this component never navigates on its own.
 */
export function SetupCelebration({ onOpen }: { onOpen: () => void }) {
  useEffect(() => {
    successChime();
    haptic('success', beginHapticGesture());
  }, []);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-bg/70 p-4 backdrop-blur-[6px]" role="dialog" aria-modal="true" aria-label="Setup complete">
      <div className="voom-celebrate w-full max-w-[480px] rounded-[24px] border border-line bg-surface p-6 text-center shadow-[var(--shadow-lg)] sm:p-7">
        <SuccessCheck size={56} className="mx-auto" />
        <h2 className="mt-4 font-display text-[22px] font-semibold tracking-tight">Your first week is ready</h2>
        <p className="mt-2 text-sm leading-relaxed text-text-2">
          MARA drafted real post ideas from your answers. Nothing is approved, scheduled or published yet —
          you review and approve everything in your Plan.
        </p>
        <ul className="mx-auto mt-4 w-fit space-y-1.5 text-left text-[13.5px] text-text-2">
          <li className="flex items-center gap-2"><Icon name="check" size={14} className="text-[var(--green)]" />Your setup is saved to your workspace</li>
          <li className="flex items-center gap-2"><Icon name="check" size={14} className="text-[var(--green)]" />First-week posts are drafted, not published</li>
          <li className="flex items-center gap-2"><Icon name="check" size={14} className="text-[var(--green)]" />You can change any idea before it goes out</li>
        </ul>
        <button
          type="button"
          autoFocus
          onClick={onOpen}
          className="voom-create-btn mt-6 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full px-6 font-semibold text-white transition hover:brightness-[1.04] focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Open my Plan <Icon name="arrow" size={15} />
        </button>
      </div>
    </div>
  );
}
