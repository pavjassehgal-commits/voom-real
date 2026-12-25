import Link from "next/link";
import type { ReactNode } from "react";
import type { Avail, FailureItem } from "@/lib/admin/data/common";
import type { DirectoryPage } from "@/lib/admin/data/directory";
import type { HealthIndicator, HealthReport } from "@/lib/admin/data/health";
import type { MaraReport } from "@/lib/admin/data/mara";
import type { OverviewReport } from "@/lib/admin/data/overview";
import type { PlansReport } from "@/lib/admin/data/plans";
import type { PublishingReport, QueueReport } from "@/lib/admin/data/publishing";
import type { StatusCount } from "@/lib/admin/data/statuses";
import { formatUtc, type AdminShellViewer } from "./AdminShell";
import type { CostLine } from "@/lib/admin/data/costs";
import { fmtDate, fmtDuration, fmtNumber, fmtWhen, humanize } from "./format";
import { ADMIN_SECTIONS, adminSection } from "./sections";
import {
  DataTable,
  EmptyPanel,
  Metric,
  Notes,
  PageHeader,
  Pill,
  Section,
  SectionLinks,
  StatusPill,
  StatusTable,
  UnavailableCard,
  UnavailablePill,
  WindowTabs,
  type Tone,
} from "./ui";

/**
 * Phase 1 section views, rendered from the server-side reports in
 * lib/admin/data. Every figure comes from a report; when a report is
 * unavailable the view says so instead of showing a number.
 */

