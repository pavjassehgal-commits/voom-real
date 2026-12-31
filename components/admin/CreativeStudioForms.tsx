"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import type { Production } from "@/lib/creative/studio/language";
import type { StudioFiles } from "@/lib/creative/studio/browser";

/** Studio controls. They decide nothing: the server re-authorizes and checks every request. */
type Failed = { ok: false; error: string };
export type StartFilm = (input: { briefKey: string; mode: "simulated" | "paid"; wish: { register: string; people: string; note: string } }) => Promise<{ ok: true; id: string } | Failed>;
export type ContinueFilm = (input: { id: string }) => Promise<{ ok: true; stage: string; waiting: boolean; paused?: boolean; needs?: string } | Failed>;
export type ResumeFilm = (input: { id: string }) => Promise<{ ok: true } | Failed>;
export type ApprovePlan = (input: { id: string; choice: "lite" | "fast" }) => Promise<{ ok: true } | Failed>;

const ERRORS: Record<string, string> = {
  paused: "The Studio is stopped, so nothing was sent.", reason_needed: "Say why in a few words. Nothing was changed.", customers_full: "Films are already on for as many customers as allowed. Switch the other one off first. Nothing was changed.", name_differs: "The business name doesn't match. Nothing was changed.",
  not_allowed: "Not allowed. This needs operator access and a code entered within the last hour. Sign out, sign in again and retry.",
  invalid: "That request wasn't valid. Reload the page and try again.", paid_off: "Real AI is switched off here.", no_budget: "No approved budget is open, so nothing was sent.",
  no_sample: "There is no sample in that style for this business. Choose another style or business.", key_too_low: "The provider key doesn't have enough left for this plan, so nothing was sent.", product_rule: "This plan would get the product or the facts wrong, so it can't be filmed. Start a new film.", limit: "Too many films this hour. Try again later.",
};
const messageFor = (error: string) => ERRORS[error] ?? "That didn't work. Reload the page and look before trying again.";
const Alert = ({ text }: { text: string }) => <div aria-live="polite">{text ? <p className="adm-alert">{text}</p> : null}</div>;
const REGISTERS = ["any", "minimalist", "maximalist", "cinematic", "humorous", "educational", "professional"];

export function FilmForm({ briefs, blockers, start }: { briefs: { key: string; name: string; kind: string; goal: string; simulated: string[] }[]; blockers: string[]; start: StartFilm }) {
  const router = useRouter(), id = useId();
  const [briefKey, setBriefKey] = useState(briefs[0]?.key ?? ""), [register, setRegister] = useState("any"), [people, setPeople] = useState("any"), [note, setNote] = useState(""), [error, setError] = useState(""), [pending, begin] = useTransition();
  const brief = briefs.find((item) => item.key === briefKey), sampled = Boolean(brief && (register === "any" ? brief.simulated.length : brief.simulated.includes(register)));
  const go = (mode: "simulated" | "paid") => begin(async () => {
    setError("");
    const result = await start({ briefKey, mode, wish: { register, people, note } }).catch((): Failed => ({ ok: false, error: "unavailable" }));
    if (result.ok) router.push(`/admin/creative-studio/${result.id}`); else setError(messageFor(result.error));
  });
  return (
    <div className="adm-card adm-form-card">
      <Alert text={error} />
      <div className="adm-field"><label htmlFor={`${id}b`}>Invented business</label>
        <select id={`${id}b`} className="adm-input adm-input--text" value={briefKey} onChange={(event) => setBriefKey(event.target.value)}>{briefs.map((item) => <option key={item.key} value={item.key}>{item.name} ({item.kind})</option>)}</select>
      </div>
      {brief ? <p className="adm-metric-source">Goal: {brief.goal}. {brief.simulated.length ? `Samples ready in: ${brief.simulated.join(", ")}.` : "No sample for this business."}</p> : null}
      <div className="adm-field"><label htmlFor={`${id}r`}>Style</label>
        <select id={`${id}r`} className="adm-input adm-input--text" value={register} onChange={(event) => setRegister(event.target.value)}>{REGISTERS.map((item) => <option key={item} value={item}>{item === "any" ? "Let the director decide" : item}</option>)}</select>
      </div>
      <div className="adm-field"><label htmlFor={`${id}p`}>Someone speaking on screen</label>
        <select id={`${id}p`} className="adm-input adm-input--text" value={people} onChange={(event) => setPeople(event.target.value)}><option value="any">Let the director decide</option><option value="yes">Yes</option><option value="no">No</option></select>
      </div>
      <div className="adm-field"><label htmlFor={`${id}n`}>What does the owner want? (optional)</label><textarea id={`${id}n`} className="adm-input adm-input--text" rows={2} maxLength={400} value={note} onChange={(event) => setNote(event.target.value)} /></div>
      <div className="adm-lab-actions">
        <button type="button" className="adm-button adm-button--fit" disabled={pending || !sampled} onClick={() => go("simulated")}>{pending ? "Starting…" : "Make a film from samples (free)"}</button>
        <button type="button" className="adm-button adm-button--fit adm-button--quiet" disabled={pending || blockers.length > 0} onClick={() => go("paid")}>Use the live director (costs money)</button>
      </div>
      {blockers.length ? <p className="adm-metric-source">Real AI is off: {blockers.join(" ")}</p> : null}
    </div>
  );
}

