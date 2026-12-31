/**
 * When a piece of content is read, and what that moment allows.
 *
 * The ONE place Voom decides what day, hour and season a post is written for.
 * Weekly plans (manual and automatic), campaigns, single posts and suggested
 * words all use it, so MARA is told the same facts everywhere and the same
 * checks run before anything is saved.
 *
 * It limits timing only. What to say, and how, stays MARA's.
 *
 * Pure: no I/O and no guesses. A moment whose date Voom does not know for the
 * business's market is never offered. Markets are only places the business
 * names in its own words, never inferred from its timezone.
 */

import { marketsMentioned } from "@/lib/trends/industry";
import { accountTimezone, addDays, daysBetween, formatLocalTime, isoToLocalDate, localMinutes, weekdayIndex } from "./timezone";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
type Span = { start: string; end: string };
type Dates = (year: number, market: string | null) => Span | null;

interface Moment {
  name: string;
  /** How people write it: lower case, no apostrophes. */
  names: readonly string[];
  /** The dates in one market, or in general (null). Null when Voom does not know them. */
  dates: Dates;
  /** Days before the start when it becomes timely. */
  lead: number;
  /** Days after the end when naming it is still natural. */
  grace?: number;
  /** Countries where it is widely marked. Absent = anywhere. */
  where?: readonly string[];
  /** Countries where it is not offered. */
  notIn?: readonly string[];
  /** The date rests on the moon or a local decision and can move by a day. */
  approximate?: boolean;
  /** A day of remembrance or worship: never a sales hook. */
  respectful?: boolean;
  /** A stretch of the year, not an occasion. Too ordinary a word to police in copy. */
  season?: boolean;
}

/* ── Calendar arithmetic ──────────────────────────────────────────── */

const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
const span = (start: string, days = 1): Span => ({ start, end: addDays(start, days - 1) });
const fixed = (month: number, day: number, days = 1): Dates => (year) => span(iso(year, month, day), days);
/** The nth given weekday of a month; n = -1 is the last. */
function nth(year: number, month: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = iso(year, month, 1);
    return addDays(first, ((weekday - weekdayIndex(first) + 7) % 7) + (n - 1) * 7);
  }
  const last = iso(year, month + 1, 0);
  return addDays(last, -((weekdayIndex(last) - weekday + 7) % 7));
}
/** Western Easter Sunday (Gregorian computus). */
function easter(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return iso(year, Math.floor(n / 31), (n % 31) + 1);
}
const calendarDays = new Map<string, readonly string[]>();
/** The days of a Gregorian year that fall on a month/day of another calendar. */
function otherCalendar(calendar: string, wanted: string, year: number): readonly string[] {
  const key = `${calendar}|${wanted}|${year}`;
  const known = calendarDays.get(key);
  if (known) return known;
  const days: string[] = [];
  const format = new Intl.DateTimeFormat(`en-u-ca-${calendar}`, { timeZone: "UTC", month: "numeric", day: "numeric" });
  // A runtime without this calendar answers in another one. Then nothing is known.
  if (format.resolvedOptions().calendar === calendar) {
    for (let day = iso(year, 1, 1); day.startsWith(String(year)); day = addDays(day, 1)) {
      const parts = format.formatToParts(new Date(`${day}T00:00:00Z`));
      const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
      if (`${part("month")}/${part("day")}` === wanted) days.push(day);
    }
  }
  calendarDays.set(key, days);
  return days;
}
/** The Islamic year is shorter than the solar one, so a year can hold two; the first is enough here. */
const lunar = (calendar: string, wanted: string, days = 1): Dates => (year) => {
  const [first] = otherCalendar(calendar, wanted, year);
  return first ? span(first, days) : null;
};
/**
 * Published dates, for occasions the runtime cannot work out reliably (its
 * Chinese calendar puts 2027 a day late). Past the table the date is unknown,
 * and the occasion is simply not offered.
 */
const listed = (days: Record<number, string>, length = 1): Dates => (year) => (days[year] ? span(`${year}-${days[year]}`, length) : null);
/** A different rule per country. */
const perMarket = (rules: Record<string, Dates>): Dates => (year, market) => (market ? rules[market]?.(year, market) ?? null : null);
const each = (markets: readonly string[], rule: Dates) => Object.fromEntries(markets.map((market) => [market, rule]));

