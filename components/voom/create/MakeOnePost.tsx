"use client";

import { failureText } from "@/lib/voom/failure-text";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { UnifiedEditor } from "@/components/voom/editor/UnifiedEditor";
import { Icon } from "@/components/voom/icons";
import { BTN, ChannelGlyph, FORM, PageHeader } from "@/components/voom/redesign/ui";
import { cx } from "@/lib/voom/cx";
import { ActionGlyph, DisabledReason, ErrorNote } from "@/components/voom/interaction";
import { useModal } from "@/lib/voom/modal";
import {
  channelOfKind, cleanTopic, oneOffAttempt, oneOffChannel, oneOffChannels, oneOffCreateRequest, ONE_OFF_TOPIC_MAX,
  type OneOffAttempt, type OneOffChannel, type OneOffKind, type OneOffMode, type OneOffWords,
} from "@/lib/voom/create/one-off";

/**
 * Track A8a — Make one post. Where? What is it about? Then either MARA drafts
 * the words (no credits) or the owner writes them. Both create ONE draft
 * through the existing create routes and open the existing UnifiedEditor;
 * nothing is approved, scheduled or published from this screen.
 */
export function MakeOnePost({ youtube, initialKind = "instagram_post", unavailable = null }: { youtube: boolean; initialKind?: OneOffKind; unavailable?: OneOffChannel | null }) {
  const router = useRouter();
  const { open } = useModal();
  const channels = useMemo(() => oneOffChannels({ youtube }), [youtube]);
  const [channel, setChannel] = useState<OneOffChannel>(() => channelOfKind(initialKind));
  const [kind, setKind] = useState<OneOffKind>(initialKind);
  // Choosing another format from the Create menu while already here keeps what was typed.
  const [requested, setRequested] = useState(initialKind);
  if (requested !== initialKind) { setRequested(initialKind); setChannel(channelOfKind(initialKind)); setKind(initialKind); }
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState<OneOffMode | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<{ id: string; kind: OneOffKind } | null>(null);
  const attempt = useRef<OneOffAttempt | null>(null);
  // One "Make one post" screen per page, so fixed ids are unique.
  const topicId = "one-off-topic";
  const hintId = "one-off-topic-hint";
  const noteId = "one-off-channel-note";

  const option = oneOffChannel(channel, { youtube }) ?? channels[0];
  const cleaned = cleanTopic(topic);

  function chooseChannel(next: OneOffChannel) {
    const entry = oneOffChannel(next, { youtube });
    if (!entry) return;
    setChannel(next);
    setKind(entry.formats[0].kind);
    setError("");
  }

  function openEditor(id: string, draftKind: OneOffKind) {
    open(<UnifiedEditor draftId={id} kind={draftKind} onChanged={() => router.refresh()} />);
  }

  async function make(mode: OneOffMode) {
    if (busy || !cleaned) return;
    // A retry of the same request reuses the same id (and MARA's words), so the
    // server returns the draft it already made instead of making another.
    const current = oneOffAttempt(attempt.current, { mode, kind, topic: cleaned }, () => crypto.randomUUID());
    attempt.current = current;
    setBusy(mode);
    setError("");
    setSaved(null);
    try {
      if (mode === "mara" && !current.words) {
        const response = await fetch("/api/voom/create/words", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, topic: cleaned }),
        });
        const body = await response.json().catch(() => ({})) as { words?: OneOffWords; error?: string };
        if (!response.ok || !body.words) throw new Error(body.error ?? "MARA couldn't draft this right now. Nothing was created and no credits were used.");
        current.words = body.words;
      }
      const request = oneOffCreateRequest({ id: current.id, kind, topic: cleaned, words: mode === "mara" ? current.words : null });
      const response = await fetch(request.url, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body),
      });
      const body = await response.json().catch(() => ({})) as { id?: string; error?: string };
      if (!response.ok || body.id !== current.id) throw new Error(body.error ?? "Voom couldn't save that draft. Try again; it won't be saved twice.");
      attempt.current = null;
      setTopic("");
      setSaved({ id: current.id, kind });
      window.dispatchEvent(new Event("voom:data-changed"));
      openEditor(current.id, kind);
    } catch (reason) {
      setError(failureText(reason, "Voom couldn't save that draft. Try again; it won't be saved twice."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto min-w-0 max-w-[720px] pb-24">
      <PageHeader title="Make one post" subtitle="A post outside the plan. It opens in the same editor and waits for your approval like any other post." />

      {unavailable === "youtube" && (
        <p role="status" className="voom-card mb-4 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 p-4 text-[14px] text-text-2">
          <span className="min-w-0 flex-1">YouTube appears here once a YouTube channel is connected, so this opened as an Instagram post. Nothing was created.</span>
          <Link href="/app/youtube" className={BTN.outline}>Connect YouTube</Link>
        </p>
      )}

      <form className="voom-card flex min-w-0 flex-col gap-6 p-5 sm:p-6" onSubmit={(event) => { event.preventDefault(); void make("manual"); }} aria-busy={busy !== null}>
        <fieldset className="min-w-0">
          <legend className={FORM.label}>Where?</legend>
          <div className="flex min-w-0 flex-wrap gap-2">
            {channels.map((entry) => (
              <label key={entry.channel} className={cx(
                "inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-[14px] font-semibold transition focus-within:ring-2 focus-within:ring-[var(--brand-line)]",
                channel === entry.channel ? "border-[var(--brand)] bg-[var(--brand-soft-2)] text-[var(--brand-ink)]" : "border-line bg-surface text-text hover:border-[var(--brand-line)]",
              )}>
                <input type="radio" name="one-off-channel" value={entry.channel} checked={channel === entry.channel} onChange={() => chooseChannel(entry.channel)}
                  disabled={busy !== null} className="sr-only" />
                <ChannelGlyph channel={entry.channel} size={18} />
                {entry.label}
              </label>
            ))}
          </div>
          {option.formats.length > 1 && (
            <fieldset className="mt-3 min-w-0">
              <legend className="sr-only">{option.label} format</legend>
              <div className="flex min-w-0 flex-wrap gap-2">
                {option.formats.map((format) => (
                  <label key={format.kind} title={format.detail} className={cx(
                    "inline-flex min-h-10 cursor-pointer items-center rounded-full border px-3.5 text-[13.5px] transition focus-within:ring-2 focus-within:ring-[var(--brand-line)]",
                    kind === format.kind ? "border-[var(--brand-line)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-ink)]" : "border-line bg-surface text-text-2 hover:border-[var(--brand-line)]",
                  )}>
                    <input type="radio" name="one-off-format" value={format.kind} checked={kind === format.kind} onChange={() => { setKind(format.kind); setError(""); }}
                      disabled={busy !== null} className="sr-only" />
                    {format.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <p id={noteId} className={FORM.hint}>{option.note}</p>
        </fieldset>

        <div className="min-w-0">
          <label htmlFor={topicId} className={FORM.label}>What is it about?</label>
          <textarea id={topicId} rows={3} maxLength={ONE_OFF_TOPIC_MAX} value={topic} disabled={busy !== null}
            onChange={(event) => { setTopic(event.target.value); setError(""); }}
            aria-describedby={`${hintId} ${noteId}`} placeholder="We just won best café in the area…" className={FORM.area} />
          <span id={hintId} className={FORM.hint}>{topic.length}/{ONE_OFF_TOPIC_MAX} · MARA writes the words only. No credits are used.</span>
        </div>

        {error && <ErrorNote>{error}</ErrorNote>}
        <p role="status" className={cx("text-[14px] text-text-2", !saved && "sr-only")}>
          {busy === "mara" ? "MARA is drafting the words…" : busy === "manual" ? "Saving your draft…" : saved ? <>Draft saved. It stays a draft until you approve it. <Link href="/app/library?tab=drafts" className="font-semibold text-[var(--brand-ink)] underline-offset-2 hover:underline">See it in Library</Link> or <button type="button" className="font-semibold text-[var(--brand-ink)] underline-offset-2 hover:underline" onClick={() => openEditor(saved.id, saved.kind)}>open it again</button>.</> : ""}
        </p>

        <div className="flex min-w-0 flex-col gap-2.5 sm:flex-row">
          <button type="button" className={cx(BTN.primary, "w-full sm:w-auto")} disabled={!cleaned || busy !== null} onClick={() => void make("mara")}>
            {busy === "mara" ? <ActionGlyph phase="busy" /> : <Icon name="sparkle" size={15} />} {busy === "mara" ? "MARA is drafting…" : "MARA, draft it"}
          </button>
          <button type="submit" className={cx(BTN.outline, "w-full sm:w-auto")} disabled={!cleaned || busy !== null}>
            {busy === "manual" ? <ActionGlyph phase="busy" /> : <Icon name="pencil" size={15} />} {busy === "manual" ? "Saving…" : "I'll write it"}
          </button>
        </div>
        {!cleaned && busy === null && !saved && <DisabledReason className="-mt-3">Say what the post is about to continue.</DisabledReason>}
      </form>

      <p className="mt-4 text-center text-[13.5px] text-text-2">
        Nothing is published to any platform from here. Published appears only after the platform confirms it.
      </p>
      <p className="mt-2 text-center text-[13.5px] text-text-2">
        Planned posts live in <Link href="/app/plan" className="font-semibold text-[var(--brand-ink)] hover:underline">Plan</Link>; every draft is in <Link href="/app/library?tab=drafts" className="font-semibold text-[var(--brand-ink)] hover:underline">Library</Link>; anything waiting for a decision is in <Link href="/app/approvals" className="font-semibold text-[var(--brand-ink)] hover:underline">Approvals</Link>.
      </p>
    </div>
  );
}
