// The Weekly Plan and the post editor for an owner whose videos are films, and for one whose videos aren't.
import assert from "node:assert/strict";
import test from "node:test";
import { planMobileDocument, planMobileStart } from "./helpers/plan-mobile-fixture.mjs";
import { HOLD_JS } from "./helpers/hold.mjs";
import { measureRenderedPages } from "./helpers/rendered-surface.mjs";

const start = (films) => `${planMobileStart()}
  ${HOLD_JS}
  window.__films = ${films}; window.__arrive = () => { const item = window.__snapshot.items.find((entry) => entry.draftId === "p-fail"); Object.assign(item, { contentVersion: item.contentVersion + 1, hasMedia: true, status: "ready_for_review", statusLabel: "Ready for review", failedStage: null, mediaStatus: "completed", ...(window.__alsoWords ?? {}) }); }; window.__film = null; window.__sent = [];
  const film = (step) => ({ id: "f-1", step, title: "The empty table", test: true, createdAt: "2035-03-11T06:00:00Z", ended: null, draftId: step === "done" ? "p-fail" : null, post: { id: "p-fail", inside: step === "done" ? true : null, studio: true },
    plan: step === "planning" ? null : { idea: "A table fills up.", truth: "People miss slow mornings.", seconds: 12, scenes: [{ what: "The room", words: ["Slow down"], seconds: 4 }], filmed: [{ what: "Hands set a cup down", person: "", says: [] }], uses: [], credits: 60 }, leftOut: [], corrections: 0, paused: false });
  const inner = window.fetch; window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.origin); if (!url.pathname.startsWith("/api/voom/films")) return inner(input, init);
    const method = (init.method || "GET").toUpperCase(), body = init.body ? JSON.parse(init.body) : null; window.__sent.push([method, url.pathname + url.search, body]);
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
    if (window.__broken) return json({ error: "Films aren't available right now. Nothing was charged. Please try again in a moment." }, 503);
    if (url.pathname === "/api/voom/films" && method === "POST") { window.__film = film("planning"); return json({ id: "f-1" }); }
    if (url.pathname === "/api/voom/films") return json({ open: true, approved: true, paused: false, allowed: true, week: { limit: 2, made: 0, tries: 0, full: false }, credits: 240, product: true, film: window.__film, elsewhere: null });
    if (body?.action === "approve") { window.__film = film("done"); window.__arrive?.(); } else if (body?.action === "go_on" && window.__film.step === "planning") window.__film = film("approve");
    return json(window.__film);
  };`;
const evaluate = (body) => `(async () => { const text = () => __dialog().innerText, button = (words) => [...__dialog().querySelectorAll("button")].find((item) => item.textContent.includes(words) && !item.closest("details:not([open])")); ${body} })()`;
const run = async (pages) => (await measureRenderedPages(pages)).map((page) => { assert.equal(page.evaluateError, null, `${page.name}: ${page.evaluateError}`); return { name: page.name, ...page.evaluate }; });

