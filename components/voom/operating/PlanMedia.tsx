"use client";
/* eslint-disable @next/next/no-img-element -- private signed URLs expire and must bypass the public image optimizer */

import { useRef, useState } from "react";
import { Icon } from "@/components/voom/icons";
import { cx } from "@/lib/voom/cx";
import { GlassVideo } from "@/components/voom/interaction";
import { isVideoPost } from "@/lib/voom/plan-view";
import type { WorkflowSnapshot, WorkflowView } from "@/lib/voom/workflow/read";

/**
 * The one way Plan shows a post's picture or video.
 *
 * Preview links are private and last ten minutes, and every Plan refresh signs
 * a new one. So:
 *  - the link in use is kept while it still points at the same stored file, so
 *    a background refresh never restarts a playing video;
 *  - when a link stops working, the Plan is read once more for a new one and
 *    playback resumes where it was;
 *  - videos ask for their first frame, because iOS otherwise paints nothing.
 * It only ever reads. It never creates, retries or changes anything.
 */
const FIRST_FRAME = "#t=0.001";
const storedFile = (url: string | null) => url?.split("?")[0] ?? null;

let sharedRead: Promise<WorkflowSnapshot | null> | null = null;
/** Several cards can expire together; they share one read. */
function readPlan(): Promise<WorkflowSnapshot | null> {
  sharedRead ??= fetch("/api/plan", { cache: "no-store" })
    .then(async (response) => response.ok ? ((await response.json()) as { snapshot?: WorkflowSnapshot }).snapshot ?? null : null)
    .catch(() => null)
    .finally(() => { window.setTimeout(() => { sharedRead = null; }, 2000); });
  return sharedRead;
}

function usePreviewLink(draftId: string, url: string | null) {
  const [link, setLink] = useState(url);
  const [state, setState] = useState<"ok" | "renewing" | "failed">("ok");
  const renewed = useRef(false);
  // A different stored file (or none) replaces the preview immediately.
  const [file, setFile] = useState(storedFile(url));
  if (storedFile(url) !== file) { setFile(storedFile(url)); setLink(url); setState("ok"); }
  // After a failure, the next Plan refresh brings a newly signed link: try it once.
  const [failedWith, setFailedWith] = useState<string | null>(null);
  if (state === "failed" && url && url !== failedWith) { setFailedWith(url); if (url !== link) { setLink(url); setState("ok"); } }

  async function renew(manual = false) {
    if (state === "renewing" || (renewed.current && !manual)) { if (!manual) setState("failed"); return; }
    renewed.current = true;
    setState("renewing");
    const plan = await readPlan();
    const next = plan?.items.find((item) => item.draftId === draftId)?.mediaPreviewUrl ?? null;
    if (next && next !== link) { setLink(next); setState("ok"); } else setState("failed");
  }
  /** Media that loaded is healthy again, so a later expiry may renew once more. */
  const loaded = () => { renewed.current = false; setState("ok"); };
  return { link, state, renew, loaded };
}

/** Small, silent thumbnail. The placeholder sits underneath, so it is never a blank box. */
export function PlanThumb({ item, className }: { item: WorkflowView; className?: string }) {
  const { link, state, renew, loaded } = usePreviewLink(item.draftId, item.mediaPreviewUrl);
  const video = isVideoPost(item);
  return (
    <span aria-hidden="true" data-plan-thumb={link && state !== "failed" ? video ? "video" : "image" : "placeholder"}
      className={cx("relative grid shrink-0 place-items-center overflow-hidden rounded-[12px] bg-[var(--brand-soft)] text-[var(--brand-ink)]", className)}>
      <Icon name={item.format === "text" ? "file" : video ? "video" : "img"} size={18} />
      {link && state !== "failed" && (video
        ? <>
          <video src={link + FIRST_FRAME} muted playsInline preload="metadata" tabIndex={-1} onLoadedData={loaded} onError={() => void renew()} className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
          <span className="absolute bottom-1 right-1 grid h-5 w-5 place-items-center rounded-full bg-black/60 text-white"><Icon name="play" size={9} /></span>
        </>
        : <img src={link} alt="" loading="lazy" decoding="async" onLoad={loaded} onError={() => void renew()} className="absolute inset-0 h-full w-full object-cover" />)}
    </span>
  );
}

/** The large preview: a playable video or the full picture. */
export function PlanMedia({ draftId, title, url, video, className }: {
  draftId: string; title: string; url: string; video: boolean; className?: string;
}) {
  const { link, state, renew, loaded } = usePreviewLink(draftId, url);
  const resume = useRef<{ at: number; playing: boolean } | null>(null);
  if (!link || state === "failed") return (
    <div role="alert" className={cx("grid min-h-[180px] place-items-center rounded-[18px] border border-line bg-surface-2 p-5 text-center text-sm text-text-2", className)}>
      <span>
        <span className="block font-semibold text-text">This preview didn’t load</span>
        <span className="mt-1 block">Your {video ? "video" : "picture"} is still saved.</span>
        <button type="button" onClick={() => void renew(true)} className="mt-3 inline-flex min-h-11 items-center rounded-full border border-[var(--brand-line)] bg-surface px-4 font-semibold text-[var(--brand-ink)]">Load it again</button>
      </span>
    </div>
  );
  if (!video) return <img data-plan-visual="" src={link} alt={`Picture for ${title}`} onLoad={loaded} onError={() => void renew()}
    className={cx("mx-auto max-h-[52dvh] w-auto max-w-full rounded-[18px] border border-line bg-surface-2 object-contain", className)} />;
  return (
    <div data-plan-visual="" className={cx("relative mx-auto aspect-[9/16] w-full max-w-[min(100%,calc(52dvh*9/16))] overflow-hidden rounded-[18px] bg-[#15131c]", className)}>
      <span aria-hidden="true" className="absolute inset-0 grid place-items-center text-white/50"><Icon name="video" size={28} /></span>
      <GlassVideo data-plan-video="" src={link + FIRST_FRAME} preload="metadata" aria-label={`Video for ${title}`}
        wrapperClassName="!absolute inset-0" className="h-full w-full object-contain"
        onLoadedData={(event) => {
          loaded();
          const was = resume.current; resume.current = null;
          if (!was) return;
          event.currentTarget.currentTime = was.at;
          if (was.playing) void event.currentTarget.play().catch(() => { /* the customer can press play */ });
        }}
        onError={(event) => {
          resume.current = { at: event.currentTarget.currentTime, playing: !event.currentTarget.paused };
          void renew();
        }} />
      {state === "renewing" && <p role="status" className="absolute inset-x-0 top-3 text-center text-xs font-semibold text-white">Loading your video…</p>}
    </div>
  );
}
