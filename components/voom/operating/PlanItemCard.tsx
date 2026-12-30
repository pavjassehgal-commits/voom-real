"use client";
/* eslint-disable @next/next/no-img-element -- private signed URLs expire and must bypass the public image optimizer */

import { uploadPostAsset } from "@/lib/post/upload-client";
import { failureText } from "@/lib/voom/failure-text";
import { useEffect, useRef, useState } from "react";
import { UnifiedEditor } from "@/components/voom/editor/UnifiedEditor";
import { ExplainedAction, GlassVideo, HoldButton, SlideToConfirm } from "@/components/voom/interaction";
import { creditCostForMedia, CREDIT_COSTS } from "@/lib/billing/credits";
import Link from "next/link";
import { PostFilm } from "@/components/voom/films/PostFilm";
import { useFilms } from "@/components/voom/films/engine";
import { useModal } from "@/lib/voom/modal";
import { LIBRARY_CALENDAR_HREF } from "@/lib/voom/library-view";
import { Icon } from "@/components/voom/icons";
import { Btn, Input, Tag } from "@/components/voom/ui/primitives";
import { ChannelPill, Disclosure, ProgressDots, StatePill } from "@/components/voom/workspace/ui";
import type { WorkflowView, WorkflowSnapshot } from "@/lib/voom/workflow/read";
import { planItemActions, type PlanAction, type PlanItemFacts, type WorkflowMode } from "@/lib/voom/workflow/next-actions";
import { MEDIA_GENERATION_HARD_TIMEOUT_MINUTES } from "@/lib/voom/workflow/state";
import { classifyReelProduction } from "@/lib/mara/reel-production";
import { currentScheduleDate, minScheduleTime } from "@/lib/voom/schedule-guard";
import { formatLocalTimeInput } from "@/lib/voom/timezone";
import { channelIdentity, workflowTone } from "@/lib/voom/workflow/presentation";
import { isTikTokProviderOwnedQueueStatus } from "@/lib/social/publish-state";
import {
  approvePlanItem,
  cancelPlanItemSchedule,
  choosePlanItemProduction,
  postPlanItemNow,
  producePlanItemMedia,
  reschedulePlanItem,
} from "@/lib/voom/workflow/actions-server";

/**
 * ONE Marketing Plan row = the ONE complete workflow for that item.
 *
 * The row derives its stage, headline, actions and explanation from the SAME
 * pure engine (lib/voom/workflow/next-actions.ts) the other screens use, over
 * the SAME shared snapshot rows — so Marketing Plan, Today, Approvals and the
 * Content Calendar can never disagree. Every action advances the SAME item in
 * place via the server actions; nothing creates a duplicate draft.
 *
 * Presentation: the row is deliberately dense (channel · concept · time ·
 * state · next action) so a seven-day plan reads as a timeline rather than
 * seven screens of cards. Everything secondary — MARA's reasoning, the
 * produced-visual preview, rescheduling and destructive options — lives behind
 * a native <details> disclosure, which also keeps the mobile layout compact.
 */

type PlanItemCardProps = {
  item: WorkflowView;
  hideImageGeneration?: boolean;
  mode: WorkflowMode;
  timeZone: string;
  onChanged: (snapshot: WorkflowSnapshot, passive?: boolean) => void;
  /**
   * Inside the Plan preview, which already shows the media, title, caption,
   * time and status: only the next step, every action and the background
   * detail are rendered here.
   */
  preview?: boolean;
  /** In the preview, the approve button lives in the dialog's fixed footer. */
  onPrimaryAction?: (action: PlanCardPrimaryAction) => void;
};
export type PlanCardPrimaryAction = { label: string; disabled: boolean; onClick: () => void } | null;

export function PlanItemCard(props: PlanItemCardProps) {
  return props.item.channel === "instagram"
    ? <InstagramPlanItemCard {...props} />
    : <NativeSocialPlanItemCard {...props} />;
}

