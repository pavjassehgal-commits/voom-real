"use client";

import { failureText } from "@/lib/voom/failure-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useVoomState } from "@/lib/voom/store";
import { useModal } from "@/lib/voom/modal";
import { Icon } from "../icons";
import { ModalBody, ModalFoot, ModalHead, ModalShell } from "../ui/Modal";
import { Btn, Tag } from "../ui/primitives";
import type { AttentionEntry } from "@/lib/voom/attention";
import { campaignReviewText, type CampaignReview, type VoomUpdate } from "@/lib/voom/updates";

interface AttentionResponse {
  ownerId?: string;
  attention?: { approvals: AttentionEntry[]; problems: AttentionEntry[]; mediaWaits: AttentionEntry[]; counts: { needsYou: number } };
  error?: string;
}

/** What happened lately. Null parts could not be read. */
interface News { updates: VoomUpdate[] | null; campaignReviews: CampaignReview[] | null }
const NO_NEWS: News = { updates: null, campaignReviews: null };

/**
 * Real notifications from the ONE shared attention model (the same one the
 * badge, Home, the Marketing Plan and Approvals count): owner decisions and
 * problems need the user; media still processing is shown but never counted.
 * When there is nothing to act on, the modal says so truthfully.
 */
export function NotificationsModal() {
  const { close } = useModal();
  const { ownerId } = useVoomState();
  const generation = useRef(0);
  const activeRead = useRef<AbortController | null>(null);
  const router = useRouter();
  const [model, setModel] = useState<{ needsYou: AttentionEntry[]; waiting: AttentionEntry[]; total: number } | null>(null);
  /** Undefined while it is still loading: the counts above never wait for it. */
  const [news, setNews] = useState<News | undefined>(undefined);
  const [error, setError] = useState("");

  const cancelRead = useCallback(() => { generation.current++; activeRead.current?.abort(); }, []);

  const load = useCallback(async () => {
    const ticket = ++generation.current;
    activeRead.current?.abort();
    const controller = new AbortController(); activeRead.current = controller;
    const timer = setTimeout(() => controller.abort(), 15_000);
    setModel(null); setError(""); setNews(undefined);
    void fetch("/api/voom/workflow?view=updates", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json() as News & { ownerId?: string };
        return response.ok && ownerId && body.ownerId === ownerId ? { updates: body.updates ?? null, campaignReviews: body.campaignReviews ?? null } : NO_NEWS;
      })
      .catch(() => NO_NEWS)
      .then((next) => { if (ticket === generation.current) setNews(next); });
    try {
      const response = await fetch("/api/voom/workflow?view=badges", { cache: "no-store", signal: controller.signal });
      const body = await response.json() as AttentionResponse;
      if (ticket !== generation.current || controller.signal.aborted) return;
      if (!response.ok || !body.attention || !ownerId || body.ownerId !== ownerId) throw new Error(body.error ?? "Notifications couldn't load. Please retry.");
      // Problems first (something stopped), then decisions waiting on you.
      setModel({ needsYou: [...body.attention.problems, ...body.attention.approvals], waiting: body.attention.mediaWaits, total: body.attention.counts.needsYou });
      setError("");
    } catch (reason) {
      if (ticket !== generation.current) return;
      setError(failureText(reason, "Notifications couldn't load. Please retry."));
      setModel(null);
    } finally { clearTimeout(timer); }
  }, [ownerId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    const changed = () => { void load(); };
    window.addEventListener("voom:data-changed", changed);
    return () => { window.clearTimeout(timer); cancelRead(); window.removeEventListener("voom:data-changed", changed); };
  }, [load, cancelRead]);

  function go(href: string) {
    close();
    router.push(href);
  }

  const items = model?.needsYou ?? null;
  const first = items?.[0] ?? null;
  // A post the shared model already lists is not repeated under Recent.
  const listed = new Set(model?.needsYou.map((entry) => entry.draftId).filter(Boolean));
  const campaigns = model && news?.campaignReviews || [];
  const updates = (model && news?.updates || []).filter((update) => !update.draftId || !listed.has(update.draftId));
  const partial = Boolean(news && (news.updates === null || news.campaignReviews === null));
  // "All caught up" is only said once everything was read and nothing waits.
  const quiet = Boolean(news) && !partial && campaigns.length === 0 && !updates.some((update) => update.tone === "problem");
  return (
    <ModalShell>
      <ModalHead title="Notifications" sub={error ? "Counts unavailable" : !model ? "Checking what needs you…" : model.total ? `${model.total} need${model.total === 1 ? "s" : ""} you` : !news ? "Checking what needs you…" : quiet ? "Nothing waiting" : "Recent activity"} onClose={close} />
      <ModalBody className="flex flex-col gap-2.5">
        {error && <div role="alert" className="rounded-xl border border-red/35 bg-red/10 px-3.5 py-2.5 text-sm text-red">{error}</div>}
        {!error && items === null && <p className="py-6 text-center text-sm text-text-3">Checking what needs you…</p>}
        {!error && items && items.length === 0 && quiet && (
          <div className="py-4 text-center">
            <span className="mx-auto grid h-11 w-11 place-items-center rounded-full border border-line text-green"><Icon name="check" size={20} /></span>
            <b className="mt-2.5 block text-sm">You’re all caught up</b>
            <p className="mx-auto mt-1 max-w-[300px] text-[12.5px] leading-relaxed text-text-3">
              When something needs your approval, or stops and needs attention, it appears here.
            </p>
          </div>
        )}
        {items?.map((entry) => {
          const problem = entry.category === "problems";
          return (
            <button
              key={entry.key}
              onClick={() => go(entry.href)}
              className="flex w-full items-start gap-3 rounded-2xl border border-line p-3.5 text-left transition hover:border-brand"
            >
              <span
                className={`grid h-[34px] w-[34px] flex-none place-items-center rounded-[10px] ${problem ? "bg-red/10 text-red" : "bg-[var(--brand-soft)] text-brand"}`}
              >
                <Icon name={problem ? "warn" : "check"} size={16} />
              </span>
              <span className="min-w-0 flex-1">
                <b className="block text-[13.5px]">{entry.title}</b>
                <span className="mt-0.5 block text-[12.5px] text-text-2">{entry.reason}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Tag tone={problem ? "t-red" : "t-amber"}>{entry.statusLabel}</Tag>
                  {(entry.dayLabel || entry.localTime) && <span className="text-[11px] text-text-3">{[entry.dayLabel, entry.localTime].filter(Boolean).join(" · ")}</span>}
                </span>
              </span>
              <span className="text-text-3"><Icon name="arrow" size={16} /></span>
            </button>
          );
        })}
        {campaigns.map((campaign) => (
          <Row key={campaign.id} icon="target" tone="action" title={campaign.name} detail={campaignReviewText(campaign.waiting)} onClick={() => go("/app/campaigns")} />
        ))}
        {updates.length > 0 && <h3 className="mt-2 text-[12.5px] font-semibold text-text-3">Recent</h3>}
        {updates.map((update) => (
          <Row key={update.key} icon={update.tone === "problem" ? "warn" : "check"} tone={update.tone} title={update.title} detail={update.detail} onClick={() => go(update.href)} />
        ))}
        {model && !news && <p className="px-1 text-[12.5px] text-text-3" role="status">Checking recent activity…</p>}
        {model && partial && <p className="px-1 text-[12.5px] text-text-3">Recent activity couldn&apos;t load. What needs you above is complete.</p>}
        {model && model.waiting.length > 0 && (
          <p className="rounded-2xl border border-line bg-surface-2 px-3.5 py-2.5 text-[12.5px] text-text-2">
            {model.waiting.length} item{model.waiting.length === 1 ? " is" : "s are"} waiting for media. Nothing is needed from you; {model.waiting.length === 1 ? "it stays" : "they stay"} held until the visual exists.
          </p>
        )}
      </ModalBody>
      <ModalFoot>
        <Btn variant="ghost" onClick={close}>Close</Btn>
        {first && (
          <Btn variant="primary" onClick={() => go(first.category === "problems" ? first.href : "/app/approvals")}>
            {first.category === "problems" ? "Review now" : "Open approvals"}
          </Btn>
        )}
      </ModalFoot>
    </ModalShell>
  );
}

function Row({ icon, tone, title, detail, onClick }: { icon: "target" | "warn" | "check"; tone: VoomUpdate["tone"]; title: string; detail: string; onClick: () => void }) {
  const color = tone === "problem" ? "bg-red/10 text-red" : tone === "good" ? "bg-green/10 text-green" : "bg-[var(--brand-soft)] text-brand";
  return (
    <button type="button" onClick={onClick} className="flex w-full items-start gap-3 rounded-2xl border border-line p-3.5 text-left transition hover:border-brand">
      <span className={`grid h-[34px] w-[34px] flex-none place-items-center rounded-[10px] ${color}`}><Icon name={icon} size={16} /></span>
      <span className="min-w-0 flex-1">
        <b className="block break-words text-[13.5px]">{title}</b>
        <span className="mt-0.5 block text-[12.5px] text-text-2">{detail}</span>
      </span>
      <span className="text-text-3"><Icon name="arrow" size={16} /></span>
    </button>
  );
}