test("in the Weekly Plan a film owner plans, prices and approves a film without leaving the post", { timeout: 180000 }, async () => {
  const html = await planMobileDocument(), journey = evaluate(`
    await __openPost("Behind the counter"); await __wait(() => button("Plan this video with MARA"), "no film button " + text().slice(0, 600)); const out = { shut: Boolean(__dialog().querySelector("details:not([open])")), older: /quick silent video/.test([...__dialog().querySelectorAll("button")].filter((item) => !item.closest("details")).map((item) => item.textContent).join()), regenerate: Boolean(button("Regenerate")), wide: document.documentElement.scrollWidth > innerWidth };
    button("Plan this video with MARA").click(); await __wait(() => /MARA's plan: The empty table/.test(text()), "no plan " + text().slice(0, 900), 12000);
    out.warned = /waits for you to approve it again/.test(text()); out.sample = /This is a test/.test(text()); out.price = /60/.test(text()); out.wide2 = document.documentElement.scrollWidth > innerWidth; const yes = [...__dialog().querySelectorAll("[data-post-film] button")].find((item) => /make|approve/i.test(item.textContent)); out.before = window.__sent.filter((call) => call[2]?.action === "approve").length;
    await __hold(yes); await __wait(() => /MARA's film is in this post/.test(text()), "not done " + text().slice(0, 900), 12000);
    out.sent = window.__sent.filter((call) => call[0] === "POST" && call[2]?.action !== "go_on").map((call) => [call[1], call[2]]); out.blocked = window.__blocked; out.conflict = /A newer version exists/.test(text()); return out;`);
  for (const out of await run([{ name: "phone", html, width: 360, height: 800, mobile: true, onDocumentStart: start(true), evaluate: journey }, { name: "desktop", html, width: 1280, height: 900, mobile: false, onDocumentStart: start(true), evaluate: journey }])) {
    assert.deepEqual([out.shut, out.older, out.regenerate, out.wide, out.wide2], [true, false, false, false, false], `${out.name}: the older video is offered apart, closed, and nothing overflows`); assert.ok(out.warned && out.sample && out.price); assert.equal(out.before, 0);
    assert.deepEqual(out.sent[0], ["/api/voom/films", { post: "p-fail", wish: { note: "" } }]); assert.equal(out.sent.length, 2, "one plan and one approval"); assert.equal(out.sent[1][1].action, "approve"); assert.equal(out.sent[1][1].credits, 60); assert.deepEqual(out.blocked, []); assert.equal(out.conflict, false, `${out.name}: a new video isn't a conflict with words the owner confirmed`);
  }
});

test("when films can't be read nothing older is offered, and owners without films see what they always saw", { timeout: 180000 }, async () => {
  const html = await planMobileDocument();
  const [broken] = await run([{ name: "broken", html, width: 390, height: 844, mobile: true, onDocumentStart: `${start(true)} window.__broken = true;`, evaluate: evaluate(`await __openPost("Behind the counter"); await __wait(() => /Films aren't available right now/.test(text()), "no words " + text().slice(0, 600)); return { quick: /quick/i.test(__dialog().textContent), again: Boolean(button("Try again")) };`) }]);
  assert.deepEqual([broken.quick, broken.again], [false, true]);
  const [plain] = await run([{ name: "plain", html, width: 390, height: 844, mobile: true, onDocumentStart: start(false), evaluate: evaluate(`await __openPost("Behind the counter"); await new Promise((done) => setTimeout(done, 400)); return { film: Boolean(document.querySelector("[data-post-film]")), asked: window.__sent.length, words: text() };`) }]);
  assert.equal(plain.film, false); assert.equal(plain.asked, 0, "the film routes aren't even asked"); assert.doesNotMatch(plain.words, /Plan this video|older quick/);
});

test("if the words changed as well, the Weekly Plan still says so before anything goes on", { timeout: 120000 }, async () => {
  const html = await planMobileDocument(), [out] = await run([{ name: "both", html, width: 390, height: 844, mobile: true, onDocumentStart: `${start(true)} window.__alsoWords = { wordsFingerprint: "b".repeat(64), caption: "Someone else's words" };`, evaluate: evaluate(`
    await __openPost("Behind the counter"); await __wait(() => button("Plan this video with MARA"), "no film button"); button("Plan this video with MARA").click(); await __wait(() => /MARA's plan: The empty table/.test(text()), "no plan", 12000);
    await __hold([...__dialog().querySelectorAll("[data-post-film] button")].find((item) => /make this film/i.test(item.textContent))); await __wait(() => /A newer version exists/.test(__dialog().textContent), "no warning " + text().slice(0, 600), 12000); return { kept: __dialog().querySelector("textarea").value };`) }]);
  assert.equal(out.kept, "Five in the morning looks like this.");
});
