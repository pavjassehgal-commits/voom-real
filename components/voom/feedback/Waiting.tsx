'use client';

import { useEffect, useState } from 'react';
import { cx } from '@/lib/voom/cx';

/**
 * Phase 4B B3 — one waiting experience for every VOOM surface that makes a
 * customer wait (UX rules 3/8): honest rotating copy with a live dot, a
 * shimmer skeleton, and a soft blur veil. NEVER invent percentages, progress
 * bars or completion times — only genuine state words, and the announced
 * accessible text stays stable so screen readers are not re-read every cycle.
 */
export const WAITING_MESSAGE_SETS = {
  generic: ['MARA is on it…', 'Reading the details…', 'Working on it…', 'Finishing up…'],
  image: ['MARA is painting your picture…', 'Composing the image…', 'Matching your brand look…', 'Adding the finishing touches…'],
  copy: ['MARA is writing…', 'Drafting caption ideas…', 'Matching your brand voice…', 'Polishing the wording…'],
  save: ['Saving your changes…', 'Keeping your draft up to date…'],
  schedule: ['Scheduling safely…', 'Confirming the details…'],
  plan: ['MARA is planning your week…', 'Balancing your channels…', 'Drafting post ideas…'],
} as const;

export type WaitingSet = keyof typeof WAITING_MESSAGE_SETS;

export function WaitingMessage({ set = 'generic', messages, announce, className }: {
  set?: WaitingSet;
  /** Phase-specific copy (e.g. GenerationPanel's real job phases). */
  messages?: readonly string[];
  /** Stable announcement; defaults to the first message. */
  announce?: string;
  className?: string;
}) {
  const list = messages && messages.length ? messages : WAITING_MESSAGE_SETS[set];
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (list.length < 2) return;
    const id = window.setInterval(() => setIndex(current => (current + 1) % list.length), 2600);
    return () => window.clearInterval(id);
  }, [list.length]);
  return (
    <p role="status" aria-live="polite" className={cx('flex items-center gap-2 text-[12.5px] leading-relaxed text-text-2', className)}>
      <span className="sr-only">{announce ?? list[0]}</span>
      <span aria-hidden className="flex min-w-0 items-center gap-2">
        <span className="voom-busy-dot h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--brand)]" />
        <span className="truncate">{list[index % list.length]}</span>
      </span>
    </p>
  );
}

/** Neutral placeholder geometry for content that is genuinely loading — no invented numbers, names or dates. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cx('voom-shimmer rounded-[10px] bg-surface-2 ring-1 ring-line', className)} />;
}

/**
 * Soft blur veil for a busy region (e.g. the preview while MARA renders).
 * `pointer-events-none` so it never blocks scrolling, copying or the controls
 * that remain enabled around it.
 */
export function BusyVeil({ set, messages, className }: { set?: WaitingSet; messages?: readonly string[]; className?: string }) {
  return (
    <div aria-busy="true" className={cx('pointer-events-none absolute inset-0 z-10 grid place-items-center bg-surface/70 p-3 backdrop-blur-[3px]', className)}>
      <WaitingMessage
        set={set}
        messages={messages}
        className="max-w-full rounded-full border border-line bg-surface px-3 py-1.5 shadow-[0_8px_20px_-16px_rgba(32,42,68,0.5)]"
      />
    </div>
  );
}
