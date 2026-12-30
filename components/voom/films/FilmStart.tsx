"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ActionGlyph, ErrorNote } from "@/components/voom/interaction";
import { Icon } from "@/components/voom/icons";
import { BTN, FORM, Pill } from "@/components/voom/redesign/ui";
import type { FilmsHome } from "@/lib/creative/studio/customer-views";
import { cx } from "@/lib/voom/cx";
import { askFilms } from "./ask";

const STYLES = [["any", "MARA decides"], ["humorous", "Funny"], ["cinematic", "Cinematic"], ["minimalist", "Minimal"], ["maximalist", "Bold and busy"], ["educational", "Explains something"], ["professional", "Professional"]] as const;
const PEOPLE = [["any", "MARA decides"], ["yes", "Someone speaking"], ["no", "Nobody on screen"]] as const;

const FOOTAGE = [["any", "MARA decides"], [0, "None, use what I have"], [1, "Up to 1 clip"], [2, "Up to 2 clips"]] as const;

/** Asks for one film. Planning is free; the price comes with the plan. */
export function FilmStart({ home, post }: { home: FilmsHome; /** The planned post this film goes into. */ post?: { id: string; title: string } }) {
  const router = useRouter(), [note, setNote] = useState(""), [register, setRegister] = useState<string>("any"), [people, setPeople] = useState<string>("any"), [newClips, setNewClips] = useState<"any" | 0 | 1 | 2>("any");
  const [photos, setPhotos] = useState<string[]>(() => home.photos.slice(0, 1).map((photo) => photo.id)), [clips, setClips] = useState(home.clips), [using, setUsing] = useState<string[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const flip = (list: string[], id: string, most: number) => (list.includes(id) ? list.filter((item) => item !== id) : list.length < most ? [...list, id] : list);
  async function start() {
    setBusy(true); setError("");
    try { const { id } = await askFilms<{ id: string }>("/api/voom/films", { wish: { note, register, people, newClips }, product: photos.length > 0, photos, clips: using, ...(post ? { post: post.id } : {}) }); router.push(`/app/films/${id}`); }
    catch (reason) { setError((reason as Error).message); setBusy(false); }
  }
  return (
    <form className="voom-card flex min-w-0 flex-col gap-6 p-5 sm:p-6" aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (!busy) void start(); }}>
      {post && <p className={FORM.note}>This film goes into your planned post <strong>{post.title}</strong>. Its caption, time and campaign stay as they are.</p>}
      <div className="min-w-0">
        <label htmlFor="film-note" className={FORM.label}>{post ? "Anything MARA should know?" : "What should it be about?"}</label>
        <textarea id="film-note" rows={3} maxLength={400} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} className={FORM.area} placeholder={post ? "Leave this empty and MARA works from the post." : "Leave this empty and MARA finds the idea herself."} />
        <span className={FORM.hint}>MARA already knows your business, your rules and this week&apos;s note.</span>
      </div>
      <fieldset className="min-w-0"><legend className={FORM.label}>Style</legend><div className="flex flex-wrap gap-2">{STYLES.map(([value, label]) => <Pill key={value} on={register === value} disabled={busy} onClick={() => setRegister(value)}>{label}</Pill>)}</div></fieldset>
      <fieldset className="min-w-0"><legend className={FORM.label}>People</legend><div className="flex flex-wrap gap-2">{PEOPLE.map(([value, label]) => <Pill key={value} on={people === value} disabled={busy} onClick={() => setPeople(value)}>{label}</Pill>)}</div>
        <p className={FORM.hint}>Anyone who speaks is an invented presenter made with AI, never a real customer.</p></fieldset>
      <fieldset className="min-w-0"><legend className={FORM.label}>New AI footage</legend><div className="flex flex-wrap gap-2">{FOOTAGE.map(([value, label]) => <Pill key={value} on={newClips === value} disabled={busy} onClick={() => setNewClips(value)}>{label}</Pill>)}</div>
        <p className={FORM.hint}>Each new clip adds to the price. Your own photos and clips don&apos;t.</p></fieldset>
      <fieldset className="min-w-0"><legend className={FORM.label}>Your product photos</legend>
        {home.photos.length ? <div className="flex flex-wrap gap-2.5">{home.photos.map((photo) => (
          <button key={photo.id} type="button" aria-pressed={photos.includes(photo.id)} aria-label={photo.shows || "Product photo"} disabled={busy} onClick={() => setPhotos(flip(photos, photo.id, 5))}
            className={cx("relative h-24 w-20 overflow-hidden rounded-[14px] border-2 bg-surface-2 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand", photos.includes(photo.id) ? "border-[var(--brand)]" : "border-transparent opacity-70 hover:opacity-100")}>
            {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived private link */}
            {photo.url && <img src={photo.url} alt="" className="h-full w-full object-cover" />}
            {photos.includes(photo.id) && <span className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-[var(--brand)] text-white"><Icon name="check" size={12} /></span>}
          </button>))}</div>
          : <p className={FORM.note}>There are no product photos in your Brand Kit yet. Without one, your product won&apos;t be shown, because MARA never invents what it looks like.</p>}
        {home.photos.length > 0 && <p className={FORM.hint}>The first one you choose is the one your product is checked against.</p>}
      </fieldset>
      <ClipShelf clips={clips} using={using} busy={busy} onUse={(id) => setUsing(flip(using, id, 4))} onChange={(next) => { setClips(next); setUsing((now) => now.filter((id) => next.some((clip) => clip.id === id))); }} />
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <button type="submit" disabled={busy || !home.allowed || home.week.full} className={cx(BTN.primary, "w-full sm:w-auto")}>{busy ? <ActionGlyph phase="busy" /> : <Icon name="sparkle" size={15} />} {busy ? "Starting…" : "Ask MARA for a plan"}</button>
        <p className="text-[13px] text-text-2">{!home.allowed ? "Films are part of the Pro and Max plans." : home.week.full ? "You've had your films for this week. You can ask for another when the oldest one is seven days old." : `The plan is free. You see the film and its price before anything is made. ${home.week.made} of ${home.week.limit} films made in the last seven days.`}</p>
      </div>
    </form>
  );
}

