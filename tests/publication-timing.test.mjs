/** Content is written for the day it is read. No network, no provider: every answer here is simulated. */
import "./helpers/fixed-clock.mjs?at=2026-12-31T12:51:00Z";
import "./helpers/server-only-shim.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const p = await import("../lib/voom/publication.ts");
const relevance = await import("../lib/trends/relevance.ts");
const { generateWorkflowPlannedContent } = await import("../lib/voom/workflow/service.ts");
const { applyCampaignIntelligence, buildCampaignIntelligenceContext } = await import("../lib/campaign/strategy.ts");
const { planCampaign } = await import("../lib/campaign/planner.ts");
const { localToUtcIso } = await import("../lib/voom/timezone.ts");

const DUBAI = "Asia/Dubai";
const at = (date, hour, minute = 0, zone = DUBAI) => localToUtcIso(date, hour * 60 + minute, zone);
const names = (date, markets) => p.seasonalCalendar(date, markets).upcoming.map((item) => item.name);
const passed = (date, markets) => p.seasonalCalendar(date, markets).alreadyPassed;
const check = (date, hour, more = {}) => ({ date, publishAt: at(date, hour), timeZone: DUBAI, markets: ["AE"], ownerWords: "A cat café in Dubai", ...more });
const kinds = (text, when) => p.timingProblems([text], when).map((item) => item.kind);

/* ── The calendar ─────────────────────────────────────────────────── */

test("the weekday, hour and part of day are the business's own, not UTC", () => {
  assert.deepEqual(p.publicationTime("2027-01-02T15:30:00Z", DUBAI), { date: "2027-01-02", weekday: "Saturday", localTime: "7:30 PM", partOfDay: "evening", timezone: DUBAI });
  // The same instant is already the next day in Dubai and still the day before in Los Angeles.
  assert.equal(p.publicationTime("2027-01-02T21:30:00Z", DUBAI).weekday, "Sunday");
  assert.equal(p.publicationTime("2027-01-03T02:00:00Z", "America/Los_Angeles").weekday, "Saturday");
});

test("movable dates are worked out, checked against published ones", () => {
  const on = (name, markets, date) => p.seasonalCalendar(date, markets).upcoming.find((item) => item.name === name)?.starts;
  assert.equal(on("Easter", ["GB"], "2027-03-20"), "2027-03-28");
  assert.equal(on("Easter", ["GB"], "2028-04-10"), "2028-04-16");
  assert.equal(on("Mother's Day", ["GB"], "2027-03-01"), "2027-03-07");
  assert.equal(on("Mother's Day", ["US"], "2027-05-01"), "2027-05-09");
  assert.equal(on("Mother's Day", ["AE"], "2027-03-10"), "2027-03-21");
  assert.equal(on("Thanksgiving", ["US"], "2026-11-10"), "2026-11-26");
  assert.equal(on("Thanksgiving", ["CA"], "2026-10-05"), "2026-10-12");
  assert.equal(on("Black Friday", ["AE"], "2026-11-20"), "2026-11-27");
  assert.equal(on("Lunar New Year", ["SG"], "2027-02-01"), "2027-02-06");
  assert.equal(on("Diwali", ["IN"], "2027-10-20"), "2027-10-29");
  const ramadan = p.seasonalCalendar("2027-02-01", ["AE"]).upcoming.find((item) => item.name === "Ramadan");
  assert.equal(ramadan.starts, "2027-02-08");
  assert.equal(ramadan.approximate, true);
});

test("occasions are offered near their day, in markets that mark them, and never after", () => {
  assert.ok(names("2026-12-20", ["AE"]).includes("Christmas"));
  assert.ok(!names("2027-01-01", ["AE"]).includes("Christmas"));
  assert.ok(passed("2027-01-01", ["AE"]).includes("Christmas"));
  assert.ok(names("2026-12-24", ["GB"]).includes("Boxing Day"));
  assert.ok(!names("2026-12-24", ["AE"]).includes("Boxing Day"), "not marked in the UAE");
  assert.ok(names("2027-03-01", ["AE"]).includes("Eid al-Fitr"));
  assert.ok(!names("2027-03-01", ["US"]).includes("Eid al-Fitr"));
  assert.ok(!names("2027-03-01", []).includes("Eid al-Fitr"), "no country named, so none assumed");
  assert.ok(!names("2026-12-20", ["SA"]).includes("Christmas"));
  assert.equal(p.seasonalCalendar("2026-11-29", ["AE"]).upcoming.find((item) => item.name === "UAE Commemoration Day").respectful, true);
});

