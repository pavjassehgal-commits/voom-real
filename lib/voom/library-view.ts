/**
 * Track A8b — one Library (blueprint: "Library holds Calendar and Content").
 *
 * Pure vocabulary for the unified Library: which view a URL asks for, the
 * canonical links to each view, and the one date/time label both views agree
 * on. No server imports, so it is unit tested directly and shared by the
 * server page, the client list and the shell navigation.
 */
import { DEFAULT_TIMEZONE, localDate } from "./timezone.ts";

export type LibraryView = "content" | "calendar";

export const LIBRARY_PATH = "/app/library";

export const LIBRARY_VIEWS: readonly { id: LibraryView; label: string }[] = [
  { id: "content", label: "Content" },
  { id: "calendar", label: "Calendar" },
];

/** Anything other than an explicit `calendar` is the content list (fail closed to the safe default). */
export function libraryView(param: unknown): LibraryView {
  const value = Array.isArray(param) ? param[0] : param;
  return value === "calendar" ? "calendar" : "content";
}

/**
 * Track A cleanup: the one internal link to the Calendar. Ordinary navigation
 * goes straight to the Library's Calendar view; the legacy `/app/calendar`
 * route stays working for old bookmarks and external links.
 */
export const LIBRARY_CALENDAR_HREF = `${LIBRARY_PATH}?view=calendar`;

/** A post's own detail page (owner-scoped on the server; anyone else gets a 404). */
export function contentDetailHref(id: string): string {
  return `/app/content/${encodeURIComponent(id)}`;
}

/** The one canonical link for each Library view. */
export function libraryHref(view: LibraryView): string {
  return view === "calendar" ? LIBRARY_CALENDAR_HREF : LIBRARY_PATH;
}

/**
 * The list's date/time label, in the business timezone the Calendar uses, so
 * the same post never shows two different times in one Library.
 */
export function libraryWhenLabel(
  scheduledAt: string | null,
  isDraft: boolean,
  timeZone: string = DEFAULT_TIMEZONE,
  now: Date = new Date(),
): string {
  if (!scheduledAt) return isDraft ? "No time set" : "—";
  const date = new Date(scheduledAt);
  if (!Number.isFinite(date.getTime())) return "—";
  const sameDay = localDate(date, timeZone) === localDate(now, timeZone);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" }).format(date);
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(date);
  return `${sameDay ? "Today · " : ""}${day} · ${time}`;
}

/**
 * Detail-page timestamp, e.g. "Thu 10 Dec, 2:30 pm", in the business timezone.
 * Same wording the detail page always used; only the zone is now explicit
 * (it previously used the server's zone, UTC on Vercel).
 */
export function libraryDetailWhen(iso: string, timeZone: string = DEFAULT_TIMEZONE): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

/** Clock time only, e.g. "2:30 PM", in the business timezone (matches the Library label). */
export function libraryClockTime(iso: string | null, timeZone: string = DEFAULT_TIMEZONE): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(date);
}

/** Human form of an IANA zone for the "times in …" note. */
export function timeZoneLabel(timeZone: string): string {
  return timeZone.replace(/_/g, " ");
}
