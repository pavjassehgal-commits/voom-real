import Link from "next/link";
import type { AccountReport } from "@/lib/admin/data/account";
import { fmtDate, fmtNumber, fmtWhen, humanize } from "./format";
import { BillingForm, RecoveryForm, type ChangeBilling, type RecoverJob } from "./OperatorPanel";
import { DataTable, Metric, Pill, Section, StatusPill, UnavailableCard, UnavailablePill } from "./ui";
import { ConnectionPill } from "./views";

/** viewer: read only · own: an operator's own account · stale: the code is over an hour old · operator: may change. */
export type AccountAccess = "viewer" | "own" | "stale" | "operator";

const WHY: Record<Exclude<AccountAccess, "operator">, string> = {
  viewer: "Your role can look but not change anything.",
  own: "This is your own account. Another operator has to make changes to it.",
  stale: "Changes need a code entered within the last hour. Sign out, sign in again with your code, then return here.",
};

export function AccountView({ report, nowMs, access, changeBilling, recoverJob }: { report: AccountReport; nowMs: number; access: AccountAccess; changeBilling: ChangeBilling; recoverJob: RecoverJob }) {
  const { credits, held, media, changes } = report;
  const balance = (key: "remaining" | "used" | "allowance" | "bonusRemaining" | "starterRemaining") => (credits.state === "ok" ? { state: "ok" as const, value: credits.value[key] } : credits);
  return (
    <>
      <header className="adm-header">
        <div className="adm-eyebrow"><Link className="adm-link" href="/admin/users" prefetch={false}>← Users &amp; Businesses</Link></div>
        <h1 className="adm-title">{report.name}</h1>
        <p className="adm-lede">Plan, credits, connections and recent work. No captions, prompts, pictures or full email addresses.</p>
      </header>

      <Section title="Account">
        <div className="adm-card">
          <dl className="adm-kv">
            <dt>Email</dt><dd>{report.maskedEmail ?? "Unavailable"}</dd>
            <dt>Plan</dt><dd><Pill tone={report.plan === "free" ? "neutral" : "violet"}>{humanize(report.plan)}</Pill></dd>
            <dt>Setup</dt><dd>{report.onboardingCompleted === null ? "Unknown" : report.onboardingCompleted ? "Complete" : "In progress"}</dd>
            <dt>Automation</dt><dd>{humanize(report.automationLevel)}</dd>
            <dt>Registered</dt><dd>{fmtDate(report.accountCreatedAt)}</dd>
            <dt>Posts</dt><dd>{report.posts.state === "ok" ? fmtNumber(report.posts.value) : <UnavailablePill reason={report.posts.reason} />}</dd>
          </dl>
        </div>
      </Section>

      <Section title="Credits" description="From the credit ledger, using the same calculation the customer sees.">
        <div className="adm-grid">
          <Metric label="Available now" value={balance("remaining")} />
          <Metric label="Used this month" value={balance("used")} />
          <Metric label="Monthly allowance" value={balance("allowance")} />
          <Metric label="Bonus left" value={balance("bonusRemaining")} note="Doesn't expire." />
          <Metric label="Starter left" value={balance("starterRemaining")} />
        </div>
      </Section>

      <Section title="Connections">
        <DataTable caption="Connections" columns={[{ label: "Channel" }, { label: "State" }]} rows={report.connections.map((connection) => [connection.label, <ConnectionPill key="s" state={connection.state} />])} empty="No channels." />
      </Section>

      <Section title="Credits on hold" description="Paid pictures and videos that haven't finished. Voom's own workers settle these; an action appears only when a job has been untouched for 30 minutes and is safe to close.">
        {held.state !== "ok" ? <UnavailableCard reason={held.reason} what="Credits on hold" /> : held.value.length === 0 ? <p className="adm-metric-source">Nothing is on hold.</p> : (
          <div className="adm-stack">
            {held.value.map((job) => (
              <section key={job.generationId} className="adm-card" aria-label={`Held job ${job.ref}`}>
                <div className="adm-queue-head">
                  <h3>{humanize(job.mediaType)} · {fmtNumber(job.credits)} credits</h3>
                  <Pill tone="amber">{job.status}</Pill>
                </div>
                <p className="adm-metric-source"><code className="adm-mono">{job.ref}</code> · held since {fmtWhen(job.heldSince, nowMs)}{job.providerState ? ` · ${humanize(job.providerState)}` : ""}</p>
                {access === "operator" ? job.actions.map((action) => (
                  <RecoveryForm key={action} businessId={report.businessId} name={report.name} generationId={job.generationId} updatedAt={job.updatedAt} action={action} recoverJob={recoverJob} />
                )) : null}
              </section>
            ))}
          </div>
        )}
      </Section>

      <Section title="Pictures and videos" description="Latest first. Codes only.">
        {media.state !== "ok" ? <UnavailableCard reason={media.reason} what="Pictures and videos" /> : (
          <DataTable caption="Pictures and videos" columns={[{ label: "Job" }, { label: "Type" }, { label: "Status" }, { label: "Attempts", numeric: true }, { label: "Code" }, { label: "Updated" }]}
            rows={media.value.map((row) => [<code key="r" className="adm-mono">{row.ref}</code>, humanize(row.mediaType), <StatusPill key="s" label={row.label} group={row.group} />, row.attempts === null ? "—" : fmtNumber(row.attempts),
              row.code ? <code key="c" className="adm-mono">{row.code}</code> : "—", <span key="w" className="adm-nowrap">{fmtWhen(row.at, nowMs)}</span>])} empty="Nothing generated yet." />
        )}
      </Section>

      <Section title="Publishing" description="The five latest items per channel, in the channel's own terms.">
        <div className="adm-stack">
          {report.queues.map((queue) => queue.rows.state !== "ok" ? <UnavailableCard key={queue.key} reason={queue.rows.reason} what={queue.label} /> : queue.rows.value.length === 0 ? null : (
            <section key={queue.key} aria-label={queue.label}>
              <h3 className="adm-subhead">{queue.label}</h3>
              <DataTable caption={`${queue.label} latest items`} columns={[{ label: "Item" }, { label: "Status" }, { label: "Attempts", numeric: true }, { label: "Code" }, { label: "Updated" }]}
                rows={queue.rows.value.map((row) => [<code key="r" className="adm-mono">{row.ref}</code>, <StatusPill key="s" label={row.label} group={row.group} />, row.attempts === null ? "—" : fmtNumber(row.attempts),
                  row.code ? <code key="c" className="adm-mono">{row.code}</code> : "—", <span key="w" className="adm-nowrap">{fmtWhen(row.updatedAt, nowMs)}</span>])} empty="Nothing yet." />
            </section>
          ))}
          {report.queues.every((queue) => queue.rows.state === "ok" && queue.rows.value.length === 0) ? <p className="adm-metric-source">Nothing has been queued to publish.</p> : null}
        </div>
      </Section>

      <Section title="Change plan or give credits" description="Uses Voom's existing audited billing function. No payment is taken or refunded.">
        <div className="adm-card adm-form-card">
          {access !== "operator" ? <p>{WHY[access]}</p> : report.plan === "unknown" ? <p>The current plan couldn&apos;t be read, so nothing can be changed.</p>
            : <BillingForm businessId={report.businessId} name={report.name} plan={report.plan} changeBilling={changeBilling} />}
        </div>
      </Section>

      <Section title="Plan and credit history" description="Permanent receipts of every administrative change.">
        {changes.state !== "ok" ? <UnavailableCard reason={changes.reason} what="Plan and credit history" /> : (
          <DataTable caption="Plan and credit history" columns={[{ label: "When" }, { label: "Plan" }, { label: "Credits given", numeric: true }, { label: "Reason" }, { label: "By" }]}
            rows={changes.value.map((row) => [<span key="w" className="adm-nowrap">{fmtWhen(row.at, nowMs)}</span>, row.before === row.after ? humanize(row.after) : `${humanize(row.before)} → ${humanize(row.after)}`, fmtNumber(row.credits), row.reason, <code key="b" className="adm-mono">{row.operator}</code>])}
            empty="No administrative changes." />
        )}
      </Section>
    </>
  );
}
