/**
 * The publication-timing engine, tested as rules and not as holidays. Dates here
 * come from published calendars and are written out by hand, never read back
 * from the engine. No AI, network or database.
 */
import "./helpers/server-only-shim.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const p = await import("../lib/voom/publication.ts");
const { addDays, localToUtcIso } = await import("../lib/voom/timezone.ts");

const ZONE = "Asia/Dubai";
const check = (date, markets = [], extra = {}) => ({ date, publishAt: localToUtcIso(date, (extra.hour ?? 12) * 60, extra.timeZone ?? ZONE), timeZone: extra.timeZone ?? ZONE, markets, ownerWords: "", ...extra });
const problems = (text, at) => p.timingProblems([text].flat(), at);
const hard = (text, at) => problems(text, at).filter((item) => item.untrue).map((item) => item.kind);

/** [occasion, how people write it, market, first day, last day] */
const KNOWN = [
  ["New Year's Eve", "New Year's Eve", "AE", "2026-12-31", "2026-12-31"], ["New Year", "New Year", "AE", "2027-01-01", "2027-01-04"],
  ["Christmas Eve", "Christmas Eve", "GB", "2027-12-24", "2027-12-24"], ["Christmas", "Christmas", "GB", "2027-12-25", "2027-12-25"], ["Boxing Day", "Boxing Day", "GB", "2027-12-26", "2027-12-26"],
  ["Valentine's Day", "Valentine's Day", "AE", "2027-02-14", "2027-02-14"], ["International Women's Day", "International Women's Day", "AE", "2027-03-08", "2027-03-08"], ["Earth Day", "Earth Day", "GB", "2027-04-22", "2027-04-22"],
  ["Halloween", "Halloween", "US", "2027-10-31", "2027-10-31"], ["Black Friday", "Black Friday", "US", "2027-11-26", "2027-11-26"], ["Cyber Monday", "Cyber Monday", "US", "2027-11-29", "2027-11-29"],
  ["Good Friday", "Good Friday", "GB", "2027-03-26", "2027-03-26"], ["Easter", "Easter", "GB", "2027-03-28", "2027-03-29"], ["Easter", "Easter", "GB", "2028-04-16", "2028-04-17"],
  ["Mother's Day", "Mother's Day", "US", "2027-05-09", "2027-05-09"], ["Mother's Day", "Mother's Day", "GB", "2027-03-07", "2027-03-07"], ["Mother's Day", "Mother's Day", "AE", "2027-03-21", "2027-03-21"],
  ["Father's Day", "Father's Day", "US", "2027-06-20", "2027-06-20"], ["Father's Day", "Father's Day", "AU", "2027-09-05", "2027-09-05"], ["Father's Day", "Father's Day", "AE", "2027-06-21", "2027-06-21"],
  ["Thanksgiving", "Thanksgiving", "US", "2027-11-25", "2027-11-25"], ["Thanksgiving", "Thanksgiving", "CA", "2027-10-11", "2027-10-11"], ["Labour Day", "Labor Day", "US", "2027-09-06", "2027-09-06"], ["Labour Day", "Labour Day", "ZA", "2027-05-01", "2027-05-01"],
  ["Ramadan", "Ramadan", "AE", "2027-02-08", "2027-03-09"], ["Ramadan", "Ramadan", "AE", "2030-12-26", "2031-01-24"], ["Eid al-Fitr", "Eid al-Fitr", "AE", "2027-03-09", "2027-03-11"], ["Eid al-Adha", "Eid al-Adha", "AE", "2027-05-16", "2027-05-19"],
  ["Islamic New Year", "Islamic New Year", "AE", "2027-06-06", "2027-06-06"], ["Mawlid", "Mawlid", "AE", "2027-08-14", "2027-08-14"], ["Lunar New Year", "Lunar New Year", "SG", "2027-02-06", "2027-02-20"],
  ["Hanukkah", "Hanukkah", "US", "2026-12-05", "2026-12-12"], ["Hanukkah", "Hanukkah", "US", "2027-12-25", "2028-01-01"], ["Diwali", "Diwali", "IN", "2027-10-29", "2027-10-29"], ["Holi", "Holi", "IN", "2027-03-22", "2027-03-22"],
  ["UAE Commemoration Day", "Commemoration Day", "AE", "2027-11-30", "2027-11-30"], ["National Day", "National Day", "AE", "2027-12-02", "2027-12-03"], ["National Day", "National Day", "SA", "2027-09-23", "2027-09-23"], ["National Day", "National Day", "SG", "2027-08-09", "2027-08-09"],
  ["Independence Day", "Independence Day", "US", "2027-07-04", "2027-07-04"], ["Independence Day", "Independence Day", "IN", "2027-08-15", "2027-08-15"], ["Republic Day", "Republic Day", "IN", "2027-01-26", "2027-01-26"], ["Canada Day", "Canada Day", "CA", "2027-07-01", "2027-07-01"],
  ["St Patrick's Day", "St Patrick's Day", "IE", "2027-03-17", "2027-03-17"], ["Australia Day", "Australia Day", "AU", "2027-01-26", "2027-01-26"], ["Anzac Day", "Anzac Day", "NZ", "2027-04-25", "2027-04-25"], ["Cinco de Mayo", "Cinco de Mayo", "MX", "2027-05-05", "2027-05-05"],
  ["Juneteenth", "Juneteenth", "US", "2027-06-19", "2027-06-19"], ["Bastille Day", "Bastille Day", "FR", "2027-07-14", "2027-07-14"], ["Bonfire Night", "Bonfire Night", "GB", "2027-11-05", "2027-11-05"], ["Remembrance Day", "Remembrance Day", "GB", "2027-11-11", "2027-11-11"],
  ["Singles' Day", "Singles' Day", "SG", "2027-11-11", "2027-11-11"], ["Memorial Day", "Memorial Day", "US", "2027-05-31", "2027-05-31"], ["Presidents' Day", "Presidents' Day", "US", "2027-02-15", "2027-02-15"],
];
const UNDATED = ["Songkran", "Oktoberfest", "Mardi Gras", "Passover", "Rosh Hashanah", "Yom Kippur", "Nowruz", "Vesak", "Mid-Autumn Festival", "Onam", "Pongal", "Navratri", "Raksha Bandhan", "Ashura", "Laylat al-Qadr", "Isra and Miraj", "Orthodox Christmas", "Orthodox Easter"];
const SEASONS = ["Back to school", "Bank holiday", "Spring", "Summer", "Autumn", "Winter"];

