'use client';

import {useCallback, useEffect, useRef, useState} from 'react';
import {BTN, FORM} from '@/components/voom/redesign/ui';
import {formatLocalDate} from '@/lib/voom/timezone';
import {WEEKLY_NOTE_LIMIT, type PlanWeeklyNote as Note} from '@/lib/voom/workflow/weekly-note';

export type PlanWeeklyNoteStatus = 'loading' | 'ready' | 'unsaved' | 'error';

export function PlanWeeklyNote({ownerId, onReady, onStatusChange}: {
  ownerId: string;
  onReady: (week: string | null) => void;
  onStatusChange?: (status: PlanWeeklyNoteStatus) => void;
}) {
  const [saved, setSaved] = useState<Note | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const alive = useRef(false);
  const dirty = saved !== null && note !== saved.note;
  const load = useCallback(async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/plan/weekly-note', {cache: 'no-store', headers: {'X-VOOM-Owner': ownerId}});
      const body = await response.json();
      if (!alive.current) return;
      if (!response.ok || body.ownerId !== ownerId) throw new Error(body.error ?? 'The weekly note could not load.');
      setSaved(body); setNote(body.note);
    } catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : 'The weekly note could not load.'); }
    finally { if (alive.current) setBusy(false); }
  }, [ownerId]);
  useEffect(() => {
    alive.current = true;
    const timer = window.setTimeout(() => {void load();}, 0);
    return () => {alive.current = false; window.clearTimeout(timer);};
  }, [load]);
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
      setSaved(body); setNote(body.note); setMessage('Weekly note saved.');
    } catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : 'Your note could not be saved.'); }
    finally { if (alive.current) setBusy(false); }
  }

  return <section aria-label="Week in words" className="voom-card mb-5 min-w-0 p-4 sm:p-5">
    <h2 className="mb-3 text-sm font-semibold text-text-2">Stage 1 · The week in words</h2>
    <label htmlFor="plan-weekly-note" className="block text-sm font-semibold">Anything happening this week? <span className="font-normal text-text-2">(optional)</span></label>
    {saved && <p className="mt-1 text-xs text-text-2">{formatLocalDate(saved.week)} – {formatLocalDate(saved.until)}</p>}
    <textarea id="plan-weekly-note" className={`${FORM.area} mt-2 w-full min-w-0`} rows={3} maxLength={WEEKLY_NOTE_LIMIT}
      disabled={busy || !saved} value={note} onChange={event => {setNote(event.target.value); setMessage(''); onReady(null);}}
      placeholder="Terrace opens Saturday. 20% off beans till Sunday." aria-describedby="plan-weekly-note-help" />
    <p id="plan-weekly-note-help" className="mt-2 text-xs text-text-2">{note.length}/{WEEKLY_NOTE_LIMIT} · Save before Build or Replenish. The note applies to new ideas; saving it keeps existing posts and credits unchanged.</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className={BTN.outline} disabled={busy || !saved || !dirty} onClick={() => void save()}>{busy ? 'Loading…' : 'Save weekly note'}</button>
      {error && <button type="button" className={BTN.quiet} disabled={busy} onClick={() => void load()}>Reload saved note</button>}
    </div>
    {dirty && !busy && <p role="status" className="mt-2 text-xs text-text-2">Unsaved note. Save it before leaving or replenishing.</p>}
    {message && <p role="status" className="mt-2 text-sm text-text-2">{message}</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red">{error}</p>}
  </section>;
}