/** How close this exact item is to being publishable, from its own real fields. */
export function readinessSteps(item: WorkflowView): { label: string; done: boolean }[] {
  const approved = item.approvalGranted === true;
  const scheduled = Boolean(item.publishAt) && ["scheduled", "publishing", "published"].includes(item.status)
    && (["scheduled", "publishing", "published", "claimed", "submitting", "uploading"].includes(item.queueStatus ?? "")
      || isTikTokProviderOwnedQueueStatus(item.queueStatus));
  if (item.channel === "linkedin") return [
    { label: "Text", done: Boolean(item.caption.trim()) },
    { label: "Approved", done: approved },
    { label: "Scheduled", done: scheduled },
  ];
  if (item.channel === "instagram") {
    return [
      { label: "Concept", done: Boolean(item.concept) },
      { label: "Visual", done: item.hasMedia },
      { label: "Approved", done: approved },
      { label: "Scheduled", done: scheduled },
    ];
  }
  return [
    { label: "Concept", done: Boolean(item.concept) },
    { label: "Video", done: item.hasMedia },
    { label: "Approved", done: approved },
    { label: "Scheduled", done: scheduled },
  ];
}

function InstagramPlanItemCard({
  item, mode, timeZone, onChanged, hideImageGeneration, preview = false, onPrimaryAction,
}: PlanItemCardProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"ok" | "error">("ok");
  const [rescheduling, setRescheduling] = useState(false);
  // The owner's Reels are films. A job the older engine already started is still followed to its end.
  const films = useFilms() && item.format === "reel" && item.status !== "media_delayed" && item.mediaStatus !== "queued" && item.mediaStatus !== "generating" && item.mediaStatus !== "processing";
  const fileRef = useRef<HTMLInputElement | null>(null);

  const production = item.format === "reel" ? reelProductionFacts(item) : null;
  const resolved: PlanItemFacts = {
    contentType: item.format as "post" | "reel" | "story",
    stage: item.status,
    failedStage: item.failedStage,
    mode,
    publishAt: item.publishAt || null,
    dayLabel: item.dayLabel,
    localTime: item.localTime,
    hasMedia: item.hasMedia,
    connectionReady: item.connectionReady,
    connectionIssue: item.connectionIssue,
    queueStatus: item.queueStatus,
    mediaFromMara: item.mediaFromMara,
    mediaStatus: item.mediaStatus,
    mediaSubmissionUncertain: item.mediaSubmissionUncertain,
    planningSubmissionUncertain: item.planningSubmissionUncertain,
    production,
  };
  const resolved2 = planItemActions(resolved);

  // While MARA is generating (or the worker is publishing, or the schedule is
  // held waiting for media) this card lazily refreshes the shared snapshot so
  // the stage advances in place — e.g. the visual arrives and the item moves
  // from Waiting for media to Scheduled on its own.
  const polling =
    item.status === "generating" || item.status === "publishing"
    || item.status === "waiting_for_media" || item.status === "media_delayed";
  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch("/api/plan", { cache: "no-store" });
        const body = await response.json() as { snapshot?: WorkflowSnapshot };
        if (!cancelled && body.snapshot) onChanged(body.snapshot, true);
      } catch { /* transient — keep polling */ }
    }, 8000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [polling, onChanged]);

  const { open: openModal } = useModal();
  async function refreshSnapshot() {
    try {
      const response = await fetch("/api/plan", { cache: "no-store" });
      const body = await response.json() as { snapshot?: WorkflowSnapshot };
      if (body.snapshot) onChanged(body.snapshot);
    } catch { /* the next refresh shows the truth */ }
  }

  async function run(key: string, effect: () => Promise<{ ok: boolean; message?: string; error?: string }>) {
    setBusy(key); setMessage("");
    try {
      const result = await effect();
      setMessageTone(result.ok ? "ok" : "error");
      setMessage(result.ok ? result.message ?? "Done." : result.error ?? "Voom couldn't complete that safely.");
      if (result.ok) {
        // The action is confirmed; failing to redraw the list must not undo that message.
        await refreshSnapshot();
        window.dispatchEvent(new Event("voom:data-changed"));
      }
    } catch (reason) {
      setMessageTone("error");
      setMessage(failureText(reason, "Voom couldn't reach the server. Please retry."));
    }
    setBusy(null);
  }

  function actionButton(action: PlanAction, dense?: boolean) {
    const busyNow = busy === action.id;
    const size = dense ? "sm" : "sm";
    if (action.disabled) {
      return <ExplainedAction key={action.id} label={action.label} reason={action.disabledReason ?? action.hint ?? "This isn’t available right now."} />;
    }
    if (action.id === "connect_channel") {
      return <Link key={action.id} href="/app/instagram" className="inline-flex items-center rounded-xl border border-line px-3 py-2 text-sm font-semibold text-text">{action.label}</Link>;
    }
    if (action.id === "film_yourself") {
      return <Btn key={action.id} variant={action.tone === "primary" ? "primary" : "outline"} size={size} disabled={busy !== null} onClick={() => void run(action.id, () => choosePlanItemProduction(item.draftId, "film_yourself"))}>
        {action.label}
      </Btn>;
    }
    if (action.id === "upload_asset") {
      return <Btn key={action.id} variant="outline" size={size} disabled={busy !== null} onClick={() => fileRef.current?.click()}>{action.label}</Btn>;
    }
    if (action.id === "approve_schedule") {
      return <Btn key={action.id} variant="primary" size={size} disabled={busy !== null} onClick={() => void run(action.id, () => approvePlanItem(item.draftId, item.contentVersion))}><Icon name="check" size={13} /> {action.label}</Btn>;
    }
    if (action.id === "open_approvals") {
      return <Link key={action.id} href="/app/approvals" className="inline-flex"><Btn variant="primary" size={size}>Open Approvals</Btn></Link>;
    }
    if (action.id === "produce_with_mara" || action.id === "regenerate_media" || action.id === "retry_media") {
      if (films) return <PostFilm key="film" post={item.draftId} quickBusy={busyNow} onDone={() => void refreshSnapshot()} onQuick={() => run(action.id, () => producePlanItemMedia(item.draftId, { regenerate: item.hasMedia || action.id !== "produce_with_mara", engine: "quick" }))} />;
      const regenerate = action.id === "regenerate_media";
      const produce = () => run(action.id, () => producePlanItemMedia(item.draftId, { regenerate }));
      // A delayed job is only checked again, never paid for twice: nothing to confirm.
      if (action.id === "retry_media" && item.status === "media_delayed") return <Btn key={action.id} variant="primary" size={size} phase={busyNow ? "busy" : "idle"} disabled={busy !== null} onClick={() => void produce()}>
        {busyNow ? "Checking…" : action.label}
      </Btn>;
      // The busy label stays neutral: whether this starts a NEW generation or only
      // re-checks the existing job is decided server-side, and the message below
      // reports what actually happened.
      return <HoldButton key={action.id} tone={action.tone === "primary" ? "paid" : "paid-quiet"} cost={creditCostForMedia({ mediaType: item.format === "reel" ? "video" : "image" })}
        busy={busyNow} disabled={busy !== null} onConfirm={produce}>
        <Icon name="spark" size={13} /> {action.label}
      </HoldButton>;
    }
    if (action.id === "change_picture") {
      // Opens the same editor as everywhere else. Restoring a version or
      // uploading there withdraws approval server-side; opening changes nothing.
      return <Btn key={action.id} variant="outline" size={size} disabled={busy !== null} onClick={() => openModal(
        <UnifiedEditor draftId={item.draftId} kind="instagram_post" onChanged={() => void refreshSnapshot()} />,
      )}>{action.label}</Btn>;
    }
    if (action.id === "change_time" || action.id === "reschedule") {
      return <Btn key={action.id} variant="outline" size={size} disabled={busy !== null} onClick={() => { setRescheduling((value) => !value); setMessage(""); }}>{action.label}</Btn>;
    }
    if (action.id === "post_now") {
      return <SlideToConfirm key={action.id} className="basis-full sm:max-w-[340px]" busy={busyNow} disabled={busy !== null} onConfirm={() => run(action.id, () => postPlanItemNow(item.draftId, item.contentVersion))}>Slide to post now</SlideToConfirm>;
    }
    if (action.id === "cancel_schedule") {
      return <HoldButton key={action.id} tone="danger" busy={busyNow} disabled={busy !== null} onConfirm={() => run(action.id, () => cancelPlanItemSchedule(item.draftId))}><Icon name="trash" size={13} /> {action.label}</HoldButton>;
    }
    return null;
  }

  // The preview lifts the approval into its always-visible footer.
  const footerApproval = onPrimaryAction ? resolved2.actions.find((action) => action.id === "approve_schedule" && !action.disabled) ?? null : null;
  // After a confirmed approval the saved plan can take a few seconds to catch up.
  // Until this post's own state moves, never offer the same approval again.
  const approvalKey = `${item.status}:${item.contentVersion}`;
  const [approvedKey, setApprovedKey] = useState<string | null>(null);
  const justApproved = approvedKey === approvalKey;
  const approveLabel = footerApproval ? justApproved ? "Approved" : busy === footerApproval.id ? "Approving…" : footerApproval.label : "";
  const approve = useRef(() => {});
  useEffect(() => {
    approve.current = () => { void run("approve_schedule", async () => {
      const result = await approvePlanItem(item.draftId, item.contentVersion);
      if (result.ok) setApprovedKey(approvalKey);
      return result;
    }); };
  });
  useEffect(() => {
    onPrimaryAction?.(approveLabel ? { label: approveLabel, disabled: busy !== null || justApproved, onClick: () => approve.current() } : null);
  }, [approveLabel, busy, justApproved, onPrimaryAction]);
  useEffect(() => () => onPrimaryAction?.(null), [onPrimaryAction]);

  const actions = resolved2.actions.filter((action) => action.id !== "choose_production" && action !== footerApproval
    && !(hideImageGeneration && ["produce_with_mara", "regenerate_media", "retry_media"].includes(action.id)));
  const showPrimary = (action: PlanAction) => action.tone === "primary" && !action.disabled;
  const primaryActions = actions.filter(showPrimary);
  const secondaryActions = actions.filter((action) => !showPrimary(action));
  // Everything the editor can change about a post that is not being made or sent.
  const editable = preview && !["generating", "publishing", "published"].includes(item.status) && item.failedStage !== "rejected"
    && !item.mediaSubmissionUncertain && !actions.some((action) => action.id === "change_picture");
  const editButton = editable && <Btn variant="outline" size="sm" disabled={busy !== null} onClick={() => openModal(
    <UnifiedEditor draftId={item.draftId} channel="instagram" onChanged={() => void refreshSnapshot()} />,
  )}>Edit post</Btn>;
  const explanation = <div className="min-w-0 space-y-1.5 text-[12.5px] leading-relaxed text-text-2">
    {resolved2.explanation.why && <ExplainLine icon="spark" label="Why" text={resolved2.explanation.why} />}
    <ExplainLine icon="film" label="Made" text={`${resolved2.explanation.what} · by ${resolved2.explanation.who}`} />
    <ExplainLine icon="clock" label={item.status === "scheduled" ? "Publishes" : "Proposed time"} text={resolved2.explanation.when ?? "Not scheduled yet"} />
    <ExplainLine icon="shield" label="Approval" text={resolved2.explanation.approval} />
    <ExplainLine icon="bolt" label="Automatic" text={resolved2.explanation.autoPublish} />
    {item.caption && !preview && <p className="line-clamp-4 whitespace-pre-wrap rounded-xl bg-surface-2 px-3 py-2 text-[12px] leading-relaxed text-text-3">{item.caption}</p>}
  </div>;

  return (
    <li className={preview ? "min-w-0 list-none" : "ws-row relative min-w-0 border-l-2 py-2.5 pl-3 pr-1 sm:pl-4"} style={preview ? undefined : { borderColor: workflowAccentFor(item.status) }}>
      <div className="flex min-w-0 flex-col gap-2.5">
        {!preview && <><div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <ChannelPill channel={item.channel} format={item.format} dense />
          <StatePill status={item.status} label={resolved2.stageLabel} dense />
          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-text-3">
            <Icon name="clock" size={11} />
            {item.dayLabel} · {item.localTime}
          </span>
        </div>

        <div className="flex min-w-0 flex-col gap-2.5 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-[14.5px] font-semibold leading-snug tracking-[-0.015em] text-text">{item.concept}</p>
            <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-text-3">{resolved2.explanation.what}</p>
            <ProgressDots className="mt-2" steps={readinessSteps(item)} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 lg:justify-end">
            {primaryActions.map((action) => actionButton(action))}
            {primaryActions.length === 0 && item.status === "generating" && (
              <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--blue)]">
                <span className="voom-dot-green pulse" aria-hidden="true" /> MARA is working
              </span>
            )}
          </div>
        </div></>}

        {!(preview && item.status === "generating") && <p className={preview ? "text-[14px] leading-relaxed text-text" : "text-[12.5px] font-semibold leading-relaxed text-text-2"}>{resolved2.headline}</p>}

        {!preview && item.status === "waiting_for_media" && <p role="status" className="rounded-xl border border-amber/35 bg-amber/10 px-3 py-2 text-[12px] text-amber">
          Scheduled, but it cannot publish until the visual is ready. Voom is holding the schedule — nothing is published early.
        </p>}
        {!preview && item.status === "media_delayed" && <p role="alert" className="rounded-xl border border-red/35 bg-red/10 px-3 py-2 text-[12px] text-red">
          Media generation is delayed, so the schedule is held — Voom will not publish until a real visual exists.
        </p>}
        {!preview && item.status === "media_timed_out" && <p role="alert" className="rounded-xl border border-red/35 bg-red/10 px-3 py-2 text-[12px] text-red">
          That generation ran past Voom&apos;s {MEDIA_GENERATION_HARD_TIMEOUT_MINUTES}-minute limit, so it cannot finish on its own and the schedule stays held. Nothing was published and nothing new was charged.
        </p>}
        {item.status === "missed" && (!preview || item.missedReason) && <p role="alert" className="rounded-xl border border-amber/35 bg-amber/10 px-3 py-2 text-[12px] text-amber">
          {item.missedReason ?? "Its scheduled time passed without publishing."} Voom never publishes hours late on its own.
        </p>}
        {item.status === "failed" && (!preview || item.failureMessage) && <p role="alert" className="rounded-xl border border-red/35 bg-red/10 px-3 py-2 text-[12px] text-red">
          {item.failureMessage ?? (item.failedStage === "media" ? "Media generation stopped safely. Nothing was published." : "Publishing stopped safely. Nothing was published twice.")}
        </p>}

        {preview ? <>
          {(actions.length > 0 || editButton) && <div data-plan-actions="" className="flex min-w-0 flex-wrap items-center gap-2 [&_button]:min-h-11">
            {primaryActions.map((action) => actionButton(action))}
            {editButton}
            {secondaryActions.map((action) => actionButton(action, true))}
          </div>}
        </> : <Disclosure summary="Details, options and MARA's reasoning">
          <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,220px)]">
            {explanation}
            {item.mediaPreviewUrl && <div className="min-w-0">
              {item.mediaMimeType?.startsWith("video/")
                ? <GlassVideo aria-label={`Video for ${item.concept}`} wrapperClassName="!rounded-xl" className="w-full object-cover" style={{ aspectRatio: "9 / 16" }} src={item.mediaPreviewUrl} muted preload="metadata" />
                : <img className="w-full rounded-xl border border-line object-cover" style={{ aspectRatio: item.format === "story" ? "9 / 16" : "1 / 1" }} src={item.mediaPreviewUrl} alt={`Visual for ${item.concept}`} />}
              <p className="mt-1 text-[11px] text-text-3">{item.mediaFromMara ? "Generated by MARA" : "Uploaded by you"} · stored privately in Voom</p>
            </div>}
          </div>

          {secondaryActions.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-2">
            {secondaryActions.map((action) => actionButton(action, true))}
          </div>}
        </Disclosure>}

        {rescheduling && <RescheduleForm
          timeZone={timeZone}
          defaults={{ date: item.localDate || currentScheduleDate(new Date(), timeZone), time: (item.publishAt ? formatLocalTimeInput(item.publishAt, timeZone) : "") || "18:30" }}
          busy={busy !== null}
          onSubmit={(date, time) => { setRescheduling(false); return run("reschedule", () => reschedulePlanItem(item.draftId, date, time, item.contentVersion)); }}
          onCancel={() => setRescheduling(false)}
        />}

        {message && <p role="status" className={`${preview ? "text-[13.5px]" : "text-[12px]"} ${messageTone === "ok" ? "text-green" : "text-red"}`}>{message}</p>}

        {preview && <Disclosure summary="Why MARA suggested this">{explanation}</Disclosure>}

        <input ref={fileRef} type="file" className="sr-only" accept={item.format === "post" ? "image/jpeg,image/png,image/webp" : "image/jpeg,image/png,image/webp,video/mp4,video/quicktime"}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            void run("upload", async () => {
              const response = await uploadPostAsset(item.draftId, file, "own_asset");
              const body = await response.json() as { error?: string; message?: string };
              return response.ok ? { ok: true, message: body.message } : { ok: false, error: body.error };
            });
          }} />
      </div>
    </li>
  );
}