function ClipShelf({ clips, using, busy, onUse, onChange }: { clips: FilmsHome["clips"]; using: string[]; busy: boolean; onUse: (id: string) => void; onChange: (clips: FilmsHome["clips"]) => void }) {
  const picker = useRef<HTMLInputElement>(null), [file, setFile] = useState<File | null>(null), [shows, setShows] = useState(""), [rights, setRights] = useState(false), [step, setStep] = useState(""), [error, setError] = useState("");
  async function add() {
    if (!file || step) return; setError(""); setStep("Preparing your clip…");
    try {
      const { prepareClip } = await import("@/lib/creative/studio/prepare"), ready = await prepareClip(file, (share) => setStep(`Preparing your clip… ${Math.round(share * 100)}%`));
      setStep("Uploading…"); const { id, url } = await askFilms<{ id: string; url: string }>("/api/voom/films/clips", { action: "start", size: ready.bytes.length }), sent = await fetch(url, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: ready.bytes }).catch(() => null);
      if (!sent?.ok) throw new Error("The upload didn't finish. Please try again."); setStep("Checking…");
      onChange((await askFilms<{ clips: FilmsHome["clips"] }>("/api/voom/films/clips", { action: "keep", id, shows, rights })).clips); setFile(null); setShows(""); setRights(false);
    } catch (reason) { setError((reason as Error).message); } finally { setStep(""); }
  }
  async function remove(id: string) { setError(""); try { onChange((await askFilms<{ clips: FilmsHome["clips"] }>("/api/voom/films/clips", { action: "remove", id })).clips); } catch (reason) { setError((reason as Error).message); } }
  return (
    <fieldset className="min-w-0"><legend className={FORM.label}>Your own clips</legend>
      {clips.length > 0 && <ul className="mb-3 flex flex-col gap-2">{clips.map((clip) => (
        <li key={clip.id} className="flex min-w-0 items-center gap-3 rounded-[14px] border border-line bg-surface p-2">
          {clip.url && <video src={`${clip.url}#t=0.5`} muted playsInline preload="metadata" className="h-16 w-9 shrink-0 rounded-md bg-surface-2 object-cover" />}
          <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-[14px]"><input type="checkbox" checked={using.includes(clip.id)} disabled={busy} onChange={() => onUse(clip.id)} className="h-4 w-4 accent-[var(--brand)]" /><span className="min-w-0"><span className="block truncate">{clip.shows}</span><span className="text-[12.5px] text-text-3">{Math.round(clip.seconds)} seconds</span></span></label>
          <button type="button" className={FORM.smallBtn} disabled={busy} onClick={() => void remove(clip.id)} aria-label={`Remove clip: ${clip.shows}`}>Remove</button>
        </li>))}</ul>}
      <input ref={picker} type="file" accept="video/*" className="sr-only" aria-label="Choose a clip" tabIndex={-1} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(""); event.target.value = ""; }} />
      {!file ? <button type="button" className={BTN.quiet} disabled={busy} onClick={() => picker.current?.click()}><Icon name="video" size={15} /> Add a clip from your phone</button> : (
        <div className="flex min-w-0 flex-col gap-3 rounded-[14px] border border-line bg-surface p-3.5">
          <p className="truncate text-[14px] font-semibold">{file.name}</p>
          <div><label htmlFor="clip-shows" className={FORM.label}>What does it show?</label><input id="clip-shows" value={shows} maxLength={300} disabled={Boolean(step)} onChange={(event) => setShows(event.target.value)} className={FORM.field} placeholder="Pouring the first coffee of the day" /></div>
          <label className="flex cursor-pointer items-start gap-2.5 text-[13.5px] leading-relaxed text-text-2"><input type="checkbox" checked={rights} disabled={Boolean(step)} onChange={(event) => setRights(event.target.checked)} className="mt-1 h-4 w-4 shrink-0 accent-[var(--brand)]" />I may use this clip for advertising, and everyone recognisable in it is an adult who agreed to that.</label>
          <div className="flex flex-wrap items-center gap-2"><button type="button" className={FORM.smallPrimary} disabled={Boolean(step) || shows.trim().length < 3 || !rights} onClick={() => void add()}>{step ? "Adding…" : "Add clip"}</button><button type="button" className={FORM.smallBtn} disabled={Boolean(step)} onClick={() => setFile(null)}>Cancel</button><span role="status" className="text-[13px] text-text-2">{step}</span></div>
        </div>)}
      {error && <div className="mt-2"><ErrorNote>{error}</ErrorNote></div>}
      <p className={FORM.hint}>Upright, 2 to 20 seconds. To check a clip, Voom&apos;s AI provider watches it.</p>
    </fieldset>
  );
}
