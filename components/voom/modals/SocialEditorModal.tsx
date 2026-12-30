"use client";

import { PostFilm } from "@/components/voom/films/PostFilm";
import { useFilms } from "@/components/voom/films/engine";
import { failureText } from "@/lib/voom/failure-text";
import { useCallback, useEffect, useState } from "react";
import { Btn, Field, Input, Tag, Textarea } from "@/components/voom/ui/primitives";
import { ErrorNote, GlassVideo } from "@/components/voom/interaction";
import { ModalBody, ModalFoot, ModalHead, ModalShell } from "@/components/voom/ui/Modal";
import { Icon } from "@/components/voom/icons";
import { TikTokPostSheet } from "@/components/voom/modals/TikTokPostSheet";
import { TIKTOK_PRIVACY_LABELS, isTikTokPrivacy } from "@/lib/tiktok/publishing";
import { useModal } from "@/lib/voom/modal";
import { useVoomState } from "@/lib/voom/store";
import { editorScheduleInput, editorScheduleInstant } from "@/lib/voom/editor-schedule";
import { primaryApproveLabel } from "@/lib/voom/editor/channel-rules";
import { socialEditorNextStep, socialLadderStep, PUBLISH_LADDER } from "@/lib/voom/editor/state-view";
import { StateLadder } from "@/components/voom/editor/EditorState";
import { SuccessCheck } from "@/components/voom/feedback/SuccessCheck";
import { successChime } from "@/lib/voom/sound";
import { beginHapticGesture, haptic } from "@/lib/voom/haptics";
import { TikTokVideoUpload } from "./TikTokVideoUpload";
import { YouTubeVideoUpload } from "./YouTubeVideoUpload";

/**
 * Multi-Social Core — the editor for ONE TikTok or YouTube draft.
 *
 * Text, schedule, the YouTube declarations (audience + privacy) and the
 * approval decision are recorded here. A TikTok video is approved only
 * through "Post to TikTok" (TikTokPostSheet): TikTok requires the owner to
 * review the account, privacy, interaction settings and disclosures and to
 * confirm each post, so there is no plain Approve for TikTok. The banner
 * states the truth per channel: only the provider's own confirmation
 * (TikTok's PUBLISH_COMPLETE; YouTube's video id with processing finished)
 * ever makes it Published. No credit is spent and no media is generated
 * from this editor.
 */

interface SocialDraft {
  contentVersion?: number;
  id: string;
  kind: "tiktok_video" | "youtube_short" | "youtube_video";
  typeLabel: string;
  channel: "tiktok" | "youtube";
  format: "video" | "short";
  title: string;
  caption: string;
  description: string | null;
  concept: string | null;
  script: string[];
  status: "draft" | "approved" | "rejected";
  scheduledAt: string | null;
  publishState?: string;
  publishStateLabel: string;
  madeForKids: boolean | null;
  privacy: "public" | "private" | "unlisted" | null;
  containsSyntheticMedia?: boolean | null;
  maraGeneratedVideo?: boolean;
  /** TikTok's own four privacy values, or null when not declared. */
  tiktokPrivacy: string | null;
  /** The owner's confirmation of this TikTok post, or null. */
  tiktokPost: { settings: { privacy: string | null }; creatorNickname: string | null; consentedAt: string } | null;
  queueStatus: string | null;
  queueFailureMessage: string | null;
  asset: { displayName: string; mimeType: string; previewUrl?: string | null } | null;
}