/* ── Which trends suit a date ─────────────────────────────────────── */

const seen = (id, topic, day, source = "wikimedia_pageviews", country = "ZZ") => ({
  storageId: `00000000-0000-4000-8000-0000000000${String(id).padStart(2, "0")}`, sourceId: source, platform: "web", market: { country, language: "en" },
  subject: { text: topic }, window: { start: `${day}T00:00:00Z`, end: `${day}T00:00:00Z` }, retrievedAt: `${day}T04:00:00Z`,
  freshness: { expiresAt: new Date(Date.parse(`${day}T00:00:00Z`) + 11 * 86_400_000).toISOString() },
  metrics: { daily_views: { status: "measured", value: 50_000 } }, evidence: [{ sourceId: source, url: null, attribution: "x", retrievedAt: `${day}T04:00:00Z` }],
});
const cafe = relevance.businessTrendProfile({ industry: "Café", description: "A cat café in JLT, Dubai, serving coffee and food." });
const pick = (observations, date, now, profile = cafe) => {
  const found = relevance.selectTrendIdeasForBusiness(profile, observations, { now: Date.parse(now), max: 5, post: { date, publishAt: at(date, 19), fits: (trend) => p.trendFitsPublication(trend, { date, publishAt: at(date, 19), markets: profile.markets.map((m) => m.country) }) } });
  return found.status === "matched" ? found.ideas.map((idea) => idea.context.topic) : [];
};

test("Cat's two wrong posts: Christmas food for 1 January and Boxing Day for 2 January are no longer offered", () => {
  const list = [seen(1, "Christmas food", "2026-12-25"), seen(2, "Boxing Day", "2026-12-27"), seen(3, "Christmas", "2026-12-27")];
  for (const date of ["2027-01-01", "2027-01-02", "2027-01-05"]) assert.deepEqual(pick(list, date, "2026-12-31T12:51:00Z"), [], date);
  assert.deepEqual(pick([seen(1, "Christmas food", "2026-12-18")], "2026-12-22", "2026-12-20T09:00:00Z"), ["Christmas food"], "still used before the day");
  assert.deepEqual(pick([seen(4, "Boxing Day", "2026-12-23")], "2026-12-25", "2026-12-24T09:00:00Z"), [], "not marked in Dubai");
  const london = relevance.businessTrendProfile({ industry: "Café", description: "A café in London." });
  assert.deepEqual(pick([seen(4, "Boxing Day", "2026-12-23")], "2026-12-25", "2026-12-24T09:00:00Z", london), ["Boxing Day"]);
});

test("freshness is judged on the publication day", () => {
  const coffee = [seen(5, "Coffee", "2026-12-24")];
  assert.deepEqual(pick(coffee, "2027-01-01", "2026-12-31T12:00:00Z"), ["Coffee"]);
  assert.deepEqual(pick(coffee, "2027-01-06", "2026-12-31T12:00:00Z"), [], "fresh today, stale by then");
  const fits = (topic, observedAt, date) => p.trendFitsPublication({ topic, eventWindow: null, observedAt }, { date, publishAt: at(date, 19), markets: ["AE"] });
  assert.equal(fits("2026 Dubai Food Festival", "2026-12-30T00:00:00Z", "2027-01-01"), false, "last year's edition");
  assert.equal(fits("2027 Dubai Food Festival", "2027-01-01T00:00:00Z", "2027-01-04"), true);
  assert.equal(fits("2027 Dubai Food Festival", "2027-01-01T00:00:00Z", "2027-01-07"), false, "its dates are unknown and it may be over");
  assert.equal(fits("Spring roll", "2026-12-30T00:00:00Z", "2027-01-01"), true, "food, not a season");
  assert.equal(fits("Bank holiday", "2026-12-30T00:00:00Z", "2027-01-01"), false, "no known date");
});

