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
type Dates = ((year: number, market: string | null) => Span | readonly Span[] | null) & { markets?: readonly string[] };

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
  /** Days before the start when wishing people a happy one is natural. Default 3. */
  greet?: number;
  /** Celebrated from the evening before. */
  eve?: boolean;
  /** Its own hours are a countdown. */
  countsDown?: boolean;
  /** Known so that claims can be checked, but not suggested to MARA. */
  checkOnly?: boolean;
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
  // The Hebrew calendar answers with month names whatever it is asked for.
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
/** The Islamic year is shorter than the solar one, so one solar year can hold two (Ramadan in January and December 2030). */
const lunar = (calendar: string, wanted: string, days = 1): Dates => (year) => otherCalendar(calendar, wanted, year).map((day) => span(day, days));
/**
 * Published dates, for occasions the runtime cannot work out reliably (its
 * Chinese calendar puts 2027 a day late). Past the table the date is unknown,
 * and the occasion is simply not offered.
 */
const listed = (days: Record<number, string>, length = 1): Dates => (year) => (days[year] ? span(`${year}-${days[year]}`, length) : null);
/** A different rule per country. */
const perMarket = (rules: Record<string, Dates>): Dates => Object.assign((year: number, market: string | null) => (market ? rules[market]?.(year, market) ?? null : null), { markets: Object.keys(rules) });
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
  { name: "New Year's Eve", names: ["new years eve", "new year eve", "nye"], dates: fixed(12, 31), lead: 7, countsDown: true },
  { name: "New Year", names: ["new year", "new years", "new years day"], dates: fixed(1, 1, 4), lead: 8, grace: 25, greet: 35, eve: true },
  { name: "Christmas Eve", names: ["christmas eve", "xmas eve"], dates: fixed(12, 24), lead: 14, notIn: ["SA", "KW"] },
  { name: "Christmas", names: ["christmas", "christmas day", "xmas"], dates: fixed(12, 25), lead: 28, grace: 1, greet: 28, eve: true, notIn: ["SA", "KW"] },
  { name: "Boxing Day", names: ["boxing day"], dates: fixed(12, 26), lead: 4, where: ["GB", "CA", "AU", "NZ", "ZA", "NG", "KE", "HK"] },
  { name: "Valentine's Day", names: ["valentines day", "valentines", "valentine"], dates: fixed(2, 14), lead: 16 },
  { name: "International Women's Day", names: ["international womens day", "womens day"], dates: fixed(3, 8), lead: 7 },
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
  { name: "Hanukkah", names: ["hanukkah", "chanukah"], dates: lunar("hebrew", "Kislev/25", 8), lead: 14, where: ["US", "CA", "GB", "FR", "AU", "ZA"] },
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
  // Known so a claim about them can be checked. MARA is not nudged towards them.
  { name: "St Patrick's Day", names: ["st patricks day", "saint patricks day", "st paddys day", "paddys day"], dates: fixed(3, 17), lead: 14, checkOnly: true },
  { name: "Australia Day", names: ["australia day"], dates: fixed(1, 26), lead: 7, where: ["AU"], checkOnly: true },
  { name: "Anzac Day", names: ["anzac day"], dates: fixed(4, 25), lead: 5, where: ["AU", "NZ"], respectful: true, checkOnly: true },
  { name: "Cinco de Mayo", names: ["cinco de mayo"], dates: fixed(5, 5), lead: 7, checkOnly: true },
  { name: "Juneteenth", names: ["juneteenth"], dates: fixed(6, 19), lead: 5, where: ["US"], respectful: true, checkOnly: true },
  { name: "Bastille Day", names: ["bastille day"], dates: fixed(7, 14), lead: 7, checkOnly: true },
  { name: "Bonfire Night", names: ["bonfire night", "guy fawkes night"], dates: fixed(11, 5), lead: 10, where: ["GB"], checkOnly: true },
  { name: "Remembrance Day", names: ["remembrance day", "armistice day", "veterans day"], dates: fixed(11, 11), lead: 5, respectful: true, checkOnly: true },
  { name: "Singles' Day", names: ["singles day"], dates: fixed(11, 11), lead: 10, checkOnly: true },
  { name: "Memorial Day", names: ["memorial day"], dates: (year) => span(nth(year, 5, 1, -1)), lead: 7, where: ["US"], respectful: true, checkOnly: true },
  { name: "Presidents' Day", names: ["presidents day"], dates: (year) => span(nth(year, 2, 1, 3)), lead: 7, where: ["US"], checkOnly: true },
  // Voom has no dates for these, so nothing may claim they are here, near or counted down to.
  ...["Songkran", "Oktoberfest", "Mardi Gras", "Passover", "Rosh Hashanah", "Yom Kippur", "Nowruz", "Vesak", "Mid-Autumn Festival", "Onam", "Pongal", "Navratri", "Raksha Bandhan", "Ashura", "Laylat al-Qadr", "Isra and Miraj", "Orthodox Christmas", "Orthodox Easter"]
    .map((name): Moment => ({ name, names: [...new Set([name.toLowerCase(), name.toLowerCase().replace(/-/g, " ")])], dates: () => null, lead: 0, checkOnly: true })),
  { name: "Bank holiday", names: ["bank holiday"], dates: () => null, lead: 0, season: true },
  { name: "Spring", names: ["spring"], dates: season(3), lead: 7, season: true },
  { name: "Summer", names: ["summer"], dates: season(6), lead: 7, season: true },
  { name: "Autumn", names: ["autumn"], dates: season(9), lead: 7, season: true },
  { name: "Winter", names: ["winter"], dates: season(12), lead: 7, season: true },
];

