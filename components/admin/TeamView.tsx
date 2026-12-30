import Link from "next/link";
import type { AuditEntry, AuditShow, InvitationState, MfaState, TeamReport } from "@/lib/admin/team";
import { fmtDate, fmtWhen, humanize } from "./format";
import { ADMIN_TEAM_SECTION } from "./sections";
import { DataTable, Metric, Notes, PageHeader, Pill, Section, UnavailableCard, type Tone } from "./ui";

/** Who can open this console and what was recorded. Nothing here can be changed. */
const MFA: Record<MfaState, { label: string; tone: Tone }> = {
  ready: { label: "Set up", tone: "green" },
  not_set_up: { label: "Not set up yet", tone: "amber" },
  window_closed: { label: "Not set up, 72 hours passed", tone: "red" },
  extra_authenticator: { label: "Paused: another authenticator", tone: "red" },
  authenticator_missing: { label: "Paused: authenticator missing", tone: "red" },
  suspended: { label: "Account suspended", tone: "red" },
  closed: { label: "No longer applies", tone: "neutral" },
  unknown: { label: "Unknown", tone: "amber" },
};
const INVITATION: Record<InvitationState, { label: string; tone: Tone }> = {
  waiting: { label: "Waiting for its code", tone: "violet" },
  in_progress: { label: "Being used now", tone: "violet" },
  expired: { label: "Expired", tone: "neutral" },
  locked: { label: "Locked: 5 wrong codes", tone: "red" },
  unknown: { label: "Unknown", tone: "amber" },
};
const ACTIONS: Record<string, string> = {
  "admin.console.view": "Opened the console",
  "admin.overview.view": "Viewed Overview",
  "admin.users.view": "Viewed Users & Businesses",
  "admin.account.view": "Viewed a customer account",
  "admin.mara.view": "Viewed MARA Monitor",
  "admin.publishing.view": "Viewed Publishing Monitor",
  "admin.plans.view": "Viewed Plans & Credits",
  "admin.health.view": "Viewed System Health",
  "admin.team.view": "Viewed Admin Team",
  "admin.creative_studio.view": "Opened the Creative Studio",
  "admin.creative_studio.film": "Opened a Studio film",
  "admin.account.billing": "Plan or credit change",
  "admin.account.recover": "Closing a stuck job",
  "admin.invitation.issue": "Issued an invitation",
  "admin.invitation.redeem": "Used an invitation",
  "admin.invitation.revoke": "Cancelled an invitation",
  "admin.invitation.claim_outcome": "Entered an invitation code",
  "admin.membership.revoke": "Removed admin access",
  "admin.mfa.prompt": "Sent to the code step",
  "admin.mfa.view": "Opened the code step",
  "admin.mfa.invite": "Submitted an invitation code",
  "admin.mfa.enroll": "Started authenticator set-up",
  "admin.mfa.enroll_outcome": "Authenticator set-up",
  "admin.mfa.verify": "Submitted a sign-in code",
  "admin.mfa.verify_outcome": "Checked a sign-in code",
  "admin.audit.denials_suppressed": "More refusals, counted but not listed",
  "admin.audit.purge": "Removed entries over 400 days old",
};
const REQUESTS: Record<string, string> = {
  "admin.account.billing": "Asked for a plan or credit change",
  "admin.account.recover": "Asked to close a stuck job",
  "admin.creative_studio.stop": "Asked to stop the Creative Studio",
  "admin.creative_studio.restart": "Asked to start the Creative Studio again",
  "admin.creative_studio.give_access": "Asked to give a customer films",
  "admin.creative_studio.take_access": "Asked to switch films off for a customer",
  "admin.creative_studio.open_budget": "Asked to open a budget for films",
  "admin.creative_studio.close_budget": "Asked to close the budget for films",
  "admin.creative_studio.start": "Asked to start a Studio film",
  "admin.creative_studio.continue": "Asked to continue a Studio film",
  "admin.creative_studio.resume": "Asked to film a Studio film's missing shots",
  "admin.creative_studio.copy": "Asked to store a small copy of a Studio film for its final check",
  "admin.creative_studio.hand_in": "Handed in a Studio film for its final check",
  "admin.creative_studio.recut": "Asked for a new edit of a Studio film's clips",
  "admin.creative_studio.approve": "Asked to approve a Studio plan for filming",
};
const RESULT: Record<string, { label: string; tone: Tone }> = {
  granted: { label: "Allowed", tone: "green" },
  denied: { label: "Refused", tone: "amber" },
  error: { label: "Error", tone: "red" },
};
const SHOWS: Array<{ key: AuditShow; label: string }> = [
  { key: "all", label: "Everything" },
  { key: "changes", label: "Changes" },
  { key: "refused", label: "Refused" },
];
const historyHref = (show: AuditShow, before?: number) => {
  const query = new URLSearchParams({ ...(show === "all" ? {} : { show }), ...(before ? { before: String(before) } : {}) }).toString();
  return `/admin/team${query ? `?${query}` : ""}`;
};

const when = (iso: string | null, nowMs: number) => <span className="adm-nowrap">{fmtWhen(iso, nowMs)}</span>;
const person = (email: string | null, ref: string, you = false) => (
  <span>{email ?? "Email unavailable"}{you ? <> <Pill tone="violet">You</Pill></> : null}<span className="adm-cell-sub">{ref}</span></span>
);