test("a reviewed topic is dropped only once its event is over", () => {
  const event = { topic: "City Run", eventWindow: { start: "2027-01-10", end: "2027-01-12" }, observedAt: "2026-12-01T00:00:00Z" };
  const on = (date) => p.trendFitsPublication(event, { date, publishAt: at(date, 9), markets: [], reviewed: true });
  assert.deepEqual([on("2027-01-01"), on("2027-01-12"), on("2027-01-13")], [true, true, false]);
});

/* ── Checking the words ───────────────────────────────────────────── */

test("words that would be untrue on the day are found", () => {
  assert.deepEqual(kinds("Visit us this Boxing Day for a cat-cuddle coffee.", check("2027-01-02", 19)), ["past_occasion"]);
  assert.deepEqual(kinds("Enjoy a festive bite! #ChristmasFood", check("2027-01-01", 19)), ["past_occasion"]);
  assert.deepEqual(kinds("Sundays are for soft paws and buttery croissants.", check("2027-01-06", 18)), ["wrong_weekday"]);
  assert.deepEqual(kinds("Start your day with a latte.", check("2027-01-05", 19)), ["wrong_time_of_day"]);
});

test("an eve is over the next day, while the season's greeting still stands", () => {
  // The words real MARA wrote for Saturday 2 January 2027, 7:30 PM.
  const real = ["NYE Cat Countdown Reel", "Watch the cats count down to the New Year with us!", "Our feline friends are ready to ring in 2027! Come join the cozy celebration, sip a mocktail, and let a cat choose your seat.", "Visit us tonight and celebrate the countdown with our cats!", "On-screen countdown overlay, cats react with gentle head tilts.", "Final frame: cats curled on tables, Happy New Year appears."];
  const found = (texts, date, extra = {}) => p.timingProblems(texts, check(date, 19, extra)).map((item) => item.kind);
  assert.ok(found(real, "2027-01-02").length); assert.ok(found(real, "2027-01-01").length); assert.ok(found(real, "2027-01-05").length);
  assert.ok(found(real.slice(1), "2027-01-02").length, "without the letters NYE the countdown alone gives it away");
  assert.deepEqual(found(real, "2026-12-31"), [], "right on the night itself"); assert.deepEqual(found(real, "2026-12-29"), []);
  assert.deepEqual(kinds("Happy New Year from the cats!", check("2027-01-02", 19)), []);
  assert.deepEqual(kinds("The countdown to our reopening is on.", check("2027-01-05", 19)), []);
  assert.deepEqual(found(["New Year countdown, one more time."], "2027-01-02", { ownerWords: "We hold a second New Year countdown on 2 January" }), []);
  assert.deepEqual(kinds("Join us this Christmas Eve.", check("2026-12-25", 19)), ["past_occasion"]); assert.deepEqual(kinds("Merry Christmas!", check("2026-12-25", 19)), []);
  assert.deepEqual(p.withoutMistimedTags(["#NYE", "#NewYear2027", "#NewYearsEve"], check("2027-01-02", 19)), ["#NewYear2027"]);
  const calendar = p.seasonalCalendar("2027-01-02", ["AE"]);
  assert.ok(calendar.alreadyPassed.includes("New Year's Eve")); assert.ok(calendar.upcoming.some((item) => item.name === "New Year"));
});

test("ordinary writing is left alone", () => {
  const fine = [
    ["Sundays are for soft paws.", "2027-01-03", 19], ["Join us this Friday for a quiet hour.", "2027-01-06", 18], ["Our Sunday brunch is back.", "2027-01-06", 18],
    ["The Christmas rush is over. Time to sit down with a cat.", "2027-01-02", 19], ["New year, same nap spot.", "2027-01-12", 19], ["Happy New Year from the cats!", "2027-01-01", 19],
    ["Start your day with a latte.", "2027-01-05", 8], ["Spring in every step, and a holiday mood.", "2027-01-05", 19], ["Book your Christmas table early.", "2026-10-05", 19],
    ["Black Friday, but for naps. #BlackFriday", "2026-11-26", 19], ["Rest tonight, then start your day tomorrow with us.", "2027-01-05", 19],
  ];
  for (const [text, date, hour] of fine) assert.deepEqual(kinds(text, check(date, hour)), [], text);
});

