"use client";

import { useCallback, useEffect, useState } from "react";
import { CopyButton } from "@/components/voom/interaction";
import { WaitingMessage } from "@/components/voom/feedback/Waiting";
import { Icon } from "@/components/voom/icons";
import { GenerationPanel, type ClientGeneration } from "@/components/voom/modals/GenerationPanel";
import { PlanMedia } from "@/components/voom/operating/PlanMedia";
import { StatusChip } from "@/components/voom/redesign/ui";
import { isVideoPost, planPostGroup, planPostLabel, planPostTone, zoneNameWithOffset } from "@/lib/voom/plan-view";
import { isActiveMediaStatus } from "@/lib/voom/workflow/state";
import { formatLocalDate } from "@/lib/voom/timezone";
import type { WorkflowSnapshot, WorkflowView } from "@/lib/voom/workflow/read";

/** Status and exact time, always with the business timezone. */
export function PlanPostFacts({ item, needsYou, timeZone }: { item: WorkflowView; needsYou: ReadonlySet<string>; timeZone: string }) {
  const group = planPostGroup(item, needsYou);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
      <StatusChip status={planPostTone(item, group)} label={planPostLabel(item, needsYou)} />
      <p data-plan-when="" className="min-w-0 text-[13.5px] text-text-2">
        {item.localTime
          ? <><b className="font-semibold text-text">{item.dayLabel}, {formatLocalDate(item.localDate).replace(/\s+\d{4}$/, "")} · {item.localTime}</b> <span className="whitespace-nowrap">{zoneNameWithOffset(timeZone, item.publishAt)}</span></>
          : "No time set"}
      </p>
    </div>
  );
}

/**
 * The post's picture or video, or the real progress of the job making it.
 * Opening this only reads: a generation is started solely by the labelled
 * buttons in the post's own actions.
 */
export function PlanPostVisual({ item, onChanged }: { item: WorkflowView; onChanged: (snapshot: WorkflowSnapshot, passive?: boolean) => void }) {
  if (item.format === "text") return null;
  const video = isVideoPost(item);
  const making = isActiveMediaStatus(item.mediaStatus) && !item.mediaSubmissionUncertain;
  const preview = item.mediaPreviewUrl
    ? <PlanMedia key={item.draftId} draftId={item.draftId} title={item.concept} url={item.mediaPreviewUrl} video={video} />
    : null;
  if (making) return <div className="min-w-0 space-y-3"><RunningJob item={item} onChanged={onChanged} />{preview}</div>;
  if (preview) return preview;
  return (
    <p data-plan-no-visual="" className="flex min-w-0 items-center gap-2.5 rounded-[14px] bg-surface-2 px-3.5 py-3 text-[13.5px] text-text-2">
      <Icon name={video ? "video" : "img"} size={17} className="shrink-0" />
      {item.hasMedia ? `Your ${video ? "video" : "picture"} is saved. Open the editor to see it.` : `No ${video ? "video" : "picture"} yet.`}
    </p>
  );
}

/** Create's own generation panel, following the job that is already running. */
function RunningJob({ item, onChanged }: { item: WorkflowView; onChanged: (snapshot: WorkflowSnapshot, passive?: boolean) => void }) {
  const [job, setJob] = useState<ClientGeneration | null>(null);
  const [checked, setChecked] = useState(false);
  const native = item.channel !== "instagram";
  const canBeVideo = item.format !== "post";
  const endpoint = `/api/${native ? "social-drafts" : "posts"}/${encodeURIComponent(item.draftId)}/generation`;
  useEffect(() => {
    if (!canBeVideo) return;
    let active = true;
    void fetch(endpoint, { cache: "no-store" })
      .then(async (response) => response.ok ? (await response.json() as { generation?: ClientGeneration | null }).generation ?? null : null)
      .catch(() => null)
      .then((generation) => { if (active) { setJob(generation); setChecked(true); } });
    return () => { active = false; };
  }, [canBeVideo, endpoint]);
  const settled = useCallback(async () => {
    try {
      const response = await fetch("/api/plan", { cache: "no-store" });
      const body = await response.json() as { snapshot?: WorkflowSnapshot };
      if (response.ok && body.snapshot) onChanged(body.snapshot);
    } catch { /* the card's own refresh shows the result */ }
  }, [onChanged]);

  if (job) return <GenerationPanel postId={item.draftId} kind={item.format === "story" ? "story" : "reel"} initial={job} preparing={false}
    onSettled={() => void settled()} watch={{ endpoint, label: "MARA is making your video" }} />;
  return (
    <div data-plan-making="" className="rounded-[16px] border border-line bg-surface-2 px-4 py-3.5">
      <p className="text-[14px] font-semibold text-text">{canBeVideo && !checked ? "Checking on your post…" : `MARA is making your ${isVideoPost(item) ? "video" : "picture"}`}</p>
      <WaitingMessage set={isVideoPost(item) ? "generic" : "image"} className="mt-1" />
      <p className="mt-1 text-[12.5px] text-text-2">It appears here when it is ready. You can close this.</p>
    </div>
  );
}

/** The caption as it will be posted, shortened until asked for. */
export function PlanCaption({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  const long = text.length > 220 || text.split("\n").length > 5;
  return (
    <div className="min-w-0">
      <p data-plan-caption="" className={`whitespace-pre-wrap break-words text-[14px] leading-relaxed text-text ${long && !open ? "line-clamp-5" : ""}`}>{text}</p>
      <div className="flex flex-wrap items-center gap-x-3">
        {long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="-ml-1 min-h-11 px-1 text-[13.5px] font-semibold text-[var(--brand-ink)]">{open ? "Show less" : "Show full caption"}</button>}
        <CopyButton text={text} what="caption" className="-ml-3" />
      </div>
    </div>
  );
}
