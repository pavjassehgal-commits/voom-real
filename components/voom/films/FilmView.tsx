"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ActionGlyph, ErrorNote } from "@/components/voom/interaction";
import { Icon } from "@/components/voom/icons";
import { Badge, BTN, FORM, PageHeader } from "@/components/voom/redesign/ui";
import type { CustomerFilm, FilmStep } from "@/lib/creative/studio/customer-views";
import { cx } from "@/lib/voom/cx";
import { askFilms } from "./ask";

const STEPS: [FilmStep, string][] = [["planning", "Plan"], ["approve", "Your approval"], ["filming", "Filming"], ["checking", "Check"], ["finishing", "Finish"]];
const DOING: Partial<Record<FilmStep, string>> = { planning: "MARA is finding the idea and writing the film.", filming: "The new footage is being filmed. This takes a few minutes.", checking: "MARA is watching everything and correcting what isn't right.", finishing: "The finished film is being made." };
const WORKING: FilmStep[] = ["planning", "filming", "checking", "finishing"];
type Decision = "approve" | "discard" | "recover";

/** Follows one film and sends the owner's decisions. The work happens on the server, with or without this. */
export function useFilm(first: CustomerFilm, onChange?: (film: CustomerFilm) => void) {
  const [film, setFilm] = useState(first), [busy, setBusy] = useState<Decision | null>(null), [error, setError] = useState(""), working = WORKING.includes(film.step) && !film.paused, url = `/api/voom/films/${film.id}`;
  useEffect(() => {
    if (!working) return; let over = false, timer: ReturnType<typeof setTimeout>;
    const look = async () => { try { const next = await askFilms<CustomerFilm>(url, { action: "go_on" }); if (!over) { setFilm(next); setError(""); onChange?.(next); } } catch (reason) { if (!over) setError((reason as Error).message); } if (!over) timer = setTimeout(look, 5000); };
    void look(); return () => { over = true; clearTimeout(timer); };
  }, [working, url, onChange]);
  async function decide(action: Decision) {
    if (busy) return; setBusy(action); setError("");
    try { const next = await askFilms<CustomerFilm>(url, { action, credits: film.plan?.credits }); setFilm(next); onChange?.(next); return next; } catch (reason) { setError((reason as Error).message); } finally { setBusy(null); }
  }
  return { film, busy, error, working, decide };
}
export type FollowedFilm = ReturnType<typeof useFilm>;

export function FilmProgress({ film, working, error }: FollowedFilm) {
  const at = STEPS.findIndex(([step]) => step === film.step);
  return <>
    {film.step !== "ended" && film.step !== "done" && <ol className="mb-5 flex flex-wrap gap-x-5 gap-y-2" aria-label="Progress">{STEPS.map(([step, label], index) => <li key={step} aria-current={index === at ? "step" : undefined} className={cx("flex items-center gap-1.5 text-[13.5px]", index === at ? "font-semibold text-[var(--brand-ink)]" : index < at ? "text-text-2" : "text-text-3")}>{index < at ? <Icon name="check" size={13} /> : <span className={cx("h-2 w-2 rounded-full", index === at ? "bg-[var(--brand)]" : "bg-[var(--line-2)]")} />}{label}</li>)}</ol>}
    <p role="status" className={cx("mb-4 flex items-center gap-2 text-[14.5px] text-text-2", !working && "sr-only")}>{working && <ActionGlyph phase="busy" />}{DOING[film.step] ?? ""}{working && " You can close this; the film goes on without it."}</p>
    {film.paused && <p role="status" className={cx(FORM.warn, "mb-4")}>Films are paused for the moment, so this one is waiting. {film.step === "approve" ? "Nothing has been charged." : film.step === "planning" ? "Nothing has been charged. It goes on by itself later." : "It goes on by itself later. If it can't within a day, your credits come back."}</p>}
    {film.held && !film.paused && <p role="status" className={cx(FORM.warn, "mb-4")}>The film service has no room right now. MARA tries again by herself in a few minutes. Nothing is lost{film.step === "planning" ? "" : ", and if it can't be finished your credits come back"}.</p>}
    {error && <div className="mb-4"><ErrorNote>{error}</ErrorNote></div>}
  </>;
}
/** The plan the owner decides on: idea, scenes, new footage, and its price. */
export function FilmPlan({ film, busy, decide }: FollowedFilm) {
  const { plan } = film;
  return <>
    {film.leftOut.length > 0 && <div className={cx(FORM.warn, "mb-5")}><p className="font-semibold">Left out of this film</p><ul className="mt-1 list-disc pl-5">{film.leftOut.map((clip, index) => <li key={index}>{clip.shows}. {clip.why}</li>)}</ul></div>}
    {plan && (
        <section className="voom-card flex min-w-0 flex-col gap-5 p-5 sm:p-6">
          <div><h2 className="text-[18px] font-semibold">The idea</h2><p className="mt-1.5 text-[15px] leading-relaxed">{plan.idea}</p>{plan.truth && <p className="mt-2 text-[14px] leading-relaxed text-text-2">Why it fits your customers: {plan.truth}</p>}</div>
          <div><h3 className="text-[15px] font-semibold">Scene by scene, {Math.round(plan.seconds)} seconds</h3><ol className="mt-2 flex flex-col">{plan.scenes.map((scene, index) => <li key={index} className="flex gap-3 border-t border-line py-2.5 text-[14px]"><span className="w-10 shrink-0 tabular-nums text-text-3">{scene.seconds.toFixed(1)} s</span><span className="min-w-0"><span className="block">{scene.what}</span>{scene.words.length > 0 && <span className="block text-text-2">On screen: {scene.words.join(" / ")}</span>}</span></li>)}</ol></div>
          {plan.filmed.length > 0 && <div><h3 className="text-[15px] font-semibold">New footage, made with AI</h3><ul className="mt-2 flex flex-col gap-2 text-[14px]">{plan.filmed.map((shot, index) => <li key={index}><span className="block">{shot.what}</span>{shot.person && <span className="block text-text-2">Invented presenter: {shot.person}</span>}{shot.says.length > 0 && <span className="block text-text-2">Says: {shot.says.join(" ")}</span>}</li>)}</ul></div>}
          {plan.uses.length > 0 && <div><h3 className="text-[15px] font-semibold">From you</h3><p className="mt-1 text-[14px] text-text-2">{plan.uses.join(". ")}.</p></div>}
          {film.step === "approve" && <div className="flex flex-col gap-3 border-t border-line pt-5">
            <p className="text-[14.5px]"><strong>{plan.credits} credits.</strong> They are set aside when you approve, and given back if MARA can&apos;t finish the film.{film.already > 0 && plan.filmed.length > 0 && (film.already < plan.filmed.length ? ` ${film.already} of ${plan.filmed.length} clips are already made. MARA makes only what is missing.` : " All the footage is already made.")}</p>
            <div className="flex flex-col gap-2.5 sm:flex-row"><button type="button" className={cx(BTN.primary, "w-full sm:w-auto")} disabled={busy !== null || film.paused} onClick={() => void decide("approve")}>{busy === "approve" && <ActionGlyph phase="busy" />} {busy === "approve" ? "Approving…" : `Make this film for ${plan.credits} credits`}</button><button type="button" className={cx(BTN.outline, "w-full sm:w-auto")} disabled={busy !== null} onClick={() => void decide("discard")}>{busy === "discard" ? "Discarding…" : "Discard plan"}</button></div>
          </div>}
        </section>)}
  </>;
}

