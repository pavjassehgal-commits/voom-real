'use client';

import { failureText } from "@/lib/voom/failure-text";
import {useCallback, useEffect, useRef, useState} from 'react';
import {BTN, FORM} from '@/components/voom/redesign/ui';
import {cx} from '@/lib/voom/cx';
import {ActionGlyph} from '@/components/voom/interaction/ActionGlyph';
import {formatLocalDate} from '@/lib/voom/timezone';
import {WEEKLY_NOTE_LIMIT, type PlanWeeklyNote as Note} from '@/lib/voom/workflow/weekly-note';

export type PlanWeeklyNoteStatus = 'loading' | 'ready' | 'unsaved' | 'error';

export function PlanWeeklyNote({ownerId, week, initial = null, onReady, onStatusChange}: {
  ownerId: string;
  week: string;
  initial?: Note | null;
  onReady: (week: string | null) => void;
  onStatusChange?: (status: PlanWeeklyNoteStatus) => void;
}) {
  const firstRead = initial?.ownerId === ownerId && initial.week === week ? initial : null;
  const [saved, setSaved] = useState<Note | null>(firstRead);
  const [note, setNote] = useState(firstRead?.note ?? '');
  const [busy, setBusy] = useState(!firstRead);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [expanded, setExpanded] = useState(false);
  const alive = useRef(false);
  const dirty = saved !== null && note !== saved.note;
  const load = useCallback(async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/plan/weekly-note', {cache: 'no-store', headers: {'X-VOOM-Owner': ownerId}});
      const body = await response.json();
      if (!alive.current) return;
      if (!response.ok || body.ownerId !== ownerId) throw new Error(body.error ?? 'The weekly note could not load.');
      setSaved(body); setNote(body.note); setExpanded(false);
    } catch (reason) {
      if (alive.current) { setError(failureText(reason, 'The weekly note could not load.')); setExpanded(true); }
    } finally { if (alive.current) setBusy(false); }
  }, [ownerId]);
  useEffect(() => {
    alive.current = true;
    if (firstRead) return () => {alive.current = false;};
    const timer = window.setTimeout(() => {void load();}, 0);
    return () => {alive.current = false; window.clearTimeout(timer);};
  }, [load, firstRead]);
  useEffect(() => {onReady(saved && !dirty && !busy && !error ? saved.week : null);}, [saved, dirty, busy, error, onReady]);
  useEffect(() => {
    onStatusChange?.(busy ? 'loading' : dirty ? 'unsaved' : error ? 'error' : saved ? 'ready' : 'loading');
  }, [busy, dirty, error, saved, onStatusChange]);

  async function save() {
    if (!saved || busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/plan/weekly-note', {method: 'PUT', headers: {'Content-Type': 'application/json', 'X-VOOM-Owner': ownerId},
        body: JSON.stringify({week: saved.week, note, previousNote: saved.note})});
      const body = await response.json();
      if (!alive.current) return;
      if (!response.ok || body.ownerId !== ownerId) throw new Error(body.error ?? 'Your note could not be saved. Your typing is kept.');
      setSaved(body); setNote(body.note); setMessage('Weekly note saved.'); setExpanded(false);
    } catch (reason) { if (alive.current) setError(failureText(reason, 'Your note could not be saved.')); }
    finally { if (alive.current) setBusy(false); }
  }

  const showSavedNote = Boolean(saved && !expanded && !error);
  // Optional, so it stays one line until it is opened or something needs fixing.
  const compact = !expanded && !error;
  return <section aria-label="Week in words" className="mt-3 min-w-0 rounded-[16px] border border-line bg-surface px-4 py-3">
    <div className="flex min-h-11 min-w-0 items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-text">Note for this week <span className="font-normal text-text-2">(optional)</span></h2>
        {compact
          ? <p className="mt-0.5 line-clamp-2 break-words text-[13px] text-text-2">{saved ? saved.note || 'Tell MARA about a launch, event or offer.' : 'Checking for a saved note…'}</p>
          : <p className="mt-0.5 text-xs text-text-2">{saved ? `${formatLocalDate(saved.week)} – ${formatLocalDate(saved.until)}` : 'For new ideas only'}</p>}
      </div>
      {showSavedNote && <button type="button" className="inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-[13.5px] font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-soft-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand" onClick={() => {setMessage(''); setExpanded(true);}}>{saved?.note ? 'Edit note' : 'Add a note'}</button>}
    </div>
    {compact ? <>
      {saved && <p className="mt-0.5 text-xs text-text-3">New ideas only; existing posts and credits stay unchanged.</p>}
      {message && <p role="status" className="mt-2 flex items-center gap-1.5 text-sm text-green"><ActionGlyph phase="done" />{message}</p>}
    </> : <>
      <label htmlFor="plan-weekly-note" className="mt-3 block text-sm font-semibold">Anything happening this week? <span className="font-normal text-text-2">(optional)</span></label>
      <textarea id="plan-weekly-note" className={`${FORM.area} mt-2 w-full min-w-0`} rows={3} maxLength={WEEKLY_NOTE_LIMIT}
        disabled={busy || !saved} value={note} onChange={event => {setNote(event.target.value); setMessage(''); onReady(null);}}
        placeholder="A launch, event or promotion…" aria-describedby="plan-weekly-note-help" />
      <p id="plan-weekly-note-help" className="mt-2 text-xs text-text-2">{note.length}/{WEEKLY_NOTE_LIMIT} · Save before building or replenishing. Existing posts and credits stay unchanged.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={cx(dirty && !busy ? BTN.primary : BTN.outline, 'w-full sm:w-auto')} disabled={busy || !saved || !dirty} onClick={() => void save()}><ActionGlyph phase={busy ? 'busy' : 'idle'} />{busy ? 'Loading…' : 'Save weekly note'}</button>
        {saved && expanded && !dirty && !busy && <button type="button" className={BTN.quiet} onClick={() => setExpanded(false)}>Done</button>}
        {error && <button type="button" className={BTN.quiet} disabled={busy} onClick={() => void load()}>Reload saved note</button>}
      </div>
      {dirty && !busy && <p role="status" className="mt-2 text-xs text-text-2">Unsaved note. Save it before building or replenishing.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red">{error}</p>}
      {message && <p role="status" className="mt-2 text-sm text-text-2">{message}</p>}
    </>}
  </section>;
}
