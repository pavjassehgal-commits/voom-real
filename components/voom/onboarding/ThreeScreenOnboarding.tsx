'use client';

import { failureText } from "@/lib/voom/failure-text";
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BrandAssetsEditor } from '@/components/voom/brand/BrandAssetsEditor';
import { FORM, ChannelGlyph } from '@/components/voom/redesign/ui';
import { VoomLogo } from '@/components/voom/shell/VoomLogo';
import { withAddedAsset, withAssetText, withoutAsset, coloursAfterLogo } from '@/lib/brand/assets-client';
import { extractBrandDescription } from '@/lib/brand/extract-actions';
import { readBrandWebsiteLook, readBrandWebsiteText } from '@/lib/brand/website-actions';
import { Q_GOAL, Q_INDUSTRY, Q_CUSTOMER, OB_TONE, onboardingChannels } from '@/lib/voom/onboardingData';
import { saveSetupProgress, prepareSetupWeek, completeSetupWeek, signOutSetup } from '@/lib/voom/setup-actions';
import { SETUP_STEPS, emptySetupDraft, setupBlocker, setupCacheKey, setupFieldErrors, localSetupDraft, firstWeekRequest, firstWeekReady, firstWeekFailureMessage, type SetupDraft } from '@/lib/voom/setup';
import { SetupCelebration } from '@/components/voom/onboarding/SetupCelebration';
import { signOutAcrossTabs } from '@/lib/voom/account-boundary';
import { workflowCountStore } from '@/lib/voom/workflow-counts';
import type { BrandLearned } from '@/lib/voom/types';

