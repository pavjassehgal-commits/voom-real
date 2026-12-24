"use client";

import { failureText } from "@/lib/voom/failure-text";
import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { Btn, Card, Chip, Tag } from "@/components/voom/ui/primitives";
import { isPastInstant } from "@/lib/voom/schedule-guard";
import { useVoomState } from "@/lib/voom/store";
import { DEFAULT_TIMEZONE } from "@/lib/voom/timezone";

export interface PublishingQueueItem {
  id: string;
  draftId: string;
  title: string;
  type: string;
  account: string;
  scheduledAt: string;
  status: string;
  statusLabel: string;
  tone: "green" | "amber" | "red" | "grey";
  autoPublish: boolean;
  attempts: number;
  publishedAt: string | null;
  failureReason: string | null;
  thumbnailUrl: string | null;
}

interface QueueResponse {
  items?: PublishingQueueItem[];
  account?: string | null;
  connected?: boolean;
  expired?: boolean;
  canPublish?: boolean;
  missingPermission?: string | null;
  /** Cause-specific connection sentence from the server (expired, revoked, missing permission…). */
  notice?: string | null;
  error?: string;
}

const FILTERS = ["All", "Scheduled", "Publishing", "Published", "Needs attention"] as const;

/**
 * The "these things are going to automatically post" surface, shown inside the
 * Content Calendar. Truthful: nothing is labelled Published unless Instagram
 * confirmed a media id.
 */
