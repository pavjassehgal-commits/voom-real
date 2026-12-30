"use client";

import { uploadPostAsset } from "@/lib/post/upload-client";
import { failureText } from "@/lib/voom/failure-text";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useModal } from "@/lib/voom/modal";
import { useIgConnectedOptional } from "@/lib/voom/store";
import { focusableWithin } from "@/lib/voom/focus-trap";
import { Btn, Card, Chip, Field, Input, Tag, Textarea } from "@/components/voom/ui/primitives";
import { ModalBody, ModalFoot, ModalHead, ModalShell } from "@/components/voom/ui/Modal";
import { Icon } from "@/components/voom/icons";
import { formatAspectRatio, POST_FORMATS, type PostFormat } from "@/lib/post/core";
import { formatIngestionClientError } from "@/lib/media/ingestion-error";
import { checkSchedule, minScheduleDate, minScheduleTime } from "@/lib/voom/schedule-guard";
import { DEFAULT_TIMEZONE, formatLocalTime, isoToLocalDate } from "@/lib/voom/timezone";
import { PostFilm } from "@/components/voom/films/PostFilm";
import { useFilms } from "@/components/voom/films/engine";
import { GenerationPanel, type ClientGeneration } from "./GenerationPanel";
import { CREDIT_COSTS } from "@/lib/billing/credits";
import { primaryApproveLabel } from "@/lib/voom/editor/channel-rules";
import { UNAVAILABLE_CHANGE_PORT, type ChangeRequestPort } from "@/lib/voom/editor/change-request";
import { PUBLISH_LADDER, postEditorNextStep, postLadderStep } from "@/lib/voom/editor/state-view";
import { StateLadder } from "@/components/voom/editor/EditorState";
import { SuccessCheck } from "@/components/voom/feedback/SuccessCheck";
import { successChime } from "@/lib/voom/sound";
import { beginHapticGesture, haptic } from "@/lib/voom/haptics";
import { VersionStrip, type StripVersion } from "@/components/voom/editor/VersionStrip";
import { ChangeBox } from "@/components/voom/editor/ChangeBox";
import { BusyVeil, WaitingMessage } from "@/components/voom/feedback/Waiting";
import { ErrorNote, GlassVideo, HoldButton, useFlash, useReveal } from "@/components/voom/interaction";

interface PostVisual {
  displayName: string;
  mimeType: string;
  byteSize: number;
  format: PostFormat;
  previewUrl: string | null;
}

interface Post {
  id: string;
  contentVersion: number;
  timeZone?: string;
  kind: "instagram_post" | "reel" | "story";
  typeLabel: string;
  concept: string;
  caption: string;
  cta: string;
  hashtags: string[];
  format: PostFormat;
  origin: "mara" | "own_asset" | "existing_content";
  originLabel: string;
  status: "draft" | "approved" | "rejected";
  internalState: "draft" | "approved" | "scheduled_internal" | "ready_to_publish";
  internalStateLabel: string;
  scheduledAt: string | null;
  visual: PostVisual | null;
  visualReady: boolean;
  mediaBrief: string;
}

const STATE_TONE: Record<Post["internalState"], string> = {
  draft: "t-amber",
  approved: "t-blue",
  scheduled_internal: "t-green",
  ready_to_publish: "t-green",
};

const STORY_ASPECT = 9 / 16;
const STORY_ASPECT_TOLERANCE = 0.34;
const STORY_MAX_VIDEO_SECONDS = 60;
const EDITOR_TAG_CLASSES = "px-2 py-0.5 text-[10px] sm:px-2.5 sm:py-[3px] sm:text-[11px]";

/**
 * Wave 2.3 unified editor (Instagram Post / Reel / Story).
 *
 * - Media operations (upload, remove, generate, format, source, video
 *   completion) refresh the saved post but never replace title, caption,
 *   CTA, hashtags, brief or schedule the owner is still typing.
 * - Approve saves first: unsaved edits are saved against the version the
 *   owner opened, then exactly that newly saved version is approved.
 * - The version strip and the change box (Meeting point 2) share the same
 *   frame for every channel; the change box stays hidden until Track B's
 *   engine provides a port for the account.
 */