function ExplainLine({ icon, label, text }: { icon: string; label: string; text: string }) {
  return (
    <span className="flex items-start gap-1.5">
      <Icon name={icon} size={12} className="mt-[3px] shrink-0 text-text-3" />
      <span className="min-w-0"><b className="font-semibold text-text-3">{label}:</b> {text}</span>
    </span>
  );
}

function NativeSocialPlanItemCard({ item, onChanged, preview = false }: PlanItemCardProps) {
  const { open } = useModal();
  const films = useFilms();
  const identity = channelIdentity(item.channel);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const requestToken = useRef<string | null>(null);
  const generationInFlight = useRef(false);
  const eligible = item.channel === "tiktok" && item.format === "video" || item.channel === "youtube" && item.format === "short";
  const generating = item.mediaStatus === "queued" || item.mediaStatus === "generating" || item.mediaStatus === "processing";
  // TikTok statuses include PostOnce sends whose outcome is unknown (never editable).
  const providerOwned = item.queueStatus === "uploading" || isTikTokProviderOwnedQueueStatus(item.queueStatus);
  // Each of these has its own explanation under the button or on the card.
  const nativeBlocked = providerOwned || item.mediaSubmissionUncertain || item.failedStage === "rejected" || item.status === "published" || item.canGenerateNativeVideo === false;
  const awaitingReview = preview && !providerOwned && (["ready_for_review", "needs_approval"].includes(item.status) || (item.channel === "linkedin" && item.status === "planned"));

  useEffect(() => {
    if (!eligible || !generating) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        // The preview's own progress panel already follows the running job.
        if (!preview) await fetch(`/api/social-drafts/${item.draftId}/generation`, { cache: "no-store" });
        const response = await fetch("/api/plan", { cache: "no-store" });
        const body = await response.json() as { snapshot?: WorkflowSnapshot };
        if (!cancelled && body.snapshot) onChanged(body.snapshot, true);
      } catch { /* durable media worker continues independently */ }
    }, 8000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [eligible, generating, item.draftId, onChanged, preview]);

  async function generate(engine?: "quick") {
    if (generationInFlight.current) return;
    generationInFlight.current = true;
    setBusy(true); setNotice(""); setError("");
    // Retain the same click identity after a network-ambiguous result.
    requestToken.current ??= window.crypto.randomUUID();
    try {
      const response = await fetch(`/api/social-drafts/${item.draftId}/generation`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: requestToken.current, ...(engine ? { engine } : {}) }),
      });
      const body = await response.json() as { error?: string; message?: string; generation?: { status: string } | null };
      if (!response.ok) {
        if (response.status < 500 || body.generation?.status === "failed") requestToken.current = null;
        throw new Error(body.error ?? "MARA couldn't start that video. Retry the same request.");
      }
      requestToken.current = null;
      setNotice(body.message ?? "Video generation started. Nothing was approved or queued.");
      await refresh();
    } catch (reason) { setError(failureText(reason, "Voom couldn't confirm generation. Retry the same request.")); }
    finally { generationInFlight.current = false; setBusy(false); }
  }

  async function refresh() {
    const response = await fetch("/api/plan", { cache: "no-store" });
    const body = await response.json() as { snapshot?: WorkflowSnapshot };
    if (body.snapshot) onChanged(body.snapshot);
  }

  return (
    <li className={preview ? "min-w-0 list-none" : "ws-row min-w-0 border-l-2 py-2.5 pl-3 pr-1 sm:pl-4"} style={preview ? undefined : { borderColor: workflowAccentFor(item.status) }}>
      <div className="flex min-w-0 flex-col gap-2.5">
        {!preview && <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <ChannelPill channel={item.channel} format={item.format} dense />
          <StatePill status={item.status} label={item.mediaSubmissionUncertain ? "Generation needs attention" : item.statusLabel} dense />
          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-text-3">
            <Icon name="clock" size={11} />
            {item.dayLabel} · {item.localTime}
          </span>
        </div>}

        <div className="flex min-w-0 flex-col gap-2.5 lg:flex-row lg:items-start lg:justify-between lg:gap-4">
          {!preview && <div className="min-w-0 flex-1">
            <p className="text-[14.5px] font-semibold leading-snug tracking-[-0.015em] text-text">{item.concept}</p>
            <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-text-3">
              {item.channel === "linkedin"
                ? "Personal-profile text post · connection and explicit approval required before publishing"
                : <>{item.hasMedia ? "Video attached and ready in Voom" : "No video file attached yet"} · {item.script.length > 0 ? `${item.script.length} script beat${item.script.length === 1 ? "" : "s"}` : "outline not set"}</>}
            </p>
            <ProgressDots className="mt-2" steps={readinessSteps(item)} />
          </div>}
          <div className={preview ? "flex min-w-0 flex-wrap items-center gap-2 [&_button]:min-h-11" : "flex min-w-0 flex-wrap items-center gap-2 lg:justify-end"}>
            {eligible && films && !generating && !item.mediaSubmissionUncertain && <PostFilm post={item.draftId} blocked={nativeBlocked ? "This post can't take a new video right now." : undefined} quickBusy={busy} onQuick={() => generate("quick")} onDone={() => void refresh()} />}
            {eligible && !(films && !generating && !item.mediaSubmissionUncertain) && !(preview && generating) && <HoldButton tone={preview && item.hasMedia ? "paid-quiet" : "paid"} busy={busy || generating} busyLabel={busy ? "Starting…" : "MARA is generating…"}
              cost={item.mediaSubmissionUncertain ? undefined : CREDIT_COSTS.video} hint={nativeBlocked ? "Not available right now" : undefined}
              disabled={nativeBlocked} onConfirm={() => generate()}><Icon name="spark" size={13} />
              {item.mediaSubmissionUncertain ? "Generation needs attention" : item.hasMedia || item.mediaStatus === "failed" ? "Generate a new video" : "Generate with MARA"}
            </HoldButton>}
            <Btn variant={awaitingReview ? "primary" : "outline"} size="sm" className={awaitingReview ? "order-first" : undefined} onClick={() => open(<UnifiedEditor draftId={item.draftId} channel={item.channel} onChanged={() => void refresh()} />)}>
              {item.channel === "linkedin" ? "Review LinkedIn draft" : awaitingReview ? "Review and approve" : preview && !providerOwned && item.status !== "published" ? "Edit post" : `Open ${identity.label} draft`}
            </Btn>
          </div>
        </div>

        {item.failureMessage && item.status === "failed" && <p role="alert" className="rounded-xl border border-red/35 bg-red/10 px-3 py-2 text-[12px] text-red">{item.failureMessage}</p>}
        {error && <p role="alert" className="text-[12px] text-red">{error}</p>}
        {eligible && item.mediaGenerationError && <p role="alert" className="text-[12px] text-red">{item.mediaGenerationError}</p>}
        {notice && <p role="status" className="text-[12px] text-text-2">{notice}</p>}
        {eligible && !films && <p className="text-[12px] text-text-3">Pro/Max · {CREDIT_COSTS.video} credits per new generation. Replacing a video withdraws old approval. Review the generated clip and platform disclosures before publishing.</p>}
        {eligible && item.canGenerateNativeVideo === false && <p className="text-[12px] text-amber">Upgrade to Pro or Max to generate videos with MARA.</p>}
        {eligible && providerOwned && <p className="text-[12px] text-amber">This post is already with the platform or published; its media cannot be replaced.</p>}
        {!preview && eligible && item.mediaPreviewUrl && <GlassVideo preload="metadata" src={item.mediaPreviewUrl}
          wrapperClassName="!rounded-xl" className="max-h-64 w-full bg-surface-2" aria-label={`${identity.label} video preview`} />}

        <Disclosure summary="Details and draft content">
          <div className="space-y-1.5 text-[12.5px] leading-relaxed text-text-2">
            <span className="block">Source: {item.sourceLabel} · {item.contentTypeLabel}</span>
            {item.description && <span className="line-clamp-3 block">Description: {item.description}</span>}
            {item.caption && !preview && <p className="line-clamp-4 whitespace-pre-wrap rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-text-3">{item.caption}</p>}
            <Link href={LIBRARY_CALENDAR_HREF} className="inline-flex items-center gap-1 pt-1 text-[12px] font-semibold text-brand hover:underline">
              See it on the Content Calendar <Icon name="arrow" size={12} />
            </Link>
          </div>
        </Disclosure>
      </div>
    </li>
  );
}