export function SocialEditorModal({ draftId, onChanged }: { draftId: string; onChanged?: () => void }) {
  const { close } = useModal();
  const films = useFilms();
  const { timeZone } = useVoomState();
  const [draft, setDraft] = useState<SocialDraft | null>(null);
  const [title, setTitle] = useState("");
  const [caption, setCaption] = useState("");
  const [description, setDescription] = useState("");
  const [script, setScript] = useState("");
  const [schedule, setSchedule] = useState("");
  const [madeForKids, setMadeForKids] = useState("");
  const [privacy, setPrivacy] = useState("");
  const [synthetic, setSynthetic] = useState("");
  const [posting, setPosting] = useState(false);
  const [notice, setNotice] = useState("");
  /** Milestone confirmation (save/approve): animated check + optional chime. */
  const [celebration, setCelebration] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  function celebrate(message: string) {
    setCelebration(message);
    successChime();
    haptic("success", beginHapticGesture());
  }

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/social-drafts/${draftId}`, { cache: "no-store" });
      const body = (await response.json().catch(() => ({}))) as { draft?: SocialDraft; error?: string };
      if (!response.ok || !body.draft) throw new Error(body.error ?? "Voom couldn't load that content.");
      setDraft(body.draft);
      setConfirmDiscard(false);
      setTitle(body.draft.title);
      setCaption(body.draft.caption);
      setDescription(body.draft.description ?? "");
      setScript((body.draft.script ?? []).join("\n"));
      setSchedule(editorScheduleInput(body.draft.scheduledAt, timeZone));
      setMadeForKids(body.draft.madeForKids === null || body.draft.madeForKids === undefined ? "" : String(body.draft.madeForKids));
      setPrivacy(body.draft.privacy ?? "");
      setSynthetic(typeof body.draft.containsSyntheticMedia === "boolean" ? String(body.draft.containsSyntheticMedia) : "");
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't load that content."));
    }
  }, [draftId, timeZone]);

  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);

  async function save(decision?: "approved" | "draft"): Promise<boolean> {
    if (!draft || busy) return false;
    setBusy(true);
    setError("");
    setNotice("");
    setCelebration("");
    try {
      const response = await fetch(`/api/social-drafts/${draftId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          caption: caption.trim(),
          ...(draft.channel === "youtube"
            ? {
                description: description.trim(),
                madeForKids: madeForKids === "" ? null : madeForKids === "true",
                privacy: privacy === "" ? null : privacy,
                containsSyntheticMedia: synthetic === "" ? null : synthetic === "true",
              }
            : {}),
          script: script.split("\n").map((line) => line.trim()).filter(Boolean),
          // TikTok drafts have no schedule field here: their time is chosen only
          // in the Post to TikTok sheet (Post now / Schedule), which validates it.
          // Never resubmit the stored time, so an expired one cannot block a save
          // or a fresh review; omitting it leaves the stored schedule unchanged.
          ...(draft.channel === "tiktok" ? {} : { scheduledAt: editorScheduleInstant(schedule, timeZone, draft.scheduledAt) }),
          contentVersion: draft.contentVersion,
          ...(decision ? { decision } : {}),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { draft?: SocialDraft; error?: string };
      if (!response.ok || !body.draft) throw new Error(body.error ?? "Voom couldn't save that content.");
      setDraft(body.draft);
      setConfirmDiscard(false);
      setMadeForKids(body.draft.madeForKids === null || body.draft.madeForKids === undefined ? "" : String(body.draft.madeForKids));
      setPrivacy(body.draft.privacy ?? "");
      celebrate(decision === "approved" ? "Approved inside Voom." : "Saved as a draft.");
      onChanged?.();
      window.dispatchEvent(new Event("voom:data-changed"));
      return true;
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't save that content."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** True only when every editable field shows exactly the given stored draft. */
  function editorMatches(stored: SocialDraft): boolean {
    return title === stored.title && caption === stored.caption && description === (stored.description ?? "")
      && script === (stored.script ?? []).join("\n") && schedule === editorScheduleInput(stored.scheduledAt, timeZone)
      && (stored.channel !== "youtube" || (
        madeForKids === (stored.madeForKids === null || stored.madeForKids === undefined ? "" : String(stored.madeForKids))
        && privacy === (stored.privacy ?? "")
        && synthetic === (typeof stored.containsSyntheticMedia === "boolean" ? String(stored.containsSyntheticMedia) : "")));
  }

  /**
   * The post sheet must review exactly what is stored.
   * - Unsaved edits: save them first (version-checked), as before.
   * - No edits: do NOT re-save. Re-saving an approved post re-queues the same
   *   approved version, which is refused once that version was ever sent to a
   *   provider (it is never re-armed). Instead re-read the stored draft and open
   *   only if it still matches what the owner is looking at, at the same
   *   version; otherwise show the latest saved version and open nothing.
   *   Nothing is written either way; the sheet's own confirmation is the only
   *   approval, and the server re-checks version, consent and schedule there.
   */
  async function openPostSheet() {
    if (!draft) return;
    if (!editorMatches(draft)) {
      if (await save()) setPosting(true);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/social-drafts/${draftId}`, { cache: "no-store" });
      const body = await response.json() as { draft?: SocialDraft };
      const stored = body.draft;
      if (!response.ok || !stored || stored.id !== draftId) throw new Error("read_failed");
      if (stored.contentVersion !== draft.contentVersion || stored.status !== draft.status || !editorMatches(stored)) {
        await load();
        setError("This post changed since you opened it. Check the latest saved version, then open Post to TikTok again.");
        return;
      }
      setDraft(stored);
      setPosting(true);
    } catch {
      setError("Voom couldn't check the saved post. Nothing was changed — please retry.");
    } finally {
      setBusy(false);
    }
  }

  async function refreshVideoPreview() {
    try {
      const response=await fetch(`/api/social-drafts/${draftId}`,{cache:"no-store"});
      const body=(await response.json().catch(()=>({}))) as {draft?:SocialDraft};
      if(!response.ok || body.draft?.id!==draftId || !body.draft.asset?.previewUrl)throw Error();
      const asset=body.draft.asset;
      // Refresh only the signed link. Never discard unsaved copy/settings.
      setDraft(current=>current?.id===draftId?{...current,asset}:current);
      setError("");
    }catch{setError("Voom couldn't renew this private preview. Your stored video is unchanged.");}
  }

  // Keep hooks above early returns so hook order never changes.
  const dirty = Boolean(draft) && !editorMatches(draft!);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  function requestClose() {
    if (busy || uploading) return;
    if (dirty) { setConfirmDiscard(true); return; }
    close();
  }

  if (!draft) {
    return (
      <ModalShell wide maxWidth={640} escapeToClose={false}>
        <ModalHead title="Content" sub="Loading…" onClose={close} />
        <ModalBody>
          {error
            ? <div role="alert" className="rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">{error}</div>
            : <p className="text-sm text-text-3">Loading your draft…</p>}
        </ModalBody>
      </ModalShell>
    );
  }

  const isYouTubeVideo = draft.kind === "youtube_video";
  const effectiveState = draft.publishState ?? draft.queueStatus ?? "";
  const locked = effectiveState === "published"
    || effectiveState === "submitting"
    || effectiveState === "posting"
    || effectiveState === "uploading"
    || effectiveState === "provider_processing"
    || effectiveState === "send_uncertain"
    || effectiveState === "unresolved";

  // UX rule 9: a malformed YouTube time is shown beside the field and blocks
  // save/approve instead of failing later inside a generic error.
  let youtubeScheduleError = "";
  if (draft.channel === "youtube" && schedule) {
    try {
      editorScheduleInstant(schedule, timeZone, draft.scheduledAt);
    } catch (reason) {
      youtubeScheduleError = failureText(reason, "Choose a valid date and time.");
    }
  }
  const nextStep = socialEditorNextStep({
    channel: draft.channel,
    channelName: draft.channel === "tiktok" ? "TikTok" : "YouTube",
    dirty,
    busy,
    uploading,
    locked,
    hasAsset: Boolean(draft.asset),
    status: draft.status,
    effectiveState,
    scheduleError: youtubeScheduleError || undefined,
  });

  if (posting && draft.channel === "tiktok") {
    return (
      <ModalShell wide maxWidth={640} escapeToClose={false}>
        <ModalHead title="Post to TikTok" sub="Review and confirm before Voom sends anything" onClose={() => setPosting(false)} />
        <TikTokPostSheet
          draftId={draftId}
          onCancel={() => setPosting(false)}
          onPosted={(message) => {
            setPosting(false);
            setNotice(message);
            void load();
            onChanged?.();
            window.dispatchEvent(new Event("voom:data-changed"));
          }}
        />
      </ModalShell>
    );
  }

  const tiktokPrivacyLabel = draft.tiktokPost && isTikTokPrivacy(draft.tiktokPost.settings.privacy)
    ? TIKTOK_PRIVACY_LABELS[draft.tiktokPost.settings.privacy]
    : null;

  const stateTone = effectiveState === "published" ? "t-green"
    : effectiveState === "failed" || effectiveState === "blocked" || effectiveState === "connection_required" || effectiveState === "reconnect_required" || effectiveState === "permission_required" ? "t-red"
    : effectiveState === "submitting" || effectiveState === "posting" || effectiveState === "uploading" || effectiveState === "provider_processing" || effectiveState === "send_uncertain" || effectiveState === "unresolved" ? "t-amber"
    : draft.status === "approved" || effectiveState === "scheduled" ? "t-blue"
    : "t-amber";

  return (
    <ModalShell wide maxWidth={640} escapeToClose={false}>
      <ModalHead
        title={draft.typeLabel}
        sub="Planned inside Voom · approval is never publication"
        onClose={requestClose}
      />
      <ModalBody>
        {confirmDiscard ? (
          <div role="alert" className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber/35 bg-amber/10 px-3.5 py-2.5 text-sm text-text">
            <span>You have unsaved changes. Close and discard them?</span>
            <div className="flex w-full flex-wrap gap-2 sm:w-auto">
              <Btn variant="ghost" size="sm" onClick={() => setConfirmDiscard(false)}>Keep editing</Btn>
              <Btn variant="danger" size="sm" onClick={close}>Discard changes</Btn>
            </div>
          </div>
        ) : null}

        <div role="status" className="mb-3.5 rounded-xl border border-amber/35 bg-amber/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-amber">
          {draft.channel === "tiktok"
            ? "Use Post to TikTok to review the account, who can view the video, interaction settings and disclosures, then confirm. Voom sends nothing to TikTok without that confirmation, and reports Published only after TikTok's own post status confirms it — approval is never publication. Visibility follows what TikTok allows for this account (while Voom's app is unaudited, posts are restricted to private Only me viewership)."
            : "Approving with a schedule puts this video on Voom's durable YouTube publish queue. The worker uploads at the scheduled time and Voom reports Published only after YouTube confirms the video is processed — approval is never publication."}
        </div>

        {draft.queueFailureMessage ? (
          <div role="alert" className="mb-3.5 rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-red">
            {draft.queueFailureMessage}
          </div>
        ) : null}

        {error ? <ErrorNote className="mb-3.5">{error}</ErrorNote> : null}
        {notice ? <div role="status" className="mb-3.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-green">{notice}</div> : null}
        {celebration ? (
          <div role="status" className="mb-3.5 flex items-start gap-2.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-green">
            <SuccessCheck size={18} className="mt-0.5" />
            <span>{celebration}</span>
          </div>
        ) : null}

        {/* State first: ladder and next action above the fields (UX rule 4). */}
        <div className="mb-3">
          <StateLadder steps={PUBLISH_LADDER} current={socialLadderStep({ effectiveState, status: draft.status })} />
          <p role="status" className="mt-2 flex items-start gap-2 rounded-[12px] border border-[var(--brand-line)] bg-[var(--brand-soft)] px-3 py-2 text-[12.5px] leading-relaxed text-text">
            <Icon name="spark" size={13} className="mt-0.5 shrink-0 text-[var(--brand-ink)]" />
            <span>{nextStep}</span>
          </p>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Tag tone="t-grey">{draft.typeLabel}</Tag>
          <Tag tone={stateTone}>{draft.publishStateLabel}</Tag>
          <Tag tone={dirty ? "t-amber" : "t-grey"}>{busy ? "Saving…" : dirty ? "Unsaved changes" : "Saved"}</Tag>
          {draft.asset ? <Tag tone="t-green">Video attached: {draft.asset.displayName}</Tag> : <Tag tone="t-grey">No video attached yet</Tag>}
        </div>

        {films && (draft.kind === "tiktok_video" || draft.kind === "youtube_short") && <Field label="Make it with MARA">
          <PostFilm post={draftId} blocked={locked ? "This post is already with the platform or published." : dirty ? "Save your changes first, so MARA plans with them." : undefined} onDone={() => { void load(); onChanged?.(); }} />
        </Field>}
        {draft.channel === "tiktok" && <Field label="Upload TikTok video" hint="Your private video is saved independently of unsaved text. Nothing is approved or published by uploading.">
          <TikTokVideoUpload key={draftId} draftId={draftId} disabled={busy || locked} onBusy={setUploading} onAttached={value => {
            const updated = value as SocialDraft;
            if (updated.id !== draftId) return;
            setDraft(updated); setError(""); setNotice("Video saved privately. Review and confirm separately.");
            onChanged?.(); window.dispatchEvent(new Event("voom:data-changed"));
          }} />
          {draft.asset?.previewUrl && <GlassVideo key={draft.asset.previewUrl} src={draft.asset.previewUrl} preload="metadata"
            aria-label="TikTok video preview" className="mt-3 max-h-72 w-full rounded-xl bg-black"
            onError={() => setError("Preview could not play. Refresh the private link or export H.264 MP4. Your stored video is unchanged.")} />}
          {draft.asset && <button type="button" disabled={busy || uploading} onClick={() => void refreshVideoPreview()} className="mt-2 text-sm underline">Refresh private preview</button>}
        </Field>}

        {draft.channel === "youtube" && <Field label="Upload video"
          hint="Resumable private MP4 upload. Shorts must be square or vertical, up to three minutes. Validated replacement requires fresh approval; unsaved text edits stay here. Uploading alone does not stop existing approved work. No AI credits are used.">
          <YouTubeVideoUpload key={draftId} draftId={draftId} disabled={busy} onBusy={setUploading} onAttached={value=>{
            const updated=value as SocialDraft;
            if(updated.id!==draftId)return;
            setDraft(updated);setSynthetic(typeof updated.containsSyntheticMedia==="boolean"?String(updated.containsSyntheticMedia):"");
            setError("");setNotice("Video stored privately. Review and approve separately.");onChanged?.();window.dispatchEvent(new Event("voom:data-changed"));
          }}/>
          {draft.asset?.previewUrl && <GlassVideo key={draft.asset.previewUrl} src={draft.asset.previewUrl} preload="metadata"
            onError={()=>setError("Preview could not play. Refresh the private link; if needed, export the original as H.264 MP4. Your stored video is unchanged.")}
            aria-label="YouTube video preview" className="mt-3 max-h-72 w-full rounded-xl bg-black" />}
          {draft.asset && <button type="button" disabled={busy || uploading} onClick={()=>void refreshVideoPreview()} className="mt-2 text-sm underline">Refresh private preview</button>}
        </Field>}

        <Field label="Title" hint={isYouTubeVideo ? "Search-friendly — front-load the topic." : "A short internal name."}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} />
        </Field>

        <Field
          label={draft.channel === "tiktok" ? "Caption" : "Caption"}
          hint={draft.channel === "tiktok" ? "One short TikTok-native line + 3-5 tags." : "The video caption."}
        >
          <Textarea rows={3} value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={4000} />
        </Field>

        {draft.channel === "youtube" && (
          <Field
            label="Description"
            hint={isYouTubeVideo ? "2-4 sentences with the payoff and chapters." : "1-2 lines for the Short."}
          >
            <Textarea rows={isYouTubeVideo ? 4 : 2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={5000} />
          </Field>
        )}

        <Field
          label={draft.channel === "tiktok" ? "Beat list" : isYouTubeVideo ? "Outline / script" : "Beat list"}
          hint="One line per beat or section. Editing the script does not generate a new video."
        >
          <Textarea rows={5} value={script} onChange={(e) => setScript(e.target.value)} placeholder={"Hook…\nSection 1…\nClose…"} />
        </Field>

        {draft.channel === "youtube" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Audience (required by YouTube)" hint="YouTube's COPPA declaration. Voom never guesses this — undeclared items wait visibly instead of publishing.">
              <select
                value={madeForKids}
                onChange={(e) => setMadeForKids(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm"
              >
                <option value="">Not declared yet</option>
                <option value="false">Not made for kids</option>
                <option value="true">Made for kids</option>
              </select>
            </Field>
            <Field label="Privacy" hint="The privacy YouTube is asked to apply. YouTube may apply a different privacy (for example from channel settings); Voom shows what YouTube actually applied.">
              <select
                value={privacy}
                onChange={(e) => setPrivacy(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm"
              >
                <option value="">Not declared yet</option>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </Field>
          </div>
        )}

        {draft.channel === "tiktok" && (
          <div className="mb-4 rounded-[14px] border border-line bg-surface-2 px-3.5 py-3 text-[12.5px] leading-relaxed text-text-2">
            {draft.tiktokPost
              ? <>Confirmed for TikTok{draft.tiktokPost.creatorNickname ? <> as <b>{draft.tiktokPost.creatorNickname}</b></> : null}{tiktokPrivacyLabel ? <> · {tiktokPrivacyLabel}</> : null}. Changing the title or caption withdraws the confirmation.</>
              : "Not confirmed for TikTok yet. Choose Post to TikTok to review and confirm this video."}
          </div>
        )}
        {draft.channel === "youtube" && draft.maraGeneratedVideo && <Field label="Altered or synthetic content (required)"
          hint="Review the generated video. Does it contain realistic-looking altered or synthetic content? Voom does not guess this declaration.">
          <select className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm" value={synthetic} onChange={(event) => setSynthetic(event.target.value)}>
            <option value="">Review and choose</option><option value="true">Yes</option><option value="false">No</option>
          </select>
        </Field>}

        {draft.channel !== "tiktok" && <Field
          label="Schedule (optional)"
          hint={`Business time · ${timeZone}`}
          error={youtubeScheduleError || undefined}
        >
          <Input type="datetime-local" value={schedule} onChange={(e) => setSchedule(e.target.value)} />
        </Field>}
      </ModalBody>
      <ModalFoot className="justify-between sm:flex-row">
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Btn variant="ghost" disabled={busy || uploading} onClick={requestClose}>Close</Btn>
          <Btn variant="outline" disabled={busy || uploading || locked || Boolean(youtubeScheduleError)} phase={busy ? "busy" : celebration ? "done" : "idle"} onClick={() => void save()}>{busy ? "Saving…" : "Save draft"}</Btn>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {draft.status === "approved" && !locked
            ? <Btn variant="ghost" disabled={busy || uploading} onClick={() => void save("draft")}>Move back to draft</Btn>
            : null}
          {draft.channel === "tiktok"
            ? <Btn variant="primary" disabled={busy || uploading || !draft.asset} title={draft.asset ? undefined : "Attach a video first"} onClick={() => void openPostSheet()}>
                {draft.tiktokPost ? "Review TikTok post" : "Post to TikTok…"}
              </Btn>
            : draft.status !== "approved"
              ? <Btn variant="primary" disabled={busy || uploading || locked || Boolean(youtubeScheduleError)} onClick={() => void save("approved")}>{primaryApproveLabel({ dirty })}</Btn>
              : null}
        </div>
      </ModalFoot>
    </ModalShell>
  );
}
