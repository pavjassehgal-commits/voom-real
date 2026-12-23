"use client";

import { useCallback, useEffect, useState } from "react";
import { Btn, Field, Tag, Textarea, Input } from "@/components/voom/ui/primitives";
import { CopyButton, ErrorNote, SlideToConfirm, useFlash, useReveal } from "@/components/voom/interaction";
import { ModalBody, ModalFoot, ModalHead, ModalShell } from "@/components/voom/ui/Modal";
import { useModal } from "@/lib/voom/modal";
import { useVoomState } from "@/lib/voom/store";
import { editorScheduleInput, editorScheduleInstant } from "@/lib/voom/editor-schedule";
import { editorRulesFor } from "@/lib/voom/editor/channel-rules";
import { LINKEDIN_LADDER, linkedinLadderStep } from "@/lib/voom/editor/state-view";
import { StateLadder } from "@/components/voom/editor/EditorState";
import { SuccessCheck } from "@/components/voom/feedback/SuccessCheck";
import { successChime } from "@/lib/voom/sound";
import { beginHapticGesture, haptic } from "@/lib/voom/haptics";

/**
 * Wave 2.3 — LinkedIn in the shared editor.
 *
 * Same frame as every channel (title + status, text, When, Close / Save /
 * Approve) while keeping LinkedIn's own rules, enforced by the existing
 * version-checked routes and database functions:
 * - Text only, up to 3,000 characters, public on the connected personal profile.
 * - Approval covers the exact SAVED text, with an explicit consent tick.
 *   Unsaved text can never be approved; there is no implicit save here.
 * - A claimed, submitting, published or uncertain post is locked; Voom never
 *   resends it.
 * Connecting or disconnecting LinkedIn stays on the LinkedIn page.
 */

interface LinkedInDraft { id: string; title?: string | null; content: string; status: string; content_version: number; proposed_publish_at: string | null }
interface LinkedInQueue { draft_id: string; status: string; scheduled_at: string; provider_ref: string | null; failure_code: string | null }
interface LinkedInConnection { configured: boolean; connected: boolean; id: string | null; memberSub: string | null; displayName: string | null; status: string }

const LOCKED = new Set(["claimed", "submitting", "published", "uncertain"]);
const MAX = editorRulesFor("linkedin_text")?.captionMax ?? 3000;

