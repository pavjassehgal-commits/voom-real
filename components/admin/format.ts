/** Deterministic, locale-fixed formatting for admin views (server-rendered). */

const NUMBER = new Intl.NumberFormat("en-GB");
const WHEN = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function fmtNumber(value: number): string {
  return NUMBER.format(value);
}

export function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : DAY.format(date);
}

export function fmtAgo(iso: string | null, nowMs: number): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const diff = nowMs - at;
  const future = diff < 0;
  const abs = Math.abs(diff);
  const unit =
    abs < 60_000 ? "just now" : abs < 3_600_000 ? `${Math.round(abs / 60_000)}m` : abs < 86_400_000 ? `${Math.round(abs / 3_600_000)}h` : `${Math.round(abs / 86_400_000)}d`;
  if (unit === "just now") return unit;
  return future ? `in ${unit}` : `${unit} ago`;
}

export function fmtWhen(iso: string | null, nowMs: number): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return `${WHEN.format(date)} UTC · ${fmtAgo(iso, nowMs)}`;
}

export function fmtDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

export function humanize(code: string): string {
  return code.replace(/[_:]+/g, " ").replace(/^\w/, (char) => char.toUpperCase());
}