export function PublishingQueue() {
  const voom = useVoomState() as { timeZone?: string } | undefined;
  const timeZone = voom?.timeZone || DEFAULT_TIMEZONE;
  const formatDateTime = (value: string) => formatDateTimeInZone(value, timeZone);
  const [state, setState] = useState<QueueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("All");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/instagram/publishing-queue", { cache: "no-store" });
      const body = (await response.json().catch(() => ({}))) as QueueResponse;
      if (!response.ok) throw new Error(body.error || "The publishing queue couldn't load.");
      setState(body);
      setError(null);
    } catch (reason) {
      setError(failureText(reason, "The publishing queue couldn't load."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Deferred so the initial paint never triggers a synchronous setState.
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    const refresh = () => void load();
    window.addEventListener("voom:data-changed", refresh);
    return () => window.removeEventListener("voom:data-changed", refresh);
  }, [load]);

  const items = useMemo(() => {
    const all = state?.items ?? [];
    if (filter === "All") return all;
    if (filter === "Needs attention") return all.filter((item) => item.tone === "red");
    if (filter === "Scheduled") return all.filter((item) => item.status === "scheduled" || item.status === "waiting_for_media");
    if (filter === "Publishing") return all.filter((item) => item.status === "publishing");
    return all.filter((item) => item.status === "published");
  }, [state, filter]);

  const all = state?.items ?? [];
  const upcoming = all.filter((item) => item.autoPublish).length;
  const waiting = all.filter((item) => item.status === "waiting_for_media").length;

  return (
    <Card className="mb-3.5 p-4">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-lg">Instagram publishing queue</h2>
          <p className="text-xs text-text-3">
            {upcoming > 0
              ? `${upcoming} item${upcoming === 1 ? "" : "s"} will be published to Instagram automatically by Voom — you don't need to post them yourself.${waiting > 0 ? ` ${waiting} item${waiting === 1 ? " is" : "s are"} waiting for its visual and cannot publish until the media is ready.` : ""}`
              : "Approve an Instagram Post, Reel or Story and give it a date to have Voom publish it automatically."}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((value) => (
            <Chip key={value} active={filter === value} onClick={() => setFilter(value)}>{value}</Chip>
          ))}
        </div>
      </div>

      {error ? (
        <div role="alert" className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">
          <span>{error}</span>
          <Btn variant="outline" size="sm" onClick={() => void load()}>Retry</Btn>
        </div>
      ) : null}

      {state && state.missingPermission ? (
        <div role="alert" className="mb-2.5 rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">
          Instagram publishing permission required. The connected account is missing <b>{state.missingPermission}</b>. {state.notice ?? "Reconnect Instagram and allow publishing content."} Voom will not publish until then.
        </div>
      ) : null}

      {state && !state.connected ? (
        <div className="mb-2.5 rounded-xl border border-line bg-surface-2 px-3.5 py-2.5 text-sm text-text-2">
          {state.notice ?? (state.expired ? "Instagram access has expired. Reconnect to resume scheduled publishing." : "Connect Instagram to enable scheduled publishing.")}
        </div>
      ) : null}

      {loading ? (
        <p className="py-5 text-center text-xs text-text-3">Checking your Instagram publishing queue…</p>
      ) : error && !state ? null : items.length === 0 ? (
        <div className="py-6 text-center">
          <b className="block text-sm text-text-2">
            {filter === "All" ? "Nothing is queued for automatic publishing yet" : `Nothing under “${filter}” yet`}
          </b>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-text-3">
            {filter === "All"
              ? "Approve a complete Instagram post, Reel or Story, connect your account and choose a publishing time. Its confirmed job will appear here."
              : "Items appear under this filter as Voom prepares, publishes, or needs to retry them."}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((item) => {
            const pastDue = (item.status === "scheduled" || item.status === "waiting_for_media")
              && isPastInstant(item.scheduledAt);
            return (
            <li key={item.id} className="flex items-center gap-3 py-2.5">
              <div className={`h-11 w-11 flex-none overflow-hidden rounded-lg bg-surface-2 ${item.type === "Story" ? "ring-1 ring-brand/40" : ""}`}>
                {item.thumbnailUrl ? (
                  <Image src={item.thumbnailUrl} alt="" width={44} height={44} unoptimized className="h-11 w-11 object-cover" />
                ) : (
                  <span className="grid h-11 w-11 place-items-center text-[10px] text-text-3">{item.type === "Reel" ? "Reel" : item.type === "Story" ? "Story" : "Post"}</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Tag tone={item.type === "Story" ? "t-story" : "t-brand"}>{item.type === "Story" ? "Story" : item.type}</Tag>
                  <span className="truncate text-sm font-semibold">{item.title}</span>
                </div>
                <p className="text-xs text-text-3">
                  {item.account} · {formatDateTime(item.scheduledAt)}
                  {item.autoPublish && !pastDue && item.status === "scheduled" ? " · Scheduled to publish" : ""}
                </p>
                {pastDue && item.status === "waiting_for_media" && (
                  <p className="mt-0.5 text-xs text-amber">Its scheduled time passed before the visual was ready — your plan flags it for your decision.</p>
                )}
                {pastDue && item.status !== "waiting_for_media" && (
                  <p className="mt-0.5 text-xs text-amber">Past its scheduled time. Check its status before rescheduling. It is never dropped or published twice.</p>
                )}
                {!pastDue && item.status === "waiting_for_media" && (
                  <p className="mt-0.5 text-xs text-amber">Waiting for the visual — it cannot publish until the media is ready.</p>
                )}
                {item.tone === "red" && item.failureReason ? (
                  <p className="mt-0.5 text-xs text-red">{item.failureReason}{item.attempts ? ` (attempt ${item.attempts})` : ""}</p>
                ) : null}
                {item.status === "published" && item.publishedAt ? (
                  <p className="mt-0.5 text-xs text-text-3">Published to Instagram on {formatDateTime(item.publishedAt)}</p>
                ) : null}
              </div>
              <Tag tone={pastDue ? "t-amber" : toneClass(item.tone)}>{item.status === "permission_required" ? "Needs attention" : item.statusLabel}</Tag>
            </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function toneClass(tone: PublishingQueueItem["tone"]) {
  return tone === "green" ? "t-green" : tone === "amber" ? "t-amber" : tone === "red" ? "t-red" : "t-grey";
}

function formatDateTimeInZone(value: string, timeZone: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return date.toLocaleString("en-GB", {
      timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    });
  } catch {
    return date.toUTCString();
  }
}