/* ── The moments ──────────────────────────────────────────────────── */

const GULF = ["AE", "SA", "QA", "KW", "BH", "OM"] as const;
const MUSLIM_HOLIDAYS = [...GULF, "EG", "TR", "PK", "ID", "MY", "SG", "IN", "GB", "NG"];
const SOUTH = ["AU", "NZ", "ZA"];
/** Places whose year does not turn on four seasons. */
const NO_SEASONS = ["SG", "MY", "ID", "TH", "PH", "VN", "NG", "KE", "BR", "IN", "PK"];
const season = (month: number): Dates => (year, market) => {
  if (!market || NO_SEASONS.includes(market)) return null;
  const start = SOUTH.includes(market) ? ((month + 5) % 12) + 1 : month;
  return { start: iso(year, start, 1), end: iso(year, start + 3, 0) };
};

const MOMENTS: readonly Moment[] = [
  // An eve is its own night: "Happy New Year" is still natural on 2 January, a New Year's Eve party is not.
  { name: "New Year's Eve", names: ["new years eve", "new year eve", "nye", "new year countdown", "new years countdown", "countdown to the new year", "countdown to midnight"], dates: fixed(12, 31), lead: 7 },
  { name: "New Year", names: ["new year", "new years", "new years day"], dates: fixed(1, 1, 4), lead: 8, grace: 25 },
  { name: "Christmas Eve", names: ["christmas eve", "xmas eve"], dates: fixed(12, 24), lead: 14, notIn: ["SA", "KW"] },
  { name: "Christmas", names: ["christmas", "christmas day", "xmas"], dates: fixed(12, 25), lead: 28, grace: 1, notIn: ["SA", "KW"] },
  { name: "Boxing Day", names: ["boxing day"], dates: fixed(12, 26), lead: 4, where: ["GB", "CA", "AU", "NZ", "ZA", "NG", "KE", "HK"] },
  { name: "Valentine's Day", names: ["valentines day", "valentines", "valentine"], dates: fixed(2, 14), lead: 16 },
  { name: "International Women's Day", names: ["womens day"], dates: fixed(3, 8), lead: 7 },
  { name: "Earth Day", names: ["earth day"], dates: fixed(4, 22), lead: 7 },
  { name: "Halloween", names: ["halloween"], dates: fixed(10, 31), lead: 30, notIn: ["SA", "KW"] },
  { name: "Black Friday", names: ["black friday"], dates: (year) => span(addDays(nth(year, 11, 4, 4), 1)), lead: 21, grace: 3 },
  { name: "Cyber Monday", names: ["cyber monday"], dates: (year) => span(addDays(nth(year, 11, 4, 4), 4)), lead: 14 },
  { name: "Good Friday", names: ["good friday"], dates: (year) => span(addDays(easter(year), -2)), lead: 5, respectful: true, notIn: ["SA", "KW"] },
  { name: "Easter", names: ["easter", "easter sunday", "easter monday"], dates: (year) => span(easter(year), 2), lead: 21, notIn: ["SA", "KW"] },
  {
    name: "Mother's Day", names: ["mothers day"], lead: 21,
    dates: perMarket({
      ...each(["US", "CA", "AU", "NZ", "IN", "ZA", "SG", "MY", "DE", "IT", "NL", "BR", "PH", "JP", "HK", "TR"], (year) => span(nth(year, 5, 0, 2))),
      ...each(["GB", "IE"], (year) => span(addDays(easter(year), -21))),
      ...each([...GULF, "EG"], fixed(3, 21)), ES: (year) => span(nth(year, 5, 0, 1)),
    }),
  },
  {
    name: "Father's Day", names: ["fathers day"], lead: 21,
    dates: perMarket({
      ...each(["US", "CA", "GB", "IE", "IN", "ZA", "SG", "MY", "FR", "NL", "PH", "JP", "HK", "TR"], (year) => span(nth(year, 6, 0, 3))),
      ...each(["AU", "NZ"], (year) => span(nth(year, 9, 0, 1))), ...each(["AE", "EG"], fixed(6, 21)),
    }),
  },
  { name: "Thanksgiving", names: ["thanksgiving", "thanksgiving day"], where: ["US", "CA"], lead: 21, dates: perMarket({ US: (year) => span(nth(year, 11, 4, 4)), CA: (year) => span(nth(year, 10, 1, 2)) }) },
  {
    name: "Labour Day", names: ["labour day", "labor day"], lead: 10,
    dates: perMarket({ ...each(["US", "CA"], (year) => span(nth(year, 9, 1, 1))), ...each(["DE", "FR", "ES", "IT", "ZA", "SG", "MY", "IN", "PK", "BR", "MX", "TR"], fixed(5, 1)) }),
  },
  { name: "Ramadan", names: ["ramadan", "ramadhan"], dates: lunar("islamic-umalqura", "9/1", 30), lead: 14, where: MUSLIM_HOLIDAYS, approximate: true },
  { name: "Eid al-Fitr", names: ["eid", "eid al-fitr", "eid al fitr", "eid ul fitr"], dates: lunar("islamic-umalqura", "10/1", 3), lead: 12, grace: 2, where: MUSLIM_HOLIDAYS, approximate: true },
  { name: "Eid al-Adha", names: ["eid", "eid al-adha", "eid al adha", "eid ul adha"], dates: lunar("islamic-umalqura", "12/10", 4), lead: 12, grace: 2, where: MUSLIM_HOLIDAYS, approximate: true },
  { name: "Islamic New Year", names: ["islamic new year", "hijri new year"], dates: lunar("islamic-umalqura", "1/1"), lead: 5, where: MUSLIM_HOLIDAYS, approximate: true, respectful: true },
  { name: "Mawlid", names: ["mawlid", "milad un nabi"], dates: lunar("islamic-umalqura", "3/12"), lead: 5, where: MUSLIM_HOLIDAYS, approximate: true, respectful: true },
  { name: "Lunar New Year", names: ["lunar new year", "chinese new year"], dates: listed({ 2026: "02-17", 2027: "02-06", 2028: "01-26", 2029: "02-13", 2030: "02-03" }, 15), lead: 16, where: ["SG", "MY", "HK", "VN", "ID", "PH", "TH", "US", "CA", "GB", "AU", "NZ"] },
  { name: "Hanukkah", names: ["hanukkah", "chanukah"], dates: lunar("hebrew", "3/25", 8), lead: 14, where: ["US", "CA", "GB", "FR", "AU", "ZA"] },
  { name: "Diwali", names: ["diwali", "deepavali"], dates: listed({ 2026: "11-08", 2027: "10-29", 2028: "10-17", 2029: "11-05" }), lead: 24, grace: 2, where: ["IN", "AE", "SG", "MY", "GB", "US", "CA", "AU", "NZ", "ZA"], approximate: true },
  { name: "Holi", names: ["holi"], dates: listed({ 2027: "03-22", 2028: "03-11", 2029: "03-01" }), lead: 14, grace: 1, where: ["IN", "AE", "GB"], approximate: true },
  { name: "UAE Commemoration Day", names: ["commemoration day"], dates: fixed(11, 30), lead: 3, where: ["AE"], respectful: true },
  {
    name: "National Day", names: ["national day", "uae national day", "saudi national day", "eid al etihad"], lead: 14,
    dates: perMarket({ AE: fixed(12, 2, 2), SA: fixed(9, 23), QA: fixed(12, 18), BH: fixed(12, 16, 2), OM: fixed(11, 20, 2), KW: fixed(2, 25, 2), SG: fixed(8, 9), MY: fixed(8, 31) }),
  },
  { name: "Independence Day", names: ["independence day", "fourth of july", "4th of july"], lead: 14, dates: perMarket({ US: fixed(7, 4), IN: fixed(8, 15), PK: fixed(8, 14), ID: fixed(8, 17), PH: fixed(6, 12) }) },
  { name: "Republic Day", names: ["republic day"], lead: 7, dates: perMarket({ IN: fixed(1, 26), TR: fixed(10, 29) }) },
  { name: "Canada Day", names: ["canada day"], dates: fixed(7, 1), lead: 10, where: ["CA"] },
  {
    name: "Back to school", names: ["back to school"], lead: 0, season: true,
    dates: perMarket({ US: (year) => ({ start: iso(year, 7, 20), end: iso(year, 9, 10) }), ...each(["CA", "GB", "IE", "AE"], (year) => ({ start: iso(year, 8, 5), end: iso(year, 9, 10) })), ...each(["AU", "NZ", "ZA"], (year) => ({ start: iso(year, 1, 8), end: iso(year, 2, 8) })) }),
  },
  { name: "Bank holiday", names: ["bank holiday"], dates: () => null, lead: 0, season: true },
  { name: "Spring", names: ["spring"], dates: season(3), lead: 7, season: true },
  { name: "Summer", names: ["summer"], dates: season(6), lead: 7, season: true },
  { name: "Autumn", names: ["autumn"], dates: season(9), lead: 7, season: true },
  { name: "Winter", names: ["winter"], dates: season(12), lead: 7, season: true },
];