export function FilmProgress({ id, stage, paid, continueFilm }: { id: string; stage: "direct" | "film" | "review"; paid: boolean; continueFilm: ContinueFilm }) {
  const router = useRouter(), [going, setGoing] = useState(!paid || stage !== "direct"), [error, setError] = useState("");
  useEffect(() => {
    if (!going) return;
    let stopped = false, timer: ReturnType<typeof setTimeout> | undefined;
    const next = async () => {
      const result = await continueFilm({ id }).catch((): Failed => ({ ok: false, error: "unavailable" }));
      if (stopped) return;
      if (!result.ok) { setError(messageFor(result.error)); setGoing(false); return; }
      if (result.stage !== stage || result.paused || result.needs) router.refresh(); else timer = setTimeout(next, result.waiting ? 8000 : 300);
    };
    void next();
    return () => { stopped = true; clearTimeout(timer); };
  }, [going, id, stage, continueFilm, router]);
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      <p role="status">{going ? (stage === "direct" ? "The director is working. Each step is saved." : stage === "review" ? "MARA is checking the finished film, and correcting it if something is wrong. This can take a few minutes." : "Filming. This can take a few minutes.") : "Paused."}</p>
      {going ? null : <div className="adm-lab-actions"><button type="button" className="adm-button adm-button--fit" onClick={() => { setError(""); setGoing(true); }}>{paid && stage === "direct" ? "Start the director (costs money)" : "Continue"}</button></div>}
    </div>
  );
}

export function PlanApproval({ id, reeditUsd, finishUsd, costs, paid, keyLeft, approve }: { id: string; reeditUsd: number; finishUsd: number; costs: { lite: number; fast: number }; paid: boolean; keyLeft: number | null | "unknown"; approve: ApprovePlan }) {
  const router = useRouter(), [error, setError] = useState(""), [pending, begin] = useTransition();
  const go = (choice: "lite" | "fast") => begin(async () => { setError(""); const result = await approve({ id, choice }).catch((): Failed => ({ ok: false, error: "unavailable" })); if (result.ok) router.refresh(); else setError(messageFor(result.error)); });
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      <p>{paid ? `Filming this plan costs about $${costs.lite.toFixed(2)} with Veo 3.1 Lite, or $${costs.fast.toFixed(2)} with Fast.` : `Uses footage that already exists, so it is free. Filmed for real it would cost about $${costs.lite.toFixed(2)} with Veo 3.1 Lite, or $${costs.fast.toFixed(2)} with Fast.`} That includes checking each clip against the real product photo. Type, music and sound cost nothing.</p>
      {paid ? <p className="adm-metric-source">If the footage can&apos;t be used as planned, the director may make a new cut from it, for up to ${(reeditUsd).toFixed(2)} more. The finished film is then watched and corrected, for up to ${finishUsd.toFixed(2)}. It never films again without you.</p> : null}
      {paid ? <p className="adm-metric-source">{keyLeft === "unknown" ? "The provider key's remaining allowance could not be read." : keyLeft === null ? "The provider key has no limit of its own." : `The provider key has $${keyLeft.toFixed(2)} left.`}</p> : null}
      <div className="adm-lab-actions">
        <button type="button" className="adm-button adm-button--fit" disabled={pending} onClick={() => go("lite")}>{paid ? "Approve and film with Lite" : "Approve the plan"}</button>
        {paid ? <button type="button" className="adm-button adm-button--fit adm-button--quiet" disabled={pending} onClick={() => go("fast")}>Film with Fast instead</button> : null}
      </div>
    </div>
  );
}

