'use client';

import {useCallback, useEffect, useRef, useState} from 'react';
import {BTN, FORM} from '@/components/voom/redesign/ui';
import {cx} from '@/lib/voom/cx';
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
  const [expanded, setExpanded] = useState(Boolean(firstRead && firstRead.note.length === 0));
  const alive = useRef(false);
  const dirty = saved !== null && note !== saved.note;
  const load = useCallback(async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/plan/weekly-note', {cache: 'no-store', headers: {'X-VOOM-Owner': ownerId}});
      const body = await response.json();
      if (!alive.current) return;
      if (!response.ok || body.ownerId !== ownerId) throw new Error(body.error ?? 'The weekly note could not load.');
      setSaved(body); setNote(body.note); setExpanded(body.note.length === 0);
    } catch (reason) {
      if (alive.current) { setError(reason instanceof Error ? reason.message : 'The weekly note could not load.'); setExpanded(true); }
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
    } catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : 'Your note could not be saved.'); }
    finally { if (alive.current) setBusy(false); }
  }

  const showSavedNote = Boolean(saved && !expanded && !error);
  return <section aria-label="Week in words" className="voom-card mb-4 min-w-0 p-4 sm:p-5">
    <div className="flex min-w-0 items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-text-2">This week’s context</h2>
        <p className="mt-1 text-xs text-text-2">Optional note for new ideas{saved ? ` · ${formatLocalDate(saved.week)} – ${formatLocalDate(saved.until)}` : ''}</p>
      </div>
      {showSavedNote && <button type="button" className={BTN.outline} onClick={() => {setMessage(''); setExpanded(true);}}>Edit note</button>}
    </div>
    {showSavedNote ? <>
      <p className="mt-3 line-clamp-2 break-words text-sm text-text-2">{saved?.note || 'No extra context saved for this week.'}</p>
      <p className="mt-1 text-xs text-text-3">New ideas only; existing posts and credits stay unchanged.</p>
      {message && <p role="status" className="mt-2 text-sm text-text-2">{message}</p>}
    </> : <>
      <label htmlFor="plan-weekly-note" className="mt-3 block text-sm font-semibold">Anything happening this week? <span className="font-normal text-text-2">(optional)</span></label>
      <textarea id="plan-weekly-note" className={`${FORM.area} mt-2 w-full min-w-0`} rows={3} maxLength={WEEKLY_NOTE_LIMIT}
        disabled={busy || !saved} value={note} onChange={event => {setNote(event.target.value); setMessage(''); onReady(null);}}
        placeholder="A launch, event or promotion…" aria-describedby="plan-weekly-note-help" />
      <p id="plan-weekly-note-help" className="mt-2 text-xs text-text-2">{note.length}/{WEEKLY_NOTE_LIMIT} · Save before building or replenishing. Existing posts and credits stay unchanged.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={cx(dirty && !busy ? BTN.primary : BTN.outline, 'w-full sm:w-auto')} disabled={busy || !saved || !dirty} onClick={() => void save()}>{busy ? 'Loading…' : 'Save weekly note'}</button>
        {saved && expanded && !dirty && !busy && <button type="button" className={BTN.quiet} onClick={() => setExpanded(false)}>Done</button>}
        {error && <button type="button" className={BTN.quiet} disabled={busy} onClick={() => void load()}>Reload saved note</button>}
      </div>
      {dirty && !busy && <p role="status" className="mt-2 text-xs text-text-2">Unsaved note. Save it before building or replenishing.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red">{error}</p>}
      {message && <p role="status" className="mt-2 text-sm text-text-2">{message}</p>}
    </>}
  </section>;
}
