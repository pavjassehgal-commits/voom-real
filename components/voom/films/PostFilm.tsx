"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActionGlyph, ErrorNote, HoldButton } from "@/components/voom/interaction";
import { Icon } from "@/components/voom/icons";
import { BTN } from "@/components/voom/redesign/ui";
import { CREDIT_COSTS } from "@/lib/billing/credits";
import type { CustomerFilm, PostFilmHome } from "@/lib/creative/studio/customer-views";
import { cx } from "@/lib/voom/cx";
import { askFilms } from "./ask";
import { FilmPlan, FilmProgress, useFilm } from "./FilmView";

/**
 * The film for one planned post, wherever that post is shown: the Weekly Plan, the editors, campaigns and Approvals.
 * Asking for a plan is free. Nothing is made or charged before the owner approves that plan and its price.
 */
export function PostFilm({ post, note = "", blocked, onQuick, quickBusy = false, onDone }: {
  post: string; /** What the owner typed for MARA on that screen. */ note?: string;
  /** Why this post can't change right now, in the words of the screen it is on. */ blocked?: string;
  /** Starts the older, silent six-second video. Offered apart, and never chosen for the owner. */ onQuick?: () => unknown;
  quickBusy?: boolean; onDone?: () => void;
}) {
  const [home, setHome] = useState<PostFilmHome | null>(null), [error, setError] = useState(""), [starting, setStarting] = useState(false), url = `/api/voom/films?post=${encodeURIComponent(post)}`;
  const load = useCallback(async () => { try { const next = await askFilms<PostFilmHome>(url); setHome(next); setError(""); } catch (reason) { setError((reason as Error).message); } }, [url]);
  useEffect(() => { let over = false; void askFilms<PostFilmHome>(url).then((next) => { if (!over) setHome(next); }, (reason: Error) => { if (!over) setError(reason.message); }); return () => { over = true; }; }, [url]);
  const done = useRef(onDone); useEffect(() => { done.current = onDone; });
  const settled = useCallback(() => { done.current?.(); window.dispatchEvent(new Event("voom:data-changed")); void load(); }, [load]);
  async function start() {
    if (starting) return; setStarting(true); setError("");
    try { await askFilms<{ id: string }>("/api/voom/films", { post, wish: { note: note.trim().slice(0, 400) } }); await load(); } catch (reason) { setError((reason as Error).message); } finally { setStarting(false); }
  }
  if (!home) return <div data-post-film="" className="basis-full">{error ? <><ErrorNote>{error}</ErrorNote><button type="button" className={cx(BTN.quiet, "mt-2")} onClick={() => void load()}>Try again</button></> : <p role="status" className="flex items-center gap-2 text-[13.5px] text-text-2"><ActionGlyph phase="busy" />Checking this post&apos;s film…</p>}</div>;
  const { film } = home, open = film && !["done", "ended"].includes(film.step);
  if (open) return <div data-post-film="" className="basis-full"><OpenFilm key={film.id} first={film} approved={home.approved} onSettled={settled} /></div>;
  const why = blocked ?? (!home.open ? "This post can't take a new video any more." : home.paused ? "Films are paused for the moment. Nothing was charged." : !home.allowed ? "Films are part of the Pro and Max plans." : home.week.full ? "You've had your films for this week. You can ask for another when the oldest one is seven days old." : "");
  return (
    <div data-post-film="" className="flex min-w-0 basis-full flex-col gap-2.5">
      {film?.step === "done" && <p role="status" className="text-[13.5px] text-text-2">{film.post?.inside ? "MARA's film is in this post. Watch it, then approve the post." : <>This post changed while its film was being made, so the film is <Link className="font-semibold text-[var(--brand-ink)] underline" href={`/app/studio/${film.draftId}`}>a draft of its own</Link>.</>}</p>}
      {film?.ended && film.ended.why && <p role="status" className="text-[13.5px] text-text-2">{film.ended.why} {film.ended.credits}{film.ended.recover && <> <Link className="font-semibold text-[var(--brand-ink)] underline" href={`/app/films/${film.id}`}>Pick this plan up again</Link></>}</p>}
      {home.elsewhere ? <p className="text-[13.5px] text-text-2">MARA is working on <Link className="font-semibold text-[var(--brand-ink)] underline" href={`/app/films/${home.elsewhere}`}>another film</Link>. She makes one at a time.</p> : <>
        <button type="button" className={cx(BTN.primary, "w-full sm:w-auto sm:self-start")} disabled={starting || Boolean(why)} onClick={() => void start()}>{starting ? <ActionGlyph phase="busy" /> : <Icon name="sparkle" size={15} />} {starting ? "Starting…" : film?.step === "done" ? "Plan a different film" : "Plan this video with MARA"}</button>
        <p className="text-[13px] leading-relaxed text-text-2">{why || <>MARA plans a film around this post&apos;s idea and caption{home.product ? ", with your product photo" : ". Without a product photo in your Brand Kit, she won't show your product"}. The plan is free, and you see its price before anything is made. <Link className="font-semibold text-[var(--brand-ink)] underline" href={`/app/films?post=${post}`}>Choose style, people or your own clips</Link></>}</p>
      </>}
      {error && <ErrorNote>{error}</ErrorNote>}
      {onQuick && !blocked && home.open && <details className="text-[13px] text-text-2"><summary className="min-h-11 cursor-pointer content-center font-semibold">Use the older quick video instead</summary><p className="mb-2">Six seconds, without sound, made in one go. You don&apos;t see a plan first.</p><HoldButton tone="paid-quiet" cost={CREDIT_COSTS.video} busy={quickBusy} busyLabel="Starting…" disabled={quickBusy} onConfirm={onQuick}>Make a quick silent video</HoldButton></details>}
    </div>
  );
}

function OpenFilm({ first, approved, onSettled }: { first: CustomerFilm; approved: boolean; onSettled: () => void }) {
  const over = useRef(false), changed = useCallback((film: CustomerFilm) => { if (["done", "ended"].includes(film.step) && !over.current) { over.current = true; onSettled(); } }, [onSettled]);
  const followed = useFilm(first, changed), { film } = followed;
  return <div className="min-w-0"><p className="mb-3 text-[15px] font-semibold">{film.step === "approve" ? `MARA's plan: ${film.title}` : "MARA's film for this post"}</p>{film.test && <p className="mb-3 text-[13px] text-text-2">This is a test. The plan and footage are samples and won&apos;t match your business.</p>}{approved && <p role="status" className="mb-3 rounded-[14px] bg-[var(--amber-soft)] px-3.5 py-2.5 text-[13.5px] text-text">Your current approval stays until the film arrives. Then the post waits for you to approve it again, so leave time before it goes out.</p>}<FilmProgress {...followed} /><FilmPlan {...followed} /></div>;
}
