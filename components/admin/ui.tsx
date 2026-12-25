import Link from "next/link";
import type { ReactNode } from "react";
import { AdminIcon } from "./icons";
import type { AdminSection } from "./sections";

/**
 * Admin presentational primitives. They render structure and honest states
 * only; none of them accepts or fabricates a metric value.
 */

export type Tone = "neutral" | "violet" | "amber" | "red" | "green";

const toneClass = (tone: Tone) => (tone === "neutral" ? "adm-pill" : `adm-pill adm-pill--${tone}`);

export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={toneClass(tone)}>{children}</span>;
}

export function PageHeader({ section }: { section: Pick<AdminSection, "number" | "label" | "description"> }) {
  return (
    <header className="adm-header">
      <div className="adm-eyebrow">
        <span>{section.number}</span>
        <span aria-hidden="true">·</span>
        <span>Phase 1</span>
        <Pill tone="violet">Read-only</Pill>
      </div>
      <h1 className="adm-title">{section.label}</h1>
      <p className="adm-lede">{section.description}</p>
    </header>
  );
}

export function Section({ title, description, aside, children }: { title: string; description?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="adm-section" aria-label={title}>
      <div className="adm-section-head">
        <div>
          <h2>{title}</h2>
          {description ? <p>{description}</p> : null}
        </div>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * A metric slot whose data source is not connected yet. It never shows a
 * number: the value is an em dash and the state says so in words.
 */
export function UnavailableMetric({ label, source }: { label: string; source: string }) {
  return (
    <div className="adm-card" role="group" aria-label={`${label}: not connected`}>
      <div className="adm-metric-label">{label}</div>
      <div className="adm-metric-value" aria-hidden="true">
        —
      </div>
      <div className="adm-metric-note">
        <Pill>Not connected</Pill>
      </div>
      <p className="adm-metric-source">{source}</p>
    </div>
  );
}

export function EmptyPanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="adm-card adm-empty">
      <div className="adm-empty-icon">
        <AdminIcon name="empty" />
      </div>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </div>
  );
}