export function ThreeScreenOnboarding({ownerId, completed, initial, initialPreviews = {}, hasYouTubeHistory = false, visionEnabled = false}: {
  ownerId: string; completed: boolean; initial: SetupDraft; initialPreviews?: Record<string, string>; hasYouTubeHistory?: boolean; visionEnabled?: boolean;
}) {
  const router = useRouter();
  // Completion from a save's revalidation must not tear down the in-flight handoff.
  const [completedAtMount] = useState(completed);
  const initialAtMount = useRef(initial);
  const [draft, setDraft] = useState(initial);
  const [hydrated, setHydrated] = useState(false);
  const [resumedYouTube, setResumedYouTube] = useState(false);
  const [busy, setBusy] = useState(false);
  const [assetBusy, setAssetBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [progress, setProgress] = useState('');
  const [previews, setPreviews] = useState(initialPreviews);
  const queue = useRef(Promise.resolve());
  const savedAt = useRef(initial.updatedAt);
  const finished = useRef(false);
  const signingOut = useRef(false);
  const inFlightRef = useRef(false);
  const [offeringsText, setOfferingsText] = useState(initial.offerings.join(', '));
  // B2: autosave chip tone, per-step submit attempts, touched fields, completion moment.
  const [saveState, setSaveState] = useState<'idle' | 'busy' | 'ok' | 'warn'>('idle');
  const [submittedStep, setSubmittedStep] = useState<number | null>(null);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [resumed, setResumed] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  // Saves in a row that didn't reach the account; drives the promised retry.
  const [failedSaves, setFailedSaves] = useState(0);

  useEffect(() => {
    if (completedAtMount) { router.replace('/app/plan'); return; }
    const timer = window.setTimeout(() => {
      let next = initialAtMount.current;
      try { next = localSetupDraft(localStorage.getItem(setupCacheKey(ownerId)), ownerId, initialAtMount.current); } catch { /* Durable server snapshot remains available. */ }
      setDraft(next); setOfferingsText(next.offerings.join(', ')); setResumedYouTube(next.channels.includes('YouTube')); setHydrated(true);
      if (next.step !== initialAtMount.current.step || next.updatedAt > initialAtMount.current.updatedAt) setResumed(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [completedAtMount, ownerId, router]);

  function change<K extends keyof SetupDraft>(key: K, value: SetupDraft[K]) {
    setTouched(current => current[key as string] ? current : {...current, [key as string]: true});
    setDraft(current => ({...current, [key]: value, updatedAt: Date.now()}));
  }
  async function persist(value: SetupDraft): Promise<boolean> {
    let ok = true;
    const operation = async () => {
      if (finished.current || value.updatedAt <= savedAt.current) return;
      setSaveState('busy'); setProgress('Saving…');
      try {
        const result = await saveSetupProgress(ownerId, value);
        if (!result.ok) { ok = false; setSaveState('warn'); setProgress(result.error); setFailedSaves(count => count + 1); return; }
        savedAt.current = value.updatedAt;
        setSaveState('ok'); setProgress('Saved just now'); setFailedSaves(0);
      } catch { ok = false; setSaveState('warn'); setProgress('Saved on this device — we will keep retrying.'); setFailedSaves(count => count + 1); }
    };
    const next = queue.current.then(operation, operation);
    queue.current = next;
    await next;
    return ok;
  }
  useEffect(() => {
    if (!hydrated || completedAtMount || finished.current) return;
    try { localStorage.setItem(setupCacheKey(ownerId), JSON.stringify({ownerId, draft})); } catch { /* Server saving still works. */ }
    // Serialize writes; a slow earlier response cannot overwrite a later edit.
    const timer = window.setTimeout(() => { void persist(draft); }, 750);
    return () => window.clearTimeout(timer);
    // persist uses stable owner/queue refs; including its render identity would restart every save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, hydrated, ownerId, completedAtMount]);

  useEffect(() => {
    if (!failedSaves || !hydrated || completedAtMount || finished.current) return;
    // Without this, a save that failed was only tried again when the person typed something else.
    const again = () => { if (!finished.current) void persist(draft); };
    const timer = window.setTimeout(again, Math.min(60_000, 5_000 * 2 ** (failedSaves - 1)));
    window.addEventListener?.('online', again);
    return () => { window.clearTimeout(timer); window.removeEventListener?.('online', again); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- persist uses stable refs, as above.
  }, [failedSaves, draft, hydrated, completedAtMount]);

  useEffect(() => {
    if (!busy && !assetBusy) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener?.('beforeunload', onBeforeUnload);
  }, [busy, assetBusy]);

  async function signOut() {
    if (busy || assetBusy || !hydrated || signingOut.current) return;
    signingOut.current = true; setBusy(true); setError('');
    try {
      // Flush the serialized progress queue before clearing the authenticated session.
      if (!await persist(draft)) throw new Error('Save your setup progress before signing out. Retry saving; your answers are kept here.');
      finished.current = true; // Late debounce callbacks cannot save after sign-out starts.
      setSaveState('busy'); setProgress('Signing out…');
      await signOutAcrossTabs(() => signOutSetup(ownerId), ownerId, href => {
        try { localStorage.removeItem(setupCacheKey(ownerId)); } catch { /* Owner-bound cache cannot cross accounts. */ }
        workflowCountStore.setOwner(null);
        setDraft(emptySetupDraft());
        setPreviews({});
        window.location.assign(href);
      });
    } catch (reason) {
      finished.current = false; signingOut.current = false; setBusy(false);
      setSaveState('warn'); setProgress('Sign out did not finish. Your setup is kept here.');
      setError(failureText(reason, 'Sign out failed. Please retry.'));
    }
  }
  async function readBusiness() {
    if (inFlightRef.current) return;
    const blocker = setupBlocker(draft, 0);
    if (blocker) { setError(blocker); setSubmittedStep(draft.step);
      if (typeof document !== 'undefined') window.setTimeout(() => { document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, 0); return; }
    inFlightRef.current = true; setBusy(true); setError(''); setNotice('');
    try {
      let next = {...draft};
      let website: {url: string; text: string} | null = null;
      if (next.site.trim()) {
        const [text, look] = await Promise.allSettled([readBrandWebsiteText(next.site), readBrandWebsiteLook(next.site)]);
        if (text.status === 'fulfilled' && text.value.ok) {
          website = {url: next.site, text: text.value.text};
          if (!next.description.trim()) next.description = text.value.descriptionDraft;
        } else setNotice('MARA could not read that website. You can enter or correct the details yourself.');
        if (look.status === 'fulfilled' && look.value.ok && !next.colours) {
          next.colours = {primary: look.value.look.primary, secondary: look.value.look.secondary, source: 'website'};
        }
      }
      if (next.description.trim().split(/\s+/).filter(Boolean).length >= 5) {
        const result = await extractBrandDescription(next.description, website);
        if (result.ok) {
          const read: BrandLearned = result.learned;
          // The owner's existing answers win over extracted guesses.
          next = {...next, name: next.name || read.name, industry: next.industry || read.category,
            offerings: next.offerings.length ? next.offerings : read.offerings, audience: next.audience.length ? next.audience : read.audience,
            goal: next.goal || read.goal, tone: next.tone.length ? next.tone : read.personality, brief: next.brief || read.brief,
            unconfirmedFacts: [...new Set([...next.unconfirmedFacts, ...read.facts])].slice(0,20)};
        } else setNotice('MARA could not fill in everything. Check and complete the details below.');
      }
      next = {...next, step: 1, updatedAt: Date.now()};
      setDraft(next);
      setOfferingsText(next.offerings.join(', '));
      if (!await persist(next)) setError('Progress is not confirmed yet. Keep this page open and retry saving.');
    } catch { setError('MARA could not read your business. Your answers are kept. Retry, or continue with your description.'); }
    finally { inFlightRef.current = false; setBusy(false); }
  }
  async function confirmBusiness() {
    if (inFlightRef.current) return;
    const cleanedOfferings = offeringsText.split(',').map(item => item.trim()).filter(Boolean).slice(0, 20);
    const candidate = {...draft, offerings: cleanedOfferings};
    const blocker = setupBlocker(candidate, 1);
    if (blocker) { setError(blocker); setSubmittedStep(draft.step);
      if (typeof document !== 'undefined') window.setTimeout(() => { document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, 0); return; }
    inFlightRef.current = true; setBusy(true); setError('');
    const next = {...candidate, step: 2, updatedAt: Date.now()};
    setDraft(next);
    setOfferingsText(cleanedOfferings.join(', '));
    try { if (!await persist(next)) setError('Progress is not confirmed yet. Retry saving before leaving.'); }
    finally { inFlightRef.current = false; setBusy(false); }
  }
  async function buildWeek() {
    if (inFlightRef.current) return;
    const blocker = setupBlocker(draft, 2);
    if (blocker) { setError(blocker); setSubmittedStep(draft.step);
      if (typeof document !== 'undefined') window.setTimeout(() => { document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(); }, 0); return; }
    inFlightRef.current = true; setBusy(true); setError(''); setNotice('');
    try {
      if (!await persist(draft)) throw new Error('Save your setup progress before building the week.');
      const saved = await prepareSetupWeek(ownerId, draft);
      if (!saved.ok) throw new Error(saved.error);
      if (saved.notice) setNotice(saved.notice);
      // Explicit click only. The existing server policy and rate/entitlement guards remain authoritative.
      const response = await fetch('/api/plan', firstWeekRequest(ownerId, draft));
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !firstWeekReady(body)) throw new Error(firstWeekFailureMessage(body, response.status));
      const done = await completeSetupWeek(ownerId);
      if (!done.ok) throw new Error(done.error);
      finished.current = true;
      try { localStorage.removeItem(setupCacheKey(ownerId)); } catch { /* Completed server record is authoritative. */ }
      setCelebrating(true);
      // The celebration owns this completion moment (UX rule 8); the reload that
      // remounts the root provider from freshly saved owner/business data follows it.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Remount the root provider from freshly saved owner/business data.
      window.setTimeout(() => window.location.assign('/app/plan'), 2600);
    } catch (reason) { setError(failureText(reason, 'Your first week could not be built. Your setup is saved; retry safely.')); }
    finally { inFlightRef.current = false; setBusy(false); }
  }
  function toggle(key: 'channels' | 'audience' | 'tone', value: string) {
    const values = draft[key];
    change(key, values.includes(value) ? values.filter(item => item !== value) : [...values, value]);
  }
  if (completedAtMount) return null;
  const disabled = busy || !hydrated;
  const fieldErrors = setupFieldErrors(draft, draft.step);
  // Immediate validation: an error appears once its field has been touched OR
  // the step has been submitted once — beside the field, never only at the top.
  const showError = (field: keyof typeof fieldErrors) =>
    ((submittedStep === draft.step || touched[field]) ? fieldErrors[field] : undefined);
  const inlineError = (field: keyof typeof fieldErrors) => {
    const message = showError(field);
    return message ? <p role="alert" className="mt-1.5 text-[13px] font-medium text-[var(--red)]">{message}</p> : null;
  };
  const invalid = (field: keyof typeof fieldErrors) => (showError(field) ? 'true' as const : undefined);

  const input = FORM.field;
  return (
    <div className="voom-public min-h-dvh bg-bg text-text">
      <header className="border-b border-line bg-surface px-4 py-4 sm:px-8"><div className="flex flex-wrap items-center justify-between gap-3"><VoomLogo /><button type="button" disabled={disabled || assetBusy} onClick={() => void signOut()} className="min-h-11 rounded-xl border border-line px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50">Sign out</button></div><div className="mt-3 flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-text-2">Step {draft.step + 1} of 3</p><span role="status" aria-live="polite" className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs font-medium text-text-2"><span aria-hidden className={`h-1.5 w-1.5 rounded-full ${saveState === 'ok' ? 'bg-[var(--green)]' : saveState === 'warn' ? 'bg-[var(--amber)]' : saveState === 'busy' ? 'bg-[var(--brand)]' : 'bg-text-3'}`} />{progress || (hydrated ? (draft.updatedAt > 0 ? 'Up to date' : 'Answers save automatically') : 'Restoring your setup…')}</span></div><div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label="Setup progress" aria-valuemin={1} aria-valuemax={3} aria-valuenow={draft.step + 1} aria-valuetext={`Step ${draft.step + 1} of 3`}><div className="h-full rounded-full bg-[var(--brand)] transition-[width] duration-300" style={{ width: `${((draft.step + 1) / 3) * 100}%` }} /></div></header>
      <main className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-8 sm:py-12">
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{SETUP_STEPS[draft.step]}</h1>
        <p className="mt-2 text-sm text-text-2">Your progress is saved as you go. You can sign out and return to finish.</p>
        {resumed && <div className="mt-4 rounded-xl border-l-4 border-[var(--brand)] bg-[var(--brand)]/5 px-4 py-3 text-sm"><strong className="font-semibold">Welcome back</strong> — your setup was restored to where you left off.</div>}
        {error && <p role="alert" className="mt-4 rounded-xl border border-red p-4 text-sm">{error}</p>}
        {notice && <p role="status" className="mt-4 rounded-xl border border-line p-4 text-sm">{notice}</p>}
        <fieldset disabled={disabled} className="mt-6 min-w-0 disabled:opacity-70">
          <div key={draft.step} className="voom-step-enter space-y-6">
          {draft.step === 0 && <>
            <label className="block text-sm font-semibold">Website<input className={input} inputMode="url" maxLength={500} placeholder="beanco.ae" value={draft.site} aria-invalid={invalid('site')} onChange={event => change('site', event.target.value)} /></label>{inlineError('site')}
            <label className="block text-sm font-semibold">Or describe it in a few lines<textarea className={FORM.area} rows={4} maxLength={4000} placeholder="We are a small coffee shop in…" value={draft.description} aria-invalid={invalid('description')} onChange={event => change('description', event.target.value)} /></label>{inlineError('description')}
            <section><h2 className="mb-3 text-sm font-semibold">Logo, product photos, past posts</h2>
              <BrandAssetsEditor assets={draft.assets} colours={draft.colours} previews={previews} visionEnabled={visionEnabled} disabled={disabled} onBusyChange={setAssetBusy}
                savedPaths={new Set(draft.assets.map(asset => asset.path))}
                onAdd={(asset, url, computed) => {
                  setDraft(current => ({...current, assets: withAddedAsset(current.assets, asset), colours: asset.kind === 'logo' ? coloursAfterLogo(current.colours, computed) : current.colours, updatedAt: Date.now()}));
                  if (url) setPreviews(current => ({...current, [asset.path]: url}));
                }}
                onText={(path, text, by) => setDraft(current => ({...current, assets: withAssetText(current.assets, path, text, by), updatedAt: Date.now()}))}
                onRemove={path => setDraft(current => ({...current, assets: withoutAsset(current.assets, path), updatedAt: Date.now()}))}
                onColours={colours => change('colours', colours)} />
            </section>
          </>}
          {draft.step === 1 && <>
            <p className="text-sm text-text-2">MARA&apos;s guess from your website or description. Tap any line to fix it. Only the details you confirm are used.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold">Business name<input className={input} value={draft.name} maxLength={160} aria-invalid={invalid('name')} onChange={event => change('name', event.target.value)} /></label>{inlineError('name')}
              <label className="text-sm font-semibold">Type of business<select className={input} value={draft.industry} aria-invalid={invalid('industry')} onChange={event => change('industry', event.target.value)}><option value="">Choose a type</option>{Q_INDUSTRY.map(([, label]) => <option key={label}>{label}</option>)}</select></label>{inlineError('industry')}
            </div>
            <label className="block text-sm font-semibold">About your business<textarea className={FORM.area} maxLength={4000} rows={3} value={draft.description} aria-invalid={invalid('description')} onChange={event => change('description', event.target.value)} /></label>{inlineError('description')}
            <label className="block text-sm font-semibold">Sells<input className={input} value={offeringsText} maxLength={2000} placeholder="Espresso, sourdough pastries, catering" onChange={event => { const raw = event.target.value; setOfferingsText(raw); change('offerings', raw.split(',').map(item => item.trim()).filter(Boolean).slice(0, 20)); }} /></label>
            <fieldset><legend className="text-sm font-semibold">For</legend><div className="mt-2 grid gap-2 sm:grid-cols-2">{Q_CUSTOMER.map(value => <label key={value} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.audience.includes(value)} onChange={() => toggle('audience', value)} />{value}</label>)}</div></fieldset>
            <label className="block text-sm font-semibold">Goal<select className={input} value={draft.goal} aria-invalid={invalid('goal')} onChange={event => change('goal', event.target.value)}><option value="">Choose a goal</option>{Q_GOAL.map(([,label]) => <option key={label}>{label}</option>)}</select></label>{inlineError('goal')}
            <fieldset><legend className="text-sm font-semibold">Sounds</legend><div className="mt-2 flex flex-wrap gap-3">{OB_TONE.map(value => <label key={value} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.tone.includes(value)} onChange={() => toggle('tone', value)} />{value}</label>)}</div></fieldset>
            <details><summary className="cursor-pointer text-sm font-semibold">Brand summary</summary><textarea aria-label="Brand summary" className={FORM.area} maxLength={6000} rows={3} value={draft.brief} onChange={event => change('brief', event.target.value)} /></details>
            {draft.colours && <div className="flex flex-wrap gap-4">
              <label className="text-sm font-semibold">Primary colour<input type="color" className="mt-2 block h-11 w-16" value={draft.colours.primary ?? '#000000'} onChange={event => change('colours', {...draft.colours!, primary: event.target.value, source: 'owner'})} /></label>
              <label className="text-sm font-semibold">Secondary colour<input type="color" className="mt-2 block h-11 w-16" value={draft.colours.secondary ?? '#ffffff'} onChange={event => change('colours', {...draft.colours!, secondary: event.target.value, source: 'owner'})} /></label>
            </div>}
            <p className="text-sm text-text-2">Sample captions, things to avoid, banned words and facts MARA may state can be added on Brand after your first week. Existing Brand Kit answers are kept.</p>
          </>}
          {draft.step === 2 && <>
            <fieldset tabIndex={-1} aria-invalid={invalid('channels')}><legend className="text-sm font-semibold">Channels</legend><div className="mt-3 grid gap-3 sm:grid-cols-3">{onboardingChannels(draft.channels, hasYouTubeHistory || resumedYouTube || initial.channels.includes('YouTube')).map(({label}) => <label key={label} className="flex min-h-14 items-center gap-3 rounded-xl border border-line p-4 text-sm"><input type="checkbox" checked={draft.channels.includes(label)} onChange={() => toggle('channels', label)} /><ChannelGlyph channel={label} size={24} />{label}</label>)}</div><p className="mt-2 text-sm text-text-2">Choose where to plan. Connect your accounts from Channels after setup. LinkedIn supports personal-profile text posts.</p>{inlineError('channels')}</fieldset>
            <fieldset><legend className="text-sm font-semibold">How often?</legend><div className="mt-3 flex flex-wrap gap-3">{[['weekly','1 a week'],['3x_week','3 a week'],['daily','Daily']].map(([value,label]) => <label key={value} className="flex min-h-11 items-center gap-2 rounded-xl border border-line px-4"><input type="radio" name="cadence" value={value} checked={draft.cadence === value} onChange={() => change('cadence', value)} />{label}</label>)}</div></fieldset>
            <label className="block text-sm font-semibold">Anything to feature this week? (optional)<textarea className={FORM.area} rows={3} maxLength={800} placeholder="Opening our terrace on Saturday…" value={draft.weekNote} onChange={event => change('weekNote', event.target.value)} /></label>
            <p className="text-sm text-text-2">This button asks MARA to draft real ideas and captions. No pictures or videos are generated, no image or video credits are spent, and nothing is approved, scheduled or published. Your current plan&apos;s automation limits stay in place.</p>
          </>}
          </div>
        </fieldset>
        <div className="mt-8 flex flex-wrap gap-3">
          {draft.step > 0 && <button type="button" className="min-h-11 rounded-full border border-line px-5" disabled={disabled} onClick={() => {setError(''); change('step', draft.step - 1);}}>Back</button>}
          <button type="button" className="voom-create-btn min-h-11 rounded-full px-6 font-semibold text-white disabled:opacity-60" disabled={disabled || assetBusy} onClick={() => void (draft.step === 0 ? readBusiness() : draft.step === 1 ? confirmBusiness() : buildWeek())}>
            {busy ? (draft.step === 0 ? 'MARA is reading…' : draft.step === 2 ? 'Building your first week…' : 'Saving…') : ['Let MARA read it', 'Looks right', 'Build my first week'][draft.step]}
          </button>
        </div>
        {celebrating && <SetupCelebration onOpen={() => window.location.assign('/app/plan')} />}
      </main>
    </div>
  );
}