function workflowAccentFor(status: string): string {
  const tone = workflowTone(status);
  if (tone === "green") return "var(--green)";
  if (tone === "amber") return "var(--amber)";
  if (tone === "red") return "var(--red)";
  if (tone === "blue") return "var(--blue)";
  return "transparent";
}

function RescheduleForm({ timeZone, defaults, busy, onSubmit, onCancel }: {
  timeZone: string;
  defaults: { date: string; time: string };
  busy: boolean;
  onSubmit: (date: string, time: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [date, setDate] = useState(defaults.date);
  const [time, setTime] = useState(defaults.time);
  const [error, setError] = useState("");
  const minTime = minScheduleTime(date, new Date(), timeZone);
  return <div className="rounded-xl border border-line bg-surface-2 p-3.5">
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-[11.5px] font-semibold text-text-3">Date<Input type="date" className="mt-1 w-[148px]" value={date} min={currentScheduleDate(new Date(), timeZone)} onChange={(event) => setDate(event.currentTarget.value)} /></label>
      <label className="text-[11.5px] font-semibold text-text-3">Time<Input type="time" className="mt-1 w-[116px]" value={time} min={minTime} onChange={(event) => setTime(event.currentTarget.value)} /></label>
      <Btn variant="primary" size="sm" disabled={busy} onClick={() => {
        if (!date || !time) return setError("Choose a date and a time.");
        setError("");
        void onSubmit(date, time);
      }}>Save time</Btn>
      <Btn variant="ghost" size="sm" disabled={busy} onClick={onCancel}>Cancel</Btn>
    </div>
    <p className="mt-1.5 text-[11px] text-text-3">Times are in your business timezone{timeZone ? ` (${timeZone.replace("_", " ")})` : ""}. Past times are rejected here and on the server.</p>
    {error && <p role="alert" className="mt-1.5 text-[12px] text-red">{error}</p>}
  </div>;
}

/** Reel production facts, preferring the stored action state over re-derivation. */
function reelProductionFacts(item: WorkflowView): PlanItemFacts["production"] {
  if (item.format !== "reel") return null;
  const stored = item.production;
  const derived = classifyReelProduction({ concept: item.concept, script: item.caption });
  return {
    recommendedMethod: stored?.recommendedMethod ?? derived.recommendedMethod,
    availableMethods: stored?.availableMethods ?? derived.availableMethods,
    selectedMethod: stored?.selectedMethod ?? null,
    maraOption: stored?.maraOption ?? derived.maraOption,
    recommendationReason: stored?.recommendedMethod === "film_yourself"
      ? "Authentic real-world footage performs best for this concept."
      : null,
  };
}

/** Kept for the shared status vocabulary: identical tone mapping everywhere. */
export function stageTone(status: string): string {
  const tone = workflowTone(status);
  if (tone === "green") return "t-green";
  if (tone === "amber") return "t-amber";
  if (tone === "red") return "t-red";
  if (tone === "blue") return "t-blue";
  return "t-grey";
}

export function StageTag({ status, label }: { status: string; label: string }) {
  return <Tag tone={stageTone(status)}>{label}</Tag>;
}