test("an occasion the owner asked for stays theirs", () => {
  assert.deepEqual(kinds("Our Christmas menu runs until Sunday.", check("2027-01-01", 19, { ownerWords: "Keep selling the Christmas menu until 6 January" })), []);
});

test("mistimed hashtags are dropped without another request", () => {
  const when = check("2027-01-05", 19);
  assert.deepEqual(p.withoutMistimedTags(["#CatCafe", "#MorningVibes", "#SundayMood", "#TuesdayTreats"], when), ["#CatCafe", "#TuesdayTreats"]);
  assert.equal(p.withoutMistimedInlineTags("Come and sit. #JLT #BoxingDay #CatLovers", when), "Come and sit. #JLT #CatLovers");
});

/* ── Weekly plan ──────────────────────────────────────────────────── */

const good = { concept: "Cat picks your seat", hook: "", caption: "Let a cat choose your table.", cta: "Drop by", hashtags: ["#CatCafe"], description: "", script: [], visualBrief: "A cat on a chair" };
const slotOn = (date, hour) => ({ date, slotKey: `${date}|instagram_post`, index: 0, channel: "instagram", format: "post", contentType: "post", publishAt: at(date, hour) });
function writer(...answers) {
  const calls = [];
  return { calls, provider: { async structured(request) {
    calls.push({ system: request.messages[0].content, payload: JSON.parse(request.messages[1].content) });
    const next = answers[Math.min(calls.length, answers.length) - 1];
    if (next instanceof Error) throw next;
    return request.parse(structuredClone(next));
  } } };
}
const plan = (slot, provider, more = {}) => generateWorkflowPlannedContent({
  business: { brand_name: "Cat", brand_description: "A cat café in JLT, Dubai", industry: "Café" }, goal: "More walk-ins", cadence: "daily", timeZone: DUBAI, slot, plannedConcepts: [], provider, mayRewriteTiming: true, ...more,
});

test("MARA is told the day, hour, timezone and what is around it", async () => {
  const { calls, provider } = writer(good);
  await plan(slotOn("2027-01-02", 19.5), provider);
  const { system, payload } = calls[0];
  assert.deepEqual(payload.scheduledFor, { date: "2027-01-02", localTime: "7:30 PM", timezone: DUBAI, weekday: "Saturday", partOfDay: "evening" });
  assert.ok(payload.seasonalCalendar.alreadyPassed.includes("Boxing Day"));
  assert.match(system, /PUBLICATION TIMING/);
  assert.match(system, /The idea, angle, humour, style and format are yours/);
  assert.equal(calls.length, 1, "good words cost one request");
});

test("untrue words are rewritten once, keeping the idea", async () => {
  const { calls, provider } = writer({ ...good, caption: "Sundays are for soft paws." }, good);
  const saved = await plan(slotOn("2027-01-06", 18), provider);
  assert.equal(calls.length, 2);
  assert.match(calls[1].payload.timingCorrection.problems[0], /goes out on a Wednesday/);
  assert.equal(calls[1].payload.timingCorrection.draft.concept, good.concept);
  assert.equal(saved.caption, good.caption);
});

test("words still untrue after one rewrite are never saved, and nothing is asked a third time", async () => {
  const { calls, provider } = writer({ ...good, caption: "Celebrate Boxing Day with us!" });
  await assert.rejects(plan(slotOn("2027-01-02", 19), provider), (error) => error.message === "content_generation_failed" && error.outcome === "definite");
  assert.equal(calls.length, 2);
});

test("an odd greeting never loses a good draft, even when the rewrite fails", async () => {
  const { calls, provider } = writer({ ...good, caption: "Start your day with a latte." }, new Error("network"));
  assert.equal((await plan(slotOn("2027-01-05", 19), provider)).caption, "Start your day with a latte.");
  assert.equal(calls.length, 2);
});