async function call(path: string, init?: RequestInit) {
  const response = await fetch(`/api/integrations/linkedin/${path}`, { cache: "no-store", ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "The action could not be confirmed. Refresh before retrying.");
  return body;
}

export function LinkedInEditorModal({ draftId, onChanged }: { draftId: string; onChanged?: () => void }) {
  const { close } = useModal();
  const { timeZone } = useVoomState();
  const [draft, setDraft] = useState<LinkedInDraft | null>(null);
  const [job, setJob] = useState<LinkedInQueue | null>(null);
  const [connection, setConnection] = useState<LinkedInConnection | null>(null);
  const [text, setText] = useState("");
  const [schedule, setSchedule] = useState("");
  /** True only after the owner edits "When"; an untouched field keeps the saved time. */
  const [scheduleTouched, setScheduleTouched] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, flashDone] = useFlash<string>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** Milestone confirmation (save/approve): animated check + optional chime. */
  const [celebration, setCelebration] = useState("");
  const goodNews = useReveal<HTMLDivElement>(celebration || notice);

  function celebrate(message: string) {
    setCelebration(message);
    successChime();
    haptic("success", beginHapticGesture());
  }

  /** keepTyping: refresh saved authority without replacing what is being typed. */
  const load = useCallback(async (keepTyping = false) => {
    const [status, rows] = await Promise.all([
      call("status"),
      call(`drafts?draft=${encodeURIComponent(draftId)}`),
    ]);
    const found = (rows.drafts as LinkedInDraft[] | undefined)?.find((row) => row.id === draftId) ?? null;
    if (!found) throw new Error("That LinkedIn draft is unavailable.");
    setConnection(status.connection as LinkedInConnection);
    setDraft(found);
    setJob((rows.queue as LinkedInQueue[] | undefined)?.find((row) => row.draft_id === draftId) ?? null);
    setConfirmed(false);
    if (!keepTyping) {
      setConfirmDiscard(false);
      setScheduleTouched(false);
      setText(found.content);
      // A recommended time is not approval; only a future one is prefilled.
      const when = found.proposed_publish_at ? Date.parse(found.proposed_publish_at) : NaN;
      setSchedule(Number.isFinite(when) && when > Date.now() ? editorScheduleInput(found.proposed_publish_at, timeZone) : "");
    }
  }, [draftId, timeZone]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      load().catch((reason) => setError(reason instanceof Error ? reason.message : "LinkedIn could not be loaded."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function act(name: string, action: () => Promise<string>, options: { celebrate?: boolean } = {}) {
    if (busy) return;
    setBusy(name); setError(""); setNotice(""); setCelebration("");
    try {
      const message = await action();
      if (options.celebrate) { celebrate(message); flashDone(name); }
      else setNotice(message);
      onChanged?.();
      window.dispatchEvent(new Event("voom:data-changed"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The action did not complete.");
    } finally {
      setBusy(null);
    }
  }

  const locked = Boolean(job && LOCKED.has(job.status));
  const rejected = draft?.status === "rejected";
  const saved = !draft || text.trim() === draft.content;
  let saveSchedule: string | null = draft?.proposed_publish_at ?? null;
  let scheduleError = "";
  if (draft && scheduleTouched) {
    try { saveSchedule = editorScheduleInstant(schedule, timeZone, draft.proposed_publish_at); }
    catch (reason) { scheduleError = reason instanceof Error ? reason.message : "Choose a valid date and time."; }
  }
  const scheduleDirty = Boolean(draft) && scheduleTouched && (Boolean(scheduleError) || saveSchedule !== draft!.proposed_publish_at);
  const isDirty = Boolean(draft) && (!saved || scheduleDirty);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  function requestClose() {
    if (busy !== null) return;
    if (isDirty) { setConfirmDiscard(true); return; }
    close();
  }

  const head = <ModalHead title={editorRulesFor("linkedin_text")?.label ?? "LinkedIn Post"} sub="Text post · public on your personal LinkedIn profile" onClose={requestClose} />;
  if (!draft) {
    return (
      <ModalShell wide maxWidth={640} escapeToClose={false}>
        {head}
        <ModalBody>
          {error ? <div role="alert" className="rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">{error}</div>
            : <p className="text-sm text-text-3">Loading your draft…</p>}
        </ModalBody>
      </ModalShell>
    );
  }
  const blocker = !connection?.configured ? "LinkedIn isn't set up on this server yet."
    : !connection.connected ? "Connect or reconnect LinkedIn on the LinkedIn page before approving."
    : locked ? "This post is already claimed, submitting, published or awaiting LinkedIn. Voom will not resend it."
    : rejected ? "This draft was rejected. Save a revised draft before approving again."
    : !saved ? "Save your text first. LinkedIn approval covers the exact saved text."
    : !confirmed ? "Tick the confirmation to approve this exact saved text." : "";
  const approve = () => act("approve", async () => {
    if (!draft) throw new Error("That LinkedIn draft is unavailable.");
      if (!connection?.id || !connection.memberSub) throw new Error("Connect LinkedIn before approving.");
      const result = await call(`drafts/${draftId}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve", version: Number(draft.content_version), confirmed: true,
          connectionId: connection.id, memberSub: connection.memberSub,
          scheduledAt: editorScheduleInstant(schedule, timeZone, draft.proposed_publish_at) }) });
      await load(true);
      return result.message ?? "Approved in Voom. Nothing is Published until LinkedIn confirms.";
  }, { celebrate: true });

  const statusLabels: Record<string, string> = {
    published: "Published",
    scheduled: "Scheduled",
    claimed: "Submitting",
    submitting: "Submitting",
    failed: "Failed",
    permission_required: "Reconnect LinkedIn",
    uncertain: "Not confirmed by LinkedIn",
    cancelled: "Cancelled",
  };
  const statusLabel = job ? (statusLabels[job.status] ?? job.status.replaceAll("_", " ")) : draft.status === "approved" ? "Approved" : rejected ? "Rejected" : "Draft";
  const statusTone = job?.status === "published" ? "t-green"
    : job?.status === "failed" || job?.status === "permission_required" ? "t-red"
    : job?.status === "uncertain" || job?.status === "claimed" || job?.status === "submitting" ? "t-amber"
    : draft.status === "approved" || job?.status === "scheduled" ? "t-blue"
    : rejected ? "t-grey" : "t-amber";
  const failureLabels: Record<string, string> = {
    permission_required: "LinkedIn revoked publishing permission. Reconnect LinkedIn before retrying.",
    token_expired: "Your LinkedIn connection expired. Reconnect LinkedIn before retrying.",
    rate_limited: "LinkedIn rate-limited this request. Wait a moment before retrying.",
    uncertain: "LinkedIn didn't confirm the result. Check your LinkedIn profile before retrying so nothing posts twice.",
    provider_error: "LinkedIn returned an error. Wait a moment and review before retrying.",
  };
  const failureDetail = job && (job.status === "failed" || job.status === "permission_required" || job.status === "uncertain")
    ? (job.failure_code && failureLabels[job.failure_code]) || "LinkedIn didn't confirm this post. Check your profile and connection before trying again."
    : null;

  return (
    <ModalShell wide maxWidth={640} escapeToClose={false}>
      {head}
      <ModalBody>
        {confirmDiscard ? (
          <div role="alert" className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber/35 bg-amber/10 px-3.5 py-2.5 text-sm text-text">
            <span>You have unsaved changes. Close and discard them?</span>
            <div className="flex gap-2">
              <Btn variant="ghost" size="sm" onClick={() => setConfirmDiscard(false)}>Keep editing</Btn>
              <Btn variant="danger" size="sm" onClick={close}>Discard changes</Btn>
            </div>
          </div>
        ) : null}
        {failureDetail ? <div role="alert" className="mb-3.5 rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">{failureDetail}</div> : null}
        {error ? <ErrorNote className="mb-3.5">{error}</ErrorNote> : null}
        {notice ? <div ref={celebration ? undefined : goodNews} role="status" className="mb-3.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-sm text-green">{notice}</div> : null}
        {celebration ? (
          <div ref={goodNews} role="status" className="mb-3.5 flex items-start gap-2.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-sm text-green">
            <SuccessCheck size={18} className="mt-0.5" />
            <span>{celebration}</span>
          </div>
        ) : null}
        {/* State first: the ladder shows where this post is before any button (UX rule 4). */}
        <div className="mb-3">
          <StateLadder
            steps={LINKEDIN_LADDER}
            current={linkedinLadderStep({ jobStatus: job?.status ?? null, status: draft.status })}
            note={rejected ? "Rejected" : undefined}
          />
        </div>
        <div className="mb-3 flex flex-wrap gap-2">
          <Tag tone="t-grey">LinkedIn</Tag>
          <Tag tone={statusTone}>{statusLabel}</Tag>
          <Tag tone={isDirty ? "t-amber" : "t-grey"}>{busy === "save" ? "Saving…" : isDirty ? "Unsaved changes" : "Saved"}</Tag>
          {connection?.displayName ? <Tag tone="t-grey">{connection.displayName}</Tag> : null}
        </div>
        <Field label="Post text" hint={`${text.length}/${MAX.toLocaleString()} characters · text only · public`}>
          <Textarea rows={8} maxLength={MAX} value={text} disabled={busy !== null || locked}
            onChange={(event) => { setText(event.target.value); setConfirmed(false); }} />
        </Field>
        <Field label="When" hint={`Business time · ${timeZone}. Leave empty to post as soon as approved. Approved posts are picked up within about five minutes.`}>
          <Input type="datetime-local" value={schedule} disabled={busy !== null || locked}
            onChange={(event) => { setSchedule(event.target.value); setScheduleTouched(true); setConfirmed(false); }} />
        </Field>
        <label className="mb-2 flex items-start gap-3 text-sm text-text-2">
          <input type="checkbox" className="mt-1" checked={confirmed} disabled={busy !== null || locked || !saved || rejected || !connection?.connected}
            onChange={(event) => setConfirmed(event.target.checked)} />
          <span>I approve this exact saved text for public posting to {connection?.displayName ?? "my connected profile"}{schedule ? " at the selected time" : " now"}. Saving alone does not publish it.</span>
        </label>
        {scheduleError ? <p role="alert" className="text-[12.5px] text-red">{scheduleError}</p> : null}
        {blocker ? <p role="status" className="text-[12.5px] text-text-3">{blocker}</p> : null}
        {job?.provider_ref ? <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-text-3"><span className="break-all">LinkedIn confirmed: {job.provider_ref}</span><CopyButton text={job.provider_ref} what="LinkedIn reference" /></div> : null}
      </ModalBody>
      <ModalFoot className="justify-between">
        <Btn variant="ghost" onClick={requestClose}>Close</Btn>
        <div className="flex flex-wrap gap-2">
          {!locked && !rejected ? (
            <Btn variant="ghost" disabled={busy !== null} onClick={() => void act("reject", async () => {
              const result = await call(`drafts/${draftId}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ action: "reject", version: Number(draft.content_version), text: draft.content, scheduledAt: null }) });
              await load();
              return result.message ?? "Rejected. Unsubmitted publishing was cancelled.";
            })}>Reject</Btn>
          ) : null}
          <Btn variant="outline" phase={busy === "save" ? "busy" : done === "save" ? "done" : "idle"} disabled={busy !== null || locked || !text.trim() || Boolean(scheduleError) || (saved && !scheduleDirty)} onClick={() => void act("save", async () => {
            const result = await call(`drafts/${draftId}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "save", version: Number(draft.content_version), text: text.trim(), scheduledAt: saveSchedule }) });
            await load(true);
            setScheduleTouched(false);
            return result.message ?? "Saved. Review and approve this version before publishing.";
          }, { celebrate: true })}>{busy === "save" ? "Saving…" : "Save draft"}</Btn>
          {/* Posting straight away is a slide; choosing a time stays an ordinary button. */}
          {schedule
            ? <Btn variant="primary" phase={busy === "approve" ? "busy" : done === "approve" ? "done" : "idle"} disabled={busy !== null || Boolean(blocker)} onClick={() => void approve()}>{busy === "approve" ? "Approving…" : "Approve and schedule"}</Btn>
            : <SlideToConfirm className="sm:w-[330px]" busy={busy === "approve"} busyLabel="Approving…" disabled={busy !== null || Boolean(blocker)} onConfirm={approve}>Slide to approve and post now</SlideToConfirm>}
        </div>
      </ModalFoot>
    </ModalShell>
  );
}