export function ResumeFilming({ id, refused, usd, paid, keyLeft, resume }: { id: string; usd: number; paid: boolean; refused: { id: string; reason: string }[]; keyLeft: number | null | "unknown"; resume: ResumeFilm }) {
  const router = useRouter(), [error, setError] = useState(""), [pending, begin] = useTransition();
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      <p>The film can&apos;t be finished yet. Nothing more is sent until you say so.</p>
      <ul className="adm-list">{refused.map((shot) => <li key={shot.id}><span className="adm-list-text">{shot.id}: {shot.reason}</span></li>)}</ul>
      {typeof keyLeft === "number" ? <p className="adm-metric-source">The provider key has ${keyLeft.toFixed(2)} left.</p> : null}
      <div className="adm-lab-actions"><button type="button" className="adm-button adm-button--fit" disabled={pending} onClick={() => begin(async () => { setError(""); const result = await resume({ id }).catch((): Failed => ({ ok: false, error: "unavailable" })); if (result.ok) router.refresh(); else setError(messageFor(result.error)); })}>{paid ? `Try what failed again (up to $${usd.toFixed(2)})` : "Try again"}</button></div>
    </div>
  );
}

export type CopyFilm = (input: { id: string; version: number }) => Promise<{ ok: true; url: string } | Failed>;
export type HandIn = (input: { id: string; version?: number; heard?: Record<string, { start: number; end: number }[]>; sound?: Record<string, { from: number; to: number }[]>; problems?: string[] }) => Promise<{ ok: true } | Failed>;
/** The part of the work a browser does: listening to the clips, or making a small copy of the film to be watched. */
export function StudioHands({ id, needs, version, production, files, copy, handIn }: { id: string; needs: "listen" | "render"; version: number; production: Production; files: Omit<StudioFiles, "fonts">; copy: CopyFilm; handIn: HandIn }) {
  const router = useRouter(), [error, setError] = useState(""), [share, setShare] = useState(0), [turn, setTurn] = useState(0), begun = useRef(-1), work = useRef({ production, files });
  useEffect(() => {
    if (begun.current === turn) return; begun.current = turn;
    const control = new AbortController();
    void (async () => {
      try {
        const studio = await import("@/lib/creative/studio/browser"), done = (result: { ok: true } | Failed) => { if (result.ok) router.refresh(); else setError(messageFor(result.error)); }, { production, files } = work.current;
        if (needs === "listen") { const all = await studio.hear(files.clips); done(await handIn({ id, heard: Object.fromEntries(production.shots.map((shot) => [shot.id, all.heard[shot.id] ?? []])), sound: Object.fromEntries(production.shots.map((shot) => [shot.id, all.sound[shot.id] ?? []])) })); return; }
        if (!studio.canExport()) { setError("This browser can't make video files. Use Chrome on a computer."); return; }
        const loaded = await studio.load(production, { ...files, fonts: pageFonts() });
        try {
          if (loaded.blocked.length) { done(await handIn({ id, version, problems: loaded.blocked })); return; }
          const film = await studio.exportMp4(loaded, { wide: 540, bitrate: 1_600_000, blur: 1, signal: control.signal, onProgress: setShare }), sounds = await studio.hearCopy(loaded, film); if (sounds.wrong) throw new Error("sound_not_encoded"); if (sounds.problems.length) { done(await handIn({ id, version, problems: sounds.problems })); return; }
          const place = await copy({ id, version }); if (!place.ok) { done(place); return; }
          const sent = await fetch(place.url, { method: "PUT", headers: { "content-type": "video/mp4", "x-upsert": "true" }, body: new Blob([film], { type: "video/mp4" }) }); if (!sent.ok) throw new Error("not_sent");
          done(await handIn({ id, version }));
        } finally { loaded.close(); }
      } catch { setError("That didn't work. Nothing was charged. Try again."); }
    })();
  }, [turn, needs, id, version, copy, handIn, router]);
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      <p role="status">{error ? "Paused." : needs === "listen" ? "Listening to the clips. Keep this tab open." : `Making a small copy for MARA to watch: ${Math.round(share * 100)}%. Keep this tab open.`}</p>
      {error ? <div className="adm-lab-actions"><button type="button" className="adm-button adm-button--fit" onClick={() => { setError(""); setTurn((n) => n + 1); }}>Try again (free)</button></div> : null}
    </div>
  );
}
const pageFonts = (): StudioFiles["fonts"] => { const page = getComputedStyle(document.documentElement), font = (name: string) => page.getPropertyValue(`--font-${name}`).trim() || "sans-serif"; return { bricolage: font("bricolage"), dm_sans: font("dm-sans"), public_sans: font("public-sans"), plex_mono: font("plex-mono") }; };