test("every occasion the engine knows is covered here", () => {
  assert.deepEqual([...new Set([...KNOWN.map(([name]) => name), ...UNDATED, ...SEASONS])].sort(), [...p.OCCASION_NAMES].sort());
});

for (const [name, says, market, first, last] of KNOWN) test(`${name} (${market}, ${first}): before, during and after`, () => {
  const at = (date, extra) => check(date, [market], extra), before = (days) => addDays(first, -days), after = (days) => addDays(last, days);
  const flagged = (text, date) => assert.ok(hard(text, at(date)).length, `${date} should refuse: ${text}`), fine = (text, date) => assert.deepEqual(hard(text, at(date)), [], `${date} should allow: ${text}`);
  // Before: planning ahead is welcome, claiming it is now is not.
  fine(`Book your ${says} table early.`, before(20)); fine(`${says} is just around the corner.`, before(6)); fine(`5 days until ${says}.`, before(5));
  flagged(`3 days until ${says}.`, before(6)); flagged(`Today is ${says}!`, before(6)); flagged(`${says} is tomorrow.`, before(6)); flagged(`Happy ${says}!`, before(60));
  // During: it is here, and no longer coming.
  fine(`Today is ${says}!`, first); fine(`Happy ${says} from all of us.`, first); fine(`Happy ${says} from all of us.`, last); fine(`Join us this ${says}.`, last);
  flagged(`5 days until ${says}.`, first); flagged(`${says} is almost here.`, addDays(first, 2));
  // After: looking back is welcome, inviting people is not.
  flagged(`${says} is tomorrow.`, after(40)); flagged(`Join us this ${says}.`, after(40)); flagged(`Celebrate ${says} after work, over a coffee.`, after(40)); flagged(`#${says.replace(/[^A-Za-z]/g, "")}`, after(40)); flagged(`Happy ${says}!`, after(40));
  fine(`${says} was wonderful. Thank you for coming.`, after(3)); fine(`Resting after ${says}?`, after(3)); fine(`See you next ${says}.`, after(3));
  // The owner's own request always wins.
  for (const text of [`Today is ${says}!`, `Join us this ${says}.`]) assert.deepEqual(hard(text, at(after(40), { ownerWords: `Keep our ${says} menu running` })), []);
});

