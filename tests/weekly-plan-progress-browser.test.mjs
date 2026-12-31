/** The real Plan page while MARA finishes a requested week: progress, never a false error. Only GET reads happen. */
import assert from "node:assert/strict";
import test from "node:test";
import { measureRenderedPages, RenderedSurfaceUnavailable } from "./helpers/rendered-surface.mjs";
import { planMobileDocument, planMobileStart } from "./helpers/plan-mobile-fixture.mjs";

const html = await planMobileDocument();
const shots = process.env.PLAN_SHOTS;
const start = (planning, extra = "") => `${planMobileStart({ only: ["p-pub", "p-idea"], patch: { "p-idea": { wordsReviewPending: false } } })}
  window.__snapshot.planning = ${JSON.stringify(planning)}; window.__counts = { approvals: 0, problems: 0, mediaWaits: 0, needsYou: 0 }; ${extra}`;
const ready = `await __wait(()=>document.querySelector('[data-plan-post]'),'plan did not render');await __wait(()=>!document.body.innerText.includes('Checking for a saved note'));`;
const facts = `({progress:document.querySelector('[data-planning-progress]')?.innerText??null,unconfirmed:document.querySelector('[data-planning-unconfirmed]')?.innerText??null,
  bar:document.querySelector('[data-planning-progress] [role=progressbar]')?.getAttribute('aria-valuenow')??null,primary:document.querySelector('[data-plan-primary]').innerText.trim(),
  alerts:[...document.querySelectorAll('[role=alert]')].map(x=>x.innerText).filter(Boolean),posts:document.querySelectorAll('[data-plan-post]').length,
  writes:window.__calls.filter(c=>c.method!=='GET').map(c=>c.path)})`;

