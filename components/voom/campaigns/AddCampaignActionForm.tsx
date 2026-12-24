"use client";

import { useRef, useState } from "react";
import { ACTION_CHANNEL_LABELS, CAMPAIGN_ACTION_CHANNELS, actionChannelFamily, type CampaignActionChannel, type CampaignChannel } from "@/lib/campaign/types";
import { isoToLocalDate, localToUtcIso } from "@/lib/voom/timezone";
import { Btn, Field, Input, Textarea } from "@/components/voom/ui/primitives";

/** Adds one draft action to an existing campaign. Nothing is sent, published or generated here. */
export function AddCampaignActionForm({ campaignId, channels, startAt, endAt, timeZone, onAdded, onCancel }: {
  campaignId: string;
  channels: readonly CampaignChannel[];
  startAt: string | null;
  endAt: string | null;
  timeZone: string;
  onAdded: () => void;
  onCancel: () => void;
}) {
  const options = CAMPAIGN_ACTION_CHANNELS.filter((value) => channels.includes(actionChannelFamily(value) as CampaignChannel));
  const [now] = useState(() => new Date().toISOString());
  const today = isoToLocalDate(now, timeZone);
  const first = startAt ? isoToLocalDate(startAt, timeZone) : today;
  const min = first > today ? first : today;
  const max = endAt ? isoToLocalDate(endAt, timeZone) : undefined;
  const ended = Boolean(max && max < today);
  const [channel, setChannel] = useState<CampaignActionChannel>(options[0]);
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(min);
  const [time, setTime] = useState("18:00");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One key per form: a retry after a lost answer can never add it twice.
  const key = useRef<string | null>(null);
  const email = channel === "email";
  const youtube = channel === "youtube_short" || channel === "youtube_video";

  async function save() {
    const minutes = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
    if (!title.trim()) { setError("Give the action a title."); return; }
    if (!date || !minutes) { setError("Choose a date and time."); return; }
    if (email && (!subject.trim() || !body.trim())) { setError("An email needs a subject and a body."); return; }
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/voom/campaigns/${encodeURIComponent(campaignId)}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel, title: title.trim(), idempotencyKey: key.current ??= crypto.randomUUID(),
          scheduledFor: localToUtcIso(date, Number(minutes[1]) * 60 + Number(minutes[2]), timeZone),
          ...(email ? { subject: subject.trim(), body: body.trim() } : { caption: body.trim() }),
          ...(youtube && description.trim() ? { description: description.trim() } : {}),
        }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) { setError(data.error ?? "That action couldn't be added."); return; }
      onAdded();
    } catch {
      setError("Voom couldn't confirm that. Try again: it won't be added twice.");
    } finally {
      setBusy(false);
    }
  }

  if (ended) {
    return <p className="rounded-xl bg-surface-2 px-3.5 py-3 text-[13px] text-text-2">This campaign has ended, so new actions can&apos;t be added. <button type="button" className="font-semibold underline" onClick={onCancel}>Close</button></p>;
  }
  return (
    <div className="space-y-2.5 rounded-xl border border-line bg-surface-2 p-3">
      <Field label="Type">
        <select className="h-[46px] w-full rounded-xl border border-line bg-surface px-3.5 text-[16px] text-text outline-none focus:border-brand sm:text-[14.5px]" value={channel} onChange={(e) => setChannel(e.target.value as CampaignActionChannel)}>
          {options.map((value) => <option key={value} value={value}>{ACTION_CHANNEL_LABELS[value]}</option>)}
        </select>
      </Field>
      <Field label="Title"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} /></Field>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Date"><Input type="date" value={date} min={min} max={max} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Time"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      {email && <Field label="Subject"><Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={300} /></Field>}
      <Field label={email ? "Body" : "Caption"}><Textarea rows={email ? 6 : 3} value={body} onChange={(e) => setBody(e.target.value)} maxLength={email ? 12000 : 2200} /></Field>
      {youtube && <Field label="Description"><Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} /></Field>}
      {error && <p role="alert" className="text-[12.5px] text-red">{error}</p>}
      <div className="flex gap-2">
        <Btn size="sm" variant="primary" disabled={busy} onClick={() => void save()}>{busy ? "Adding…" : "Add as draft"}</Btn>
        <Btn size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Btn>
      </div>
    </div>
  );
}