for (const name of UNDATED) test(`${name}: with no known date it can be mentioned, never claimed`, () => {
  for (const date of ["2027-03-10", "2027-10-10"]) {
    for (const text of [`Happy ${name}!`, `${name} is almost here.`, `4 days until ${name}.`, `Today is ${name}.`]) assert.ok(hard(text, check(date)).includes("unconfirmed_date"), text);
    assert.deepEqual(hard(`Our cook grew up with ${name}.`, check(date)), []);
    assert.deepEqual(hard(`Happy ${name}!`, check(date, [], { ownerWords: `We celebrate ${name} this week` })), []);
  }
});

/** [season, market, a day before it, days inside it, a day after it]; the edges have three weeks of grace. */
for (const [name, market, early, inside, late] of [
  ["Spring", "GB", "2027-01-15", ["2027-03-01", "2027-04-15", "2027-05-31"], "2027-07-15"], ["Summer", "GB", "2027-04-15", ["2027-06-01", "2027-07-15", "2027-08-31"], "2027-10-15"],
  ["Autumn", "GB", "2027-07-15", ["2027-09-01", "2027-10-15", "2027-11-30"], "2028-01-15"], ["Winter", "GB", "2027-10-15", ["2027-12-01", "2028-01-15", "2028-02-28"], "2028-04-15"],
  ["Spring", "AU", "2027-07-15", ["2027-09-01", "2027-10-15"], "2028-01-15"], ["Summer", "AU", "2027-10-15", ["2027-12-01", "2028-01-15"], "2028-04-15"], ["Autumn", "AU", "2027-01-15", ["2027-03-01", "2027-04-15"], "2027-07-15"], ["Winter", "AU", "2027-04-15", ["2027-06-01", "2027-07-15"], "2027-10-15"],
  ["Back to school", "GB", "2027-05-31", ["2027-08-15", "2027-09-05"], "2027-11-15"],
]) test(`${name} (${market}): before, during and after`, () => {
  for (const date of [early, late]) assert.ok(hard(`${name} is here!`, check(date, [market])).length, date);
  for (const date of inside) assert.deepEqual(hard(`${name} is here!`, check(date, [market])), [], date);
});

test("a bank holiday has no date Voom knows, so it is left to the owner", () => {
  for (const date of ["2027-01-15", "2027-08-30"]) assert.deepEqual(hard("Join us this bank holiday.", check(date, ["GB"])), []);
});

test("dates past the supported calendar are unknown, never guessed", () => {
  for (const [says, date, market] of [["Diwali", "2031-11-14", "IN"], ["Holi", "2032-03-27", "IN"], ["Lunar New Year", "2033-01-31", "SG"]]) {
    assert.deepEqual(hard(`Happy ${says}!`, check(date, [market])), ["unconfirmed_date"], says);
    assert.ok(!p.seasonalCalendar(date, [market]).upcoming.some((item) => item.name === says));
  }
  assert.deepEqual(hard("Happy International Coffee Day!", check("2027-03-02")), ["unconfirmed_date"]);
  assert.deepEqual(hard("Happy International Coffee Day!", check("2027-10-01", [], { confirmedTopic: "International Coffee Day" })), []);
  assert.deepEqual(hard("#WorldCatDay", check("2027-03-02")), ["unconfirmed_date"]);
});