export const WINDOW_CHOICES = [
  { key: "24h", label: "24 hours" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
];

const sumGroups = (statuses: StatusCount[], groups: string[]) =>
  statuses.filter((entry) => groups.includes(entry.group)).reduce((sum, entry) => sum + entry.count, 0);

function fromAvail<T>(value: Avail<T>, fn: (inner: T) => number): Avail<number> {
  return value.state === "ok" ? { state: "ok", value: fn(value.value), capped: value.capped } : value;
}

function Cell({ value, children }: { value: Avail<unknown>; children: ReactNode }) {
  return value.state === "ok" ? <>{children}</> : <UnavailablePill reason={value.reason} />;
}

function FailuresTable({ failures, nowMs, caption }: { failures: Avail<FailureItem[]>; nowMs: number; caption: string }) {
  if (failures.state !== "ok") return <UnavailableCard reason={failures.reason} what={caption} />;
  return (
    <>
      <DataTable
        caption={caption}
        columns={[{ label: "When" }, { label: "Source" }, { label: "Error code" }]}
        rows={failures.value.map((failure) => [
          <span key="t" className="adm-nowrap">
            {fmtWhen(failure.at, nowMs)}
          </span>,
          failure.source,
          <code key="c" className="adm-mono">
            {failure.code ?? "no code recorded"}
          </code>,
        ])}
        empty="No failures recorded in this window."
      />
      {partialNote(failures)}
    </>
  );
}

function partialNote(failures: Avail<FailureItem[]>) {
  return failures.state === "ok" && failures.partial ? (
    <p className="adm-metric-source">Some sources could not be read, so this list may be incomplete.</p>
  ) : null;
}

/* ──────────────────────────────────────────────────────────────
   Overview
   ────────────────────────────────────────────────────────────── */

export function OverviewView({ viewer, report, nowMs }: { viewer: AdminShellViewer; report: OverviewReport; nowMs: number }) {
  const plans = report.plans;
  return (
    <>
      <PageHeader section={adminSection("overview")} />

      <Section title="Accounts" description="Registered Auth users and the businesses they run.">
        <div className="adm-grid">
          <Metric label="Registered users" value={report.users} note="Supabase Auth accounts." />
          <Metric label="Businesses" value={fromAvail(plans, (p) => p.total)} note="One per workspace." />
          <Metric label="New businesses" value={report.newBusinesses} note={`${report.window.label}.`} />
          <Metric label="Posts created" value={report.posts} note={`${report.window.label}, by people and by MARA.`} />
          <Metric label="Free plan" value={fromAvail(plans, (p) => p.free)} />
          <Metric label="Pro plan" value={fromAvail(plans, (p) => p.pro)} />
          <Metric label="Max plan" value={fromAvail(plans, (p) => p.max)} note="Plans are entitlements, not billing." />
        </div>
      </Section>

      <Section title="Connected accounts" description="Connections whose stored status is connected. Metadata only.">
        <div className="adm-grid">
          {report.connections.map((connection) => (
            <Metric key={connection.key} label={connection.label} value={connection.connected} />
          ))}
        </div>
      </Section>

      <Section title="Activity" description={`Reporting window: ${report.window.label.toLowerCase()}.`} aside={<WindowTabs basePath="/admin" current={report.window.key} windows={WINDOW_CHOICES} />}>
        <h3 className="adm-subhead">MARA media generation</h3>
        <div className="adm-grid">
          <Metric label="In progress" value={fromAvail(report.media, (m) => m.totals.pending)} note="Queued, generating or provider processing." />
          <Metric label="Completed" value={fromAvail(report.media, (m) => m.totals.completed)} />
          <Metric label="Failed" value={fromAvail(report.media, (m) => m.totals.failed)} />
          <Metric label="Cancelled" value={fromAvail(report.media, (m) => m.totals.cancelled)} />
        </div>

        <h3 className="adm-subhead">Publishing and delivery queues</h3>
        <DataTable
          caption="Queue summary"
          columns={[
            { label: "Queue" },
            { label: "Active now", numeric: true },
            { label: "Overdue", numeric: true },
            { label: "Stuck", numeric: true },
            { label: "Accepted, unconfirmed", numeric: true },
            { label: "Confirmed", numeric: true },
            { label: "Failed", numeric: true },
          ]}
          rows={report.queues.map((queue) => [
            queue.label,
            <Cell key="a" value={queue.backlog}>
              {queue.backlog.state === "ok" ? fmtNumber(queue.backlog.value.active) : null}
            </Cell>,
            <Cell key="o" value={queue.backlog}>
              {queue.backlog.state === "ok" ? (queue.backlog.value.overdue === null ? "n/a" : fmtNumber(queue.backlog.value.overdue)) : null}
            </Cell>,
            <Cell key="s" value={queue.backlog}>
              {queue.backlog.state === "ok" ? fmtNumber(queue.backlog.value.stuck) : null}
            </Cell>,
            <Cell key="ac" value={queue.window}>
              {queue.window.state === "ok" ? fmtNumber(sumGroups(queue.window.value, ["accepted"])) : null}
            </Cell>,
            <Cell key="c" value={queue.window}>
              {queue.window.state === "ok" ? fmtNumber(sumGroups(queue.window.value, ["confirmed"])) : null}
            </Cell>,
            <Cell key="f" value={queue.window}>
              {queue.window.state === "ok" ? fmtNumber(sumGroups(queue.window.value, ["failed"])) : null}
            </Cell>,
          ])}
          empty="No queues."
        />
        <p className="adm-metric-source">
          Confirmed means the provider confirmed publication or delivery. Accepted and processing items are not counted as confirmed. Window
          figures use each item&apos;s last update.
        </p>
      </Section>

      <Section title="Recent operational failures" description="Newest first. Error codes only; raw provider messages are never shown.">
        <FailuresTable failures={report.failures} nowMs={nowMs} caption="Recent failures" />
      </Section>

      <Section title="This session" description="Facts about your own access, read from the server-side authorization check.">
        <div className="adm-card">
          <dl className="adm-kv">
            <dt>Role</dt>
            <dd>{viewer.role === "viewer" ? "Viewer (read-only)" : viewer.role}</dd>
            <dt>Second factor</dt>
            <dd>Verified {formatUtc(viewer.mfaVerifiedAt)}</dd>
            <dt>Auditing</dt>
            <dd>Every page view is recorded</dd>
            <dt>Capabilities</dt>
            <dd>View only — no edits, exports, retries or impersonation</dd>
          </dl>
        </div>
      </Section>

      <Section title="Sections">
        <SectionLinks sections={ADMIN_SECTIONS.filter((section) => section.key !== "overview")} />
      </Section>
    </>
  );
}

/* ──────────────────────────────────────────────────────────────
   Users & Businesses
   ────────────────────────────────────────────────────────────── */

const CONNECTION_TONE: Record<string, Tone> = {
  connected: "green",
  expired: "amber",
  revoked: "red",
  error: "red",
  permission_required: "amber",
  reconnect_required: "amber",
  disconnected: "neutral",
  none: "neutral",
  unrecognized: "amber",
  unavailable: "amber",
};

const CONNECTION_LABEL: Record<string, string> = {
  connected: "Connected",
  expired: "Expired",
  revoked: "Revoked",
  error: "Error",
  permission_required: "Permission required",
  reconnect_required: "Reconnect required",
  disconnected: "Disconnected",
  none: "Not connected",
  unrecognized: "Unrecognized",
  unavailable: "Unavailable",
};

export function ConnectionPill({ state }: { state: { state: string; expiringSoon: boolean } }) {
  return (
    <span className="adm-nowrap">
      <Pill tone={CONNECTION_TONE[state.state] ?? "neutral"}>{CONNECTION_LABEL[state.state] ?? state.state}</Pill>
      {state.expiringSoon ? <span className="adm-cell-sub">Token expires within 7 days</span> : null}
    </span>
  );
}

function pageHref(page: number, search: string | null) {
  const params = new URLSearchParams();
  if (search) params.set("q", search);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/users?${query}` : "/admin/users";
}

export function UsersView({ directory }: { directory: DirectoryPage }) {
  const { rows, total } = directory;
  return (
    <>
      <PageHeader section={adminSection("users")} />
      <Section title="Business directory" description="Newest first. Operational fields and connection metadata only — no email addresses or customer content. Open a business for its plan, credits and recent work; each visit is recorded.">
        <div className="adm-toolbar">
          <form className="adm-search" role="search" method="get" action="/admin/users">
            <label htmlFor="adm-business-search" className="adm-sr-only">
              Search by business name
            </label>
            <input id="adm-business-search" name="q" type="search" defaultValue={directory.search ?? ""} maxLength={64} placeholder="Search by business name" autoComplete="off" />
            <button type="submit">Search</button>
          </form>
          {directory.search ? (
            <Link className="adm-link" href="/admin/users" prefetch={false}>
              Clear search
            </Link>
          ) : null}
        </div>
        {rows.state !== "ok" ? (
          <UnavailableCard reason={rows.reason} what="Business directory" />
        ) : (
          <DataTable
            caption="Businesses"
            columns={[
              { label: "Business" },
              { label: "Plan" },
              { label: "Onboarding" },
              { label: "Automation" },
              { label: "Account created" },
              { label: "Instagram" },
              { label: "TikTok" },
              { label: "YouTube" },
            ]}
            rows={rows.value.map((row) => [
              <span key="n">
                <Link className="adm-link" href={`/admin/users/${row.businessId}`} prefetch={false}><strong>{row.name}</strong></Link>
                <span className="adm-cell-sub">Business created {fmtDate(row.businessCreatedAt)}</span>
              </span>,
              <Pill key="p" tone={row.plan === "max" || row.plan === "pro" ? "violet" : "neutral"}>
                {humanize(row.plan)}
              </Pill>,
              row.onboardingCompleted === null ? "—" : row.onboardingCompleted ? "Complete" : "In progress",
              humanize(row.automationLevel),
              <span key="ac" className="adm-nowrap">
                {fmtDate(row.accountCreatedAt)}
              </span>,
              <ConnectionPill key="ig" state={row.connections.instagram} />,
              <ConnectionPill key="tt" state={row.connections.tiktok} />,
              <ConnectionPill key="yt" state={row.connections.youtube} />,
            ])}
            empty={directory.search ? "No business name matches this search." : "No businesses yet."}
          />
        )}
        <nav className="adm-pagination" aria-label="Directory pages">
          <Link href={pageHref(directory.page - 1, directory.search)} prefetch={false} aria-disabled={directory.page <= 1 ? "true" : undefined}>
            Previous
          </Link>
          <span>
            Page {fmtNumber(directory.page)} of {fmtNumber(directory.pageCount)}
            {total.state === "ok" ? ` · ${fmtNumber(total.value)} ${total.value === 1 ? "business" : "businesses"}` : null}
          </span>
          <Link
            href={pageHref(directory.page + 1, directory.search)}
            prefetch={false}
            aria-disabled={directory.page >= directory.pageCount ? "true" : undefined}
          >
            Next
          </Link>
        </nav>
      </Section>
      <Section title="Data handling">
        <Notes
          items={[
            { title: "No contact details", body: "Email addresses, names and customer content are not part of this directory." },
            { title: "Audited", body: "Every directory page view records the page and whether a search was used. Search terms are not stored." },
            { title: "Never returned", body: "Passwords, auth credentials, provider tokens and connection handles." },
            { title: "Sign-in is not activity", body: "This directory does not label anyone an “active user”." },
          ]}
        />
      </Section>
    </>
  );
}

/* ──────────────────────────────────────────────────────────────
   MARA Monitor
   ────────────────────────────────────────────────────────────── */

function RankedList({ caption, value, unit = "jobs" }: { caption: string; value: Array<{ key: string; count?: number; credits?: number }>; unit?: string }) {
  return (
    <DataTable
      caption={caption}
      columns={[{ label: caption }, { label: unit, numeric: true }]}
      rows={value.map((entry) => [<code key="k" className="adm-mono">{entry.key}</code>, fmtNumber(entry.count ?? entry.credits ?? 0)])}
      empty="Nothing recorded in this window."
    />
  );
}

export function MaraView({ report, nowMs }: { report: MaraReport; nowMs: number }) {
  const g = report.generations;
  return (
    <>
      <PageHeader section={adminSection("mara")} />
      <Section title="Media generation jobs" description={`Created in the ${report.window.label.toLowerCase()}.`} aside={<WindowTabs basePath="/admin/mara" current={report.window.key} windows={WINDOW_CHOICES} />}>
        <div className="adm-grid">
          <Metric label="Pending" value={fromAvail(g, (v) => v.totals.pending)} note="Awaiting confirmation, queued, generating or provider processing." />
          <Metric label="Completed" value={fromAvail(g, (v) => v.totals.completed)} />
          <Metric label="Failed" value={fromAvail(g, (v) => v.totals.failed)} />
          <Metric label="Stuck now" value={fromAvail(report.stale, (v) => v.stuck)} note="Active jobs untouched for over 30 minutes." />
        </div>
      </Section>
      <Section title="Status, providers and errors">
        <div className="adm-grid adm-grid--2">
          <StatusTable caption="Generation statuses" value={g.state === "ok" ? { state: "ok", value: g.value.statuses, capped: g.capped } : g} />
          <div className="adm-stack">
            {g.state === "ok" ? (
              <>
                <RankedList caption="Provider" value={g.value.byProvider} />
                <RankedList caption="Error code" value={g.value.errorCodes} />
              </>
            ) : (
              <UnavailableCard reason={g.reason} what="Providers and errors" />
            )}
          </div>
        </div>
      </Section>
      <Section title="Recent jobs" description="The 25 newest jobs. Prompts, media and provider job ids are excluded.">
        {report.recent.state !== "ok" ? (
          <UnavailableCard reason={report.recent.reason} what="Recent jobs" />
        ) : (
          <DataTable
            caption="Recent media generation jobs"
            columns={[{ label: "Job" }, { label: "Type" }, { label: "Provider" }, { label: "Status" }, { label: "Attempts", numeric: true }, { label: "Duration", numeric: true }, { label: "Error code" }, { label: "Created" }]}
            rows={report.recent.value.map((row) => [
              <code key="r" className="adm-mono">{row.ref}</code>,
              humanize(row.mediaType),
              row.provider ?? "—",
              <StatusPill key="s" label={row.label} group={row.group} />,
              row.attempts === null ? "—" : fmtNumber(row.attempts),
              fmtDuration(row.durationSeconds),
              row.code ? <code key="c" className="adm-mono">{row.code}</code> : "—",
              <span key="w" className="adm-nowrap">{fmtWhen(row.createdAt, nowMs)}</span>,
            ])}
            empty="No media jobs yet."
          />
        )}
      </Section>
      <Section title="MARA tool runs" description="Tool lifecycle only; arguments and results are excluded.">
        {report.toolRuns.state === "ok" ? (
          <div className="adm-grid adm-grid--2">
            <StatusTable caption="Tool run statuses" value={{ state: "ok", value: report.toolRuns.value.statuses, capped: report.toolRuns.capped }} />
            <RankedList caption="Tool" value={report.toolRuns.value.byTool} unit="runs" />
          </div>
        ) : (
          <UnavailableCard reason={report.toolRuns.reason} what="Tool runs" />
        )}
      </Section>
      <Section title="Coordinator activity" description="Planning runs by trigger and automation mode. Plans and actions are customer content and excluded.">
        <div className="adm-grid adm-grid--2">
          {report.coordinator.state === "ok" ? (
            <RankedList caption="Trigger" value={report.coordinator.value.byTrigger} unit="runs" />
          ) : (
            <UnavailableCard reason={report.coordinator.reason} what="Coordinator runs" />
          )}
          {report.coordinatorRecent.state === "ok" ? (
            <DataTable
              caption="Latest coordinator runs"
              columns={[{ label: "Run" }, { label: "Trigger" }, { label: "Mode" }, { label: "When" }]}
              rows={report.coordinatorRecent.value.map((run) => [
                <code key="r" className="adm-mono">{run.ref}</code>,
                humanize(run.trigger),
                humanize(run.mode),
                <span key="w" className="adm-nowrap">{fmtWhen(run.at, nowMs)}</span>,
              ])}
              empty="No coordinator runs yet."
            />
          ) : (
            <UnavailableCard reason={report.coordinatorRecent.reason} what="Latest coordinator runs" />
          )}
        </div>
      </Section>
      <Section title="Credit usage" description={`Generation credits in the ${report.window.label.toLowerCase()}, from the credit ledger.`}>
        <div className="adm-grid">
          <Metric label="Credits used" value={fromAvail(report.credits, (c) => c.consumed)} note="Open reservations plus settlements." />
          <Metric label="Open reservations" value={fromAvail(report.credits, (c) => c.reservedOpen)} />
          <Metric label="Settled" value={fromAvail(report.credits, (c) => c.settled)} />
          <Metric label="Refunded" value={fromAvail(report.credits, (c) => c.refunded)} />
        </div>
      </Section>
    </>
  );
}

/* ──────────────────────────────────────────────────────────────
   Publishing Monitor
   ────────────────────────────────────────────────────────────── */

function QueueCard({ queue, nowMs }: { queue: QueueReport; nowMs: number }) {
  const deployed = !(queue.window.state === "unavailable" && queue.window.reason === "not_deployed");
  if (!deployed) return <UnavailableCard reason="not_deployed" what={queue.label} />;
  const backlog = queue.backlog;
  return (
    <section className="adm-card" aria-label={queue.label}>
      <div className="adm-queue-head">
        <h3>{queue.label}</h3>
        {backlog.state === "ok" ? (
          <span className="adm-chips">
            <Pill>{fmtNumber(backlog.value.active)} active</Pill>
            {backlog.value.overdue ? <Pill tone="amber">{fmtNumber(backlog.value.overdue)} overdue</Pill> : null}
            {backlog.value.stuck ? <Pill tone="red">{fmtNumber(backlog.value.stuck)} stuck</Pill> : null}
          </span>
        ) : (
          <UnavailablePill reason={backlog.reason} />
        )}
      </div>
      <div className="adm-grid adm-grid--2">
        <StatusTable caption={`${queue.label} statuses in window`} value={queue.window} />
        <div>
          {queue.recent.state === "ok" ? (
            <DataTable
              caption={`${queue.label} — latest updates`}
              columns={[{ label: "Item" }, { label: "Status" }, { label: "Attempts", numeric: true }, { label: "Code" }, { label: "Updated" }]}
              rows={queue.recent.value.map((row) => [
                <code key="r" className="adm-mono">{row.ref}</code>,
                <span key="s">
                  <StatusPill label={row.label} group={row.group} />
                  {row.providerStatus ? <span className="adm-cell-sub">Provider: {row.providerStatus}</span> : null}
                </span>,
                row.attempts === null ? "—" : fmtNumber(row.attempts),
                row.code ? <code key="c" className="adm-mono">{row.code}</code> : "—",
                <span key="u" className="adm-nowrap">{fmtWhen(row.updatedAt, nowMs)}</span>,
              ])}
              empty="No items yet."
            />
          ) : (
            <UnavailableCard reason={queue.recent.reason} what="Latest updates" />
          )}
        </div>
      </div>
    </section>
  );
}

export function PublishingView({ report, nowMs }: { report: PublishingReport; nowMs: number }) {
  return (
    <>
      <PageHeader section={adminSection("publishing")} />
      <Section
        title="Social publishing"
        description={`Statuses by last update in the ${report.window.label.toLowerCase()}; backlog is live. Each provider is reported in its own terms.`}
        aside={<WindowTabs basePath="/admin/publishing" current={report.window.key} windows={WINDOW_CHOICES} />}
      >
        <div className="adm-stack">
          {report.social.map((queue) => (
            <QueueCard key={queue.key} queue={queue} nowMs={nowMs} />
          ))}
        </div>
      </Section>
      <Section title="Email" description="Accepted means the email provider took the message — it is not proof of delivery.">
        <div className="adm-stack">
          <StatusTable caption="Email automation flows" value={report.emailFlows} />
          {report.email.map((queue) => (
            <QueueCard key={queue.key} queue={queue} nowMs={nowMs} />
          ))}
        </div>
      </Section>
      <Section title="Reading these states">
        <Notes
          items={[
            { title: "Overdue", body: "Scheduled more than 15 minutes ago and still waiting to be picked up." },
            { title: "Stuck", body: "Handed to a worker or provider and untouched for over 30 minutes." },
            { title: "Not yet published", body: "Publishing, posting, uploading and provider-processing items have not been confirmed live." },
            { title: "Codes only", body: "Failure codes are shown; raw provider messages, captions and titles are never read." },
          ]}
        />
      </Section>
    </>
  );
}

const usd = (value: number) => (value > 0 && value < 0.01 ? "< $0.01" : `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
/** An amount with nothing behind it is a dash, never $0.00. */
const amount = (value: number | null) => (value === null ? "—" : usd(value));

function CostTable({ caption, first, lines, name }: { caption: string; first: string; lines: CostLine[]; name: (key: string) => string }) {
  return (
    <DataTable
      caption={caption}
      columns={[{ label: first }, { label: "Operations", numeric: true }, { label: "Failed", numeric: true }, { label: "Provider-reported", numeric: true }, { label: "Estimated", numeric: true }, { label: "Cost unavailable", numeric: true }]}
      rows={lines.map((line) => [name(line.key), fmtNumber(line.operations), fmtNumber(line.failed), amount(line.actual), amount(line.estimated), fmtNumber(line.unavailable)])}
      empty="No AI work recorded in this window."
    />
  );
}

/** Voom's own costs. Each operation is provider-reported, estimated or unavailable; the amounts are never summed. */
function AiCosts({ costs }: { costs: PlansReport["costs"] }) {
  const { total, days, unpriced } = costs;
  const all = total.state === "ok" ? total.value : null;
  const share = all?.operations ? `${((100 * all.failed) / all.operations).toFixed(1)}% of operations.` : undefined;
  const ops = (n: number) => `${fmtNumber(n)} ${n === 1 ? "operation" : "operations"}`;
  return (
    <Section
      title="What AI work costs Voom"
      description={`${costs.window.label}, from the usage log. This is Voom's cost, not revenue: Voom records no payments.`}
      aside={<WindowTabs basePath="/admin/plans" current={costs.window.key} windows={WINDOW_CHOICES} />}
    >
      <div className="adm-grid">
        <Metric label="AI operations" value={fromAvail(total, (c) => c.operations)} />
        <Metric label="Failed" value={fromAvail(total, (c) => c.failed)} note={share} />
        <Metric label="Provider-reported charges" value={fromAvail(total, (c) => c.actual ?? 0)} format={() => amount(all?.actual ?? null)} note={all?.actualOperations ? `${ops(all.actualOperations)}, as stated by the provider.` : "No provider charge has been recorded."} />
        <Metric label="Estimated cost" value={fromAvail(total, (c) => c.estimated ?? 0)} format={() => amount(all?.estimated ?? null)} note={all?.estimatedOperations ? `${ops(all.estimatedOperations)}, from listed prices or Voom's own rates. Not a charge.` : "No estimate has been recorded."} />
        <Metric label="Cost unavailable" value={fromAvail(total, (c) => c.unavailable)} note="Operations with no amount. Unknown, not free." />
      </div>
      <h3 className="adm-subhead">By type of work</h3>
      {costs.byCategory.state === "ok" ? <CostTable caption="Cost by type of work" first="Type" lines={costs.byCategory.value} name={humanize} /> : <UnavailableCard reason={costs.byCategory.reason} what="Cost by type of work" />}
      <h3 className="adm-subhead">By provider</h3>
      {costs.byProvider.state === "ok" ? <CostTable caption="Cost by provider" first="Provider" lines={costs.byProvider.value} name={humanize} /> : <UnavailableCard reason={costs.byProvider.reason} what="Cost by provider" />}
      <h3 className="adm-subhead">By day (UTC)</h3>
      {days.state === "ok" ? <CostTable caption="Cost by day" first="Day" lines={days.value} name={fmtDate} /> : <UnavailableCard reason={days.reason} what="Cost by day" />}
      <h3 className="adm-subhead">Work without a cost</h3>
      {unpriced.state === "ok" ? (
        <DataTable
          caption="Work without a cost"
          columns={[{ label: "Model" }, { label: "Operations", numeric: true }]}
          rows={unpriced.value.map((entry) => [
            <span key="m">{entry.model}<span className="adm-cell-sub">{humanize(entry.provider)}</span></span>,
            fmtNumber(entry.operations),
          ])}
          empty="Every operation in this window has a cost."
        />
      ) : (
        <UnavailableCard reason={unpriced.reason} what="Work without a cost" />
      )}
      <p className="adm-metric-source">A dash means no amount was recorded. Each operation counts once, as provider-reported, estimated or unavailable, so the two amounts cover different work. A video is estimated until it finishes and its provider states the charge. Groq never states one, so its text is estimated from its listed pay-as-you-go price; on a free Groq plan the real charge is nothing. Estimates include failed pictures and videos, which a provider may not have charged for. Past work is never priced afterwards.</p>
    </Section>
  );
}

/* ──────────────────────────────────────────────────────────────
   Plans & Credits
   ────────────────────────────────────────────────────────────── */

export function PlansView({ report }: { report: PlansReport }) {
  const plans = report.plans;
  const thisMonth = report.periods[0];
  return (
    <>
      <PageHeader section={adminSection("plans")} />
      <div className="adm-banner" role="note">
        Plans shown here are product entitlements stored in Voom. Billing is not integrated, so no revenue, MRR or payment status is reported.
      </div>
      <Section title="Businesses by plan">
        <div className="adm-grid">
          <Metric label="All businesses" value={fromAvail(plans, (p) => p.total)} />
          <Metric label="Free" value={fromAvail(plans, (p) => p.free)} />
          <Metric label="Pro" value={fromAvail(plans, (p) => p.pro)} />
          <Metric label="Max" value={fromAvail(plans, (p) => p.max)} />
        </div>
      </Section>
      <Section title="Credit ledger by reporting period" description="Credits used = open reservations + settlements. Refunded reservations are returned credits. Read-only.">
        <DataTable
          caption="Credit ledger totals"
          columns={[
            { label: "Period" },
            { label: "Credits used", numeric: true },
            { label: "Open reservations", numeric: true },
            { label: "Settled", numeric: true },
            { label: "Refunded", numeric: true },
            { label: "Granted", numeric: true },
            { label: "Ledger entries", numeric: true },
          ]}
          rows={report.periods.map((period) =>
            period.totals.state === "ok"
              ? [
                  period.label,
                  fmtNumber(period.totals.value.consumed) + (period.totals.capped ? "+" : ""),
                  fmtNumber(period.totals.value.reservedOpen),
                  fmtNumber(period.totals.value.settled),
                  fmtNumber(period.totals.value.refunded),
                  fmtNumber(period.totals.value.granted),
                  fmtNumber(period.totals.value.entries),
                ]
              : [period.label, <UnavailablePill key="u" reason={period.totals.reason} />, "", "", "", "", ""],
          )}
          empty="No periods."
        />
      </Section>
      <Section title="Credits on hold" description="Reserved for pictures and videos that haven't finished, across all accounts.">
        <div className="adm-grid">
          <Metric label="Open holds" value={fromAvail(report.holds, (h) => h.count)} />
          <Metric label="Credits held" value={fromAvail(report.holds, (h) => h.credits)} />
          <Metric label="Held over an hour" value={fromAvail(report.holds, (h) => h.olderThanHour)} note="Open the account to see whether one can be closed safely." />
          <Metric label="Settlements still to finish" value={fromAvail(report.repairs, (r) => r.waiting)} note="Voom retries these by itself." />
        </div>
      </Section>
      <AiCosts costs={report.costs} />
      <Section title={`Usage by media type — ${thisMonth.label.toLowerCase()}`}>
        {thisMonth.totals.state === "ok" ? (
          <RankedList caption="Media type" value={thisMonth.totals.value.byMediaType} unit="credits" />
        ) : (
          <UnavailableCard reason={thisMonth.totals.reason} what="Usage by media type" />
        )}
      </Section>
    </>
  );
}

/* ──────────────────────────────────────────────────────────────
   System Health
   ────────────────────────────────────────────────────────────── */

const INDICATOR: Record<HealthIndicator, { label: string; tone: Tone }> = {
  stale: { label: "Stale work", tone: "red" },
  activity_observed: { label: "Activity observed", tone: "violet" },
  no_due_work: { label: "No due work", tone: "neutral" },
  unknown: { label: "Unknown", tone: "amber" },
};

export function HealthView({ report, nowMs }: { report: HealthReport; nowMs: number }) {
  return (
    <>
      <PageHeader section={adminSection("health")} />
      <div className="adm-banner" role="note">
        Voom does not yet record worker outcomes, so no worker is reported as healthy. Below is evidence: when the scheduler made each call,
        and what the workers wrote — last activity, backlog and stale items.
      </div>
      <Section title="Scheduler history" description="Last 24 hours, from the scheduler's own log. It shows a call was made, not that the work behind it succeeded.">
        {report.schedule.state !== "ok" ? (
          <UnavailableCard reason={report.schedule.reason} what="Scheduler history" />
        ) : (
          <DataTable
            caption="Scheduler history"
            columns={[{ label: "Job" }, { label: "Schedule (UTC)" }, { label: "Calls", numeric: true }, { label: "Not sent", numeric: true }, { label: "Last call" }]}
            rows={report.schedule.value.map((run) => [
              <span key="j">
                <strong>{run.job}</strong>
                {run.active ? null : <span className="adm-cell-sub">Switched off</span>}
              </span>,
              <code key="s" className="adm-mono">{run.schedule}</code>,
              fmtNumber(run.runs),
              run.failures ? <Pill key="f" tone="red">{fmtNumber(run.failures)}</Pill> : "0",
              <span key="l" className="adm-nowrap">{run.lastStartedAt ? fmtWhen(run.lastStartedAt, nowMs) : "None in 24 hours"}</span>,
            ])}
            empty="No scheduled jobs in this database."
          />
        )}
      </Section>
      <Section title="Worker evidence">
        <DataTable
          caption="Worker evidence"
          columns={[{ label: "Worker" }, { label: "Last activity" }, { label: "Active", numeric: true }, { label: "Overdue", numeric: true }, { label: "Stuck", numeric: true }, { label: "Indicator" }]}
          rows={report.workers.map((worker) => {
            const backlog = worker.backlog;
            return [
              <span key="w">
                <strong>{worker.label}</strong>
                <span className="adm-cell-sub">{worker.evidence}</span>
              </span>,
              worker.lastActivityAt.state === "ok" ? (
                <span key="l" className="adm-nowrap">
                  {worker.lastActivityAt.value ? fmtWhen(worker.lastActivityAt.value, nowMs) : "Never observed"}
                </span>
              ) : (
                <UnavailablePill key="l" reason={worker.lastActivityAt.reason} />
              ),
              backlog === null ? "n/a" : backlog.state === "ok" ? fmtNumber(backlog.value.active) : <UnavailablePill key="a" reason={backlog.reason} />,
              backlog === null || backlog.state !== "ok" ? "n/a" : backlog.value.overdue === null ? "n/a" : fmtNumber(backlog.value.overdue),
              backlog === null || backlog.state !== "ok" ? "n/a" : fmtNumber(backlog.value.stuck),
              <Pill key="i" tone={INDICATOR[worker.indicator].tone}>
                {INDICATOR[worker.indicator].label}
              </Pill>,
            ];
          })}
          empty="No workers."
        />
        <p className="adm-metric-source">
          Activity observed = a worker write within 24 hours and nothing stale. No due work = nothing waiting and no recent writes, which is
          consistent with idle but does not prove health.
        </p>
      </Section>
      <Section title="Connection health" description="Stored connection status and credential expiry. Tokens themselves are never read.">
        <DataTable
          caption="Connection health"
          columns={[
            { label: "Provider" },
            { label: "Connected", numeric: true },
            { label: "Expired", numeric: true },
            { label: "Revoked", numeric: true },
            { label: "Error", numeric: true },
            { label: "Needs reconnecting", numeric: true },
            { label: "Disconnected", numeric: true },
            { label: "Expiring ≤ 7 days", numeric: true },
            { label: "Past expiry, still connected", numeric: true },
            { label: "Not synced in 7 days", numeric: true },
          ]}
          rows={report.connections.map((connection) =>
            connection.summary.state === "ok"
              ? [
                  connection.label,
                  fmtNumber(connection.summary.value.byStatus.connected),
                  fmtNumber(connection.summary.value.byStatus.expired),
                  fmtNumber(connection.summary.value.byStatus.revoked),
                  fmtNumber(connection.summary.value.byStatus.error),
                  fmtNumber(connection.summary.value.byStatus.permission_required + connection.summary.value.byStatus.reconnect_required),
                  fmtNumber(connection.summary.value.byStatus.disconnected),
                  connection.hasExpirySignal ? fmtNumber(connection.summary.value.expiringSoon) : "n/a",
                  connection.hasExpirySignal ? fmtNumber(connection.summary.value.pastExpiryWhileConnected) : "n/a",
                  connection.hasSync ? fmtNumber(connection.summary.value.syncStale) : "n/a",
                ]
              : [connection.label, <UnavailablePill key="u" reason={connection.summary.reason} />, "", "", "", "", "", "", "", ""],
          )}
          empty="No providers."
        />
        <p className="adm-metric-source">YouTube stores only short-lived access-token expiry, which is refreshed routinely, so it is not used as a signal.</p>
      </Section>
      <Section title="Recent failures" description={`Newest first, ${report.window.label.toLowerCase()}.`} aside={<WindowTabs basePath="/admin/health" current={report.window.key} windows={WINDOW_CHOICES} />}>
        <FailuresTable failures={report.failures} nowMs={nowMs} caption="Recent failures" />
      </Section>
      <Section title="What would make this authoritative">
        <EmptyPanel title="Durable worker-run records (proposed, not built)">
          A service-only record of each worker run — start, finish, outcome, counts, sanitized error code and deployment — would let this page
          report succeeded, failed and no-op runs as facts. It needs a separately approved migration.
        </EmptyPanel>
      </Section>
    </>
  );
}

/** Rendered when the server-side data source itself cannot be created. */
export function SourceUnavailableView({ sectionKey }: { sectionKey: Parameters<typeof adminSection>[0] }) {
  return (
    <>
      <PageHeader section={adminSection(sectionKey)} />
      <UnavailableCard reason="error" what="Platform data" />
    </>
  );
}