/** The request itself and its outcome are separate entries; say which this one is. */
function what(entry: AuditEntry) {
  const label = entry.request ? REQUESTS[entry.action] : ACTIONS[entry.action];
  return (
    <span>
      {label ?? humanize(entry.action)}
      {entry.details.length || entry.target ? <span className="adm-cell-sub">{[...entry.details, entry.target].filter(Boolean).join(" · ")}</span> : null}
    </span>
  );
}

export function TeamView({ report, nowMs }: { report: TeamReport; nowMs: number }) {
  const { members, invitations, history, show } = report;
  const count = (fn: (member: { active: boolean; role: string; mfa: MfaState }) => boolean) => (members.state === "ok" ? { state: "ok" as const, value: members.value.filter(fn).length } : members);
  return (
    <>
      <PageHeader section={ADMIN_TEAM_SECTION} />
      <Section title="At a glance">
        <div className="adm-grid">
          <Metric label="Active administrators" value={count((m) => m.active)} />
          <Metric label="Operators" value={count((m) => m.active && m.role === "operator")} note="Can change plans, credits and stuck jobs." />
          <Metric label="Viewers" value={count((m) => m.active && m.role === "viewer")} note="Can look, not change. They can't open this page." />
          <Metric label="Without a working authenticator" value={count((m) => m.active && m.mfa !== "ready")} note="They can't open the console until this is fixed." />
        </div>
      </Section>

      <Section title="Administrators" description="Everyone who has or had admin access. A role can't be edited: it is removed and given again.">
        {members.state !== "ok" ? <UnavailableCard reason={members.reason} what="Administrators" /> : (
          <DataTable
            caption="Administrators"
            columns={[{ label: "Person" }, { label: "Role" }, { label: "Access" }, { label: "Authenticator" }, { label: "Last opened" }]}
            rows={members.value.map((member) => [
              person(member.email, member.ref, member.you),
              humanize(member.role),
              <span key="a"><Pill tone={member.active ? "green" : "neutral"}>{member.active ? "Active" : "Removed"}</Pill><span className="adm-cell-sub">{member.active ? `Since ${fmtDate(member.grantedAt)}` : `${fmtDate(member.grantedAt)} to ${fmtDate(member.revokedAt)}`}</span></span>,
              <span key="m"><Pill tone={MFA[member.mfa].tone}>{MFA[member.mfa].label}</Pill>{member.active && member.mfaSince ? <span className="adm-cell-sub">Linked {fmtDate(member.mfaSince)}</span> : null}</span>,
              member.lastOpenedAt ? when(member.lastOpenedAt, nowMs) : "Never",
            ])}
            empty="No administrators."
          />
        )}
      </Section>

      <Section title="Pending invitations" description="Sent but not used. The code itself is never stored, so it can't be shown here.">
        {invitations.state !== "ok" ? <UnavailableCard reason={invitations.reason} what="Pending invitations" /> : (
          <DataTable
            caption="Pending invitations"
            columns={[{ label: "Person" }, { label: "Role" }, { label: "State" }, { label: "Issued" }, { label: "Expires" }, { label: "Wrong codes", numeric: true }]}
            rows={invitations.value.map((invitation) => [
              person(invitation.email, invitation.ref),
              humanize(invitation.role),
              <Pill key="s" tone={INVITATION[invitation.state].tone}>{INVITATION[invitation.state].label}</Pill>,
              when(invitation.createdAt, nowMs), when(invitation.expiresAt, nowMs), `${invitation.wrongCodes} of 5`,
            ])}
            empty="No invitations are pending."
          />
        )}
      </Section>

      <Section
        title="Audit history"
        description="Newest first. Entries can't be edited."
        aside={
          <nav className="adm-tabs" aria-label="Audit history filter">
            {SHOWS.map((option) => <Link key={option.key} href={historyHref(option.key)} prefetch={false} aria-current={option.key === show ? "true" : undefined}>{option.label}</Link>)}
          </nav>
        }
      >
        {history.state !== "ok" ? <UnavailableCard reason={history.reason} what="Audit history" /> : (
          <>
            <DataTable
              caption="Audit history"
              columns={[{ label: "When" }, { label: "Who" }, { label: "What" }, { label: "Result" }]}
              rows={history.value.entries.map((entry) => [
                when(entry.at, nowMs),
                <span key="w">{entry.who}{entry.whoRef ? <span className="adm-cell-sub">{entry.whoRef}</span> : null}</span>,
                what(entry),
                <span key="r"><Pill tone={RESULT[entry.result]?.tone ?? "neutral"}>{RESULT[entry.result]?.label ?? humanize(entry.result)}</Pill>{entry.reason ? <span className="adm-cell-sub">{humanize(entry.reason)}</span> : null}</span>,
              ])}
              empty="Nothing recorded for this filter."
            />
            <nav className="adm-pagination" aria-label="Audit history pages">
              {report.before ? <Link className="adm-link" href={historyHref(show)} prefetch={false}>Back to newest</Link> : <span />}
              {history.value.olderThan ? <Link className="adm-link" href={historyHref(show, history.value.olderThan)} prefetch={false}>Older entries</Link> : null}
            </nav>
          </>
        )}
        <Notes
          items={[
            { title: "Repeated refusals", body: "Only the first five an hour for the same person and reason are listed. The rest are counted, not listed." },
            { title: "Giving access", body: "Access is given in the database, which leaves no entry of its own here. The date is in the Administrators table." },
            { title: "Changing the team", body: "Inviting, changing a role and removing access are done by the owner in the database, not on this page." },
          ]}
        />
      </Section>
    </>
  );
}