test("the same day means different things in different places", () => {
  assert.ok(hard("Happy Mother's Day!", check("2027-05-09", ["GB"])).length); assert.deepEqual(hard("Happy Mother's Day!", check("2027-05-09", ["GB", "US"])), []);
  assert.deepEqual(hard("Happy Mother's Day!", check("2027-05-09", [])), [], "no country named: right somewhere"); assert.ok(hard("Happy Mother's Day!", check("2027-08-09", [])).length, "right nowhere");
  assert.deepEqual(hard("Christmas dinner, book now.", check("2026-12-10", ["SA"])), ["wrong_market"]); assert.deepEqual(hard("Christmas dinner, book now.", check("2026-12-10", ["SA", "AE"])), []);
  assert.deepEqual(problems("Boxing Day brunch.", check("2026-12-24", ["AE"])).map((item) => [item.kind, item.untrue]), [["wrong_market", false]], "worth another look, never a refusal");
  assert.ok(hard("Summer is here!", check("2027-01-12", ["GB"])).length); assert.deepEqual(hard("Summer is here!", check("2027-01-12", ["AU"])), []); assert.deepEqual(hard("Summer is here!", check("2027-01-12", [])), []);
});

test("solemn days are never a sales hook, and moon-sighted dates are never promised", () => {
  for (const [text, date, market] of [["Good Friday sale, today only.", "2027-03-26", "GB"], ["Commemoration Day: 20% off.", "2027-11-30", "AE"], ["Remembrance Day deals.", "2027-11-11", "GB"], ["Islamic New Year discount.", "2027-06-06", "AE"]]) assert.ok(hard(text, check(date, [market])).includes("respectful_occasion"), text);
  assert.deepEqual(hard("Closed this Good Friday.", check("2027-03-25", ["GB"])), []);
  assert.deepEqual(problems("Eid al-Fitr starts on 9 March.", check("2027-03-01", ["AE"])).map((item) => [item.kind, item.untrue]), [["unconfirmed_date", false]]);
  for (const date of ["2027-03-08", "2027-03-12"]) assert.deepEqual(hard("Eid Mubarak!", check(date, ["AE"])), [], "a day either side");
});

test("calendar dates in the words are checked against the calendar itself", () => {
  const at = check("2027-01-05", ["AE"]); // a Tuesday
  for (const text of ["Join us on 2 January.", "Join us on January 2nd.", "Book until 4 Jan.", "Tonight, 6 January, we play jazz.", "See you Friday 9 January.", "Friday, January 9, live music."]) assert.deepEqual(hard(text, at), ["wrong_date"], text);
  for (const text of ["Join us on Saturday 9 January.", "Open since 2 January.", "Tonight, 5 January, we play jazz.", "Tables for 2 may be limited.", "You may 10 times over.", "3 cats, 2 sofas.", "Join us on 30 June."]) assert.deepEqual(hard(text, at), [], text);
  assert.deepEqual(hard("Join us on 2 January.", { ...at, ownerWords: "Mention our 2 January opening" }), []);
});

test("weekday, weekend and time of day follow the business's own clock", () => {
  const instant = "2027-01-01T20:30:00Z"; // Friday in London, already Saturday in Dubai
  const on = (timeZone) => { const when = p.publicationTime(instant, timeZone); return { date: when.date, publishAt: instant, timeZone, markets: [], ownerWords: "" }; };
  assert.deepEqual(hard("Happy Friday!", on("Europe/London")), []); assert.deepEqual(hard("Happy Friday!", on("Asia/Dubai")), ["wrong_weekday"]);
  for (const [index, day] of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].entries()) for (let offset = 0; offset < 7; offset += 1) {
    const at = check(addDays("2027-02-22", offset)); // a Monday
    assert.equal(hard(`Happy ${day}!`, at).length, offset === index ? 0 : 1); assert.equal(hard(`Tomorrow is ${day}.`, at).length, (offset + 1) % 7 === index ? 0 : 1); assert.deepEqual(hard(`Our ${day} brunch is back.`, at), []);
    assert.equal(hard("The weekend is here!", at).length, offset < 3 ? 1 : 0);
  }
  const odd = (text, hour) => problems(text, check("2027-02-22", [], { hour })).map((item) => item.untrue);
  assert.deepEqual([odd("Good morning!", 8), odd("Good morning!", 15), odd("Good morning!", 19), odd("Good afternoon!", 9), odd("Good afternoon!", 15), odd("Good afternoon!", 20), odd("Good evening!", 9), odd("Good evening!", 13), odd("Good evening!", 19)], [[], [false], [false], [false], [], [false], [false], [false], []]);
});