/** One film. The work happens on the server, so this page can be closed at any time. */
export function FilmView({ first }: { first: CustomerFilm }) {
  const router = useRouter(), followed = useFilm(first), { film, busy, decide } = followed, { plan } = film;
  async function recover() { const next = await decide("recover"); if (next && next.id !== film.id) router.replace(`/app/films/${next.id}`); }
  return (
    <div className="mx-auto min-w-0 max-w-[760px] pb-24">
      <PageHeader title={film.title} subtitle={film.step === "approve" ? "Read the plan. Nothing has been made or charged yet." : undefined} actions={film.test ? <Badge tone="t-amber">Test run</Badge> : undefined} />
      {film.test && <p className={cx(FORM.warn, "mb-4")}>This is a test. The idea, words and footage are samples made for an invented business, so they won&apos;t match yours. Nothing was sent to an AI provider.</p>}
      <FilmProgress {...followed} />

      {film.step === "done" && <section className="voom-card mb-5 flex flex-col gap-3 p-5 sm:p-6"><h2 className="text-[18px] font-semibold">{film.post?.inside ? "Your film is in its post" : "Your film is in your drafts"}</h2><p className="text-[14.5px] text-text-2">{film.post?.inside ? "The caption, time and campaign are as you left them. Watch it, then approve the post again." : film.post ? "The post it was for changed in the meantime, so MARA kept this film as a draft of its own and left the post alone." : "Watch it, write the caption, and approve it like any other post."} Nothing is published until you do.{film.corrections > 0 && ` MARA corrected it ${film.corrections === 1 ? "once" : `${film.corrections} times`} before handing it over.`}</p>{plan && plan.filmed.length > 0 && <p className="text-[13.5px] text-text-2">It contains realistic AI footage. Voom tells Instagram so, and Instagram labels it.</p>}<div className="flex flex-wrap gap-2.5">{(!film.post?.inside || film.post.studio) && <Link href={`/app/studio/${film.draftId}`} className={BTN.primary}>Open the {film.post?.inside ? "post" : "draft"}</Link>}<Link href="/app/library?tab=drafts" className={BTN.outline}>Go to Library</Link></div></section>}
      {film.ended && <section className="voom-card mb-5 flex flex-col gap-3 p-5 sm:p-6"><h2 className="text-[18px] font-semibold">This film wasn&apos;t made</h2><p className="text-[14.5px] text-text-2">{film.ended.why} {film.ended.credits}</p>{film.ended.recover && <p className="text-[14.5px] text-text-2">{film.ended.missing > 0 ? `The plan and everything filmed so far are still here. MARA can go on from there and make only the ${film.ended.missing === 1 ? "clip that is" : `${film.ended.missing} clips that are`} missing.` : "The plan and footage are still here. MARA can pick them up again, without planning or filming again."} You approve it first, as before.</p>}<div className="flex flex-col gap-2.5 sm:flex-row">{film.ended.recover && <button type="button" className={cx(BTN.primary, "w-full sm:w-auto")} disabled={busy !== null} onClick={() => void recover()}>{busy === "recover" && <ActionGlyph phase="busy" />} {busy === "recover" ? "Opening the plan…" : "Pick this plan up again"}</button>}<Link href="/app/films" className={cx(film.ended.recover ? BTN.outline : BTN.primary, "w-full sm:w-auto")}>Ask for another</Link></div></section>}

      <FilmPlan {...followed} />
    </div>
  );
}