export function PostEditorModal({ postId, onChanged, changePort = UNAVAILABLE_CHANGE_PORT }: { postId: string; onChanged?: () => void; changePort?: ChangeRequestPort }) {
  const { close } = useModal();
  const films = useFilms();
  // Confirmed-connected only: null/undefined (status still loading, unavailable
  // or no provider) never triggers an auto-publish claim in this editor.
  const igConnected = useIgConnectedOptional();
  const fileRef = useRef<HTMLInputElement>(null);
  const [businessTimeZone, setBusinessTimeZone] = useState(DEFAULT_TIMEZONE);
  const [post, setPost] = useState<Post | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** Milestone confirmation (save/approve): animated check + optional chime. */
  const [celebration, setCelebration] = useState("");
  const goodNews = useReveal<HTMLDivElement>(celebration || notice);
  /** Schedule validation shown beside the date field, not only in a top banner. */
  const [fieldError, setFieldError] = useState("");
  const dateRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** The save or approval the server just confirmed; its button shows a checkmark. */
  const [confirmed, flashConfirmed] = useFlash<"save" | "approve">();
  const [concept, setConcept] = useState("");
  const [caption, setCaption] = useState("");
  const [cta, setCta] = useState("");
  const [hashtags, setHashtags] = useState("");
  const [format, setFormat] = useState<PostFormat>("1:1");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [mediaBrief, setMediaBrief] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const secondaryActionsTriggerRef = useRef<HTMLButtonElement>(null);
  const deleteConfirmationKeepRef = useRef<HTMLButtonElement>(null);
  const deleteReturnFocusRef = useRef<HTMLElement | null>(null);
  /** Instagram Posts only: where the visual comes from. Sent with the next upload; switched on the server once a visual exists. */
  const [source, setSource] = useState<"own_asset" | "existing_content">("own_asset");
  const [videoJob, setVideoJob] = useState<{ preparing: boolean; generation: ClientGeneration | null } | null>(null);
  const [versions, setVersions] = useState<StripVersion[]>([]);
  const [viewingVersion, setViewingVersion] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const imageIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const videoIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const genInFlightRef = useRef(false);

  function idempotencyKeyFor(ref: { current: { sig: string; key: string } | null }, sig: string): string {
    if (ref.current?.sig === sig) return ref.current.key;
    const key = crypto.randomUUID();
    ref.current = { sig, key };
    return key;
  }

  const applyPost = useCallback((view: Post, preserveEditor = false) => {
    if (view.timeZone) setBusinessTimeZone(view.timeZone);
    const timeZone = view.timeZone ?? businessTimeZone;
    setPost(view);
    // A visual response must not replace text typed while generation was running.
    if (preserveEditor) return;
    setConcept(view.concept);
    setCaption(view.caption);
    setCta(view.cta);
    setHashtags(view.hashtags.join(" "));
    setFormat(view.format);
    setMediaBrief(view.mediaBrief ?? "");
    if (view.origin === "existing_content" || view.origin === "own_asset") setSource(view.origin);
    const when = view.scheduledAt ? new Date(view.scheduledAt) : null;
    setDate(when ? isoToLocalDate(view.scheduledAt!, timeZone) : "");
    setTime(when ? toTimeInput(view.scheduledAt!, timeZone) : "");
  }, [businessTimeZone]);

  const load = useCallback(async (preserveEditor = false) => {
    try {
      const response = await fetch(`/api/posts/${encodeURIComponent(postId)}`, { cache: "no-store" });
      const body = (await response.json()) as { post?: Post; error?: string };
      if (!response.ok || !body.post) throw new Error(body.error ?? "That post couldn't load.");
      applyPost(body.post, preserveEditor);
      setError("");
    } catch (reason) {
      setError(failureText(reason, "That post couldn't load."));
    }
  }, [postId, applyPost]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!post || (post.kind !== "reel" && post.kind !== "story")) return;
    let active = true;
    void fetch(`/api/posts/${encodeURIComponent(postId)}/generation`, { cache: "no-store" })
      .then((response) => response.json())
      .then((body: { generation?: ClientGeneration | null }) => {
        if (active && body.generation) setVideoJob((current) => current ?? { preparing: false, generation: body.generation! });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [post, postId]);

  // Version strip: read-only picture history for image posts. A failed read
  // only hides the strip; it never blocks editing.
  const versionKey = post && post.kind === "instagram_post" && post.visualReady ? `${post.contentVersion}:${post.visual?.displayName ?? ""}` : null;
  useEffect(() => {
    if (!versionKey) return;
    let active = true;
    void fetch(`/api/posts/${encodeURIComponent(postId)}/versions`, { cache: "no-store" })
      .then(async (response) => (response.ok ? ((await response.json()) as { versions?: StripVersion[] }) : null))
      .then((body) => {
        if (!active) return;
        setVersions(Array.isArray(body?.versions) ? body.versions : []);
        setViewingVersion(null);
      })
      .catch(() => { if (active) setVersions([]); });
    return () => { active = false; };
  }, [postId, versionKey]);

  async function startVideoJob(engine?: "quick") {
    if (!post || busy !== null || videoJobActive || genInFlightRef.current) return;
    genInFlightRef.current = true;
    const sig = `${postId}|video|${post.kind}|${mediaBrief.trim()}${engine ? `|${engine}` : ""}`;
    const idempotencyKey = idempotencyKeyFor(videoIdemRef, sig);
    setVideoJob({ preparing: true, generation: null });
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${endpoint}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ media: "video", brief: mediaBrief, idempotencyKey, ...(engine ? { engine } : {}) }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        generation?: ClientGeneration | null;
        post?: Post;
        error?: string;
        code?: string;
        creditsNeeded?: number;
        message?: string;
        idempotencyReset?: boolean;
      };
      if (!response.ok || !body.generation) {
        // Keep the same idempotency key on network/5xx/408/409 so retrying doesn't double-charge; reset on terminal 4xx or explicit refunded failure.
        if ((response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 409) || body.idempotencyReset) {
          videoIdemRef.current = null;
        }
        // Handle 402 insufficient credits with specific message
        if (response.status === 402) {
          throw new Error(body.error ?? `You need ${body.creditsNeeded ?? CREDIT_COSTS.video} credits.`);
        }
        throw new Error(body.error ?? "Voom couldn't start that video safely.");
      }
      videoIdemRef.current = null;
      if (body.post) applyPost(body.post, true);
      setVideoJob({ preparing: false, generation: body.generation });
      setNotice(body.message ?? "MARA started generating this video. This can take a few minutes.");
      onChanged?.();
      window.dispatchEvent(new Event("voom:data-changed"));
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't start that video safely."));
      setVideoJob(null);
    } finally {
      genInFlightRef.current = false;
    }
  }

  const videoJobActive = Boolean(
    videoJob && (videoJob.preparing || videoJob.generation?.phase === "generating" || videoJob.generation?.phase === "processing" || videoJob.generation?.phase === "preparing"),
  );

  async function generateImage() {
    if (!post || busy !== null || videoJobActive || genInFlightRef.current) return;
    genInFlightRef.current = true;
    const sig = `${postId}|image|${post.kind}|${mediaBrief.trim()}`;
    const idempotencyKey = idempotencyKeyFor(imageIdemRef, sig);
    setBusy("mara");
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${endpoint}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief: mediaBrief, preserveCopy: true, idempotencyKey }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        post?: Post;
        error?: string;
        code?: string;
        creditsNeeded?: number;
        message?: string;
        idempotencyReset?: boolean;
      };
      if (!response.ok) {
        if (body.idempotencyReset !== false && ((response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 409) || body.idempotencyReset || (response.status === 503 && Boolean(body.post)) || (response.status === 502 && typeof body.error === "string" && body.error.includes("Your draft is unchanged.")))) {
          imageIdemRef.current = null;
        }
        if (response.status === 402) {
          throw new Error(body.error ?? `You need ${body.creditsNeeded ?? CREDIT_COSTS.image} credits.`);
        }
        throw new Error(body.error ?? "MARA couldn't create that visual.");
      }
      imageIdemRef.current = null;
      if (body.post) applyPost(body.post, true);
      setNotice(body.message ?? "MARA created this visual. It is stored privately in Voom. Nothing was published.");
      onChanged?.();
      window.dispatchEvent(new Event("voom:data-changed"));
    } catch (reason) {
      setError(failureText(reason, "MARA couldn't create that visual."));
    } finally {
      genInFlightRef.current = false;
      setBusy(null);
    }
  }

  /** Permanent delete: the server refuses in-flight or published posts, so a refusal shows as an error and nothing changes. */
  async function deletePost() {
    setBusy("delete");
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, { method: "DELETE" });
      const body = (await response.json().catch(() => ({}))) as { deleted?: boolean; error?: string };
      if (!response.ok || !body.deleted) throw new Error(body.error ?? "Voom couldn't delete that post. Please retry.");
      onChanged?.();
      close();
      window.dispatchEvent(new Event("voom:data-changed"));
    } catch (reason) {
      setConfirmDelete(false);
      window.requestAnimationFrame(() => deleteReturnFocusRef.current?.focus({ preventScroll: true }));
      setError(failureText(reason, "Voom couldn't delete that post. Please retry."));
    } finally {
      setBusy(null);
    }
  }

  /** Milestone moments celebrate once: check animation, haptic, optional chime (UX rule 8). */
  function celebrate(message: string) {
    setCelebration(message);
    successChime();
    haptic("success", beginHapticGesture());
  }

  async function send(url: string | (() => Promise<Response>), init: RequestInit | undefined, action: string, okMessage: string) {
    setBusy(action);
    setError("");
    setNotice("");
    setCelebration("");
    try {
      const response = await (typeof url === "string" ? fetch(url, init) : url());
      const body = (await response.json().catch(() => ({}))) as { post?: Post; error?: string; code?: string; requestId?: string; message?: string; disclosure?: string };
      if (!response.ok) throw new Error(formatIngestionClientError({ error: body.error, code: body.code }, "That didn't work. Please retry."));
      if (body.post) {
        setPost(body.post);
        // Only a save or approval writes the owner's text, so only those
        // responses refresh the fields. Media, format, source and cancel
        // responses update saved authority (version, visual, state) but never
        // the text or schedule the owner is still editing.
        if (action === "format") setFormat(body.post.format);
        if (action === "save" || action === "approve") {
          setConfirmDiscard(false);
          setConcept(body.post.concept);
          setCaption(body.post.caption);
          setCta(body.post.cta);
          setHashtags(body.post.hashtags.join(" "));
          setFormat(body.post.format);
          setMediaBrief(body.post.mediaBrief ?? "");
          const when = body.post.scheduledAt ? new Date(body.post.scheduledAt) : null;
          setDate(when ? isoToLocalDate(body.post.scheduledAt!, businessTimeZone) : "");
          setTime(when ? toTimeInput(body.post.scheduledAt!, businessTimeZone) : "");
        }
      }
      const message = action === "save" && body.post?.status === "rejected"
        ? "Changes saved. Approval remains cancelled."
        : body.message ?? okMessage;
      const full = `${message}${body.disclosure ? ` ${body.disclosure}` : ""}`;
      // Save and approve are milestones; routine media/format actions stay quiet notices.
      if (action === "save" || action === "approve") { celebrate(full); flashConfirmed(action); }
      else setNotice(full);
      if (action === "cancel") window.dispatchEvent(new Event("voom:data-changed"));
      onChanged?.();
    } catch (reason) {
      setError(failureText(reason, "That didn't work. Please retry."));
    } finally {
      setBusy(null);
    }
  }

  const endpoint = `/api/posts/${encodeURIComponent(postId)}`;
  const isStory = post?.kind === "story";
  const approvalCancelled = post?.status === "rejected";
  const cancelledExplanation = "This post was cancelled or rejected and cannot be approved again. Create a new post from Create, then save and review it before approving.";

  /**
   * "Go back to a version": the server switches the picture only if the post
   * is still at the version the owner sees. Typed text and schedule are kept
   * (this is a media operation). A refusal re-reads the saved post so the
   * strip and state are truthful, again without touching typed text.
   */
  async function restoreVersion(versionId: string) {
    if (!post) return;
    setBusy("restore");
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore_version", versionId, contentVersion: post.contentVersion }) });
      const body = (await response.json()) as { post?: Post; error?: string; message?: string };
      if (!response.ok || !body.post) throw new Error(body.error ?? "Voom couldn't switch the picture. Nothing was published; please retry.");
      applyPost(body.post, true);
      setNotice(body.message ?? "Picture switched. Review and approve the post again before it can publish.");
      onChanged?.();
      window.dispatchEvent(new Event("voom:data-changed"));
    } catch (reason) {
      // Re-read saved authority first (keeping typed text), then show why the
      // switch was refused — load() clears errors when it succeeds.
      await load(true);
      setError(failureText(reason, "Voom couldn't switch the picture. Nothing was published; please retry."));
    } finally {
      setBusy(null);
    }
  }

  function hasUnsavedEdits(): boolean {
    if (!post) return false;
    const savedDate = post.scheduledAt ? isoToLocalDate(post.scheduledAt, businessTimeZone) : "";
    const savedTime = post.scheduledAt ? toTimeInput(post.scheduledAt, businessTimeZone) : "";
    return concept !== post.concept || caption !== post.caption || cta !== post.cta || hashtags !== post.hashtags.join(" ")
      || format !== post.format || mediaBrief !== (post.mediaBrief ?? "") || date !== savedDate || time !== savedTime;
  }

  /**
   * Approve saves first. Unsaved edits are saved against the content version
   * the owner opened (a newer version elsewhere is refused, not overwritten);
   * then exactly the version that save produced is approved. If the save
   * fails, nothing is approved.
   */
  async function approveReviewedPost() {
    if (!post || busy !== null) return;
    if (approvalCancelled) {
      setError(cancelledExplanation);
      return;
    }
    let version = post.contentVersion;
    if (hasUnsavedEdits()) {
      setError("");
      setNotice("");
      const attempt = validatedSchedule();
      if (!attempt.ok) return;
      setBusy("approve");
      try {
        const response = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...JSON.parse(attempt.body), contentVersion: post.contentVersion }) });
        const body = (await response.json()) as { post?: Post; error?: string };
        if (!response.ok || !body.post) throw new Error(body.error ?? "Voom couldn't save your changes, so nothing was approved. Please retry.");
        applyPost(body.post);
        if (body.post.status === "rejected") throw new Error(cancelledExplanation);
        onChanged?.();
        if (body.post.status === "approved") {
          // A schedule-only change of an approved post keeps the owner's approval.
          celebrate("Rescheduled. Your approval still covers this post.");
          setBusy(null);
          return;
        }
        version = body.post.contentVersion;
      } catch (reason) {
        setError(failureText(reason, "Voom couldn't save your changes, so nothing was approved. Please retry."));
        setBusy(null);
        return;
      }
      setBusy(null);
    }
    await send(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve", contentVersion: version }) }, "approve", "Approved inside Voom.");
  }

  function validatedSchedule(): { body: string; ok: true } | { body: null; ok: false } {
    if (!date) { setFieldError(""); return { ok: true, body: JSON.stringify(savePayload(null)) }; }
    const check = checkSchedule({ date, time, timeZone: businessTimeZone, original: post?.scheduledAt });
    if (!check.ok) {
      // UX rule 9: the message sits beside the date field and takes focus.
      setFieldError(check.error);
      dateRef.current?.focus();
      return { ok: false, body: null };
    }
    setFieldError("");
    return { ok: true, body: JSON.stringify(savePayload(check.publishAt)) };
  }

  function savePayload(scheduledAt: string | null) {
    return {
      action: "save",
      concept,
      ...(isStory
        ? {}
        : {
            caption,
            cta,
            hashtags: hashtags.split(/[\s,]+/).filter(Boolean),
          }),
      format,
      scheduledAt,
      brief: mediaBrief,
    };
  }

  function submitSave() {
    if (busy !== null) return;
    setError("");
    setNotice("");
    setCelebration("");
    const attempt = validatedSchedule();
    if (!attempt.ok) return;
    void send(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: attempt.body }, "save", "Saved as a draft.");
  }

  async function uploadFile(file: File, origin: "own_asset" | "existing_content") {
    if (isStory) {
      const problem = await checkStoryFile(file);
      if (problem) {
        setError(problem);
        return;
      }
    }
    await send(() => uploadPostAsset(postId, file, origin), undefined, "upload", "Stored privately in Voom.");
  }

  async function chooseSource(value: "own_asset" | "existing_content") {
    setSource(value);
    if (!post?.visual) {
      setError("");
      setNotice(value === "existing_content" ? "Source set to Existing content. It applies to the visual you upload next." : "Source set to My own asset.");
      return;
    }
    await send(
      endpoint,
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "source", origin: value }) },
      "source",
      "Source updated.",
    );
  }

  async function chooseFormat(value: PostFormat) {
    setFormat(value);
    await send(
      endpoint,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", format: value }),
      },
      "format",
      `Format set to ${value}.`,
    );
  }

  const isPost = post?.kind === "instagram_post";
  const viewedOlder = versions.find((version) => version.id === viewingVersion && !version.current) ?? null;
  const isReel = post?.kind === "reel";
  const videoKind: "reel" | "story" | null = isReel ? "reel" : isStory ? "story" : null;
  const formatChoices = post?.kind === "story" ? (["9:16"] as PostFormat[]) : (POST_FORMATS as readonly PostFormat[]).filter((value) => value !== "9:16");

  const isDirty = Boolean(post && hasUnsavedEdits());
  // "Ready to publish" is only true for a connected channel; otherwise the
  // chip names the real next step and wears amber (action needed), not green.
  const stateChipNeedsConnect = Boolean(
    post && !approvalCancelled && !igConnected
      && (post.internalState === "scheduled_internal" || post.internalState === "ready_to_publish"),
  );
  const nextStep = post
    ? postEditorNextStep({
        internalState: post.internalState,
        approvalCancelled,
        dirty: isDirty,
        busy,
        scheduled: Boolean(post.scheduledAt),
        channelConnected: igConnected,
      })
    : "";
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  function requestClose() {
    if (busy !== null || videoJob?.preparing) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    close();
  }

  useEffect(() => {
    if (confirmDelete) deleteConfirmationKeepRef.current?.focus({ preventScroll: true });
  }, [confirmDelete]);

  function beginDeleteConfirmation(returnFocus: HTMLElement | null) {
    deleteReturnFocusRef.current = returnFocus;
    setConfirmDelete(true);
  }

  function cancelDeleteConfirmation() {
    setConfirmDelete(false);
    window.requestAnimationFrame(() => deleteReturnFocusRef.current?.focus({ preventScroll: true }));
  }

  function cancelApproval() {
    void send(
      endpoint,
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel" }) },
      "cancel",
      "Approval cancelled. Voom will not publish this.",
    );
  }

  return (
    <ModalShell wide maxWidth={760} escapeToClose={false}>
      <ModalHead
        className="!px-3 !pb-2.5 !pt-2.5 sm:!px-6 sm:!pb-3 sm:!pt-6"
        titleClassName="max-sm:!text-[16px] max-sm:!leading-snug"
        subClassName="!mt-0.5 !text-[11.5px] !leading-snug sm:!mt-1 sm:!text-[13px] sm:!leading-relaxed"
        title={
          <>
            <span className="mb-1 flex flex-wrap gap-1 sm:mb-2 sm:gap-1.5">
              {isStory ? <Tag tone="t-story" className={`max-sm:sr-only sm:inline-flex ${EDITOR_TAG_CLASSES}`}>Story</Tag> : null}
              <Tag tone={isStory ? "t-grey" : "t-brand"} className={EDITOR_TAG_CLASSES}>{post?.typeLabel ?? "Content"}</Tag>
              {post ? (
                <Tag className={EDITOR_TAG_CLASSES} tone={approvalCancelled ? "t-grey" : stateChipNeedsConnect ? "t-amber" : STATE_TONE[post.internalState]}>
                  {approvalCancelled
                    ? "Approval cancelled"
                    : stateChipNeedsConnect
                      ? "Connect to publish"
                      : post.internalStateLabel}
                </Tag>
              ) : null}
              {post ? <Tag tone="t-grey" className={`max-sm:sr-only sm:inline-flex ${EDITOR_TAG_CLASSES}`}>{post.originLabel}</Tag> : null}
              {post ? (
                <Tag
                  className={`${EDITOR_TAG_CLASSES} ${busy === "save" || busy === "approve" || isDirty ? "" : "max-sm:sr-only"}`}
                  tone={busy === "save" || busy === "approve" ? "t-brand" : isDirty ? "t-amber" : "t-grey"}
                >
                  {busy === "save" ? "Saving…" : busy === "approve" ? "Approving…" : isDirty ? "Unsaved changes" : "Saved"}
                </Tag>
              ) : null}
            </span>
            <div className="break-words max-sm:line-clamp-2 sm:line-clamp-none">{concept || "Untitled"}</div>
          </>
        }
        sub={<><span className="hidden sm:inline">Saved inside Voom only. Nothing is published to Instagram.</span><span className="sm:hidden">Nothing publishes without your approval.</span></>}
        onClose={requestClose}
      />
      <ModalBody className="!px-3 !py-3 sm:!px-6 sm:!py-4">
        {confirmDiscard ? (
          <div role="alert" className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber/35 bg-amber/10 px-3.5 py-2.5 text-sm text-text">
            <span>You have unsaved changes. Close and discard them?</span>
            <div className="flex gap-2">
              <Btn variant="ghost" size="sm" onClick={() => setConfirmDiscard(false)}>Keep editing</Btn>
              <Btn variant="danger" size="sm" onClick={close}>Discard changes</Btn>
            </div>
          </div>
        ) : null}
        {approvalCancelled ? <p className="mb-3.5 rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm text-text-2">{cancelledExplanation}</p> : null}
        {error ? (
          <ErrorNote className="mb-3.5" action={error.includes("credits") ? (
            <Btn variant="outline" size="sm" onClick={() => window.location.assign("/app/pricing")}>
              View plans & credits
            </Btn>
          ) : undefined}>{error}</ErrorNote>
        ) : null}
        {notice ? (
          <div ref={celebration ? undefined : goodNews} role="status" className="mb-3.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-sm text-green">
            {notice}
          </div>
        ) : null}
        {celebration ? (
          <div ref={goodNews} role="status" className="mb-3.5 flex items-start gap-2.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-sm text-green">
            <SuccessCheck size={18} className="mt-0.5" />
            <span>{celebration}</span>
          </div>
        ) : null}
        {/* State first: the ladder and the next action sit above everything (UX rule 4). */}
        {post ? (
          <div className="mb-4">
            <StateLadder steps={PUBLISH_LADDER} current={postLadderStep({ internalState: post.internalState, approvalCancelled })} note={approvalCancelled ? "Approval cancelled" : undefined} />
            <p role="status" className="mt-2 flex items-start gap-2 rounded-[12px] border border-[var(--brand-line)] bg-[var(--brand-soft)] px-3 py-2 text-[12.5px] leading-relaxed text-text">
              <Icon name="spark" size={13} className="mt-0.5 shrink-0 text-[var(--brand-ink)]" />
              <span>{nextStep}</span>
            </p>
          </div>
        ) : null}
        {!post && !error ? <div className="py-10 text-center text-sm text-text-3">Loading this post…</div> : null}

        {post ? (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
            <div className="min-w-0">
              <h3 className="mb-2 text-xs font-semibold text-text-2">Preview</h3>
              <div className="overflow-hidden rounded-2xl border border-line bg-surface-2">
                <div className={`grid w-full place-items-center bg-black/90 ${isStory ? "mx-auto max-w-[260px]" : ""}`} style={{ aspectRatio: formatAspectRatio(format) }}>
                  {viewedOlder?.previewUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={viewedOlder.previewUrl} alt={`Picture ${viewedOlder.label}`} className="h-full w-full object-cover" />
                  ) : post.visual?.previewUrl ? (
                    post.visual.mimeType.startsWith("video/") ? (
                      <GlassVideo src={post.visual.previewUrl} aria-label="Post video" wrapperClassName="h-full w-full" className="h-full w-full object-cover" />
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={post.visual.previewUrl} alt={post.visual.displayName} className="h-full w-full object-cover" />
                    )
                  ) : (
                    <span className="px-4 text-center text-xs text-text-3">No visual yet. Nothing shows here until Voom stores the bytes.</span>
                  )}
                </div>
                {busy === "mara" ? <BusyVeil set="image" /> : null}
              </div>
              <VersionStrip
                versions={versions}
                viewingId={viewingVersion}
                onView={setViewingVersion}
                onRestore={(versionId) => void restoreVersion(versionId)}
                restoring={busy === "restore"}
                restoreDisabled={busy !== null}
                approved={post.status === "approved"}
              />
              <ChangeBox
                port={changePort}
                draftId={postId}
                savedContentVersion={post.contentVersion}
                dirty={hasUnsavedEdits()}
                baseVersionId={versions.find((version) => version.current)?.id ?? null}
                disabled={busy !== null || post.kind !== "instagram_post"}
                onUpload={() => fileRef.current?.click()}
                onResult={(result) => {
                  if (result.ok) { setNotice(result.message); void load(true); onChanged?.(); }
                  else setError(result.message);
                }}
              />
              <p className="mt-2 text-[11.5px] leading-relaxed text-text-3">
                {isStory
                  ? "Instagram Story · 9:16 full screen · expires 24 hours after publishing"
                  : post.visual
                    ? `${post.visual.displayName} · ${(post.visual.byteSize / 1024).toFixed(0)} KB · private signed preview`
                    : "Private previews are short-lived signed URLs. The file path is never sent to your browser."}
              </p>

              {isPost ? (
                <div className="mt-3.5">
                  <h3 className="mb-1.5 text-xs font-semibold text-text-2">Source</h3>
                  <p className="mb-1.5 text-[11px] leading-relaxed text-text-3">
                    <span className="hidden sm:inline">Existing content is a photo you already shot: MARA can then suggest a caption, CTA and timing for it. When image reading is on, she first looks at a small copy of the photo, sent once to Voom&apos;s AI provider.</span>
                    <span className="sm:hidden">Existing content is a photo you shot. MARA can suggest a caption, CTA and timing; if image reading is on, she first sees a small copy sent once to Voom&apos;s AI provider.</span>
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <Chip active={source === "own_asset"} disabled={busy !== null} onClick={() => void chooseSource("own_asset")}>
                      My own asset
                    </Chip>
                    <Chip active={source === "existing_content"} disabled={busy !== null} onClick={() => void chooseSource("existing_content")}>
                      Existing content
                    </Chip>
                  </div>
                </div>
              ) : null}

              <div className="mt-3.5">
                <h3 className="mb-1.5 text-xs font-semibold text-text-2">Format</h3>
                {isStory ? (
                  <p className="mb-1.5 text-[11px] leading-relaxed text-text-3"><span className="hidden sm:inline">Instagram Stories are 9:16 full screen. Voom keeps this format locked.</span><span className="sm:hidden">Stories stay locked to 9:16 full screen.</span></p>
                ) : (
                  <p className="mb-1.5 text-[11px] leading-relaxed text-text-3"><span className="hidden sm:inline">Saved with the draft, so it is still {format} when you come back — even before a visual exists.</span><span className="sm:hidden">Saved with the draft, even before a visual exists.</span></p>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {formatChoices.map((value) => (
                    <Chip key={value} active={format === value} disabled={busy !== null} onClick={() => void chooseFormat(value)}>
                      {value}
                    </Chip>
                  ))}
                </div>
              </div>

              <div className="mt-3.5 space-y-2">
                {(isPost || isStory) && !post.visualReady ? (
                  <HoldButton block cost={CREDIT_COSTS.image} busy={busy === "mara"} busyLabel="MARA is working…" disabled={busy !== null || videoJobActive} onConfirm={generateImage}>
                    <Icon name="spark" size={14} /> Generate image with MARA
                  </HoldButton>
                ) : null}

                {(isReel || isStory) && !videoJobActive && films ? (
                  <PostFilm post={postId} note={mediaBrief} blocked={isDirty ? "Save your changes first, so MARA plans with them." : undefined} onQuick={() => startVideoJob("quick")} onDone={() => { void load(true); onChanged?.(); }} />
                ) : null}
                {(isReel || isStory) && !videoJobActive && !films ? (
                  <HoldButton block tone={post.visualReady ? "paid-quiet" : "paid"} cost={CREDIT_COSTS.video} disabled={busy !== null} onConfirm={() => startVideoJob()}>
                    <Icon name="spark" size={14} /> {post.visual?.mimeType.startsWith("video/") ? "Regenerate video with MARA" : "Generate video with MARA"}
                  </HoldButton>
                ) : null}

                <input
                  ref={fileRef}
                  type="file"
                  accept={isReel || isStory ? ".jpg,.jpeg,.png,.webp,.mp4,.mov" : ".jpg,.jpeg,.png,.webp"}
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void uploadFile(file, post.kind === "reel" || post.kind === "story" ? "existing_content" : source);
                  }}
                />
                <Btn variant="outline" size="sm" block disabled={busy === "upload"} onClick={() => fileRef.current?.click()}>
                  <Icon name="img" size={14} />{" "}
                  {busy === "upload" ? "Storing…" : post.visualReady ? "Replace visual" : isStory ? "Upload image or video" : isReel ? "Import an existing video or image" : "Use my own asset"}
                </Btn>

                {post.origin === "existing_content" && !isStory ? (
                  <Btn
                    variant="outline"
                    size="sm"
                    block
                    disabled={busy === "suggest"}
                    onClick={async () => {
                      setBusy("suggest");
                      setError("");
                      setNotice("");
                      try {
                        const response = await fetch(`${endpoint}/suggest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brief: mediaBrief }) });
                        const body = (await response.json()) as {
                          suggestion?: { caption: string; cta: string; hashtags: string[]; suggestedPublishAt: string | null; timingReason?: string };
                          error?: string;
                          disclosure?: string;
                          /** Slice 5b: what the vision model saw in the photo, when it looked. */
                          visualDescription?: string;
                        };
                        if (!response.ok || !body.suggestion) throw new Error(body.error ?? "MARA couldn't suggest copy.");
                        setCaption(body.suggestion.caption);
                        setCta(body.suggestion.cta);
                        setHashtags(body.suggestion.hashtags.join(" "));
                        if (body.suggestion.suggestedPublishAt) {
                          const when = body.suggestion.suggestedPublishAt;
                          setDate(isoToLocalDate(when, businessTimeZone));
                          setTime(toTimeInput(when, businessTimeZone));
                        }
                        // The timing reason also carries MARA's note when the purpose and the photo do not fit.
                        setNotice(`${body.disclosure ?? "MARA suggested copy. Review it before saving."}${body.visualDescription ? ` MARA saw: ${body.visualDescription}` : ""}${body.suggestion.timingReason ? ` Timing: ${body.suggestion.timingReason}` : ""}`);
                      } catch (reason) {
                        setError(failureText(reason, "MARA couldn't suggest copy."));
                      } finally {
                        setBusy(null);
                      }
                    }}
                  >
                    <Icon name="spark" size={14} /> {busy === "suggest" ? "MARA is writing…" : "Suggest caption, CTA and timing"}
                  </Btn>
                ) : null}

                {post.visualReady ? (
                  confirmRemove ? (
                    <div className="rounded-xl border border-red/35 bg-red/10 p-2.5">
                      <p className="text-[11.5px] leading-relaxed text-text-2">Remove this visual from the draft? The stored file is discarded and nothing is published.</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <HoldButton tone="danger" hint="Hold to remove" busy={busy === "remove"} busyLabel="Removing…" disabled={busy !== null} onConfirm={() => send(`${endpoint}/asset`, { method: "DELETE" }, "remove", "Visual removed.")}>
                          Yes, remove it
                        </HoldButton>
                        <Btn variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
                          Keep it
                        </Btn>
                      </div>
                    </div>
                  ) : (
                    <Btn variant="ghost" size="sm" block onClick={() => setConfirmRemove(true)}>
                      <Icon name="trash" size={14} /> Remove visual
                    </Btn>
                  )
                ) : null}
              </div>

              {videoJob && videoKind ? (
                <div className="mt-3.5">
                  <GenerationPanel
                    postId={postId}
                    kind={videoKind}
                    initial={videoJob.generation}
                    preparing={videoJob.preparing}
                    onSettled={() => {
                      // Refresh the finished video without wiping typed text.
                      void load(true);
                      onChanged?.();
                    }}
                  />
                </div>
              ) : null}

              {post.origin === "existing_content" && !isStory ? (
                <p className="mt-3 rounded-xl bg-surface-2 px-3 py-2.5 text-[11.5px] leading-relaxed text-text-3">
                  {mediaBrief.trim() ? "" : "Tell MARA what this post is for first; she writes a much better caption with it. "}
                  Suggestions come from your brand and plan context plus, when image reading is on, one look at a small copy of a photo. Videos are never looked at. The note after each suggestion says what MARA saw, if anything.
                </p>
              ) : null}

              {isStory ? (
                <p className="mt-3 rounded-xl bg-surface-2 px-3 py-2.5 text-[11.5px] leading-relaxed text-text-3">
                  Instagram does not support captions on Stories, so no caption is written or sent — the image or video is published exactly as stored.
                </p>
              ) : null}

              <p className="mt-3 rounded-xl bg-surface-2 px-3 py-2.5 text-[11.5px] leading-relaxed text-text-3">
                Credits are used only when Voom generates AI images or videos. Image {CREDIT_COSTS.image} credits, video {CREDIT_COSTS.video} credits.
              </p>
            </div>

            <div className="min-w-0">
              {post.origin === "existing_content" && !isStory ? (
                <Field label="What is this post for?" hint="The caption serves this. Saved with the draft. Max 800 characters.">
                  <Textarea rows={3} maxLength={800} value={mediaBrief} onChange={(event) => setMediaBrief(event.target.value)} placeholder="e.g. Introducing our new sandwich to Gurgaon, or a weekend brunch reminder" />
                </Field>
              ) : (
                <Field label="What should MARA create?" hint="Your direction for MARA. Saved with the draft so it survives reloads and regenerations. Max 800 characters.">
                  <Textarea rows={3} maxLength={800} value={mediaBrief} onChange={(event) => setMediaBrief(event.target.value)} placeholder="e.g. Summer swimwear flat lay on sand, bright and family-friendly" />
                </Field>
              )}
              <Field label="Title / concept">
                <Input value={concept} maxLength={160} onChange={(event) => setConcept(event.target.value)} />
              </Field>
              {isStory ? (
                <Card className="border-line bg-surface-2 p-3">
                  <p className="text-[11.5px] leading-relaxed text-text-3">
                    <b className="text-text-2">Instagram Story:</b> a 9:16 image (JPEG or PNG) or video (MP4, up to 60 seconds). Voom checks the file before storing it, schedules it once approved, and publishes it automatically at the scheduled time.
                  </p>
                </Card>
              ) : (
                <>
                  <Field label="Caption">
                    <Textarea rows={7} maxLength={2200} value={caption} onChange={(event) => setCaption(event.target.value)} />
                  </Field>
                  {busy === "suggest" ? <WaitingMessage set="copy" className="-mt-2 mb-3" /> : null}
                  <Field label="Call to action" hint="One short action for the reader.">
                    <Input value={cta} maxLength={160} onChange={(event) => setCta(event.target.value)} placeholder="Book a fitting this week" />
                  </Field>
                  <Field label="Hashtags" hint="Space separated, without the # symbol. Optional.">
                    <Input value={hashtags} onChange={(event) => setHashtags(event.target.value)} placeholder="summerfit familyoutfit" />
                  </Field>
                </>
              )}
              <div className="grid gap-2.5 sm:grid-cols-2">
                <Field label="Schedule date" error={fieldError || undefined} hint={date === minScheduleDate(new Date(), businessTimeZone) ? "Today — pick a time later than now." : undefined}>
                  <Input ref={dateRef} type="date" value={date} min={minScheduleDate(new Date(), businessTimeZone)} onChange={(event) => { setDate(event.target.value); setError(""); setFieldError(""); }} />
                </Field>
                <Field label="Time">
                  <Input type="time" value={time} min={date ? (minScheduleTime(date, new Date(), businessTimeZone) ?? undefined) : undefined} onChange={(event) => { setTime(event.target.value); setError(""); setFieldError(""); }} />
                </Field>
              </div>

              <Card className="border-line bg-surface-2 p-3">
                <p className="text-[11.5px] leading-relaxed text-text-3">
                  Approving never publishes immediately: with a date set and a visual stored, Voom publishes to your connected Instagram account automatically at that time — and only after you approve.
                </p>
              </Card>
            </div>
          </div>
        ) : null}
      </ModalBody>
      <ModalFoot className="!gap-2 !px-3 !pt-2 !pb-[calc(0.625rem+env(safe-area-inset-bottom))] sm:!gap-2.5 sm:!px-6 sm:!pt-4 sm:!pb-4">
        {post ? (
          <>
            <div className={confirmDelete ? "!hidden" : "flex w-full min-w-0 items-center gap-2 sm:contents"}>
              <SecondaryActionsMenu
                triggerRef={secondaryActionsTriggerRef}
                busy={busy !== null}
                onDelete={() => beginDeleteConfirmation(secondaryActionsTriggerRef.current)}
                onCancelApproval={!approvalCancelled && post.internalState !== "draft" ? cancelApproval : undefined}
              />
              <Btn
                ref={deleteButtonRef}
                variant="ghost"
                className="!hidden sm:!inline-flex mr-auto text-red"
                disabled={busy !== null}
                onClick={() => beginDeleteConfirmation(deleteButtonRef.current)}
              >
                <Icon name="trash" size={14} /> Delete post
              </Btn>
              {!approvalCancelled && post.internalState !== "draft" ? (
                <Btn variant="outline" className="!hidden sm:!inline-flex" disabled={busy !== null} onClick={cancelApproval}>
                  {busy === "cancel" ? "Cancelling…" : "Cancel approval"}
                </Btn>
              ) : null}
              {/* Approved and unchanged: nothing to save and nothing to approve
                  again — those buttons return the moment the post is edited.
                  One meaningful primary per state; approval safety unchanged. */}
              {post.status !== "approved" || isDirty ? (
                <>
                  <Btn
                    variant="outline"
                    className="min-w-0 flex-1 !whitespace-normal !h-auto !min-h-11 !px-2.5 py-2 text-center sm:flex-none sm:!whitespace-nowrap sm:!h-10 sm:!min-h-0 sm:!px-4 sm:!py-0"
                    phase={busy === "save" ? "busy" : confirmed === "save" ? "done" : "idle"}
                    disabled={busy !== null}
                    onClick={submitSave}
                  >
                    {busy === "save" ? "Saving…" : approvalCancelled ? "Save changes" : "Save Draft"}
                  </Btn>
                  <Btn
                    variant="primary"
                    className="min-w-0 flex-1 !whitespace-normal !h-auto !min-h-11 !px-2.5 py-2 text-center sm:flex-none sm:!whitespace-nowrap sm:!h-10 sm:!min-h-0 sm:!px-4 sm:!py-0"
                    phase={busy === "approve" ? "busy" : "idle"}
                    disabled={busy !== null || approvalCancelled}
                    onClick={() => void approveReviewedPost()}
                  >
                    {primaryApproveLabel({ dirty: hasUnsavedEdits(), busy: busy === "approve" })}
                  </Btn>
                </>
              ) : confirmed === "approve" ? (
                <Btn variant="primary" phase="done" disabled className="ml-auto">Approved</Btn>
              ) : null}
            </div>
            {confirmDelete ? (
              <div role="alert" aria-label="Confirm permanent post deletion" className="flex w-full flex-wrap items-center justify-end gap-2.5 rounded-xl border border-red/35 bg-red/10 px-3 py-2">
                <p className="mr-auto text-[11.5px] leading-relaxed text-text-2">
                  Delete this post for good? Its caption, schedule and stored visual are removed. This cannot be undone.
                </p>
                <HoldButton tone="danger" hint="Hold to delete" busy={busy === "delete"} busyLabel="Deleting…" disabled={busy !== null} onConfirm={() => deletePost()}>
                  Yes, delete it
                </HoldButton>
                <Btn ref={deleteConfirmationKeepRef} variant="ghost" size="sm" disabled={busy !== null} onClick={cancelDeleteConfirmation}>
                  Keep it
                </Btn>
              </div>
            ) : null}
            {!confirmDelete && (busy === "save" || busy === "approve") ? <WaitingMessage set="save" className="w-full justify-end" /> : null}
          </>
        ) : null}
      </ModalFoot>
    </ModalShell>
  );
}

interface SecondaryActionsPlacement {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
}

/** Mobile-only menu for destructive/secondary editor actions. It is portaled
 * into the editor dialog so the scroll shell cannot clip it. */
function SecondaryActionsMenu({
  triggerRef,
  busy,
  onDelete,
  onCancelApproval,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  busy: boolean;
  onDelete: () => void;
  onCancelApproval?: () => void;
}) {
  const id = useId();
  const triggerId = `${id}-trigger`;
  const menuId = `${id}-menu`;
  const [open, setOpen] = useState(false);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<SecondaryActionsPlacement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const cancelItemRef = useRef<HTMLButtonElement | null>(null);
  const deleteItemRef = useRef<HTMLButtonElement | null>(null);
  const focusLastItemRef = useRef(false);

  const focusMenuItem = useCallback((last: boolean) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    const target = items.length ? items[last ? items.length - 1 : 0] : null;
    (target ?? triggerRef.current)?.focus({ preventScroll: true });
  }, [triggerRef]);

  const closeMenu = useCallback((returnFocus = false) => {
    setOpen(false);
    setPortalRoot(null);
    setPlacement(null);
    if (returnFocus) window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, [triggerRef]);

  function openMenu(button: HTMLButtonElement, focusLast: boolean) {
    const root = button.closest<HTMLElement>(".voom-dialog-boundary");
    const rect = button.getBoundingClientRect();
    const width = Math.min(208, Math.max(0, window.innerWidth - 16));
    if (!root || width <= 0 || rect.width <= 0) return;
    const itemCount = onCancelApproval ? 2 : 1;
    const estimatedHeight = itemCount * 44 + 12;
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    const openUp = spaceBelow < estimatedHeight + 8 && spaceAbove > spaceBelow;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const maxTop = Math.max(8, viewportHeight - estimatedHeight - 8);
    setPlacement({
      left,
      width,
      ...(openUp
        ? { bottom: Math.max(8, viewportHeight - rect.top + 6) }
        : { top: Math.max(8, Math.min(rect.bottom + 6, maxTop)) }),
    });
    setPortalRoot(root);
    focusLastItemRef.current = focusLast;
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => focusMenuItem(focusLastItemRef.current));
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target))) closeMenu();
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Node) || !menuRef.current?.contains(target)) closeMenu();
    };
    const onResize = () => closeMenu();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, portalRoot, closeMenu, focusMenuItem, triggerRef]);

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "Tab") {
      const root = triggerRef.current?.closest<HTMLElement>("[role='dialog']");
      const candidates = root ? focusableWithin(root).filter((element) => !menuRef.current?.contains(element)) : [];
      const current = candidates.indexOf(triggerRef.current as HTMLButtonElement);
      if (candidates.length) {
        const direction = event.shiftKey ? -1 : 1;
        const next = (current + direction + candidates.length) % candidates.length;
        event.preventDefault();
        event.stopPropagation();
        const target = candidates[next];
        closeMenu();
        target.focus({ preventScroll: true });
      }
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : event.key === "ArrowDown"
          ? (current + 1 + items.length) % items.length
          : (current - 1 + items.length) % items.length;
    items[next].focus({ preventScroll: true });
  }

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-secondary-actions-trigger=""
        onClick={(event) => open ? closeMenu() : openMenu(event.currentTarget, false)}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeMenu(true);
          } else if (!open && event.key === "ArrowDown") {
            event.preventDefault();
            openMenu(event.currentTarget, false);
          } else if (!open && event.key === "ArrowUp") {
            event.preventDefault();
            openMenu(event.currentTarget, true);
          }
        }}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line bg-surface-2 text-text-2 transition hover:bg-surface-3 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-bg sm:hidden"
      >
        <Icon name="dots" size={16} />
      </button>
      {open && portalRoot && placement ? createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-labelledby={triggerId}
          onKeyDown={onMenuKeyDown}
          style={{ position: "fixed", left: placement.left, top: placement.top, bottom: placement.bottom, width: placement.width }}
          className="voom-portal z-[110] voom-create-menu max-h-[calc(100dvh-16px)] overflow-y-auto rounded-[14px] border border-line bg-surface p-1.5 shadow-[var(--shadow-lg)]"
        >
          {onCancelApproval ? (
            <button
              ref={cancelItemRef}
              type="button"
              role="menuitem"
              tabIndex={-1}
              disabled={busy}
              onClick={() => {
                closeMenu();
                window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
                onCancelApproval();
              }}
              className="flex min-h-11 w-full items-center gap-2 rounded-[10px] px-3 text-left text-[13.5px] text-text transition hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-45"
            >
              <Icon name="x" size={14} /> {busy ? "Cancelling…" : "Cancel approval"}
            </button>
          ) : null}
          <button
            ref={deleteItemRef}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={busy}
            onClick={() => {
              closeMenu();
              onDelete();
            }}
            className="flex min-h-11 w-full items-center gap-2 rounded-[10px] px-3 text-left text-[13.5px] text-red transition hover:bg-red/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-45"
          >
            <Icon name="trash" size={14} /> Delete post
          </button>
        </div>,
        portalRoot,
      ) : null}
    </>
  );
}

async function checkStoryFile(file: File): Promise<string | null> {
  const isVideo = file.type.startsWith("video/");
  try {
    if (isVideo) {
      const meta = await new Promise<{ width: number; height: number; duration: number }>((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const video = document.createElement("video");
        video.preload = "metadata";
        const done = (value: { width: number; height: number; duration: number }) => {
          URL.revokeObjectURL(url);
          resolve(value);
        };
        video.onloadedmetadata = () => done({ width: video.videoWidth, height: video.videoHeight, duration: video.duration });
        video.onerror = () => {
          URL.revokeObjectURL(url);
          reject(new Error("metadata"));
        };
        video.src = url;
      });
      if (meta.duration > STORY_MAX_VIDEO_SECONDS) {
        return `Instagram Stories support videos up to ${STORY_MAX_VIDEO_SECONDS} seconds. This one is ${Math.round(meta.duration)} seconds — trim it and try again.`;
      }
      if (!aspectLooksLikeStory(meta.width, meta.height)) {
        return `Instagram Stories are 9:16 full screen. This video is ${meta.width}×${meta.height} (${ratioLabel(meta.width, meta.height)}) — export it in 9:16 (1080×1920) and try again.`;
      }
      return null;
    }
    const meta = await new Promise<{ width: number; height: number }>((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      const done = (value: { width: number; height: number }) => {
        URL.revokeObjectURL(url);
        resolve(value);
      };
      image.onload = () => done({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("metadata"));
      };
      image.src = url;
    });
    if (!aspectLooksLikeStory(meta.width, meta.height)) {
      return `Instagram Stories are 9:16 full screen. This image is ${meta.width}×${meta.height} (${ratioLabel(meta.width, meta.height)}) — use a 9:16 (1080×1920) image.`;
    }
    return null;
  } catch {
    return null;
  }
}

function aspectLooksLikeStory(width: number, height: number): boolean {
  if (!width || !height) return false;
  const ratio = width / height;
  return Math.abs(ratio - STORY_ASPECT) <= STORY_ASPECT * STORY_ASPECT_TOLERANCE;
}

function ratioLabel(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const divisor = gcd(width, height) || 1;
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

function toTimeInput(iso: string, timeZone = DEFAULT_TIMEZONE): string {
  const label = formatLocalTime(iso, timeZone);
  const match = label.match(/^(\d{1,2}):(\d{2})\s?(AM|PM)?$/i);
  if (!match) return "";
  let hour = Number(match[1]);
  const minute = match[2];
  const suffix = match[3]?.toUpperCase();
  if (suffix === "PM" && hour < 12) hour += 12;
  if (suffix === "AM" && hour === 12) hour = 0;
  return `${String(hour).padStart(2, "0")}:${minute}`;
}
