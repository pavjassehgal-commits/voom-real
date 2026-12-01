"use client";

import { useEffect, useRef, useState } from "react";
import { TIKTOK_MANUAL_UPLOAD_MAX_BYTES } from "@/lib/post/asset";

/** Small manual MP4 upload only. No consent, approval, AI or publishing action. */
export function TikTokVideoUpload({ draftId, disabled, onAttached, onBusy }: {
  draftId: string; disabled: boolean; onAttached: (draft: unknown) => void; onBusy: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const alive = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, [draftId]);
  async function upload(file: File) {
    if (disabled || inFlight.current || uncertain) return;
    if (!/\.mp4$/i.test(file.name) || file.size < 1 || file.size > TIKTOK_MANUAL_UPLOAD_MAX_BYTES) {
      setMessage("Choose one MP4 up to 4 MB. Export a smaller H.264 MP4 if needed."); return;
    }
    inFlight.current = true; setBusy(true); onBusy(true); setMessage("");
    const form = new FormData(); form.set("file", file); form.set("origin", "own_asset");
    try {
      const response = await fetch(`/api/posts/${encodeURIComponent(draftId)}/asset`, { method: "POST", body: form });
      const body = await response.json();
      if (!alive.current) return;
      if (!response.ok || body.draft?.id !== draftId) {
        if (response.status >= 500 || response.ok) setUncertain(true);
        setMessage(response.status === 413 ? "Choose a smaller MP4, up to 4 MB."
          : response.status === 400 ? "That file is not a valid MP4 video. Export H.264 MP4 and try again."
          : "Attachment could not be confirmed. Check the saved draft before retrying; it may already be stored. Nothing was published.");
        return;
      }
      onAttached(body.draft);
      setMessage("Video saved privately. Reopen this draft to preview it any time. Review and approve separately; nothing was published.");
    } catch {
      if (alive.current) { setUncertain(true); setMessage("Upload result is unknown. Check the saved draft before retrying. Nothing was published."); }
    } finally {
      inFlight.current = false;
      if (alive.current) { setBusy(false); onBusy(false); }
    }
  }
  async function recover() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); onBusy(true);
    try {
      const response = await fetch(`/api/social-drafts/${encodeURIComponent(draftId)}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || body.draft?.id !== draftId) throw Error();
      if (!alive.current) return;
      onAttached(body.draft); setUncertain(false);
      setMessage(body.draft.asset ? "Saved video recovered. Review the private preview before approving." : "No video is attached. Choose the MP4 again to retry.");
    } catch { if (alive.current) setMessage("The saved draft could not be checked. Retry this check before uploading again."); }
    finally { inFlight.current = false; if (alive.current) { setBusy(false); onBusy(false); } }
  }
  return <div className="space-y-2" aria-busy={busy}>
    <input type="file" accept=".mp4,video/mp4" aria-label="Upload TikTok video" disabled={disabled || busy || uncertain}
      onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void upload(file); }} />
    <p className="text-xs text-text-3">MP4 up to 4 MB. No AI credits are used. A replacement needs fresh TikTok consent.</p>
    {busy && <p role="status">Saving and checking your private video…</p>}
    {message && <p role="status" className="text-sm text-text-2">{message}</p>}
    {uncertain && <button type="button" className="underline" disabled={busy} onClick={() => void recover()}>Check saved draft</button>}
  </div>;
}