/** Column structure for a listing whose rows are not loaded in this phase. */
export function PendingTable({ caption, columns, message }: { caption: string; columns: string[]; message: string }) {
  return (
    <div className="adm-card">
      <div className="adm-table-wrap">
        <table className="adm-table">
          <caption className="adm-sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={columns.length} className="adm-empty-cell">
                {message}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

export type StateDefinition = { label: string; tone: Tone; meaning: string };

/** A vocabulary of states, explained. Not counts. */
export function StateLegend({ states }: { states: StateDefinition[] }) {
  return (
    <div className="adm-card">
      <ul className="adm-list">
        {states.map((state) => (
          <li key={state.label}>
            <span className="adm-list-text">
              <strong>
                <Pill tone={state.tone}>
                  <span className="adm-dot" aria-hidden="true" />
                  {state.label}
                </Pill>
              </strong>
            </span>
            <span className="adm-list-desc adm-legend-meaning">{state.meaning}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SectionLinks({ sections }: { sections: readonly AdminSection[] }) {
  return (
    <div className="adm-card">
      <ul className="adm-list">
        {sections.map((section) => (
          <li key={section.key}>
            <span className="adm-list-text">
              <strong>{section.label}</strong>
              <span className="adm-list-desc">{section.description}</span>
            </span>
            <Link className="adm-link" href={section.href} prefetch={false}>
              Open<span className="adm-sr-only"> {section.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A short list of handling rules or facts, each with a title and explanation. */
export function Notes({ items }: { items: Array<{ title: string; body: string }> }) {
  return (
    <div className="adm-card">
      <ul className="adm-list">
        {items.map((item) => (
          <li key={item.title}>
            <span className="adm-list-text">
              <strong>{item.title}</strong>
              <span className="adm-list-desc">{item.body}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ──────────────────────────────────────────────────────────────
   Live-data primitives (Step 3)
   ────────────────────────────────────────────────────────────── */

type AvailLike<T> = { state: "ok"; value: T; capped?: boolean; partial?: boolean } | { state: "unavailable"; reason: "not_deployed" | "error" };

export function UnavailablePill({ reason }: { reason: "not_deployed" | "error" }) {
  return reason === "not_deployed" ? <Pill>Not deployed here</Pill> : <Pill tone="amber">Unavailable</Pill>;
}

/** A real figure, or an honest state. A capped read is shown as a lower bound. */
export function Metric({
  label,
  value,
  note,
  format = (n: number) => new Intl.NumberFormat("en-GB").format(n),
}: {
  label: string;
  value: AvailLike<number>;
  note?: ReactNode;
  format?: (value: number) => string;
}) {
  return (
    <div className="adm-card" role="group" aria-label={label}>
      <div className="adm-metric-label">{label}</div>
      {value.state === "ok" ? (
        <div className="adm-metric-value adm-metric-value--live">
          {format(value.value)}
          {value.capped ? <span title="More rows exist than were read; this is a lower bound.">+</span> : null}
        </div>
      ) : (
        <>
          <div className="adm-metric-value" aria-hidden="true">
            —
          </div>
          <div className="adm-metric-note">
            <UnavailablePill reason={value.reason} />
          </div>
        </>
      )}
      {note ? <p className="adm-metric-source">{note}</p> : null}
    </div>
  );
}

const GROUP_TONE: Record<string, Tone> = {
  waiting: "neutral",
  action: "amber",
  in_flight: "violet",
  accepted: "violet",
  confirmed: "green",
  failed: "red",
  closed: "neutral",
};

export function StatusPill({ label, group }: { label: string; group: string }) {
  return (
    <Pill tone={GROUP_TONE[group] ?? "neutral"}>
      <span className="adm-dot" aria-hidden="true" />
      {label}
    </Pill>
  );
}

/** Real counts per provider status, in vocabulary order. */
export function StatusTable({
  caption,
  value,
}: {
  caption: string;
  value: AvailLike<Array<{ status: string; label: string; group: string; count: number }>>;
}) {
  if (value.state !== "ok") return <UnavailableCard reason={value.reason} what={caption} />;
  return (
    <div className="adm-card">
      <div className="adm-table-wrap">
      <table className="adm-table adm-table--data">
        <caption className="adm-sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Status</th>
            <th scope="col" className="adm-num">
              Count
            </th>
          </tr>
        </thead>
        <tbody>
          {value.value.map((row) => (
            <tr key={row.status} className={row.count === 0 ? "adm-row-muted" : undefined}>
              <td>
                <StatusPill label={row.label} group={row.group} />
              </td>
              <td className="adm-num">{new Intl.NumberFormat("en-GB").format(row.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      {value.capped ? <p className="adm-metric-source">Counts are lower bounds: more rows exist than one read returns.</p> : null}
    </div>
  );
}

export function UnavailableCard({ reason, what }: { reason: "not_deployed" | "error"; what: string }) {
  return (
    <div className="adm-card adm-empty">
      <div className="adm-empty-icon">
        <AdminIcon name="empty" />
      </div>
      <div>
        <h3>{reason === "not_deployed" ? `${what}: not deployed in this environment` : `${what}: unavailable`}</h3>
        <p>
          {reason === "not_deployed"
            ? "The tables behind this view do not exist in this database yet, so there is nothing to report. No figure is estimated."
            : "The data could not be read just now. Nothing is shown rather than a guess; reload to try again."}
        </p>
      </div>
    </div>
  );
}

/** A real data table. Cells are rendered as given; callers pass sanitized values. */
export function DataTable({ caption, columns, rows, empty }: { caption: string; columns: Array<{ label: string; numeric?: boolean }>; rows: ReactNode[][]; empty: string }) {
  return (
    <div className="adm-card">
      <div className="adm-table-wrap">
        <table className="adm-table adm-table--data">
          <caption className="adm-sr-only">{caption}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.label} scope="col" className={column.numeric ? "adm-num" : undefined}>
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="adm-empty-cell">
                  {empty}
                </td>
              </tr>
            ) : (
              rows.map((cells, index) => (
                <tr key={index}>
                  {cells.map((cell, cellIndex) => (
                    <td key={cellIndex} className={columns[cellIndex]?.numeric ? "adm-num" : undefined}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Fixed reporting-window choices, as plain links (GET only). */
export function WindowTabs({ basePath, current, windows }: { basePath: string; current: string; windows: Array<{ key: string; label: string }> }) {
  return (
    <nav className="adm-tabs" aria-label="Reporting window">
      {windows.map((window) => (
        <Link key={window.key} href={`${basePath}?window=${window.key}`} prefetch={false} aria-current={window.key === current ? "true" : undefined}>
          {window.label}
        </Link>
      ))}
    </nav>
  );
}
