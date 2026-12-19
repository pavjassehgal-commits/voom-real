"use client";

import Link from "next/link";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useModal } from "@/lib/voom/modal";
import { useVoomState } from "@/lib/voom/store";
import { DEFAULT_TIMEZONE } from "@/lib/voom/timezone";
import { Icon } from "@/components/voom/icons";
import { PageHead } from "@/components/voom/shell/AppShell";
import { TikTokConnectModal } from "@/components/voom/modals/TikTokConnectModal";
import { DisconnectTikTokModal } from "@/components/voom/modals/DisconnectTikTokModal";
import { PostOnceConnectCard } from "@/components/voom/postonce/PostOnceConnectCard";
import { Btn, Card, Tag } from "@/components/voom/ui/primitives";
import { safeTikTokPostUrl, tiktokPrivacyLabel, tiktokProviderStatusLabel } from "@/lib/postonce/failure-copy";
import type { TikTokConnectionView } from "@/lib/tiktok/types";

/**
 * The TikTok hub — the REAL connection (TikTok Provider Integration v1).
 *
 * Everything on this page is truthful by construction:
 *   - the connection card shows the identity TikTok itself returned (open_id,
 *     display name, avatar) and the scopes TikTok actually granted;
 *   - TikTok's unaudited-app restriction is stated plainly while it applies:
 *     until Voom's app passes the content-sharing audit, TikTok restricts
 *     posts through it to SELF_ONLY viewership;
 *   - every TikTok post is confirmed individually in the "Post to TikTok"
 *     sheet (account, who can view, Comment/Duet/Stitch, disclosures). TikTok
 *     requires a manual privacy choice with no default, so this page offers
 *     no default privacy, and nothing Autopilot or a campaign approves is sent
 *     to TikTok until the owner confirms it;
 *   - the queue list shows the durable queue's own states (direct and PostOnce).
 *     "Published" appears only when TikTok's own post-status endpoint returned
 *     PUBLISH_COMPLETE — the provider's own evidence, never Voom's guess;
 *   - performance data is honestly unavailable: Voom requested no analytics
 *     scopes, so no numbers are shown — and never fake zeros.
 */

type QueueItem = {
  id: string;
  draftId: string;
  provider?: "direct" | "postonce";
  title: string;
  status: string;
  statusLabel: string;
  statusTone: "green" | "amber" | "red" | "grey";
  scheduledAt: string;
  requestedPrivacy: string | null;
  providerStatus: string | null;
  providerPostId: string | null;
  platformPostUrl?: string | null;
  providerNote: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  publishedAt: string | null;
  attempts: number;
};

const TIKTOK_OAUTH_ERRORS: Record<string, string> = {
  provider_denied: "You cancelled TikTok sign-in or declined a required permission. Nothing was connected.",
  invalid_state: "That TikTok sign-in link expired or was already used. Start the connection again.",
  not_configured: "Voom's direct TikTok connection isn't configured yet.",
  token_no_refresh: "TikTok didn't grant renewable access. Please reconnect and approve the requested permissions.",
  save_already_linked: "That TikTok account is already connected to another Voom workspace.",
  already_linked: "That TikTok account is already connected to another Voom workspace.",
};

function tikTokConnectionErrorMessage(code: string): string {
  const clean = code.trim().toLowerCase();
  if (TIKTOK_OAUTH_ERRORS[clean]) return TIKTOK_OAUTH_ERRORS[clean];
  if (clean.startsWith("token_")) return "Voom couldn't finish verifying your TikTok sign-in with TikTok. Nothing was stored — please try again.";
  if (clean.startsWith("profile_") || clean.startsWith("user_")) return "Voom couldn't read your TikTok profile details during sign-in. Nothing was stored — please try again.";
  if (clean.startsWith("save_")) return "Voom couldn't save your TikTok connection. Nothing was stored — please try again.";
  return "The TikTok connection did not complete. Nothing was stored — please try again.";
}

function formatQueueWhen(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toUTCString();
  }
}

export default function TikTokPage() {
  return <Suspense fallback={null}><TikTokPageContent /></Suspense>;
}