test("a post with a problem never hides Replenish while the week has open days", async (t) => {
  const base = (extra = "") => `${planMobileStart({})}window.__snapshot.items.find(x=>x.draftId==='p-fail').status='failed';window.__counts={approvals:3,problems:2,mediaWaits:0,needsYou:5};${extra}`;
  const see = `({primary:document.querySelector('[data-plan-primary]').innerText.trim(),beside:document.querySelector('[data-plan-replenish]')?.innerText.trim()??null,
    seen:(()=>{const b=document.querySelector('[data-plan-replenish]')?.getBoundingClientRect();return b?b.width>40&&b.height>=36&&b.right<=innerWidth&&b.bottom<innerHeight:null})(),writes:window.__calls.filter(c=>c.method!=='GET').map(c=>[c.path,c.body?.stage])})`;
  const busy = JSON.stringify({ remaining: 2, retry: 0, unconfirmed: 0 });
  const answer = `const post=window.fetch;window.fetch=async(i,init={})=>{if((init.method||'GET')==='POST'&&String(i)==='/api/plan'){window.__calls.push({method:'POST',path:'/api/plan',body:JSON.parse(init.body)});window.__snapshot={...window.__snapshot,planning:${busy}};return new Response(JSON.stringify({snapshot:window.__snapshot,outcome:{state:'in_progress',added:0,remaining:2,horizonStart:null,horizonEnd:null,addedChannelFormats:[]}}),{status:200,headers:{'Content-Type':'application/json'}});}return post(i,init);};`;
  const ready = `await __wait(()=>document.querySelector('[data-plan-post]'),'plan did not render');await __wait(()=>!document.body.innerText.includes('Checking')&&/Review issues/.test(document.querySelector('[data-plan-primary]').innerText),'not settled');`;
  let results;
  try {
    results = await measureRenderedPages([
      { name: "phone", width: 390, height: 844, mobile: true, onDocumentStart: base(), evaluate: `(async()=>{${ready}return ${see}})()`, ...(shots ? { screenshot: `${shots}/plan-beside-phone.png` } : {}) },
      { name: "desktop", width: 1280, height: 900, onDocumentStart: base(), evaluate: `(async()=>{${ready}return ${see}})()`, ...(shots ? { screenshot: `${shots}/plan-beside-desktop.png` } : {}) },
      { name: "press", width: 390, height: 844, mobile: true, onDocumentStart: base(answer), evaluate: `(async()=>{${ready}(await __wait(()=>{const b=document.querySelector('[data-plan-replenish]');return b&&!b.disabled&&b},'no button')).click();await __wait(()=>document.querySelector('[data-planning-progress]')&&!document.querySelector('[data-plan-replenish]'),'no progress');return ${see}})()` },
      { name: "full week", width: 390, height: 844, mobile: true, onDocumentStart: base("window.__uncovered=[];"), evaluate: `(async()=>{${ready}return ${see}})()` },
      { name: "only lost dates open", width: 390, height: 844, mobile: true, onDocumentStart: base(`window.__snapshot.planning={remaining:0,retry:0,unconfirmed:2};`), evaluate: `(async()=>{${ready}return ${see}})()` },
    ].map((scenario) => ({ html, ...scenario })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return t.skip(error.message);
    throw error;
  }
  for (const r of results) { assert.equal(r.evaluateError, null, `${r.name}: ${r.evaluateError}`); assert.ok(r.documentScrollWidth <= r.innerWidth, r.name); assert.match(r.evaluate.primary, /Review issues/, r.name); }
  const by = Object.fromEntries(results.map((r) => [r.name, r.evaluate]));
  for (const name of ["phone", "desktop"]) { assert.match(by[name].beside, /Replenish plan/, name); assert.equal(by[name].seen, true, name); assert.deepEqual(by[name].writes, [], name); }
  assert.deepEqual(by.press.writes, [["/api/plan", "planning_only"]], "one press, text drafts only");
  assert.equal(by["full week"].beside, null); assert.equal(by["only lost dates open"].beside, null, "never offers a date that cannot be asked for again");
});

test("a week being finished shows progress on phone and desktop, then settles by itself", async (t) => {
  const busy = { remaining: 5, retry: 0, unconfirmed: 0 };
  // A press whose answer is an error, or never arrives, while the server is in fact still working.
  const press = `const post=window.fetch;window.fetch=async(i,init={})=>{if((init.method||'GET')==='POST'&&String(i)==='/api/plan'){window.__calls.push({method:'POST',path:'/api/plan'});window.__snapshot={...window.__snapshot,planning:${JSON.stringify(busy)}};throw new TypeError('connection lost');}return post(i,init);};`;
  let results;
  try {
    results = await measureRenderedPages([
      { name: "phone", width: 390, height: 844, mobile: true, onDocumentStart: start(busy), evaluate: `(async()=>{${ready}return ${facts}})()`, ...(shots ? { screenshot: `${shots}/plan-progress-phone.png` } : {}) },
      { name: "desktop", width: 1280, height: 900, onDocumentStart: start(busy), evaluate: `(async()=>{${ready}return ${facts}})()`, ...(shots ? { screenshot: `${shots}/plan-progress-desktop.png` } : {}) },
      { name: "unconfirmed", width: 390, height: 844, mobile: true, onDocumentStart: start({ remaining: 0, retry: 0, unconfirmed: 1 }), evaluate: `(async()=>{${ready}return ${facts}})()` },
      { name: "retry", width: 390, height: 844, mobile: true, onDocumentStart: start({ remaining: 0, retry: 2, unconfirmed: 0 }), evaluate: `(async()=>{${ready}await __wait(()=>!/Checking/.test(document.querySelector('[data-plan-primary]').innerText),'note check never ended');return ${facts}})()` },
      { name: "lost press", width: 390, height: 844, mobile: true, onDocumentStart: start(null, press), evaluate: `(async()=>{${ready}(await __wait(()=>{const b=document.querySelector('[data-plan-primary]');return b&&!b.disabled&&/Replenish/.test(b.innerText)&&b},'no button')).click();await __wait(()=>document.querySelector('[data-planning-progress]'),'no progress');return ${facts}})()` },
      { name: "finishes", width: 390, height: 844, mobile: true, onDocumentStart: `const every=window.setInterval.bind(window);window.setInterval=(f,ms,...a)=>every(f,ms===15000?60:ms,...a);${start({ ...busy, remaining: 1 })}`,
        evaluate: `(async()=>{${ready}const {planning,...rest}=window.__snapshot;window.__snapshot=rest;await __wait(()=>!document.querySelector('[data-planning-progress]'),'progress stayed');return ${facts}})()` },
    ].map((scenario) => ({ html, ...scenario })));
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) return t.skip(error.message);
    throw error;
  }
  for (const r of results) {
    assert.equal(r.evaluateError, null, `${r.name}: ${r.evaluateError}`);
    assert.deepEqual(r.consoleMessages.filter((m) => m.level === "exception"), [], r.name);
    assert.ok(r.documentScrollWidth <= r.innerWidth, r.name);
  }
  const by = Object.fromEntries(results.map((r) => [r.name, r.evaluate]));
  for (const name of ["phone", "desktop", "lost press"]) {
    assert.match(by[name].progress, /MARA is planning your week/, name); assert.match(by[name].progress, /2 of 7 posts ready/, name);
    assert.equal(by[name].bar, "2"); assert.deepEqual(by[name].alerts, [], name); assert.doesNotMatch(by[name].primary, /Replenish|Build/, name);
  }
  assert.deepEqual(by.phone.writes, []); assert.deepEqual(by["lost press"].writes, ["/api/plan"]);
  assert.match(by.unconfirmed.unconfirmed, /doesn’t ask twice/); assert.equal(by.unconfirmed.progress, null);
  assert.match(by.retry.primary, /Retry unplanned dates/);
  assert.equal(by.finishes.progress, null); assert.deepEqual(by.finishes.writes, []);
});
