import { Suspense, use } from "react";
import Link from "next/link";
import Image from "next/image";
import { AutomationMode } from "@/components/voom/operating/AutomationMode";
import type { PlanId } from "@/lib/billing/plans";
import { Icon } from "@/components/voom/icons";
import type { PerformanceReport } from "@/lib/performance/insights";
import type { AutomationModeValue } from "@/lib/voom/automation";
import { cx } from "@/lib/voom/cx";
import { LIBRARY_CALENDAR_HREF, LIBRARY_PATH, contentDetailHref } from "@/lib/voom/library-view";
import { compactNumber, type TodayMetrics } from "@/lib/voom/today-metrics";
import { campaignReviewText, type CampaignReview } from "@/lib/voom/updates";
import type { TodayCoverageDay, TodayItem } from "@/lib/voom/today-view";
import type { HomeNeedsYou } from "@/lib/voom/home-attention";
import type { TeachMaraChecklist } from "@/lib/voom/teach-mara";
import { ChannelGlyph, StatusChip } from "@/components/voom/redesign/ui";
import { DismissibleNotice, QuickCreate, TodayOwnerProvider } from "./TodayClient";

type View = {
  coverage: { state: "covered" | "gaps" | "active" | "empty"; title: string; detail: string };
  attention: { state: "action" | "clear"; title: string; detail: string; href: string };
  /** Owner-actionable facts outside the shared count (shown as separate notices). Absent on older callers. */
  preparation?: { count: number; connectionExpired: boolean };
  next: TodayItem | null;
  days: TodayCoverageDay[];
  coordinatorInsight: { title: string; description: string } | null;
};

export type TodayChannel = {
  id: "instagram" | "tiktok" | "youtube" | "linkedin" | "email";
  name: string;
  href: string;
  state: "connected" | "not_connected" | "expired" | "ready" | "not_set_up" | "unavailable";
  detail?: string;
};

export type TodayContentCard = {
  draftId: string;
  concept: string;
  channel: string;
  channelLabel: string;
  contentTypeLabel: string;
  when: string;
  status: string;
  statusLabel: string;
  mediaPreviewUrl: string | null;
  stats: { likes: number | null; comments: number | null; shares: number | null } | null;
};

type Idea = { id: string; summary: string };

/**
 * Today — redesign Batch 1 (Figma "15 — Today · Dashboard home", PDF p.52).
 *
 * Every figure is real: workflow snapshot, coordinator gaps, stored
 * performance measurements and connection rows. Where the reference shows
 * data Voom does not store (followers, unsupported networks) the card is
 * omitted or shows a truthful empty state — never a mock value.
 *
 * Mobile priority (single column): coverage/attention notices, Next up,
 * This week, Engagement, Performance, MARA, Channels, Quick create, Recent
 * content. From 1380px the reference's three-column composition applies;
 * between `md` and that width a two-column layout keeps every card legible.
 */