function TikTokPageContent() {
  const { open } = useModal();
  const voom = useVoomState() as { timeZone?: string } | undefined;
  const timeZone = voom?.timeZone || DEFAULT_TIMEZONE;
  const searchParams = useSearchParams();
  const [connection, setConnection] = useState<TikTokConnectionView | null>(null);
  const [queue, setQueue] = useState<QueueItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [queueError, setQueueError] = useState(false);
  const connectionError = searchParams.get("tiktok_error");
  const justConnected = searchParams.get("tiktok") === "connected";

  const load = useCallback(async () => {
    setLoadError(false);
    setQueueError(false);
    try {
      const [statusResponse, queueResponse] = await Promise.all([
        fetch("/api/integrations/tiktok/status", { cache: "no-store" }),
        fetch("/api/integrations/tiktok/queue", { cache: "no-store" }),
      ]);
      if (!statusResponse.ok) throw new Error("status_failed");
      const statusBody = await statusResponse.json().catch(() => null) as { connection?: TikTokConnectionView } | null;
      if (!statusBody?.connection) throw new Error("status_failed");
      setConnection(statusBody.connection);
      if (queueResponse.ok) {
        const queueBody = await queueResponse.json().catch(() => null) as { items?: QueueItem[] } | null;
        if (Array.isArray(queueBody?.items)) {
          setQueue(queueBody.items);
        } else {
          setQueue(null);
          setQueueError(true);
        }
      } else {
        setQueue(null);
        setQueueError(true);
      }
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    const onChanged = () => void load();
    window.addEventListener("voom:data-changed", onChanged);
    return () => {
      window.removeEventListener("voom:data-changed", onChanged);
      window.clearTimeout(timer);
    };
  }, [load]);

  const connected = connection?.connected === true;
  const directConfigured = connection?.configured !== false;

  return (
    <div className="mx-auto max-w-[900px]">
      <PageHead
        title="TikTok"
        description={connected
          ? "Your TikTok account is securely connected. Approved, scheduled items publish through the durable queue — Published appears only after TikTok confirms."
          : "Connect your TikTok account to publish videos through Voom's durable queue."}
        actions={connected
          ? <Btn variant="danger" size="sm" onClick={() => open(<DisconnectTikTokModal onDisconnected={() => void load()} />)}>Disconnect</Btn>
          : directConfigured
            ? <Btn variant="primary" size="sm" onClick={() => open(<TikTokConnectModal />)}>Connect TikTok</Btn>
            : null}
      />

      {justConnected && (
        <div role="status" className="mb-3.5 rounded-xl border border-green/35 bg-green/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-green">
          TikTok account connected. Tokens are encrypted on Voom&apos;s server; nothing was published yet.
        </div>
      )}
      {connectionError && (
        <div role="alert" className="mb-3.5 rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-red">
          {tikTokConnectionErrorMessage(connectionError)}
        </div>
      )}
      {loadError && (
        <div role="alert" className="mb-3.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">
          <span>TikTok status could not be loaded right now.</span>
          <Btn variant="outline" size="sm" onClick={() => void load()}>Retry</Btn>
        </div>
      )}

      {connected && connection && (
        <Card className="p-4">
          <div className="flex flex-wrap items-center justify-between gap-3.5">
            <div className="flex items-center gap-2.5">
              {connection.avatarUrl
                // eslint-disable-next-line @next/next/no-img-element -- TikTok's own short-lived avatar URL
                ? <img src={connection.avatarUrl} alt="" className="h-[52px] w-[52px] rounded-full object-cover" referrerPolicy="no-referrer" />
                : <span className="grid h-[52px] w-[52px] place-items-center rounded-full bg-[#010101] text-white"><Icon name="film" /></span>}
              <div>
                <div className="flex items-center gap-1.5">
                  <b className="text-[17px]">{connection.displayName ?? connection.openId}</b>
                  <Tag tone="t-green"><Icon name="check" size={12} /> Connected</Tag>
                </div>
                <div className="text-[13px] text-text-3">
                  {connection.creatorUsername ? `@${connection.creatorUsername} · ` : ""}{connection.openId}
                </div>
                <div className="mt-0.5 text-xs text-text-3">
                  Scopes granted: {connection.scopes.join(", ") || "none reported"}
                </div>
              </div>
            </div>
          </div>
          {!connection.appAudited && (
            <div role="status" className="mt-3 rounded-xl border border-amber/35 bg-amber/10 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-amber">
              TikTok restriction in effect: until Voom&apos;s app passes TikTok&apos;s content-sharing audit, TikTok
              restricts posts through it to <b>private (Only me)</b> viewership, and the account must be private at
              posting time. Voom posts as you choose and reports exactly what TikTok accepts — it never claims a
              public post happened. Wider reach becomes available once the audit passes; nothing here pretends
              otherwise.
            </div>
          )}
        </Card>
      )}

      {connected && (
        <Card className="mt-3.5 p-4">
          <h2 className="font-display text-lg font-semibold">Posting to TikTok</h2>
          <p className="mt-1 text-xs leading-relaxed text-text-3">
            You confirm every TikTok post yourself. Open a TikTok Video in the Studio and choose Post to TikTok to
            see which account it goes to, choose who can view it, allow or block comments, Duet and Stitch, and
            disclose promotional content. Voom sends nothing to TikTok without that confirmation — including
            videos that Autopilot or a campaign approved. Those wait here as &quot;Needs your confirmation&quot;.
          </p>
        </Card>
      )}

      {/* Hidden unless PostOnce is configured (or returning from a callback error). */}
      <PostOnceConnectCard />

      <Card className="mt-3.5 p-4">
        <h2 className="font-display text-lg font-semibold">Publish queue</h2>
        <p className="mt-1 text-xs text-text-3">
          The durable TikTok queue (times in {timeZone.replaceAll("_", " ")}). Scheduled means approved and waiting
          for its time — not submitted. Published means TikTok&apos;s own post-status endpoint confirmed it is live.
        </p>
        {loading ? (
          <p className="mt-3 text-sm text-text-3">Checking your TikTok queue…</p>
        ) : queueError ? (
          <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber/35 bg-amber/10 px-3.5 py-2.5 text-xs text-amber">
            <span>Voom couldn&apos;t load your TikTok queue right now. Nothing is assumed published or cancelled.</span>
            <Btn variant="outline" size="sm" onClick={() => void load()}>Retry</Btn>
          </div>
        ) : !queue || queue.length === 0 ? (
          <p className="mt-3 text-sm text-text-3">Nothing on the TikTok queue yet. Open a TikTok Video in Create and choose Post to TikTok.</p>
        ) : (
          <div className="mt-3 divide-y divide-line">
            {queue.map((item) => {
              const privacy = tiktokPrivacyLabel(item.requestedPrivacy);
              const providerLabel = tiktokProviderStatusLabel(item.providerStatus);
              const postUrl = safeTikTokPostUrl(item.platformPostUrl);
              return (
                <div key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/app/content/${item.draftId}`} className="truncate text-sm font-semibold text-text hover:underline">
                        {item.title}
                      </Link>
                      <Tag tone={item.statusTone === "green" ? "t-green" : item.statusTone === "amber" ? "t-amber" : item.statusTone === "red" ? "t-red" : "t-grey"}>
                        {item.statusLabel}
                      </Tag>
                      {item.provider === "postonce" ? <Tag tone="t-grey">Via PostOnce</Tag> : null}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-text-3">
                      <span>{item.publishedAt ? `Published ${formatQueueWhen(item.publishedAt, timeZone)}` : formatQueueWhen(item.scheduledAt, timeZone)}</span>
                      {privacy ? <span>· {privacy}</span> : null}
                      {providerLabel ? <span>· {providerLabel}</span> : null}
                      {postUrl ? (
                        <a href={postUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-brand hover:underline">
                          · View on TikTok
                        </a>
                      ) : item.providerPostId ? (
                        <span>· Ref {item.providerPostId}</span>
                      ) : null}
                    </div>
                    {item.providerNote ? <div className="mt-0.5 text-xs text-amber">{item.providerNote}</div> : null}
                    {item.failureMessage ? <div className="mt-0.5 text-xs text-red">{item.failureMessage}</div> : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="mt-3.5 p-4">
        <h2 className="font-display text-lg font-semibold">Performance</h2>
        <p className="mt-1 text-xs leading-relaxed text-text-3">
          TikTok performance data is not available through Voom&apos;s connection yet. Voom does not pull TikTok
          analytics into Voom dashboards, so no numbers are shown here — and none are invented. Check TikTok&apos;s
          own analytics for views and engagement.
        </p>
      </Card>

      {!connected && !loadError && (
        <Card className="mt-3.5 p-4">
          <h2 className="font-display text-lg font-semibold">How TikTok publishing works in Voom</h2>
          <ul className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-text-2">
            <li>1. Plan a TikTok Video in Create or a campaign and attach the video.</li>
            <li>2. Choose Post to TikTok: review the account, who can view it, interaction settings and disclosures, then confirm. Only then does it join Voom&apos;s durable TikTok queue — one publish identity per item, impossible to double-post.</li>
            <li>3. At the scheduled time the worker sends your confirmed video automatically (checked every 5 minutes) — interrupted uploads resume, they never restart or duplicate.</li>
            <li>4. TikTok processes the video; Voom reports Published only when TikTok confirms the post is live.</li>
            <li>5. Until Voom&apos;s direct app passes TikTok&apos;s content-sharing audit, direct TikTok posts are restricted to private viewership (SELF_ONLY) — Voom says so plainly and never claims more.</li>
          </ul>
        </Card>
      )}
    </div>
  );
}