test("a rate limit on the rewrite still waits its turn", async () => {
  const { AiError } = await import("../lib/ai/index.ts");
  const limited = Object.assign(Object.create(AiError.prototype), { code: "rate_limited", retryAfterSeconds: 42, message: "x" });
  const { provider } = writer({ ...good, caption: "Celebrate Boxing Day with us!" }, limited);
  await assert.rejects(plan(slotOn("2027-01-02", 19), provider), (error) => error.message === "content_rate_limited" && error.retryAfterSeconds === 42);
});

/* ── Campaigns ────────────────────────────────────────────────────── */

test("a campaign knows each action's day, and an untrue action keeps its safe draft", () => {
  const now = new Date("2026-12-31T08:00:00Z");
  const brand = { brandName: "Cat", brandDescription: "A cat café in Dubai", industry: "Café", targetCustomer: [], brandPersonality: [], mainGoal: "" };
  const build = (name) => {
    const brief = { name, goal: "awareness", startAt: "2027-01-02", endAt: "2027-01-08", channels: ["instagram"] };
    const made = planCampaign({ brief, brand, now, timeZone: DUBAI, channels: ["instagram"] });
    const context = buildCampaignIntelligenceContext({ businessName: "Cat", brand, brief, goalLabel: "Awareness", audiences: [], selectedAudience: null, automationMode: "assisted", skeleton: made.actions, summary: made.summary, performance: null, timeZone: DUBAI, channels: ["instagram"], now });
    const formats = { instagram_post: "post", instagram_reel: "reel", instagram_story: "story" };
    const intelligence = {
      strategy: { objective: "o", coreMessage: "c", audienceAngle: "a", narrative: "n", ctaStrategy: "s", sequenceRationale: "r" }, performanceNote: null,
      actions: made.actions.map((action, i) => ({ slot: action.slot, channel: action.channel, title: `Idea ${i}`, email: null, tiktok: null, youtube: null,
        instagram: { format: formats[action.channel], purpose: "p", concept: `Concept ${i}`, hook: `Hook ${i}`, caption: i === 0 ? "Celebrate Boxing Day with our cats and a warm cup." : ["", "Our tabby has opinions about your latte.", "Seven chairs, nine cats, one rule: they pick.", "Whiskers first, coffee second, emails never.", "Somebody small has already warmed that sofa.", "Quiet corner, loud purring, warm pastry.", "Bring a book; leave covered in fur."][i % 7], cta: `Step ${i}`, visualDirection: "A cat", script: formats[action.channel] === "reel" ? ["one", "two", "three"] : [], proposedSendAt: null } })),
    };
    return { context, merged: applyCampaignIntelligence({ skeleton: made.actions, summary: made.summary, brief, brand, goalLabel: "Awareness", intelligence, timeZone: DUBAI, channels: ["instagram"], now }) };
  };
  const { context, merged } = build("Meet the cats");
  assert.equal(context.skeleton.slots[0].scheduledFor.weekday, "Saturday");
  assert.ok(context.seasonalCalendar.alreadyPassed.includes("Boxing Day"));
  assert.equal(merged.actions.filter((action) => action.contentSource === "deterministic").length, 1);
  assert.ok(!merged.actions.some((action) => /Boxing Day/.test(action.caption ?? "")));
  assert.ok(build("Boxing Day leftovers sale").merged.actions.some((action) => /Boxing Day/.test(action.caption ?? "")), "the owner's own occasion is kept");
});

/* ── Automatic emails ─────────────────────────────────────────────── */

test("automatic emails may not name a day, unless the brand is about it", () => {
  assert.equal(p.namesAnOccasion(["Happy Halloween from us"], "A café"), true);
  assert.equal(p.namesAnOccasion(["Happy Monday!"], "A café"), true);
  assert.equal(p.namesAnOccasion(["Welcome. Here is how to book."], "A café"), false);
  assert.equal(p.namesAnOccasion(["Your Christmas tree, delivered"], "We sell Christmas trees"), false);
});
