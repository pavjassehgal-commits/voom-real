"use client";

import { useState } from "react";
import { Btn, Chip, Field, Textarea } from "@/components/voom/ui/primitives";
import {
  buildChangeRequest, changeCostLabel, CHANGE_INSTRUCTION_MAX, LAYER_CHANGES,
  type ChangeRequestPort, type ChangeRequestResult,
} from "@/lib/voom/editor/change-request";

/**
 * Wave 2.3 change box — the editor side of Meeting point 2.
 *
 * Rendered only when the account's ChangeRequestPort is available (Track B's
 * Creative Director switched on). It sends "this post, this sentence" for the
 * SAVED version only and reports the engine's answer; it never edits the
 * picture, prices a change or spends credits itself.
 */
export function ChangeBox({ port, draftId, savedContentVersion, dirty, baseVersionId, disabled, onResult, onUpload }: {
  port: ChangeRequestPort;
  draftId: string;
  savedContentVersion: number;
  dirty: boolean;
  baseVersionId: string | null;
  disabled?: boolean;
  onResult: (result: ChangeRequestResult) => void;
  onUpload?: () => void;
}) {
  const [instruction, setInstruction] = useState("");
  const [layers, setLayers] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  if (!port.available) return null;

  const cost = changeCostLabel({ instruction, layers, pictureChangeCredits: port.pictureChangeCredits });
  async function submit() {
    setError("");
    const built = buildChangeRequest({
      draftId, savedContentVersion, dirty, baseVersionId, instruction, layers,
      idempotencyKey: crypto.randomUUID(),
    });
    if (!built.ok) { setError(built.error); return; }
    setSending(true);
    try {
      const result = await port.submit(built.request);
      if (result.ok) { setInstruction(""); setLayers([]); }
      onResult(result);
    } catch {
      onResult({ ok: false, code: "failed", message: "That change didn't go through. Nothing was charged." });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mt-3.5 rounded-2xl border border-line bg-surface-2 p-3">
      <Field label="What should change in the picture?" hint="Voom changes the last picture; it does not start again.">
        <Textarea rows={2} maxLength={CHANGE_INSTRUCTION_MAX} value={instruction} disabled={disabled || sending}
          onChange={(event) => setInstruction(event.target.value)} placeholder="Make the background darker…" />
      </Field>
      <div className="mb-2.5 flex flex-wrap gap-1.5">
        {LAYER_CHANGES.map((layer) => (
          <Chip key={layer.id} active={layers.includes(layer.id)} aria-pressed={layers.includes(layer.id)} disabled={disabled || sending}
            onClick={() => setLayers((current) => current.includes(layer.id) ? current.filter((id) => id !== layer.id) : [...current, layer.id])}>
            {layer.label}
          </Chip>
        ))}
      </div>
      {error ? <p role="alert" className="mb-2 text-[12px] text-red">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Btn variant="primary" size="sm" disabled={disabled || sending || (!instruction.trim() && !layers.length)} onClick={() => void submit()}>
          {sending ? "Changing…" : cost ? `Change it · ${cost}` : "Change it"}
        </Btn>
        {onUpload ? <Btn variant="outline" size="sm" disabled={disabled || sending} onClick={onUpload}>Upload mine</Btn> : null}
      </div>
    </div>
  );
}