test("the year turns cleanly", () => {
  assert.deepEqual(hard("Hello 2027!", check("2026-12-30")), []); assert.deepEqual(hard("Hello 2027!", check("2027-01-02")), []); assert.ok(hard("Hello 2026!", check("2027-01-02")).length);
  assert.ok(hard("Happy New Year 2026!", check("2027-01-01")).length); assert.deepEqual(hard("Happy New Year 2027!", check("2027-01-01")), []); assert.deepEqual(hard("Christmas 2027 bookings are open.", check("2027-11-02")), []);
  assert.ok(hard("#Christmas2026", check("2027-01-05")).length); assert.deepEqual(hard("#NewYear2027", check("2027-01-02")), []);
  assert.deepEqual(hard("Merry Christmas and a Happy New Year!", check("2026-12-18", ["GB"])), []);
  assert.deepEqual(hard(["NYE at ours.", "Count down with us to midnight.", "Happy New Year!"], check("2026-12-31", [], { hour: 21 })), []);
  assert.deepEqual(hard(["Happy New Year!", "The countdown starts tonight."], check("2027-01-02")), ["wrong_moment"], "said sentences apart");
  assert.deepEqual(hard(["Happy New Year!", "The countdown to our reopening starts tonight."], check("2027-01-02")), []);
});

test("creative writing is left alone", () => {
  const texts = ["Feels like Christmas every time she purrs.", "No holiday needed. Just a sofa.", "Every day is Valentine's Day for this cat.", "Monday called. We let it ring.", "Sunday slippers on a Thursday.", "He was born ready. She was born asleep.", "Spring roll, summer mood.", "The cat has 12 plans for March.",
    "Five days of naps, zero regrets.", "Tonight belongs to the brave.", "After work, before dinner, there is this chair.", "World's best seat.", "Our national treasure is ginger.", "Easter egg hidden in this video.", "Off the clock.", "A deal with the cat: you sit, she stays."];
  for (const date of ["2027-01-20", "2027-03-28", "2027-07-14", "2027-10-31", "2027-12-26"]) for (const text of texts) if (!(/Easter/.test(text) && date === "2027-07-14") && !(/Easter/.test(text) && date > "2027-03-30")) assert.deepEqual(hard(text, check(date, ["GB"])), [], `${date}: ${text}`);
});

test("a saved post is judged on the day it goes out now, not the day it was written for", () => {
  const draft = { title: "Boxing Day sofa", content: "Join us this Boxing Day.\n\n#BoxingDay", content_meta: { script: ["A cat in a box"], cta: "Visit us" } }, business = { timeZone: "Europe/London", words: ["A café in London"] };
  const on = (at, more = {}) => p.savedDraftTiming({ ...draft, ...more, proposed_publish_at: at }, business);
  assert.deepEqual(on("2026-12-26T12:00:00Z"), []); assert.match(on("2027-01-05T12:00:00Z").join(), /Boxing Day is over by 2027-01-05/);
  assert.deepEqual(on(null), []); assert.deepEqual(on("nonsense"), []); assert.deepEqual(on("2027-01-05T12:00:00Z", { title: "Sofa", content: "Sit down." }), []);
  assert.ok(on("2027-01-05T12:00:00Z", { title: "Sofa", content: "Sit.", content_meta: { script: ["Tonight is New Year's Eve"] } }).length, "the script counts too");
});
