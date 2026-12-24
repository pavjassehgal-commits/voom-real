"use client";

import { failureText } from "@/lib/voom/failure-text";
import { useState } from "react";
import { useVoomActions } from "@/lib/voom/store";
import { useModal } from "@/lib/voom/modal";
import { ModalBody, ModalFoot, ModalHead, ModalShell } from "../ui/Modal";
import { Btn } from "../ui/primitives";
import { HoldButton } from "../interaction";

export function DisconnectYouTubeModal({ onDisconnected }: { onDisconnected?: () => void }) {
  const { close } = useModal();
  const { toast } = useVoomActions();
  const [busy, setBusy] = useState(false);

  async function disconnect() {
    setBusy(true);
    try {
      const response = await fetch("/api/integrations/youtube/disconnect", { method: "DELETE" });
      const value = await response.json() as { error?: string };
      if (!response.ok) throw new Error(value.error ?? "YouTube could not be disconnected.");
      window.dispatchEvent(new Event("voom:data-changed"));
      onDisconnected?.();
      close();
    } catch (cause) {
      toast(failureText(cause, "YouTube could not be disconnected."), "err");
      setBusy(false);
    }
  }

  return (
    <ModalShell maxWidth={420}>
      <ModalHead title="Disconnect YouTube?" onClose={close} />
      <ModalBody>
        <p className="text-sm leading-[1.6] text-text-2">
          Voom will disconnect YouTube and delete its stored YouTube channel details, publishing records,
          video references and performance snapshots. It will also ask Google to revoke access.
        </p>
        <p className="mt-2 text-sm leading-[1.6] text-text-2">
          Your original Voom drafts and uploaded media stay. Your videos on YouTube are not deleted.
          An upload already sent to YouTube may finish processing. Deleted submission history cannot be
          restored or automatically retried; reconnecting does not bring it back.
        </p>
      </ModalBody>
      <ModalFoot>
        <Btn variant="ghost" onClick={close}>Keep connected</Btn>
        <HoldButton tone="danger" busy={busy} busyLabel="Disconnecting…" onConfirm={disconnect}>Disconnect and delete data</HoldButton>
      </ModalFoot>
    </ModalShell>
  );
}