export type RecutFilm = (input: { id: string }) => Promise<{ ok: true; id: string } | Failed>;
export function RecutFilmForm({ id, usd, recut }: { id: string; usd: number; recut: RecutFilm }) {
  const router = useRouter(), [error, setError] = useState(""), [pending, begin] = useTransition();
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      <p>The clips are checked again, the director edits them again on its own, and the finished film is watched and corrected. Nothing new is filmed or drawn by a picture model.</p>
      <div className="adm-lab-actions"><button type="button" className="adm-button adm-button--fit adm-button--quiet" disabled={pending} onClick={() => begin(async () => { setError(""); const result = await recut({ id }).catch((): Failed => ({ ok: false, error: "unavailable" })); if (result.ok) router.push(`/admin/creative-studio/${result.id}`); else setError(messageFor(result.error)); })}>{`Check and edit again (up to $${usd.toFixed(2)})`}</button></div>
    </div>
  );
}

/** Draws, scores and packs the film in this browser. Nothing is uploaded. */
export function FilmMaker({ production, files, title }: { production: Production; files: Omit<StudioFiles, "fonts">; title: string }) {
  const [state, setState] = useState<{ kind: "idle" | "failed" | "unsupported" } | { kind: "working"; share: number } | { kind: "blocked"; why: string[] } | { kind: "done"; url: string; notes: string[] }>({ kind: "idle" }), stop = useRef<AbortController | null>(null), made = useRef("");
  useEffect(() => () => { stop.current?.abort(); if (made.current) URL.revokeObjectURL(made.current); }, []);
  const make = async () => {
    const control = new AbortController(); stop.current = control; setState({ kind: "working", share: 0 });
    try {
      const studio = await import("@/lib/creative/studio/browser");
      if (!studio.canExport()) { setState({ kind: "unsupported" }); return; }
      const loaded = await studio.load(production, { ...files, fonts: pageFonts() });
      try {
        if (loaded.blocked.length) { setState({ kind: "blocked", why: loaded.blocked }); return; }
        const bytes = await studio.exportMp4(loaded, { signal: control.signal, onProgress: (share) => { if (!control.signal.aborted) setState({ kind: "working", share }); } });
        if (control.signal.aborted) return;
        const sounds = await studio.hearCopy(loaded, bytes); if (sounds.wrong) throw new Error("sound_not_encoded"); if (sounds.problems.length) { setState({ kind: "blocked", why: sounds.problems }); return; }
        if (made.current) URL.revokeObjectURL(made.current);
        made.current = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" })); setState({ kind: "done", url: made.current, notes: loaded.notes });
      } finally { loaded.close(); }
    } catch { if (!control.signal.aborted) setState({ kind: "failed" }); }
  };
  return (
    <div className="adm-card adm-form-card">
      {state.kind === "done" ? <video className="adm-lab-media" src={state.url} controls playsInline aria-label={title} /> : null}
      {state.kind === "working" ? <p role="status">Making the film: {Math.round(state.share * 100)}%. Keep this tab open.</p> : null}
      {state.kind === "failed" ? <Alert text="The film couldn't be made. Reload the page and try again." /> : null}
      {state.kind === "blocked" ? <><Alert text="The final check stopped this film. It wasn't made." /><ul className="adm-list">{state.why.map((why) => <li key={why}><span className="adm-list-text">{why}</span></li>)}</ul></> : null}
      {state.kind === "unsupported" ? <Alert text="This browser can't make video files. Use Chrome on a computer." /> : null}
      {state.kind === "done" && state.notes.length ? <ul className="adm-list">{state.notes.map((note) => <li key={note}><span className="adm-list-text">{note}</span></li>)}</ul> : null}
      <div className="adm-lab-actions">
        {state.kind === "done" ? <a className="adm-button adm-button--fit" href={state.url} download={`${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.mp4`}>Download MP4</a> : null}
        <button type="button" className={`adm-button adm-button--fit${state.kind === "done" ? " adm-button--quiet" : ""}`} disabled={state.kind === "working"} onClick={make}>{state.kind === "done" ? "Make it again" : "Make the film (free)"}</button>
      </div>
    </div>
  );
}