export function TodayDashboard({
  firstName,
  greeting,
  dateLabel,
  weekNumber,
  view,
  needsYou,
  campaignReviews = [],
  channelReadinessUnavailable = false,
  performance,
  metrics,
  ideas,
  ideaCount,
  channels,
  recent,
  automationMode,
  automationModeConfirmed = true,
  automationPlan = "free",
  starterEligible = false,
  teachMara = null,
  ownerId,
}: {
  ownerId?: string;
  firstName: string;
  greeting: string;
  dateLabel: string;
  weekNumber: number;
  view: View;
  /**
   * Home's list from the shared attention model (same count as the Plan badge
   * and the bell). Without it Home shows no list at all, never a false
   * "caught up".
   */
  needsYou?: HomeNeedsYou | null;
  /**
   * Campaigns with posts or emails waiting for review; null when that could not
   * be read. As a promise, Home shows first and the campaigns join the list.
   */
  campaignReviews?: CampaignReview[] | null | Promise<CampaignReview[] | null>;
  channelReadinessUnavailable?: boolean;
  performance: PerformanceReport;
  metrics: TodayMetrics;
  ideas: Idea[];
  ideaCount: number;
  channels: TodayChannel[];
  recent: TodayContentCard[];
  automationMode: AutomationModeValue;
  /** False while the stored value still needs the owner's confirmation. */
  automationModeConfirmed?: boolean;
  /** The account's plan, so the compact control locks only the modes it really excludes. */
  automationPlan?: PlanId;
  starterEligible?: boolean;
  /**
   * Track A3: "Teach MARA more", from the owner's newest Brand Kit. Null when
   * everything is done or the kit could not be read (never a guessed count).
   */
  teachMara?: TeachMaraChecklist | null;
}) {
  const todayCount = view.days[0]?.scheduledItems.length ?? 0;
  return (
    <div className="today-v3 relative flex min-w-0 flex-col gap-5">
      <header className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h1 className="break-words text-[clamp(1.75rem,3vw,2rem)] font-bold leading-[1.15] tracking-[-0.04em] text-text [overflow-wrap:anywhere]">
            {greeting}, {firstName}
          </h1>
          <p className="mt-0.5 text-[15px] text-text-2 sm:text-[16px]">{needsYou && needsYou.count > 0
            ? `${needsYou.count} ${needsYou.count === 1 ? "thing needs" : "things need"} you. ${todayCount} ${todayCount === 1 ? "post goes" : "posts go"} out today.`
            : "Here’s what’s happening with your content today."}</p>
        </div>
        <Link href={LIBRARY_CALENDAR_HREF} className="voom-card flex min-w-0 items-center gap-3 px-4 py-3 transition hover:border-[var(--line-2)] lg:min-w-[300px]">
          <Icon name="cal" size={20} className="shrink-0 text-text-2" />
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-semibold text-text">{dateLabel}</span>
            <span className="block truncate text-[12.5px] text-text-2">Week {weekNumber} · {todayCount} post{todayCount === 1 ? "" : "s"} scheduled today</span>
          </span>
        </Link>
      </header>

      {channelReadinessUnavailable && <p role="alert" className="rounded-xl border border-amber/35 bg-amber/10 p-4 text-sm">Channel readiness is temporarily unavailable. Your existing plan is unchanged; new automated planning will wait until connections can be checked.</p>}
      {needsYou && (campaignReviews instanceof Promise
        ? <Suspense fallback={<NeedsYouList needsYou={needsYou} />}><NeedsYouWithCampaigns needsYou={needsYou} campaigns={campaignReviews} /></Suspense>
        : <NeedsYouList needsYou={needsYou} campaigns={campaignReviews} />)}
      <TodayOwnerProvider ownerId={ownerId}><Notices view={view} /></TodayOwnerProvider>
      {teachMara && <TeachMaraCard checklist={teachMara} />}

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[18px] md:grid-flow-row-dense md:grid-cols-2 wide:grid-flow-row wide:grid-cols-[minmax(0,0.88fr)_minmax(0,1.47fr)_minmax(0,1fr)] wide:items-start">
        {/* Left column (xl): Engagement, MARA */}
        <div className="contents wide:flex wide:min-w-0 wide:flex-col wide:gap-[18px]">
          <div className="order-3 min-w-0"><EngagementCard metrics={metrics} /></div>
          <div className="order-5 min-w-0"><MaraCard ideas={ideas} ideaCount={ideaCount} insight={view.coordinatorInsight} automationMode={automationMode} automationModeConfirmed={automationModeConfirmed} automationPlan={automationPlan} starterEligible={starterEligible} /></div>
        </div>
        {/* Middle column (xl): Next up, This week */}
        <div className="contents wide:flex wide:min-w-0 wide:flex-col wide:gap-[18px]">
          <div className="order-1 min-w-0 md:col-span-2 wide:col-span-1"><NextUpCard item={view.next} /></div>
          <div className="order-2 min-w-0 md:col-span-2 wide:col-span-1"><WeekCard days={view.days} /></div>
        </div>
        {/* Right column (xl): Channels, Quick create */}
        <div className="contents wide:row-span-2 wide:flex wide:min-w-0 wide:flex-col wide:gap-[18px]">
          <div className="order-6 min-w-0"><ChannelsCard channels={channels} /></div>
          <div className="order-7 min-w-0">
            <section className="voom-card p-5" aria-labelledby="today-quick-create">
              <div className="flex items-center gap-3">
                <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-[var(--brand-soft)] text-[var(--brand-ink)]"><Icon name="plus" size={17} /></span>
                <h2 id="today-quick-create" className="text-[15px] font-semibold tracking-[-0.01em] text-text">Quick create</h2>
              </div>
              <QuickCreate />
            </section>
          </div>
        </div>
        {/* Performance spans the left and middle columns (xl). */}
        <div className="order-4 min-w-0 md:col-span-2"><PerformanceCard report={performance} metrics={metrics} /></div>
        <div className="order-8 min-w-0 md:col-span-2 wide:col-span-3"><RecentCard items={recent} /></div>
      </div>
    </div>
  );
}

/**
 * Home's "Needs you" list. Count and entries come from the shared attention
 * model, so Home, the Plan badge and the bell read the same number. It is not
 * dismissible: an item leaves only when its real state changes. Each action
 * opens the existing workflow for that item (Plan, Approvals, the item's
 * editor or the Calendar); nothing is approved or changed from here.
 */