/** Lower case, hashtags opened up ("#BoxingDay" → "boxing day"), no apostrophes or punctuation. */
function plain(text: string): string {
  return text.normalize("NFKC").replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").toLowerCase()
    .replace(/['’`]/g, "").replace(/[^\p{L}\p{N}-]+/gu, " ").replace(/\s+/g, " ").trim();
}
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Longest first, so "Chinese New Year" is never also read as "New Year". */
const NAMES = [...new Set(MOMENTS.flatMap((moment) => moment.names))].sort((a, b) => b.length - a.length)
  .map((name) => ({ name, moments: MOMENTS.filter((moment) => moment.names.includes(name)), pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${escape(name)}${name.includes(" ") ? `|${escape(name.replace(/ /g, ""))}` : ""})(?![\\p{L}\\p{N}])`, "gu") }));

/** Each occasion a text names. "Eid" alone can be either one, so a name carries every moment it may mean. */
const occasionsIn = (text: string) => readOccasions(text).found;
function readOccasions(text: string): { found: { name: string; moments: readonly Moment[] }[]; rest: string } {
  let left = plain(text);
  const found: { name: string; moments: readonly Moment[] }[] = [];
  for (const { name, moments, pattern } of NAMES) {
    const next = left.replace(pattern, "|");
    if (next === left) continue;
    left = next;
    found.push({ name, moments });
  }
  return { found, rest: left };
}

/** Every span near a date, for the given countries. */
function spansNear(moment: Moment, date: string, markets: readonly string[]): Span[] {
  const year = Number(date.slice(0, 4));
  const out = new Map<string, Span>();
  for (const market of markets.length ? markets : [null]) {
    for (const y of [year - 1, year, year + 1]) {
      const found = moment.dates(y, market);
      if (found) out.set(`${found.start}|${found.end}`, found);
    }
  }
  return [...out.values()].sort((a, b) => a.start.localeCompare(b.start));
}
const marketsFor = (moment: Moment, markets: readonly string[]) => markets.filter((market) => (!moment.where || moment.where.includes(market)) && !moment.notIn?.includes(market));
/** The coming or current span when this moment is timely, and at home, for a post on this date. */
function timely(moment: Moment, date: string, markets: readonly string[]): Span | null {
  const fits = marketsFor(moment, markets);
  if (markets.length ? !fits.length : moment.where) return null;
  return spansNear(moment, date, fits).find((item) => date <= item.end && daysBetween(date, item.start) <= moment.lead) ?? null;
}

/* ── What MARA is told ────────────────────────────────────────────── */

export type PartOfDay = "morning" | "afternoon" | "evening" | "night";
export interface PublicationTime { date: string; weekday: string; localTime: string; partOfDay: PartOfDay; timezone: string }
export interface SeasonalCalendar {
  upcoming: { name: string; starts: string; ends: string; daysAway: number; approximate?: true; respectful?: true }[];
  alreadyPassed: string[];
}
export interface PublicationContext { scheduledFor: PublicationTime | null; today?: { date: string; weekday: string; timezone: string }; seasonalCalendar: SeasonalCalendar }

/** The countries a business names in its own words. */
export const businessMarkets = (...words: (string | null | undefined)[]): string[] => marketsMentioned(...words).map((market) => market.country);
export const weekdayName = (date: string): string => WEEKDAYS[weekdayIndex(date)];
function partOfDay(minutes: number): PartOfDay {
  return minutes < 300 ? "night" : minutes < 720 ? "morning" : minutes < 1020 ? "afternoon" : minutes < 1260 ? "evening" : "night";
}
export function publicationTime(publishAt: string, timeZone?: string | null): PublicationTime {
  const timezone = accountTimezone(timeZone), date = isoToLocalDate(publishAt, timezone);
  return { date, weekday: weekdayName(date), localTime: formatLocalTime(publishAt, timezone), partOfDay: partOfDay(localMinutes(new Date(publishAt), timezone)), timezone };
}
export function seasonalCalendar(date: string, markets: readonly string[]): SeasonalCalendar {
  const upcoming: SeasonalCalendar["upcoming"] = [], alreadyPassed: string[] = [];
  for (const moment of MOMENTS) {
    if (moment.season) continue;
    const next = timely(moment, date, markets);
    if (next) {
      upcoming.push({
        name: moment.name, starts: next.start, ends: next.end, daysAway: Math.max(0, daysBetween(date, next.start)),
        ...(moment.approximate ? { approximate: true as const } : {}), ...(moment.respectful ? { respectful: true as const } : {}),
      });
    } else if (spansNear(moment, date, markets).some((item) => item.end < date && daysBetween(item.end, date) <= 45)) alreadyPassed.push(moment.name);
  }
  upcoming.sort((a, b) => a.daysAway - b.daysAway || a.name.localeCompare(b.name));
  return { upcoming: upcoming.slice(0, 6), alreadyPassed: alreadyPassed.slice(0, 10) };
}
/** For writing outside a fixed slot, where a date may not be chosen yet. */
export function publicationContext(input: { publishAt?: string | null; now: Date; timeZone?: string | null; markets: readonly string[] }): PublicationContext {
  const timezone = accountTimezone(input.timeZone), today = isoToLocalDate(input.now.toISOString(), timezone);
  const set = input.publishAt && Number.isFinite(Date.parse(input.publishAt)) ? publicationTime(input.publishAt, timezone) : null;
  return { scheduledFor: set, ...(set ? {} : { today: { date: today, weekday: weekdayName(today), timezone } }), seasonalCalendar: seasonalCalendar(set?.date ?? today, input.markets) };
}

export const PUBLICATION_RULES = [
  "scheduledFor is when people will read this, in the business's own timezone. Write for that day and hour, not for the day you are writing.",
  "Name a weekday, or say today, tonight, this weekend or a greeting such as good morning, only when it is true at scheduledFor. When unsure, leave it out.",
  "seasonalCalendar.upcoming lists occasions close to that date that suit the business's market. They are optional: use one only when it honestly fits this business and its audience, and do not build every item around the same one. An idea with no occasion is just as welcome.",
  "Never present an occasion in seasonalCalendar.alreadyPassed, or any other occasion that is over by scheduledFor, as current or still to come.",
  "Do not tie the content to a holiday that this business's market does not mark, unless the owner's own words ask for it.",
  "For an occasion marked approximate, never state its exact date. For one marked respectful, never sell, joke or make an offer around it.",
  "These rules limit timing only. The idea, angle, humour, style and format are yours.",
] as const;
const UNDATED_RULE = "When scheduledFor is null no date has been chosen: write words that stay true on any day in the coming weeks, unless the owner's own words name an occasion or a day.";

export function withPublicationRules(prompt: string, options: { mayBeUndated?: boolean } = {}): string {
  return `${prompt}\n\nPUBLICATION TIMING\n${[...PUBLICATION_RULES, ...(options.mayBeUndated ? [UNDATED_RULE] : [])].map((rule) => `- ${rule}`).join("\n")}`;
}

/* ── Which trends still make sense on that day ────────────────────── */

/** Longest a measured attention spike stays usable. */
const ATTENTION_DAYS = 10;
/** A dated event Voom has no dates for ("2026 … Grand Prix") may be over within days. */
const UNDATED_EVENT_DAYS = 4;
/** A public holiday further away than this is not yet "coming up". */
const HOLIDAY_LEAD_DAYS = 21;

/**
 * Whether a trend is still true, and at home, on the day a post goes out.
 * `reviewed` contexts were checked by a person, who chose how early to start.
 */
export function trendFitsPublication(
  trend: { topic: string; eventWindow: Span | null; observedAt: string },
  post: { date: string; publishAt: string; markets: readonly string[]; reviewed?: boolean },
): boolean {
  if (trend.eventWindow) {
    if (post.date > trend.eventWindow.end) return false;
    if (post.reviewed) return true;
  }
  const words = plain(trend.topic);
  for (const { name, moments } of occasionsIn(trend.topic)) {
    // "Spring roll" is food, not a season: seasons count only when they are the whole topic.
    if (moments.every((moment) => moment.season) && words.replace(/\b\d{4}\b/g, "").trim() !== name) continue;
    if (trend.eventWindow) {
      if (daysBetween(post.date, trend.eventWindow.start) > Math.max(...moments.map((moment) => moment.lead))) return false;
    } else if (!moments.some((moment) => timely(moment, post.date, post.markets))) return false;
  }
  if (trend.eventWindow) return daysBetween(post.date, trend.eventWindow.start) <= HOLIDAY_LEAD_DAYS || occasionsIn(trend.topic).length > 0;
  const age = (Date.parse(post.publishAt) - Date.parse(trend.observedAt)) / 86_400_000;
  const edition = /\b(20\d{2})\b/.exec(trend.topic)?.[1];
  if (edition && Number(edition) < Number(post.date.slice(0, 4))) return false;
  return Number.isFinite(age) && age <= (edition ? UNDATED_EVENT_DAYS : ATTENTION_DAYS);
}

/* ── Checking what was written ────────────────────────────────────── */

export interface TimingProblem {
  kind: "past_occasion" | "wrong_weekday" | "wrong_time_of_day";
  /** Said in words MARA can act on. */
  problem: string;
  /** Untrue on the day. A greeting at an odd hour is only awkward. */
  untrue: boolean;
}
export interface TimingCheck { date: string; publishAt: string; timeZone: string; markets: readonly string[]; /** What the owner wrote. An occasion or greeting they asked for is theirs to use. */ ownerWords: string }

/** Copy that already looks back ("after the Christmas rush") is right about the date. */
const LOOKING_BACK = /\b(?:after|since|over|past|last (?:week|month|year|night)|leftovers?|recover\w*|was|were|next (?:year|time|christmas|one)|behind|detox|survived|ended)\b|\bpost-/;
const MORNING = /\b(?:good morning|rise and shine|start your (?:day|morning)|this morning|morning (?:vibes|mood|motivation))\b/;
const NIGHT = /\b(?:good evening|good night|goodnight|end your day)\b/;
const COUNTDOWN = /\bcount(?:s|ing|ed)?[ -]?downs?\b/;
/** Days into January when a countdown beside "New Year" can only mean the night that has gone. */
const COUNTDOWN_OVER_DAYS = 10;
const DAY_NAMES = WEEKDAYS.map((day) => day.toLowerCase());

function problemsIn(sentence: string, check: TimingCheck, hashtag: boolean): TimingProblem[] {
  const words = plain(sentence), out: TimingProblem[] = [], owner = plain(check.ownerWords);
  if (!words) return out;
  if (hashtag || !LOOKING_BACK.test(words)) {
    const asked = new Set(occasionsIn(check.ownerWords).map((item) => item.name));
    for (const { name, moments } of occasionsIn(sentence)) {
      if (asked.has(name) || moments.some((moment) => moment.season || asked.has(plain(moment.name)))) continue;
      const near = moments.flatMap((moment) => spansNear(moment, check.date, check.markets).map((item) => ({ ...item, grace: moment.grace ?? 0 })));
      const over = near.some((item) => item.end < check.date && daysBetween(item.end, check.date) <= 120);
      const current = near.some((item) => daysBetween(check.date, item.start) <= 75 && daysBetween(item.end, check.date) <= item.grace);
      if (over && !current) out.push({ kind: "past_occasion", untrue: true, problem: `${moments[0].name} is over by ${check.date}.` });
    }
  }
  const today = weekdayName(check.date).toLowerCase();
  // "Black Friday" and "Easter Monday" are occasions, not claims about the day.
  const { rest } = readOccasions(sentence);
  for (const day of DAY_NAMES) {
    if (day === today || !rest.includes(day)) continue;
    const claim = hashtag
      ? new RegExp(day)
      : new RegExp(`\\b(?:happy|its|it is|today is|start your) ${day}\\b|\\b${day}s are (?:for|made)\\b|\\b${day} (?:vibes|mood|motivation|feels|energy)\\b`);
    if (claim.test(rest) && !new RegExp(`\\b${day}s?\\b`).test(owner)) out.push({ kind: "wrong_weekday", untrue: true, problem: `It speaks as if it were ${day[0].toUpperCase()}${day.slice(1)}, but it goes out on a ${weekdayName(check.date)}.` });
  }
  const { partOfDay: part, localTime } = publicationTime(check.publishAt, check.timeZone);
  const odd = part === "morning" ? NIGHT.exec(words) : part === "evening" || (part === "night" && localMinutes(new Date(check.publishAt), check.timeZone) >= 1020) ? MORNING.exec(words) : null;
  if (odd && !/\btomorrow\b/.test(words) && !owner.includes(odd[0])) out.push({ kind: "wrong_time_of_day", untrue: false, problem: `"${odd[0]}" does not suit ${localTime}.` });
  return out;
}

/** Everything in these texts that would be untrue, or odd, when the post goes out. */
export function timingProblems(texts: readonly (string | null | undefined)[], check: TimingCheck): TimingProblem[] {
  const found = new Map<string, TimingProblem>();
  for (const text of texts) {
    if (!text) continue;
    for (const tag of text.match(/#[\p{L}\p{N}_]+/gu) ?? []) for (const item of problemsIn(tag, check, true)) found.set(item.problem, item);
    for (const sentence of text.replace(/#[\p{L}\p{N}_]+/gu, " ").split(/(?<=[.!?…])\s+|\n+/)) for (const item of problemsIn(sentence, check, false)) found.set(item.problem, item);
  }
  // The occasion and its countdown are often sentences apart, so this one reads the whole post.
  const whole = texts.filter(Boolean).join("\n"), names = (text: string) => occasionsIn(text).some(({ moments }) => moments.some((moment) => moment.name.startsWith("New Year")));
  if (check.date.slice(5) <= `01-${COUNTDOWN_OVER_DAYS}` && COUNTDOWN.test(plain(whole)) && names(whole) && !COUNTDOWN.test(plain(check.ownerWords)) && !names(check.ownerWords)) {
    const problem = `New Year's Eve and its countdown are over by ${check.date}.`;
    found.set(problem, { kind: "past_occasion", untrue: true, problem });
  }
  return [...found.values()];
}

/** A mistimed hashtag is simply left out, so it never costs another request. */
export const withoutMistimedTags = (tags: readonly string[], check: TimingCheck): string[] => tags.filter((tag) => !problemsIn(tag, check, true).length);
export const withoutMistimedInlineTags = (text: string, check: TimingCheck): string =>
  text.replace(/[ \t]*#[\p{L}\p{N}_]+/gu, (tag) => (problemsIn(tag, check, true).length ? "" : tag));

/** Automatic emails go out on a day nobody knows yet, so they may not name an occasion or claim a day. */
export function namesAnOccasion(texts: readonly string[], ownerWords: string): boolean {
  const asked = new Set(occasionsIn(ownerWords).map((item) => item.name));
  return texts.some((text) => occasionsIn(text).some(({ name, moments }) => !asked.has(name) && moments.some((moment) => !moment.season))
    || new RegExp(`\\b(?:happy|its|it is|today is) (?:${DAY_NAMES.join("|")})\\b`).test(plain(text)));
}