type Change<T> = (input: T) => Promise<{ ok: true } | Failed>;
export type ControlActions = { stop: Change<{ reason: string }>; restart: Change<{ reason: string }>; give: Change<{ businessId: string; confirmation: string; reason: string }>; take: Change<{ businessId: string; confirmation: string; reason: string }>; open: Change<{ usd: string; days: string; reason: string }>; close: Change<{ reason: string }> };
/** Stopping takes one press. Starting again needs a reason. */
export function StudioSwitch({ stopped, stop, restart }: { stopped: boolean; stop: ControlActions["stop"]; restart: ControlActions["restart"] }) {
  const router = useRouter(), id = useId(), [reason, setReason] = useState(""), [error, setError] = useState(""), [pending, begin] = useTransition();
  const go = () => begin(async () => { setError(""); const result = await (stopped ? restart : stop)({ reason }).catch((): Failed => ({ ok: false, error: "unavailable" })); if (result.ok) { setReason(""); router.refresh(); } else setError(messageFor(result.error)); });
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      <div className="adm-field"><label htmlFor={id}>{stopped ? "Why it can start again" : "Why (optional)"}</label><input id={id} className="adm-input adm-input--text" value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} autoComplete="off" /></div>
      <div className="adm-lab-actions"><button type="button" className="adm-button adm-button--fit" disabled={pending || (stopped && reason.trim().length < 3)} onClick={go}>{stopped ? "Start the Studio" : "Stop all films now"}</button></div>
    </div>
  );
}
export function AccessForm({ give, take }: { give: ControlActions["give"]; take: ControlActions["take"] }) {
  const router = useRouter(), id = useId(), [businessId, setBusinessId] = useState(""), [confirmation, setConfirmation] = useState(""), [reason, setReason] = useState(""), [error, setError] = useState(""), [pending, begin] = useTransition();
  const ready = businessId.trim().length === 36 && confirmation.length > 0 && reason.trim().length >= 3;
  const go = (change: ControlActions["give"]) => begin(async () => { setError(""); const result = await change({ businessId: businessId.trim(), confirmation, reason }).catch((): Failed => ({ ok: false, error: "unavailable" })); if (result.ok) { setBusinessId(""); setConfirmation(""); setReason(""); router.refresh(); } else setError(messageFor(result.error)); });
  const field = (key: string, label: string, value: string, set: (value: string) => void) => <div className="adm-field"><label htmlFor={`${id}${key}`}>{label}</label><input id={`${id}${key}`} className="adm-input adm-input--text" value={value} maxLength={300} onChange={(event) => set(event.target.value)} autoComplete="off" spellCheck={false} /></div>;
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      {field("b", "Business ID (the last part of its address in Users & Businesses)", businessId, setBusinessId)}{field("n", "Its name, exactly as shown there", confirmation, setConfirmation)}{field("r", "Why", reason, setReason)}
      <div className="adm-lab-actions"><button type="button" className="adm-button adm-button--fit" disabled={!ready || pending} onClick={() => go(give)}>Switch films on</button><button type="button" className="adm-button adm-button--fit adm-button--quiet" disabled={!ready || pending} onClick={() => go(take)}>Switch films off</button></div>
    </div>
  );
}
/** A spending limit is always opened by a person. Opening one closes the one before, and what was left of that is not carried over. */
export function BudgetForm({ isOpen, open, close }: { isOpen: boolean; open: ControlActions["open"]; close: ControlActions["close"] }) {
  const router = useRouter(), id = useId(), [usd, setUsd] = useState(""), [days, setDays] = useState("28"), [reason, setReason] = useState(""), [error, setError] = useState(""), [pending, begin] = useTransition();
  const between = (value: string, most: number) => /^\d{1,2}$/.test(value.trim()) && Number(value) >= 1 && Number(value) <= most, why = reason.trim().length >= 3;
  const go = (change: () => Promise<{ ok: true } | Failed>) => begin(async () => { setError(""); const result = await change().catch((): Failed => ({ ok: false, error: "unavailable" })); if (result.ok) { setUsd(""); setReason(""); router.refresh(); } else setError(messageFor(result.error)); });
  const field = (key: string, label: string, value: string, set: (value: string) => void, most: number, numeric = false) => <div className="adm-field"><label htmlFor={`${id}${key}`}>{label}</label><input id={`${id}${key}`} className="adm-input adm-input--text" value={value} maxLength={most} inputMode={numeric ? "numeric" : undefined} onChange={(event) => set(event.target.value)} autoComplete="off" /></div>;
  return (
    <div className="adm-card adm-form-card"><Alert text={error} />
      {field("u", "Limit in US dollars, 1 to 50", usd, setUsd, 2, true)}{field("d", "For how many days, 1 to 35", days, setDays, 2, true)}{field("r", "Why", reason, setReason, 140)}
      <div className="adm-lab-actions"><button type="button" className="adm-button adm-button--fit" disabled={pending || !why || !between(usd, 50) || !between(days, 35)} onClick={() => go(() => open({ usd: usd.trim(), days: days.trim(), reason }))}>{isOpen ? "Replace the budget" : "Open this budget"}</button>
        {isOpen ? <button type="button" className="adm-button adm-button--fit adm-button--quiet" disabled={pending || !why} onClick={() => go(() => close({ reason }))}>Close the budget</button> : null}</div>
    </div>
  );
}
