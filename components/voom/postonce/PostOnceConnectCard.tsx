"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Btn, Card, Tag } from "@/components/voom/ui/primitives";

/**
 * Connect TikTok THROUGH PostOnce. Renders nothing unless the server reports
 * PostOnce as available (it is off by default and configured nowhere).
 * The browser only ever receives TikTok's consent link; the server decides
 * which account was connected by asking PostOnce, never from the return URL.
 */

interface Status { available: boolean; connected: boolean; status: string | null; username: string | null }

export const POSTONCE_CONNECT_ERRORS: Record<string, string> = {
  invalid_state: "That PostOnce connection link expired or was already used. Start the connection again.",
  business_missing: "Finish setting up your business before connecting TikTok.",
  not_connected: "PostOnce didn't report a connected TikTok account. If you cancelled on TikTok, start again.",
  account_ambiguous: "More than one TikTok account is linked to this business at PostOnce, so Voom didn't pick one. Contact support.",
  account_in_use: "That TikTok account is already connected to another Voom business.",
  foreign_account: "PostOnce returned an account that doesn't belong to this business, so Voom refused it. Contact support.",
  provider_unavailable: "Voom couldn't reach PostOnce to confirm the connection. Nothing was connected. Please retry.",
  save_failed: "Voom couldn't save the PostOnce connection. Nothing was connected. Please retry.",
  unavailable: "Connecting TikTok through PostOnce isn't available right now.",
};

export function PostOnceConnectCard() {
  const searchParams = useSearchParams();
  const returnedError = searchParams.get("postonce_error");
  const justConnected = searchParams.get("postonce") === "connected";
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/integrations/postonce/status", { cache: "no-store" });
      if (!response.ok) return;
      setStatus(await response.json() as Status);
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => { const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [load]);

  async function connect() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/integrations/postonce/connect", { method: "POST" });
      const value = await response.json() as { authorizationUrl?: string; error?: string };
      if (!response.ok || !value.authorizationUrl) throw new Error(value.error ?? "PostOnce couldn't start the TikTok connection.");
      window.location.assign(value.authorizationUrl);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "PostOnce couldn't start the TikTok connection.");
      setBusy(false);
    }
  }

  if (!status?.available) return null;
  const message = returnedError ? POSTONCE_CONNECT_ERRORS[returnedError] ?? POSTONCE_CONNECT_ERRORS.save_failed : "";
  return (
    <Card className="mt-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">TikTok through PostOnce</h2>
        <Tag tone={status.connected ? "t-green" : status.status === "reconnect_required" ? "t-amber" : "t-grey"}>
          {status.connected ? "Connected" : status.status === "reconnect_required" ? "Needs reconnecting" : "Not connected"}
        </Tag>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-text-3">
        An alternative way to post to TikTok. TikTok&apos;s consent screen shows PostOnce, a publishing service
        that keeps the TikTok login; Voom never receives it. PostOnce asks TikTok for basic profile info,
        permission to upload and publish videos, and read-only access to your videos (to find your public handle,
        published links and post stats). You confirm every post yourself, including who can see it.
        {status.connected && status.username ? <> Connected account: @{status.username}.</> : null}
      </p>
      {justConnected && status.connected ? <p role="status" className="mt-2 text-xs text-green">TikTok is connected through PostOnce.</p> : null}
      {message ? <p role="alert" className="mt-2 text-xs text-red">{message}</p> : null}
      {error ? <p role="alert" className="mt-2 text-xs text-red">{error}</p> : null}
      <div className="mt-3">
        <Btn variant="outline" onClick={() => void connect()} disabled={busy}>
          {busy ? "Opening TikTok…" : status.connected ? "Reconnect through PostOnce" : "Connect through PostOnce"}
        </Btn>
      </div>
    </Card>
  );
}