/**
 * Track A3 — Teach MARA more: the Brand questions setup no longer asks. Each
 * open item links to the Brand section that saves it; nothing is generated,
 * charged or changed from Home.
 */
function TeachMaraCard({ checklist }: { checklist: TeachMaraChecklist }) {
  const percent = Math.round((checklist.doneCount / checklist.total) * 100);
  return (
    <section className="voom-card min-w-0 p-5" aria-labelledby="home-teach-mara">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 id="home-teach-mara" className="text-[15px] font-semibold tracking-[-0.01em] text-text">Teach MARA more</h2>
        <span className="rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[12px] font-semibold text-[var(--brand-ink)]">{checklist.doneCount} of {checklist.total}</span>
      </div>
      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label="Teach MARA more progress" aria-valuemin={0} aria-valuemax={checklist.total} aria-valuenow={checklist.doneCount} aria-valuetext={`${checklist.doneCount} of ${checklist.total} done`}>
        <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-2 text-[13px] leading-snug text-text-2">A few answers help MARA sound like you. Saved on your Brand page; nothing is generated or charged here.</p>
      <ul className="mt-3 flex flex-col divide-y divide-[var(--line)]">
        {checklist.items.map((item) => (
          <li key={item.id} data-teach-item={item.id} data-done={item.done ? "true" : "false"} className="flex min-w-0 items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
            <span className="flex min-w-0 items-start gap-2.5">
              <span aria-hidden="true" className={cx("mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border", item.done ? "border-[var(--green)] bg-[var(--green-soft)] text-[var(--green)]" : "border-[var(--line-2)]")}>
                {item.done && <Icon name="check" size={12} />}
              </span>
              <span className="min-w-0">
                <span className={cx("block text-[14px] font-semibold", item.done ? "text-text-3" : "text-text")}>{item.label}<span className="sr-only">{item.done ? " (done)" : " (to do)"}</span></span>
                {!item.done && <span className="block text-[12.5px] leading-snug text-text-2">{item.hint}</span>}
              </span>
            </span>
            {!item.done && (
              <Link href={item.href} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-[11px] border border-[var(--brand-line)] bg-surface px-3.5 text-[13px] font-semibold text-[var(--brand-ink)] transition hover:bg-[var(--brand-soft-2)]">
                Add<span className="sr-only">: {item.label}</span> <Icon name="arrow" size={15} />
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function NeedsYouList({ needsYou, campaigns }: { needsYou: HomeNeedsYou; campaigns?: CampaignReview[] | null }) {
  // Undefined: still being read. "Caught up" is only ever said once campaigns were checked too.
  const quiet = campaigns ? "You’re all caught up. Nothing needs your yes right now."
    : `Nothing in your plan needs your yes right now.${campaigns === null ? " Voom couldn’t check your campaigns." : ""}`;
  const more = needsYou.count - needsYou.entries.length;
  return (
    <section className="voom-card min-w-0 p-5" aria-labelledby="home-needs-you">
      <div className="flex items-center gap-2.5">
        <h2 id="home-needs-you" className="text-[15px] font-semibold tracking-[-0.01em] text-text">Needs you</h2>
        {needsYou.count > 0 && <span className="rounded-full bg-[var(--coral-soft)] px-2 py-0.5 text-[12px] font-semibold text-[var(--coral)]">{needsYou.count}</span>}
      </div>
      {needsYou.count === 0 && !(campaigns && campaigns.length) ? (
        <p className="mt-2 text-[14px] leading-relaxed text-text-2">
          {quiet}
          {needsYou.mediaWaits > 0 && ` ${needsYou.mediaWaits} ${needsYou.mediaWaits === 1 ? "post is" : "posts are"} still being prepared; nothing is needed from you.`}
        </p>
      ) : (
        <>
          <ul className="mt-3 flex flex-col divide-y divide-[var(--line)]">
            {needsYou.entries.map((entry) => {
              const when = [entry.dayLabel, entry.localTime].filter(Boolean).join(" · ");
              const verb = entry.category === "problems" ? "Fix" : "Review";
              return (
                <li key={entry.key} className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-semibold text-text">{entry.title}</p>
                    <p className="mt-0.5 text-[12.5px] text-text-2">
                      <span className={entry.category === "problems" ? "font-semibold text-[var(--coral)]" : "font-semibold text-[var(--brand-ink)]"}>{entry.statusLabel}</span>
                      {when && <> · {when}</>}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-snug text-text-2">{entry.reason}</p>
                  </div>
                  <Link href={entry.href} className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 self-start rounded-[11px] border border-[var(--brand-line)] bg-surface px-4 text-[13px] font-semibold text-[var(--brand-ink)] transition hover:bg-[var(--brand-soft-2)] sm:self-auto">
                    {verb}<span className="sr-only">: {entry.title}</span> <Icon name="arrow" size={15} />
                  </Link>
                </li>
              );
            })}
            {campaigns?.map((campaign) => (
              <li key={campaign.id} className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <p className="truncate text-[14px] font-semibold text-text">{campaign.name}</p>
                  <p className="mt-0.5 text-[12.5px] font-semibold text-[var(--brand-ink)]">Campaign</p>
                  <p className="mt-0.5 text-[13px] leading-snug text-text-2">{campaignReviewText(campaign.waiting)}</p>
                </div>
                <Link href="/app/campaigns" className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 self-start rounded-[11px] border border-[var(--brand-line)] bg-surface px-4 text-[13px] font-semibold text-[var(--brand-ink)] transition hover:bg-[var(--brand-soft-2)] sm:self-auto">
                  Review<span className="sr-only">: {campaign.name}</span> <Icon name="arrow" size={15} />
                </Link>
              </li>
            ))}
          </ul>
          {more > 0 && (
            <Link href="/app/plan" className="mt-3 inline-flex text-[13px] font-semibold text-[var(--brand-ink)] hover:underline">
              {more} more in Plan <Icon name="arrow" size={15} />
            </Link>
          )}
        </>
      )}
    </section>
  );
}

function NeedsYouWithCampaigns({ needsYou, campaigns }: { needsYou: HomeNeedsYou; campaigns: Promise<CampaignReview[] | null> }) {
  return <NeedsYouList needsYou={needsYou} campaigns={use(campaigns)} />;
}

/**
 * Real workflow/coordinator facts the shared count does not include: an
 * expired connection, approved items still needing media/connection/schedule,
 * and uncovered plan dates. Dismissible for the day; they never change counts.
 */
function Notices({ view }: { view: View }) {
  const notices: { id: string; title: string; detail: string; href: string; cta: string }[] = [];
  const preparation = view.preparation;
  if (preparation?.connectionExpired) {
    notices.push({ id: `connection-${view.days[0]?.date ?? ""}`, title: "Instagram connection expired", detail: "Reconnect Instagram before publishing. Approved content and saved jobs are unchanged; review their time and status after reconnecting.", href: "/app/instagram", cta: "Reconnect Instagram" });
  } else if (preparation && preparation.count > 0) {
    notices.push({ id: `preparation-${view.days[0]?.date ?? ""}`, title: "Content needs preparation", detail: `${preparation.count} item${preparation.count === 1 ? " needs" : "s need"} media, connection or scheduling. Open the plan for the next step.`, href: "/app/plan", cta: "Review marketing plan" });
  }
  if (view.coverage.state === "gaps" || view.coverage.state === "empty") {
    notices.push({ id: `coverage-${view.days[0]?.date ?? ""}`, title: view.coverage.title, detail: view.coverage.detail, href: "/app/plan", cta: "Review marketing plan" });
  }
  if (!notices.length) return null;
  return (
    <section className="flex flex-col gap-3" aria-label="Plan notices">
      {notices.map((notice) => (
        <DismissibleNotice key={notice.id} id={notice.id}>
          <div className="flex flex-col gap-3 rounded-[18px] bg-[var(--coral-soft)] px-5 py-3 pr-14 sm:flex-row sm:items-center sm:justify-between sm:pr-20">
            <p className="flex min-w-0 gap-3 text-[13.5px] leading-relaxed text-text">
              <span className="mt-[8px] h-2 w-2 shrink-0 rounded-full bg-[var(--coral)]" aria-hidden="true" />
              <span><b className="font-semibold">{notice.title}</b> <span className="text-text-2">{notice.detail}</span></span>
            </p>
            <Link href={notice.href} className="inline-flex h-9 shrink-0 items-center justify-center gap-2 self-start rounded-[11px] border border-[var(--brand-line)] bg-surface px-4 text-[13px] font-semibold text-[var(--brand-ink)] transition hover:bg-[var(--brand-soft-2)] sm:self-auto">
              {notice.cta} <Icon name="arrow" size={15} />
            </Link>
          </div>
        </DismissibleNotice>
      ))}
    </section>
  );
}

function EngagementCard({ metrics }: { metrics: TodayMetrics }) {
  const has = metrics.engagement !== null;
  return (
    <Link href="/app/performance" className="voom-hero-card block overflow-hidden rounded-[20px] p-5 text-white shadow-[0_18px_40px_-24px_rgba(58,42,122,.9)] transition hover:brightness-[1.04]">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[14px] font-medium text-white/85">Engagement</span>
        <span className="rounded-full border border-white/25 px-2.5 py-0.5 text-[12px] font-medium text-white/90">7D</span>
      </div>
      <div className="mt-2.5 text-[clamp(2.25rem,3.4vw,2.6rem)] font-bold leading-none tracking-[-0.045em]">
        {has ? compactNumber(metrics.engagement as number) : "—"}
      </div>
      <div className="mt-3.5 flex flex-wrap gap-2 text-[12.5px]">
        {metrics.engagementChangePct !== null && (
          <span className="inline-flex items-center gap-1 rounded-full bg-white/12 px-3 py-1">
            <Icon name="arrowUp" size={13} className={metrics.engagementChangePct < 0 ? "rotate-180" : ""} />
            {Math.abs(metrics.engagementChangePct)}%
          </span>
        )}
        <span className="rounded-full bg-white/12 px-3 py-1">{has ? "Last 7 days" : "No measured posts in the last 7 days"}</span>
      </div>
    </Link>
  );
}

function MaraCard({ ideas, ideaCount, insight, automationMode, automationModeConfirmed, automationPlan, starterEligible }: { ideas: Idea[]; ideaCount: number; insight: View["coordinatorInsight"]; automationMode: AutomationModeValue; automationModeConfirmed: boolean; automationPlan: PlanId; starterEligible: boolean }) {
  return (
    <section className="voom-card p-5" aria-labelledby="today-mara">
      <div className="flex items-center gap-3">
        <span className="voom-create-btn grid h-10 w-10 shrink-0 place-items-center rounded-[12px] text-white"><Icon name="sparkle" size={17} /></span>
        <div className="min-w-0">
          <h2 id="today-mara" className="text-[15px] font-semibold leading-tight text-text">MARA</h2>
          <p className="text-[12.5px] text-text-2">Your AI marketing manager</p>
        </div>
      </div>
      {/* The saved automation mode, changed through the one existing endpoint. */}
      <div className="mt-4 flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-[12.5px] font-medium text-text-3">Automation</span>
        <AutomationMode starterEligible={starterEligible} compact showPlanSummary={false} initial={automationMode} confirmed={automationModeConfirmed} plan={automationPlan} />
      </div>
      <div className="mt-4 rounded-[16px] bg-[var(--brand-soft-2)] p-3">
        {ideaCount > 0 ? <>
          <p className="px-1 text-[13.5px] leading-snug text-text">{ideaCount} item{ideaCount === 1 ? " needs" : "s need"} your review.</p>
          <ul className="mt-3 overflow-hidden rounded-[14px] border border-line bg-surface">
            {ideas.map((idea) => (
              <li key={idea.id} className="border-b border-line last:border-b-0">
                <Link href="/app/approvals" className="flex items-center gap-2.5 px-3 py-2.5 transition hover:bg-surface-2">
                  <Icon name="checkCircle" size={18} className="shrink-0 text-brand" />
                  <span className="min-w-0 flex-1 text-[13.5px] leading-snug text-text line-clamp-2">{idea.summary}</span>
                  <Icon name="chevR" size={16} className="shrink-0 text-text-3" />
                </Link>
              </li>
            ))}
          </ul>
        </> : insight ? <div className="px-1">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-text-3">MARA insight</p>
          <p className="mt-1 text-[14.5px] font-semibold leading-snug text-text">{insight.title}</p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-text-2 line-clamp-4">{insight.description}</p>
        </div> : <p className="px-1 text-[14px] leading-relaxed text-text-2">Nothing needs your review right now. MARA will surface new ideas and measured opportunities here.</p>}
        <Link href="/app/plan" className="mt-3 flex h-10 items-center justify-center gap-2 rounded-[12px] border border-[var(--brand-line)] bg-surface text-[13.5px] font-semibold text-[var(--brand-ink)] transition hover:bg-[var(--brand-soft)]">
          View MARA’s plan <Icon name="arrow" size={15} />
        </Link>
      </div>
    </section>
  );
}

function CardHead({ icon, title, id, href, cta }: { icon: string; title: string; id: string; href?: string; cta?: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-[var(--brand-soft)] text-[var(--brand-ink)]"><Icon name={icon} size={17} /></span>
        <h2 id={id} className="text-[15px] font-semibold tracking-[-0.01em] text-text">{title}</h2>
      </div>
      {href && cta && (
        <Link href={href} className="voom-tap inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--brand-ink)] transition hover:opacity-80">
          {cta} <Icon name="arrow" size={14} />
        </Link>
      )}
    </div>
  );
}

function isVideoPreview(item: TodayItem): boolean {
  const label = `${item.channelLabel} ${item.contentTypeLabel}`.toLowerCase();
  if (label.includes("reel") || label.includes("video") || label.includes("short")) return true;
  if (!item.mediaPreviewUrl) return false;
  try {
    const path = new URL(item.mediaPreviewUrl, "https://voom.local").pathname.toLowerCase();
    return /\.(mp4|mov|webm|m4v)$/.test(path);
  } catch {
    return false;
  }
}

function NextUpCard({ item }: { item: TodayItem | null }) {
  const showImage = Boolean(item?.mediaPreviewUrl) && item !== null && !isVideoPreview(item);
  return (
    <section className="voom-card p-5" aria-labelledby="today-next-up">
      <CardHead icon="cal" title="Next up" id="today-next-up" href={LIBRARY_CALENDAR_HREF} cta="View calendar" />
      {item ? (
        <Link href={contentDetailHref(item.draftId)} className="mt-4 block rounded-[16px] border border-line p-3.5 transition hover:border-[var(--line-2)]">
          <div className="flex min-w-0 gap-4">
            <div className="relative h-[92px] w-[112px] shrink-0 overflow-hidden rounded-[12px] bg-surface-3">
              {showImage && item.mediaPreviewUrl
                ? <Image src={item.mediaPreviewUrl} alt="" fill unoptimized className="object-cover" />
                : item.mediaPreviewUrl && isVideoPreview(item)
                  ? <div className="grid h-full place-items-center text-[11px] font-medium text-text-2"><Icon name="video" size={22} /></div>
                  : <div className="grid h-full place-items-center px-2 text-center text-[11px] font-medium text-text-3">Visual not ready</div>}
              <span className="absolute bottom-1.5 left-1.5"><ChannelGlyph channelLabel={item.channelLabel} size={22} /></span>
            </div>
            <div className="min-w-0 pt-0.5">
              <h3 className="line-clamp-2 text-[16px] font-semibold leading-snug tracking-[-0.015em] text-text">{item.concept}</h3>
              <p className="mt-0.5 text-[13px] text-text-2">{item.contentTypeLabel.startsWith(item.channelLabel) ? item.contentTypeLabel : `${item.channelLabel} ${item.contentTypeLabel}`}</p>
              <p className="mt-1 text-[13px] text-text-2">{item.dayLabel ?? item.localDate}, {item.localTime}</p>
            </div>
          </div>
          <div className="mt-3"><StatusChip status={item.status} label={item.statusLabel ?? item.status} icon="cal" /></div>
          {item.caption && <p className="mt-2.5 line-clamp-2 text-[13px] leading-relaxed text-text-2">{item.caption}</p>}
        </Link>
      ) : (
        <div className="mt-4 rounded-[18px] border border-dashed border-line-2 p-5">
          <h3 className="text-[15px] font-semibold text-text">Nothing is scheduled next.</h3>
          <p className="mt-1 text-[13.5px] text-text-2">Your calendar will show the next committed item here.</p>
        </div>
      )}
    </section>
  );
}

function WeekCard({ days }: { days: TodayCoverageDay[] }) {
  return (
    <section className="voom-card p-5" aria-labelledby="today-week">
      <CardHead icon="cal" title="This week" id="today-week" href={LIBRARY_CALENDAR_HREF} cta="View calendar" />
      <ol className="mt-4 grid grid-cols-7 gap-1 sm:gap-1.5" aria-label="Posts committed over the next seven days">
        {days.map((day, index) => {
          const count = day.scheduledItems.length;
          return (
            <li key={day.date} className={cx("flex min-w-0 flex-col items-center rounded-[14px] px-0.5 py-2.5 text-center", index === 0 && "border border-[var(--brand-line)] bg-[var(--brand-soft-2)]")} aria-current={index === 0 ? "date" : undefined}>
              <Bars count={count} />
              <span className="mt-2 text-[12.5px] font-semibold text-text sm:text-[13px]">{day.weekday}</span>
              <span className="text-[11px] text-text-3 sm:text-[12px]">{day.monthDay}</span>
              <span className={cx("mt-2.5 text-[17px] font-bold leading-none", count ? "text-text" : "text-text-3")}>{count}</span>
              <span className="mt-0.5 hidden max-w-full truncate text-[10.5px] text-text-3 sm:block">scheduled</span>
              <span className="sr-only sm:hidden"> scheduled</span>
              <span className="mt-2 flex min-h-[22px] flex-wrap justify-center gap-1">
                {count ? uniqueChannels(day.scheduledItems).map((label) => <ChannelGlyph key={label} channelLabel={label} size={18} />)
                  : <Link href="/app/plan" aria-label={`Plan content for ${day.weekday} ${day.monthDay}`} className="voom-tap grid h-[22px] w-[22px] place-items-center rounded-full border border-dashed border-line-2 text-text-3 transition hover:border-[var(--brand-line)] hover:text-[var(--brand-ink)]"><Icon name="plus" size={12} /></Link>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Three-step bar glyph: filled steps = posts committed that day (max 3). */
function Bars({ count }: { count: number }) {
  return (
    <span className="flex h-6 items-end gap-[3px]" aria-hidden="true">
      {[0.45, 0.7, 1].map((height, step) => (
        <span key={step} className={cx("w-[5px] rounded-full", step < count ? "bg-[#8b6cf5]" : "bg-[var(--brand-tile)]")} style={{ height: `${height * 100}%` }} />
      ))}
    </span>
  );
}

function ChannelsCard({ channels }: { channels: TodayChannel[] }) {
  return (
    <section className="voom-card p-5" aria-labelledby="today-channels">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-[var(--brand-soft)] text-[var(--brand-ink)]"><Icon name="share" size={17} /></span>
          <h2 id="today-channels" className="text-[15px] font-semibold tracking-[-0.01em] text-text">Channels</h2>
        </div>
        <Link href="/app/connections" className="text-[13px] font-medium text-[var(--brand-ink)] transition hover:opacity-80">Manage</Link>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        {channels.map((channel) => (
          <Link key={channel.id} href={channel.href} className="voom-tile min-w-0 px-3 py-2.5 transition hover:border-[var(--line-2)]">
            <span className="flex min-w-0 items-center gap-2.5">
              <ChannelGlyph channel={channel.id} size={24} />
              <span className="truncate text-[13.5px] font-semibold text-text">{channel.name}</span>
            </span>
            <span className="mt-2 flex min-w-0 items-center gap-1.5 text-[12px] text-text-2">
              <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full", channel.state === "connected" || channel.state === "ready" ? "bg-[var(--green-dot)]" : channel.state === "expired" ? "bg-[var(--amber)]" : "bg-text-3")} aria-hidden="true" />
              <span className="truncate">{CHANNEL_STATE[channel.state]}{channel.detail ? ` · ${channel.detail}` : ""}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

const CHANNEL_STATE: Record<TodayChannel["state"], string> = {
  connected: "Connected",
  not_connected: "Not connected",
  expired: "Reconnect needed",
  ready: "Ready",
  not_set_up: "Not set up",
  unavailable: "Status unavailable",
};

function PerformanceCard({ report, metrics }: { report: PerformanceReport; metrics: TodayMetrics }) {
  const tiles = [
    { label: "Engagement", value: metrics.engagement },
    { label: "Reach", value: metrics.reach },
    { label: "Views", value: metrics.views },
  ].filter((tile) => tile.value !== null) as { label: string; value: number }[];
  const hasSignal = tiles.length > 0;
  return (
    <section className="voom-card p-5" aria-labelledby="today-performance">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-8 w-8 place-items-center rounded-[10px] bg-[var(--brand-soft)] text-[var(--brand-ink)]"><Icon name="bars" size={17} /></span>
          <h2 id="today-performance" className="text-[15px] font-semibold tracking-[-0.01em] text-text">Performance</h2>
        </div>
        <Link href="/app/performance" className="voom-tap inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--brand-ink)] transition hover:opacity-80">Last 7 days <Icon name="arrow" size={14} /></Link>
      </div>
      {hasSignal ? <>
        <div className="today-perf-tiles mt-4 grid gap-2.5" style={{ ["--tiles" as string]: tiles.length }}>
          {tiles.map((tile) => (
            <div key={tile.label} className="voom-tile px-3.5 py-2.5">
              <div className="text-[18px] font-bold leading-tight tracking-[-0.03em] text-text">{compactNumber(tile.value)}</div>
              <div className="text-[12px] text-text-2">{tile.label}</div>
              {tile.label === "Engagement" && metrics.engagementChangePct !== null && (
                <div className="mt-1 inline-flex items-center gap-1 text-[11.5px] font-semibold text-text">
                  <Icon name="arrowUp" size={12} className={metrics.engagementChangePct < 0 ? "rotate-180" : ""} />{Math.abs(metrics.engagementChangePct)}%
                </div>
              )}
            </div>
          ))}
        </div>
        <EngagementChart daily={metrics.daily} />
        <p className="mt-1.5 text-[11.5px] text-text-3">Measured on posts published in the last 7 days, by publish date. {metrics.measuredPosts} measured post{metrics.measuredPosts === 1 ? "" : "s"}.</p>
      </> : (
        <div className="mt-4 rounded-[16px] border border-dashed border-line-2 p-5">
          <h3 className="text-[15px] font-semibold text-text">Performance is learning.</h3>
          <p className="mt-1 text-[13.5px] leading-relaxed text-text-2">
            {report.headline ?? "Voom will show measured results here once published content in the last 7 days has real metrics."}
          </p>
        </div>
      )}
    </section>
  );
}

/** Smooth line over real daily engagement totals (no interpolation of values). */
function EngagementChart({ daily }: { daily: TodayMetrics["daily"] }) {
  const width = 700;
  const height = 96;
  const max = Math.max(1, ...daily.map((day) => day.value));
  const points = daily.map((day, index) => ({
    x: (index / Math.max(1, daily.length - 1)) * width,
    y: height - 12 - (day.value / max) * (height - 28),
  }));
  const line = points.reduce((path, point, index) => {
    if (index === 0) return `M${point.x},${point.y}`;
    const prev = points[index - 1];
    const mid = (prev.x + point.x) / 2;
    return `${path} C${mid},${prev.y} ${mid},${point.y} ${point.x},${point.y}`;
  }, "");
  return (
    <figure className="mt-4">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="h-[96px] w-full overflow-visible" role="img" aria-label={`Engagement by publish date: ${daily.map((day) => `${day.weekday} ${day.value}`).join(", ")}`}>
        <defs>
          <linearGradient id="today-perf-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#8b6cf5" stopOpacity="0.22" />
            <stop offset="1" stopColor="#8b6cf5" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${line} L${width},${height} L0,${height} Z`} fill="url(#today-perf-fill)" />
        <path d={line} fill="none" stroke="#6b4ef6" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
      </svg>
      <figcaption className="mt-1.5 grid grid-cols-7 text-[11.5px] text-text-3">
        {daily.map((day, index) => <span key={day.date} className={cx(index === 0 ? "text-left" : index === daily.length - 1 ? "text-right" : "text-center")}>{day.weekday}</span>)}
      </figcaption>
    </figure>
  );
}

function RecentCard({ items }: { items: TodayContentCard[] }) {
  return (
    <section className="voom-card p-5" aria-labelledby="today-recent">
      <CardHead icon="file" title="Recent content" id="today-recent" href={LIBRARY_PATH} cta="View all content" />
      {items.length ? (
        <ul className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 wide:grid-cols-4">
          {items.map((item) => (
            <li key={item.draftId} className="min-w-0">
              <Link href={contentDetailHref(item.draftId)} className="flex h-full min-w-0 gap-3 rounded-[14px] border border-line p-2.5 transition hover:border-[var(--line-2)]">
                <div className="relative h-[76px] w-[76px] shrink-0 overflow-hidden rounded-[10px] bg-surface-3">
                  {item.mediaPreviewUrl
                    ? <Image src={item.mediaPreviewUrl} alt="" fill unoptimized className="object-cover" />
                    : <div className="grid h-full place-items-center px-1 text-center text-[10.5px] text-text-3">No visual yet</div>}
                  <span className="absolute bottom-1.5 left-1.5"><ChannelGlyph channelLabel={item.channelLabel} size={20} /></span>
                </div>
                <div className="min-w-0 py-0.5">
                  <h3 className="truncate text-[13.5px] font-semibold text-text">{item.concept}</h3>
                  <p className="mt-0.5 truncate text-[12px] text-text-2">{item.when}</p>
                  <div className="mt-1.5"><StatusChip status={item.status} label={item.statusLabel} small /></div>
                  {item.stats && (
                    <div className="mt-1.5 flex gap-3 text-[12px] text-text-2">
                      {item.stats.likes !== null && <span className="inline-flex items-center gap-1"><Icon name="heart" size={12} />{compactNumber(item.stats.likes)}</span>}
                      {item.stats.comments !== null && <span className="inline-flex items-center gap-1"><Icon name="comment" size={12} />{compactNumber(item.stats.comments)}</span>}
                      {item.stats.shares !== null && <span className="inline-flex items-center gap-1"><Icon name="upload" size={12} />{compactNumber(item.stats.shares)}</span>}
                    </div>
                  )}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-[14px] text-text-2">No content in this week’s plan yet.</p>
      )}
    </section>
  );
}

function uniqueChannels(items: TodayItem[]) {
  return [...new Set(items.map((item) => item.channelLabel))].slice(0, 3);
}