/** Every occasion Voom knows, for tests that must cover them all. */
export const OCCASION_NAMES: readonly string[] = MOMENTS.map((moment) => moment.name);

/** Lower case, hashtags opened up ("#BoxingDay" → "boxing day"), no apostrophes or punctuation. */
function plain(text: string): string {
  return text.normalize("NFKC").replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").replace(/(\p{L})(\p{N})/gu, "$1 $2").toLowerCase()
    .replace(/['’`]/g, "").replace(/[^\p{L}\p{N}-]+/gu, " ").replace(/\s+/g, " ").trim();
}
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Longest first, so "Chinese New Year" is never also read as "New Year". */
const NAMES = [...new Set(MOMENTS.flatMap((moment) => moment.names))].sort((a, b) => b.length - a.length)
  .map((name) => ({ name, moments: MOMENTS.filter((moment) => moment.names.includes(name)), pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${escape(name)}${name.includes(" ") ? `|${escape(name.replace(/ /g, ""))}` : ""})(?![\\p{L}\\p{N}])`, "gu") }));

/** Each occasion a text names. "Eid" alone can be either one, so a name carries every moment it may mean. */
const occasionsIn = (text: string) => readOccasions(text).found;
interface Named { name: string; moments: readonly Moment[]; /** The sentence with this occasion as "§" and any other as "|". */ around: string }
/** A private character per occasion found, so what surrounds each one can be read on its own. */
const MARK = 0xe000, MARKS = /[\ue000-\uf8ff]/g;
function readOccasions(text: string, hashtag = false): { found: Named[]; rest: string } {
  let left = plain(text);
  const found: { name: string; moments: readonly Moment[] }[] = [];
  const take = (item: { name: string; moments: readonly Moment[] }, next: string) => { left = next; found.push({ name: item.name, moments: item.moments }); };
  for (const item of NAMES) {
    const next = left.replace(item.pattern, String.fromCharCode(MARK + found.length));
    if (next !== left) take(item, next);
  }
  // "#boxingdaysale" and "#merrychristmas" have no capitals to split on.
  if (hashtag && !found.length) {
    const squeezed = left.replace(/ /g, "");
    const item = NAMES.find(({ name }) => { const short = name.replace(/[ -]/g, ""); return short.length >= (name.includes(" ") ? 7 : 8) && (squeezed.startsWith(short) || squeezed.endsWith(short)); });
    if (item) take(item, squeezed.replace(item.name.replace(/[ -]/g, ""), ` ${String.fromCharCode(MARK)} `).trim());
  }
  return {
    found: found.map((item, index) => ({ ...item, around: left.replace(MARKS, (mark) => (mark.charCodeAt(0) === MARK + index ? "§" : "|")) })),
    rest: left.replace(MARKS, "|"),
  };
}

/** Every span near a date, for the given countries. */
function spansNear(moment: Moment, date: string, markets: readonly string[]): Span[] {
  const year = Number(date.slice(0, 4));
  const out = new Map<string, Span>();
  for (const market of markets.length ? markets : [null]) {
    for (const y of [year - 1, year, year + 1]) {
      const found = moment.dates(y, market);
      for (const item of found ? ("start" in found ? [found] : found) : []) out.set(`${item.start}|${item.end}`, item);
    }
  }
  return [...out.values()].sort((a, b) => a.start.localeCompare(b.start));
}
/** Beyond this, a date Voom has says nothing about the occasion people mean. */
const DATE_REACH_DAYS = 200;
/** The dates that can decide a claim: the business's own, else anywhere the occasion has one. Empty = unknown. */
function decidingSpans(moment: Moment, date: string, markets: readonly string[]): Span[] {
  const inReach = (items: Span[]) => items.filter((item) => daysBetween(item.end, date) <= DATE_REACH_DAYS && daysBetween(date, item.start) <= DATE_REACH_DAYS);
  const own = inReach(spansNear(moment, date, markets));
  return own.length || !moment.dates.markets ? own : inReach(spansNear(moment, date, moment.dates.markets));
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
    if (moment.season || moment.checkOnly) continue;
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
  "An occasion or named day that is not in seasonalCalendar has no date Voom can confirm: never say it is here, near or counting down, unless the owner's own words do.",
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
  kind: "past_occasion" | "wrong_moment" | "unconfirmed_date" | "wrong_market" | "respectful_occasion" | "wrong_date" | "wrong_weekday" | "wrong_time_of_day";
  /** Said in words MARA, or the owner, can act on. */
  problem: string;
  /** Untrue on the day. Otherwise only awkward: worth one rewrite, never worth losing the draft. */
  untrue: boolean;
}
export interface TimingCheck {
  date: string; publishAt: string; timeZone: string; markets: readonly string[];
  /** What the owner wrote. An occasion, date or greeting they asked for is theirs to use. */
  ownerWords: string;
  /** A trend already matched to this date by evidence, so naming it is confirmed. */
  confirmedTopic?: string;
}

/*
 * What a sentence can claim about an occasion ("§"). Each claim is compared
 * with the calendar, so a new occasion needs dates and never new rules. A
 * sentence that only names one is left alone unless that occasion is over.
 */
const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const COUNT = `(\\d{1,3}|${NUMBER_WORDS.join("|")})`;
const LOOSE = "(?:the|a|an|all|that|this|your|our|long|busy|big|whole|lovely)";
/** Looks back at it, or is not about this one ("every Christmas", "feels like Christmas", "next Christmas"). */
const ELSEWHEN = new RegExp(`(?:\\b(?:after|since|past|last|next|following|post|belated|every|each|like|survived?|missed|celebrated|remember(?:ing)?|(?:recover\\w*|detox|back) from)|\\bpost-) ?(?:${LOOSE} ){0,3}§|\\bevery \\p{L}+ (?:is|feels)(?: like)? §|§(?: \\p{L}+){0,3} (?:(?:is|are|now|all|officially|finally) over|behind (?:us|you)|was|were|leftovers?|hangover|recovery|detox|ended|is done|is gone)\\b|§ next year\\b`, "u");
const DAYS_LEFT = [new RegExp(`\\b${COUNT}(?: more)? (?:days?|sleeps?)(?: to go| left)? (?:until|till|til|to|before|away from)(?: \\p{L}+)? ?§`, "u"), new RegExp(`§ is(?: only| just)? ${COUNT} (?:days?|sleeps?) away`, "u")];
const IS_TOMORROW = /\btomorrow(?: is|s)? §|§ (?:is )?tomorrow\b/;
const IS_TODAY = /\b(?:today|tonight)(?: is|s) §|§ is today\b|\b(?:celebrat\w*|party|partying)(?: \p{L}+){0,3} §(?: (?!book|order|reserv|shop|buy|early|call|message)\p{L}+){0,3} (?:today|tonight)\b/u;
const IS_NEAR = /§(?: \p{L}+){0,2} (?:almost|nearly) here\b|§(?: is)?(?: just)? (?:coming|around the corner|approaching|on its way)\b|\bcount(?:s|ing)? ?downs?(?: is on)? (?:to|until|till)(?: the)? §/u;
const GREETING = /\b(?:happy|merry|blessed|joyous)(?: (?:early|and|a|the)){0,2} §|§ (?:mubarak|kareem|mabrouk|greetings)\b|§ (?:is|has)(?: finally| officially)? (?:here|arrived)\b|\bits(?: finally| officially)? §/;
const EARLY = /\bearly §/;
/** Selling, as opposed to serving or gathering. */
const SELLING = /\b(?:sales?|discounts?|\d+ (?:percent )?off|deals?|promo\w*|bogo|(?:special|exclusive|limited) offers?)\b/;
/** Days a plain mention of something finished stays wrong. Later in the year it is just a word. */
const JUST_OVER_DAYS = 120;
/** Naming one that is this close is about the next one. */
const COMING_UP_DAYS = 75;
/** How far a season's first or last days stretch. No two calendars agree on them. */
const SEASON_EDGE_DAYS = 21;

function occasionClaim(moment: Moment, around: string, check: TimingCheck): Omit<TimingProblem, "problem"> & { problem: string } | null {
  if (ELSEWHEN.test(around)) return null;
  const { date } = check, slack = moment.approximate ? 1 : 0, spans = decidingSpans(moment, date, check.markets);
  const counted = DAYS_LEFT.map((pattern) => pattern.exec(around)?.[1]).find(Boolean);
  const claims = Boolean(counted) || [IS_TOMORROW, IS_TODAY, IS_NEAR, GREETING].some((pattern) => pattern.test(around));
  if (moment.season) {
    if (!GREETING.test(around) || !spans.length || spans.some((item) => date >= addDays(item.start, -SEASON_EDGE_DAYS) && date <= addDays(item.end, SEASON_EDGE_DAYS))) return null;
    return { kind: "wrong_moment", untrue: true, problem: `It is not ${moment.name.toLowerCase()} on ${date} where this business is.` };
  }
  if (!spans.length) return claims ? { kind: "unconfirmed_date", untrue: true, problem: `Voom cannot confirm when ${moment.name} is, so do not say it is here, near or counting down.` } : null;
  const wrong = (problem: string): TimingProblem => ({ kind: "wrong_moment", untrue: true, problem });
  const next = spans.filter((item) => item.start >= date).map((item) => daysBetween(date, item.start)).sort((a, b) => a - b)[0];
  const within = (before: number, after: number) => spans.some((item) => date >= addDays(item.start, -before - slack) && date <= addDays(item.end, after + slack));
  const year = /§ (20\d\d)\b/.exec(around)?.[1];
  if (year && !spans.some((item) => addDays(item.end, moment.grace ?? 0) >= date && item.start.startsWith(year)) && !spansNear(moment, date, check.markets).some((item) => item.start > date && item.start.startsWith(year))) return wrong(`${moment.name} ${year} is the wrong year for a post on ${date}.`);
  if (counted) {
    const days = NUMBER_WORDS.includes(counted) ? NUMBER_WORDS.indexOf(counted) : Number(counted);
    if (next === undefined || Math.abs(next - days) > slack) return wrong(next === undefined || next > COMING_UP_DAYS + days ? `${moment.name} is not ${days} days away on ${date}.` : `On ${date}, ${moment.name} is ${next} days away, not ${days}.`);
  }
  if (IS_TOMORROW.test(around) && (next === undefined || Math.abs(next - 1) > slack)) return wrong(`${moment.name} is not the day after ${date}.`);
  if (IS_TODAY.test(around) && !within(moment.eve ? 1 : 0, 0)) return wrong(`${moment.name} is not on ${date}.`);
  if (IS_NEAR.test(around) && (next === undefined || next > COMING_UP_DAYS || (next === 0 && !slack))) return wrong(`${moment.name} is not still to come on ${date}.`);
  if (GREETING.test(around) && !within(EARLY.test(around) ? moment.lead : moment.greet ?? 3, moment.grace ?? 0)) return wrong(`${date} is not the time to wish people a happy ${moment.name}, or say it is here.`);
  const over = spans.some((item) => item.end < date && daysBetween(item.end, date) <= JUST_OVER_DAYS && daysBetween(item.end, date) > slack);
  const current = spans.some((item) => daysBetween(date, item.start) <= COMING_UP_DAYS && daysBetween(item.end, date) <= (moment.grace ?? 0) + slack);
  return over && !current ? { kind: "past_occasion", untrue: true, problem: `${moment.name} is over by ${date}.` } : null;
}

/** Copy that already looks back ("open since 2 January") is right about a past date. */
const LOOKING_BACK = /\b(?:after|since|past|last (?:week|month|year|night)|was|were|opened|founded|started|back (?:in|on)|recap|thank(?:s| you))\b/;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAY_NAMES = WEEKDAYS.map((day) => day.toLowerCase());
const MONTH = `(${MONTHS.map((month) => (month === "may" ? month : `${month}|${month.slice(0, 3)}${month === "september" ? "|sept" : ""}`)).join("|")})`;
const WEEKDAY = `(${DAY_NAMES.join("|")}|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)`;
const DAY_FIRST = new RegExp(`(?:\\b${WEEKDAY} )?(?:the )?\\b(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${MONTH}\\b(?: (20\\d\\d)\\b)?`, "g");
const MONTH_FIRST = new RegExp(`(?:\\b${WEEKDAY} )?\\b${MONTH} (\\d{1,2})(st|nd|rd|th)?\\b(?: (20\\d\\d)\\b)?`, "g");
/** Invites people to something, so a date that has gone is a mistake and not a story. */
const INVITING = /\b(?:join|come|visit|book|reserve|see you|dont miss|coming|save the date|tickets?|until|till|ends?|opens?|happening|get ready|tonight|we are)\b/;

interface WrittenDate { month: number; day: number; year: number | null; weekday: number | null; today: boolean }
/** The calendar dates a sentence states, in either order. "You may 10" is not one. */
function writtenDates(words: string): WrittenDate[] {
  const out: WrittenDate[] = [];
  const add = (at: number, all: string, source: string, weekday: string | undefined, day: string, month: string, year: string | undefined) => {
    const found = { month: MONTHS.findIndex((name) => name.startsWith(month.slice(0, 3))) + 1, day: Number(day), year: year ? Number(year) : null, weekday: weekday ? DAY_NAMES.findIndex((name) => name.startsWith(weekday.slice(0, 3))) : null };
    if (found.day < 1 || found.day > 31) return;
    out.push({ ...found, today: /\b(?:today|tonight)(?: is| on)? $/.test(source.slice(0, at)) || /^ (?:is )?(?:today|tonight)\b/.test(source.slice(at + all.length)) });
  };
  const rest = words.replace(DAY_FIRST, (all, weekday, day, month, year, at) => { add(at, all, words, weekday, day, month, year); return " | "; });
  rest.replace(MONTH_FIRST, (all, weekday, month, day, suffix, year, at) => { if (month !== "may" || weekday || suffix || year) add(at, all, rest, weekday, day, month, year); return all; });
  return out;
}
/** The one nearest the post when no year is given. Null for a day that month does not have. */
function resolveDate(written: WrittenDate, near: string): string | null {
  const year = Number(near.slice(0, 4));
  const days = (written.year ? [written.year] : [year - 1, year, year + 1]).map((y) => iso(y, written.month, written.day)).filter((day) => Number(day.slice(8)) === written.day);
  return days.sort((a, b) => Math.abs(daysBetween(a, near)) - Math.abs(daysBetween(b, near)))[0] ?? null;
}

const MORNING = /\b(?:good morning|rise and shine|start your (?:day|morning)|this morning|morning (?:vibes|mood|motivation))\b/;
const AFTERNOON = /\bgood afternoon\b/;
const NIGHT = /\b(?:good evening|good night|goodnight|end your day)\b/;
/** What reads oddly at this local time. */
function oddGreeting(words: string, minutes: number): string | null {
  const odd = minutes >= 300 && minutes < 720 ? NIGHT.exec(words) ?? AFTERNOON.exec(words)
    : minutes >= 1080 || minutes < 300 ? (minutes >= 1020 ? MORNING.exec(words) : null) ?? AFTERNOON.exec(words)
    : minutes >= 780 ? MORNING.exec(words) ?? (minutes < 960 ? NIGHT.exec(words) : null) : null;
  return odd?.[0] ?? null;
}
const NAMED_DAY = "(?:national|international|world) (?:[\\p{L}]+ ){1,3}(?:day|week|month)";
const CLAIMED_DAY = new RegExp(`\\b(?:happy|today is|tonight is|its|this is|celebrat\\w*|mark(?:ing)?)(?: (?:the|a))? (${NAMED_DAY})\\b`, "u"), TAGGED_DAY = new RegExp(`^(?:happy )?(${NAMED_DAY})\\b`, "u");
const NEW_YEAR_WORDS = /\b(?:welcome|hello|ring(?:ing)? in|cheers to|happy)(?: to)? (20\d\d)\b/;

function problemsIn(sentence: string, check: TimingCheck, hashtag: boolean): TimingProblem[] {
  const words = plain(sentence), out: TimingProblem[] = [], owner = plain(check.ownerWords), { date } = check;
  if (!words) return out;
  const asked = new Set(occasionsIn(check.ownerWords).flatMap((item) => [item.name, ...item.moments.map((moment) => moment.name)]));
  const { found, rest } = readOccasions(sentence, hashtag);
  for (const { name, moments, around } of found) {
    if (asked.has(name) || moments.some((moment) => asked.has(moment.name))) continue;
    // A name with two meanings is wrong only when it is wrong for both.
    const claims = moments.map((moment) => occasionClaim(moment, around, check));
    const mistaken = claims.every(Boolean) ? claims[0] : null;
    if (mistaken) out.push(mistaken);
    const known = moments.filter((moment) => !moment.season);
    if (!mistaken && known.length && check.markets.length && known.every((moment) => !marketsFor(moment, check.markets).length)) {
      out.push({ kind: "wrong_market", untrue: known.every((moment) => check.markets.every((market) => moment.notIn?.includes(market))), problem: `${known[0].name} is not an occasion this business's market marks.` });
    }
    if (known.some((moment) => moment.respectful) && SELLING.test(around)) out.push({ kind: "respectful_occasion", untrue: true, problem: `${known[0].name} is a solemn day: do not sell or make an offer around it.` });
    if (known.some((moment) => moment.approximate) && writtenDates(around).length) out.push({ kind: "unconfirmed_date", untrue: false, problem: `The date of ${known[0].name} can move by a day: do not state it.` });
  }
  const ring = NEW_YEAR_WORDS.exec(words)?.[1], month = Number(date.slice(5, 7)), started = Number(date.slice(0, 4)) + (month >= 11 ? 1 : 0);
  if (ring && (month >= 11 || month <= 2) && Number(ring) !== started && !owner.includes(ring)) out.push({ kind: "wrong_date", untrue: true, problem: `The new year around ${date} is ${started}, not ${ring}.` });
  const day = (hashtag ? TAGGED_DAY : CLAIMED_DAY).exec(rest)?.[1];
  if (day && !owner.includes(day) && !plain(check.confirmedTopic ?? "").includes(day)) out.push({ kind: "unconfirmed_date", untrue: true, problem: `Voom cannot confirm when ${day} is, so do not say it is now.` });

  const ownerDates = new Set(writtenDates(owner).map((item) => `${item.month}-${item.day}`));
  for (const written of writtenDates(words)) {
    const on = resolveDate(written, date);
    if (!on || ownerDates.has(`${written.month}-${written.day}`)) continue;
    if (written.weekday !== null && written.weekday !== weekdayIndex(on)) out.push({ kind: "wrong_date", untrue: true, problem: `${on} is a ${weekdayName(on)}, not a ${WEEKDAYS[written.weekday]}.` });
    else if (written.today && on !== date) out.push({ kind: "wrong_date", untrue: true, problem: `The post goes out on ${date}, not ${on}.` });
    else if (on < date && daysBetween(on, date) <= 60 && INVITING.test(words) && !LOOKING_BACK.test(words)) out.push({ kind: "wrong_date", untrue: true, problem: `${on} has passed by ${date}.` });
  }

  const today = weekdayIndex(date), said = (index: number) => WEEKDAYS[index];
  for (const [index, name] of DAY_NAMES.entries()) {
    if (!rest.includes(name) || new RegExp(`\\b${name}s?\\b`).test(owner)) continue;
    const claim = hashtag
      ? new RegExp(name)
      : new RegExp(`\\b(?:happy|its|it is|today is|start your) ${name}\\b|\\b${name}s are (?:for|made)\\b|\\b${name} (?:vibes|mood|motivation|feels|energy)\\b`);
    if (index !== today && claim.test(rest)) out.push({ kind: "wrong_weekday", untrue: true, problem: `It speaks as if it were ${said(index)}, but it goes out on a ${said(today)}.` });
    if (index !== (today + 1) % 7 && new RegExp(`\\btomorrow(?: is|s)? ${name}\\b`).test(rest)) out.push({ kind: "wrong_weekday", untrue: true, problem: `The day after ${date} is ${said((today + 1) % 7)}, not ${said(index)}.` });
  }
  // Which two days are the weekend differs by country. Monday to Wednesday it is nowhere.
  if (today >= 1 && today <= 3 && !owner.includes("weekend") && (hashtag ? /\bweekend (?:vibes|mood)\b|\bhappy weekend\b/ : /\b(?:happy weekend|weekend is(?: finally| officially)? here|its(?: finally)? the weekend)\b/).test(rest)) {
    out.push({ kind: "wrong_weekday", untrue: true, problem: `It speaks as if it were the weekend, but it goes out on a ${said(today)}.` });
  }
  const odd = oddGreeting(words, localMinutes(new Date(check.publishAt), check.timeZone));
  if (odd && !/\btomorrow\b/.test(words) && !owner.includes(odd)) out.push({ kind: "wrong_time_of_day", untrue: false, problem: `"${odd}" does not suit ${publicationTime(check.publishAt, check.timeZone).localTime}.` });
  return out;
}

const COUNTDOWN = /\bcount(?:s|ing|ed)?[ -]?downs?\b/;
/** A countdown to something of the business's own ("to our reopening") says nothing about an occasion. */
const OWN_COUNTDOWN = /\bcount(?:s|ing|ed)?[ -]?downs?(?: is on)? (?:to|until|till)(?: (?:the|our|a|my|your))? (?!midnight|zero)\p{L}+/gu;
const COUNTDOWN_OVER_DAYS = 10;
/** An occasion and its countdown are often sentences apart, so this one reads the whole post. */
function lateCountdown(texts: readonly (string | null | undefined)[], check: TimingCheck): TimingProblem | null {
  const { found, rest } = readOccasions(texts.filter(Boolean).join(" \n")), { date } = check;
  if (!COUNTDOWN.test(rest.replace(OWN_COUNTDOWN, " ")) || COUNTDOWN.test(plain(check.ownerWords))) return null;
  const asked = new Set(occasionsIn(check.ownerWords).flatMap((item) => item.moments.map((moment) => moment.name)));
  const named = found.flatMap((item) => item.moments).filter((moment) => !moment.season && !asked.has(moment.name)).map((moment) => ({ moment, spans: decidingSpans(moment, date, check.markets) }));
  if (named.some(({ moment, spans }) => spans.some((item) => (item.start > date && daysBetween(date, item.start) <= COMING_UP_DAYS) || (moment.countsDown && item.start === date)))) return null;
  const late = named.find(({ moment, spans }) => spans.some((item) => addDays(item.start, moment.approximate ? 1 : 0) <= date && daysBetween(item.end, date) <= COUNTDOWN_OVER_DAYS));
  return late ? { kind: "wrong_moment", untrue: true, problem: `${late.moment.name} has already arrived by ${date}, so there is nothing left to count down to.` } : null;
}

/** Everything in these texts that would be untrue, or odd, when the post goes out. */
export function timingProblems(texts: readonly (string | null | undefined)[], check: TimingCheck): TimingProblem[] {
  const found = new Map<string, TimingProblem>(), keep = (items: readonly TimingProblem[]) => { for (const item of items) found.set(item.problem, item); };
  for (const text of texts) {
    if (!text) continue;
    for (const tag of text.match(/#[\p{L}\p{N}_]+/gu) ?? []) keep(problemsIn(tag, check, true));
    for (const sentence of text.replace(/#[\p{L}\p{N}_]+/gu, " ").split(/(?<=[.!?…])\s+|\n+/)) keep(problemsIn(sentence, check, false));
  }
  const countdown = lateCountdown(texts, check);
  if (countdown) keep([countdown]);
  return [...found.values()];
}

/** The check for one piece of writing, or null while no date has been chosen. */
export function timingCheckFor(publishAt: string | null | undefined, publication: PublicationContext | null, businessWords: readonly (string | null | undefined)[], ownerWords: readonly (string | null | undefined)[] = []): TimingCheck | null {
  if (!publication?.scheduledFor || !publishAt) return null;
  const { date, timezone } = publication.scheduledFor;
  return { date, publishAt, timeZone: timezone, markets: businessMarkets(...businessWords), ownerWords: [...businessWords, ...ownerWords].filter(Boolean).join(". ") };
}
/** For use while an answer is read: words untrue on the day are an unusable answer, like any other. */
export function assertTimely(texts: readonly (string | null | undefined)[], check: TimingCheck | null): void {
  if (check && timingProblems(texts, check).some((item) => item.untrue)) throw new Error("mistimed_content");
}

/** The same check for a saved draft, whoever wrote it and however often its date has moved since. */
export function savedDraftTiming(
  draft: { title?: unknown; content?: unknown; content_meta?: unknown; proposed_publish_at?: unknown },
  business: { timeZone?: string | null; words: readonly (string | null | undefined)[] },
): string[] {
  const at = draft.proposed_publish_at;
  if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) return [];
  const meta = (draft.content_meta && typeof draft.content_meta === "object" && !Array.isArray(draft.content_meta) ? draft.content_meta : {}) as Record<string, unknown>;
  const timeZone = accountTimezone(business.timeZone);
  const texts = [draft.title, draft.content, meta.hook, meta.cta, meta.description, ...(Array.isArray(meta.script) ? meta.script : [])].filter((text): text is string => typeof text === "string");
  const basis = meta.ideaBasis ?? meta.idea_basis, topic = basis && typeof basis === "object" ? (basis as { topic?: unknown }).topic : null;
  return timingProblems(texts, {
    date: isoToLocalDate(at, timeZone), publishAt: at, timeZone, markets: businessMarkets(...business.words),
    ownerWords: business.words.filter(Boolean).join(". "), ...(typeof topic === "string" ? { confirmedTopic: topic } : {}),
  }).filter((item) => item.untrue).map((item) => item.problem);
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
