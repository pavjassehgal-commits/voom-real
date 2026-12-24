/**
 * Phase 4B corrective pass — real Plan and modal journeys in headless Chromium.
 *
 * The fixture exercises the customer-facing Plan CTA, weekly-note guard, the
 * plan-item review dialog (focus containment, unsaved-close protection, sticky
 * actions), and the explicit words-only confirmation. Requests are synthetic,
 * local-only, and fail closed. Screenshots are written to the ignored
 * `artifacts/phase4b-corrective/` review folder at 320px, 390px, and desktop.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync } from "node:fs";
import {
  RenderedSurfaceUnavailable,
  documentFrom,
  findBrowser,
  measureRenderedPages,
  withClientBundle,
} from "./helpers/rendered-surface.mjs";
import { buildClientBundle } from "./helpers/client-bundle.mjs";

mkdirSync("artifacts/phase4b-corrective", { recursive: true });

const PLAN_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { PlanWorkspace } from "@/components/voom/operating/PlanWorkspace";
  import { EMPTY_SNAPSHOT } from "@/lib/voom/workflow/read";

  const fixture = window.__planFixture ?? {};
  const item = {
    draftId: "p-1", contentVersion: 1, channel: "instagram", channelLabel: "Instagram",
    contentType: "post", contentTypeLabel: "Post", sourceLabel: "Marketing Plan",
    sourcePlanId: "plan-1", sourcePlanItemKey: "p-1", status: "planned", statusLabel: "Planned",
    concept: "Morning espresso", publishAt: "2035-03-11T10:00:00.000Z",
    localDate: "2035-03-11", slotDate: "2035-03-11", dayLabel: "Tue", localTime: "2:00 PM",
    queueStatus: null, approvalGranted: false, approvalActionId: null, failedStage: null,
    description: "", script: [], format: "post", hasMedia: false, mediaStatus: null,
    mediaPreviewUrl: null, mediaMimeType: null, caption: "Original caption", connectionReady: false,
  };
  const firstItem = { ...item, ...(fixture.item ?? {}) };
  const baseSnapshot = {
    ...EMPTY_SNAPSHOT, today: "2035-03-11", planId: "plan-1", planValidFrom: "2035-03-10",
    planValidUntil: "2035-03-17", mode: "assisted", selectedChannels: ["instagram"],
    planDraftIds: ["p-1"], items: [firstItem],
  };
  const snapshot = { ...baseSnapshot, ...(fixture.snapshot ?? {}) };
  const uncoveredDates = fixture.uncoveredDates ?? ["2035-03-13"];
  window.__snapshot = snapshot;
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <div className="min-h-screen bg-bg text-text"><PlanWorkspace initial={snapshot} ownerId="owner-a" uncoveredDates={uncoveredDates} campaignsInUse={fixture.campaignsInUse ?? false} /></div>
    </Providers>,
  );
`;

const ON_START = `
  window.__blockedRequests = [];
  window.__fetchLog = [];
  window.__words = {
    id: "p-1", version: 1, fingerprint: "${"a".repeat(64)}", title: "Morning espresso",
    caption: "Original caption", mediaBrief: "A warm cup of espresso in morning light.",
    description: "", script: [], channel: "instagram", reviewed: false, hasMedia: false,
    imageSupported: true, credits: 5, remaining: 20, entitled: true,
  };
  window.fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : (input && input.url) || String(input);
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) {
      window.__blockedRequests.push(url.href);
      throw new Error("External request blocked by Phase 4B fixture: " + url.href);
    }
    const method = (init.method || "GET").toUpperCase();
    let body = null;
    if (typeof init.body === "string") { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    const path = url.pathname + url.search;
    window.__fetchLog.push({ method, path, body });
    const json = (value, status = 200) => new Response(JSON.stringify(value), {
      status, headers: { "Content-Type": "application/json" },
    });

    if (url.pathname === "/api/integrations/instagram/status" && method === "GET") {
      return json({ connected: false });
    }
    if (url.pathname === "/api/plan/weekly-note" && method === "GET") {
      return json({ ownerId: "owner-a", week: "2035-03-05", until: "2035-03-11", note: "A new seasonal drink arrives on Friday." });
    }
    if (url.pathname === "/api/plan/weekly" && method === "GET") {
      return json({ ownerId: "owner-a", today: "2035-03-11", until: "2035-03-17", timeZone: "Asia/Dubai", rows: [] });
    }
    if (url.pathname === "/api/plan/one-off" && method === "GET") {
      return json({ ownerId: "owner-a", items: [], limited: false });
    }
    if (url.pathname === "/api/voom/workflow" && method === "GET") {
      return json({ ownerId: "owner-a", snapshot: window.__snapshot,
        attention: { counts: { approvals: 0, problems: 0, mediaWaits: 0, needsYou: 0 } } });
    }
    if (url.pathname === "/api/plan" && method === "GET") return json({ snapshot: window.__snapshot });
    if (url.pathname === "/api/plan/items/p-1/words" && method === "GET") {
      return json({ ownerId: "owner-a", words: window.__words });
    }
    if (url.pathname === "/api/plan/items/p-1/words" && method === "POST") {
      if (body?.action === "review") {
        window.__words = { ...window.__words, reviewed: true };
        return json({ ownerId: "owner-a", words: window.__words, message: "Words confirmed." });
      }
      if (body?.action === "save") {
        window.__words = { ...window.__words, ...body.words, version: window.__words.version + 1, fingerprint: "${"b".repeat(64)}", reviewed: false };
        return json({ ownerId: "owner-a", words: window.__words, message: "Words saved." });
      }
      return json({ ownerId: "owner-a", error: "Unsupported fixture action." }, 400);
    }

    window.__blockedRequests.push(method + " " + path);
    throw new Error("Unmocked local request: " + method + " " + path);
  };
  window.__sleep = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
  window.__waitFor = async (fn, ms = 5000, message = "timed out") => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(typeof message === "function" ? message() : message);
  };
  window.__setText = (element, value) => {
    const prototype = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value").set;
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };
  window.__planReady = async () => {
    document.documentElement.classList.add("voom-shell");
    document.body.classList.add("voom-shell");
    await __waitFor(() => [...document.querySelectorAll("header button")]
      .some((button) => /^(Replenish plan|Build plan)$/.test(button.textContent.trim()) && !button.disabled)
      && !document.querySelector("#one-off-posts")?.textContent.includes("Updating"),
      5000, "Plan did not finish loading its weekly note and one-off summary");
  };
  window.__openPlanItem = async () => {
    await __planReady();
    const opener = [...document.querySelectorAll("button")].find((button) => button.textContent.includes("Morning espresso"));
    if (!opener) throw new Error("The real Plan week card was not rendered");
    window.__planOpener = opener;
    opener.focus();
    opener.click();
    await __waitFor(() => {
      const dialog = document.querySelector('[role="dialog"][aria-modal="true"]');
      return dialog && dialog.innerText.includes("Review the words")
        && [...dialog.querySelectorAll("textarea")].some(field => field.value === "Original caption");
    }, 5000, "Plan item dialog did not load");
    await __waitFor(() => document.querySelector('[role="dialog"] button')?.getAttribute("aria-label") === "Close post", 3000, "Plan dialog close control missing");
  };
`;

function withPlanFixture(fixture) {
  return `${ON_START}\nwindow.__planFixture = ${JSON.stringify(fixture)};`;
}

const html = withClientBundle(await documentFrom('<div id="root"></div>'), buildClientBundle(PLAN_ENTRY));
let browserChecked = false;
let browserAvailable = false;
function hasBrowser() {
  if (!browserChecked) { browserChecked = true; browserAvailable = Boolean(findBrowser()); }
  return browserAvailable;
}
function assertClean(result, label) {
  assert.equal(result.evaluateError, null,
    `${label}: evaluateError=${JSON.stringify(result.evaluateError)} console=${JSON.stringify(result.consoleMessages.slice(-4))} body=${JSON.stringify((result.bodyText ?? "").slice(0, 260))}`);
  const bad = result.consoleMessages.filter((message) => message.level === "exception" || message.level === "error");
  assert.deepEqual(bad, [], `${label}: browser errors ${JSON.stringify(bad)}`);
  assert.ok(result.documentScrollWidth <= result.innerWidth + 1 && result.bodyScrollWidth <= result.innerWidth + 1,
    `${label} ${result.innerWidth}px overflow doc=${result.documentScrollWidth} body=${result.bodyScrollWidth} offenders=${JSON.stringify(result.overflowing?.slice(0, 6))}`);
}

async function render(t, scenarios) {
  if (!hasBrowser()) { t.skip("no Chromium available for Phase 4B corrective browser evidence"); return null; }
  try { return await measureRenderedPages(scenarios); }
  catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) { browserAvailable = false; t.skip(error.message); return null; }
    throw error;
  }
}

test("Phase 4B corrective — Plan primary action is usable at 320, 390 and desktop", { timeout: 120000 }, async (t) => {
  const viewports = [
    { name: "plan-page-320", width: 320, height: 844 },
    { name: "plan-page-390", width: 390, height: 844 },
    { name: "plan-page-desktop", width: 1440, height: 900 },
  ];
  const results = await render(t, viewports.map(({ name, width, height }) => ({
    name, html, width, height, onDocumentStart: ON_START,
    screenshot: `artifacts/phase4b-corrective/${name}.png`,
    evaluate: `(async()=>{
      await __planReady();
      await __waitFor(()=>!document.querySelector('#weekly-review'),3000,'empty weekly review was not removed');
      const button=document.querySelector('[data-plan-primary]');
      const parent=button.parentElement.getBoundingClientRect(),rect=button.getBoundingClientRect();
      const oneOff=document.querySelector('#one-off-posts')?.closest('details');
      const settings=document.querySelector('details:not(:has(#one-off-posts))');
      const note=document.querySelector('[aria-label="Week in words"]');
      return {enabled:!button.disabled,label:button.textContent.trim(),buttonWidth:Math.round(rect.width),actionRowWidth:Math.round(parent.width),fullWidth:rect.width+document.querySelector("[data-plan-add]").getBoundingClientRect().width+8>=parent.width-1||rect.width>=parent.width-1,hasOverflow:document.documentElement.scrollWidth>innerWidth,buildHint:document.getElementById('plan-build-hint')?.textContent.trim()||null,primaryCount:document.querySelectorAll('[data-plan-primary]').length,oneOffCollapsed:oneOff?.open===false,settingsCollapsed:settings?.open===false,notePreservesExisting:note?.textContent.includes('existing posts and credits stay unchanged')};
    })()`,
  })));
  if (!results) return;
  for (const result of results) assertClean(result, result.name);
  for (const result of results) {
    assert.equal(result.evaluate.enabled, true, `${result.name}: saved weekly note unlocks the plan action`);
    assert.equal(result.evaluate.hasOverflow, false, `${result.name}: page fits the viewport`);
    assert.equal(result.evaluate.buildHint, null, `${result.name}: no stale disabled explanation after note load`);
    assert.equal(result.evaluate.primaryCount, 1, `${result.name}: exactly one primary next action`);
    assert.equal(result.evaluate.oneOffCollapsed, true, `${result.name}: standalone posts do not displace the plan`);
    assert.equal(result.evaluate.settingsCollapsed, true, `${result.name}: secondary plan details stay out of the first view`);
    assert.equal(result.evaluate.notePreservesExisting, true, `${result.name}: the note remains confined to new ideas and credits are unchanged`);
  }
  for (const result of results.filter((entry) => entry.innerWidth < 640)) {
    assert.equal(result.evaluate.fullWidth, true, `${result.name}: primary action and Add post fill the mobile action row (${JSON.stringify(result.evaluate)})`);
  }
});

test("Plan progress changes its single next action from setup through review and a ready week", { timeout: 90000 }, async (t) => {
  const cases = [
    { name: "setup", state: "setup", action: "Choose channels", fixture: { snapshot: { selectedChannels: [], planId: null, planDraftIds: [], items: [] }, uncoveredDates: [] } },
    { name: "start", state: "start", action: "Build plan", fixture: { snapshot: { selectedChannels: ["instagram"], planId: null, planDraftIds: [], items: [] }, uncoveredDates: [] } },
    { name: "attention", state: "attention", action: "Review issues", fixture: { item: { status: "failed", failedStage: "media" }, uncoveredDates: [] } },
    { name: "review", state: "review", action: "Review posts", fixture: { item: { wordsReviewPending: true }, uncoveredDates: [] } },
    { name: "gaps", state: "gaps", action: "Replenish plan", fixture: { uncoveredDates: ["2035-03-13"] } },
    { name: "media", state: "media", action: "View your week", fixture: { item: { status: "waiting_for_media" }, uncoveredDates: [] } },
    { name: "ready", state: "ready", action: "Replenish plan", fixture: { item: { status: "scheduled", queueStatus: "scheduled", approvalGranted: true }, uncoveredDates: [] } },
  ];
  const results = await render(t, cases.map((scenario) => ({
    name: `progress-${scenario.name}`, html, width: 390, height: 844,
    onDocumentStart: withPlanFixture(scenario.fixture),
    evaluate: `(async()=>{
      const root=await __waitFor(()=>document.querySelector('[data-plan-progress]'),5000,'progress header missing');
      const action=await __waitFor(()=>{const button=root.querySelector('[data-plan-primary]');return button&&button.textContent.trim()==='${scenario.action}'&&!button.disabled?button:null},5000,'state-specific action did not become ready');
      await __waitFor(()=>!document.querySelector('#weekly-review'),3000,'empty review section remained visible');
      const oneOff=document.querySelector('#one-off-posts')?.closest('details');
      return {state:root.getAttribute('data-plan-progress'),label:action.textContent.trim(),primaryCount:root.querySelectorAll('[data-plan-primary]').length,buildActionCount:[...root.querySelectorAll('button')].filter(button=>/^(Build plan|Replenish plan)$/.test(button.textContent.trim())).length,oneOffCollapsed:oneOff?.open===false,settingsCollapsed:[...root.querySelectorAll('details')].some(details=>!details.open&&!details.querySelector('#one-off-posts'))};
    })()`,
  })));
  if (!results) return;
  for (const [index, result] of results.entries()) {
    assertClean(result, `progress-${cases[index].name}`);
    assert.equal(result.evaluate.state, cases[index].state);
    assert.equal(result.evaluate.label, cases[index].action);
    assert.equal(result.evaluate.primaryCount, 1, `${cases[index].name}: one primary action`);
    assert.equal(result.evaluate.oneOffCollapsed, true, `${cases[index].name}: one-off list stays collapsed`);
    assert.equal(result.evaluate.settingsCollapsed, true, `${cases[index].name}: secondary details stay collapsed`);
    if (cases[index].name === "start") assert.equal(result.evaluate.buildActionCount, 1, "empty state has no duplicate Build button");
  }
});

test("collapsed Plan details retain timezone and navigation without surfacing unused campaign discovery", { timeout: 60000 }, async (t) => {
  const scenarios = [false, true].map((campaignsInUse) => ({
    name: campaignsInUse ? "plan-details-with-campaign-history" : "plan-details-no-campaign-history",
    html, width: 390, height: 844,
    onDocumentStart: withPlanFixture({ campaignsInUse }),
    evaluate: `(async()=>{
      await __planReady();
      const details=[...document.querySelectorAll('details')].find(element=>element.querySelector('#plan-mix'));
      const startsCollapsed=details?.open===false;
      details.open=true;await __sleep(50);
      return {startsCollapsed,copy:details.textContent.replace(/\\s+/g,' ').trim(),links:[...details.querySelectorAll('a')].map(link=>({text:link.textContent.trim(),href:link.getAttribute('href')}))};
    })()`,
  }));
  const results = await render(t, scenarios);
  if (!results) return;
  for (const result of results) assertClean(result, result.name);
  for (const result of results) {
    assert.equal(result.evaluate.startsCollapsed, true, `${result.name}: secondary information is initially tucked away`);
    assert.ok(result.evaluate.copy.includes("Asia/Dubai"), `${result.name}: the plan timezone remains available`);
    assert.ok(["Today", "Approvals", "Content Calendar"].every(label => result.evaluate.links.some(link => link.text === label)), `${result.name}: the established destinations remain available`);
    assert.match(result.evaluate.copy, /never duplicated/i, `${result.name}: cadence still explains that existing date items are reused`);
  }
  assert.equal(results[0].evaluate.links.some(link => link.text === "Campaigns" || link.text === "Email Flows"), false, "unused email surfaces are not rediscovered for owners without history");
  assert.equal(results[1].evaluate.links.some(link => link.text === "Campaigns"), true, "owners with campaign history retain their campaign route");
  assert.equal(results[1].evaluate.links.some(link => link.text === "Email Flows"), true, "owners with campaign history retain their email-flow route");
});

test("Plan weekly-note edits keep the primary action disabled with an adjacent reason", { timeout: 60000 }, async (t) => {
  const [result] = await render(t, [{
    name: "plan-weekly-note-guard-390", html, width: 390, height: 844, onDocumentStart: ON_START,
    screenshot: "artifacts/phase4b-corrective/plan-weekly-note-guard-390.png",
    evaluate: `(async()=>{
      await __planReady();
      const action=[...document.querySelectorAll('header button')].find(button=>button.textContent.includes('Replenish plan'));
      [...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='Edit note').click();
      const note=await __waitFor(()=>document.querySelector('#plan-weekly-note'),2000,'weekly note editor did not open');
      __setText(note,note.value+' Consider a non-coffee option.');
      await __waitFor(()=>action.disabled&&document.getElementById('plan-build-hint')?.textContent.includes('Save the weekly note'),2000,'unsaved note did not guard Replenish');
      return {disabled:action.disabled,hint:document.getElementById('plan-build-hint').textContent.trim(),liveRegion:document.getElementById('plan-build-hint').getAttribute('role'),writes:window.__fetchLog.filter(call=>call.method!=='GET').length};
    })()`,
  }]);
  if (!result) return;
  assertClean(result, "plan-weekly-note-guard-390");
  assert.equal(result.evaluate.disabled, true);
  assert.match(result.evaluate.hint, /Save the weekly note before building or replenishing/);
  assert.equal(result.evaluate.liveRegion, "status");
  assert.equal(result.evaluate.writes, 0, "typing an unsaved note submits no request");
});

test("Plan-item dialog is labelled, focus-contained, opaque, and sticky at 320px", { timeout: 60000 }, async (t) => {
  const [result] = await render(t, [{
    name: "plan-item-dialog-320", html, width: 320, height: 844, onDocumentStart: ON_START,
    screenshot: "artifacts/phase4b-corrective/plan-item-dialog-320.png",
    evaluate: `(async()=>{
      await __openPlanItem();
      // Measure the settled dialog: on a phone it slides up into place first (finite animations only).
      const entering=document.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime));
      await Promise.race([Promise.all(entering.map(a=>a.finished.catch(()=>{}))),__sleep(3000).then(()=>{throw new Error('the dialog never settled');})]);
      const dialog=document.querySelector('[role="dialog"][aria-modal="true"]'),shell=dialog.firstElementChild;
      const titleId=dialog.getAttribute('aria-labelledby'),title=titleId&&document.getElementById(titleId);
      const close=dialog.querySelector('[data-plan-dialog-close]');
      for(let index=0;index<20;index++)document.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}));
      const focusContained=dialog.contains(document.activeElement);
      shell.scrollTop=shell.scrollHeight;await __sleep(80);
      const head=dialog.querySelector('div.sticky.top-0'),foot=dialog.querySelector('div.sticky.bottom-0'),shellRect=shell.getBoundingClientRect(),headRect=head.getBoundingClientRect(),footRect=foot.getBoundingClientRect();
      const report={labelled:Boolean(title&&title.textContent.includes('Morning espresso')),focusedOnOpen:dialog.contains(close),focusContained,bodyLocked:document.body.style.overflow==='hidden',rootLocked:document.documentElement.style.overflow==='hidden',overscrollLocked:document.documentElement.style.overscrollBehavior==='none'&&document.body.style.overscrollBehavior==='none',stickyHead:Math.abs(headRect.top-shellRect.top)<4,stickyFoot:footRect.height>0&&footRect.bottom<=innerHeight+1,primary:[...foot.querySelectorAll('button')].map(button=>({text:button.textContent.trim(),width:Math.round(button.getBoundingClientRect().width)})),background:getComputedStyle(shell).backgroundColor,blockedRequests:window.__blockedRequests};
      shell.scrollTop=0;await __sleep(50);return report;
    })()`,
  }]);
  if (!result) return;
  assertClean(result, "plan-item-dialog-320");
  assert.deepEqual({labelled:result.evaluate.labelled,focusedOnOpen:result.evaluate.focusedOnOpen,focusContained:result.evaluate.focusContained,bodyLocked:result.evaluate.bodyLocked,rootLocked:result.evaluate.rootLocked,overscrollLocked:result.evaluate.overscrollLocked,stickyHead:result.evaluate.stickyHead,stickyFoot:result.evaluate.stickyFoot,blockedRequests:result.evaluate.blockedRequests},
    {labelled:true,focusedOnOpen:true,focusContained:true,bodyLocked:true,rootLocked:true,overscrollLocked:true,stickyHead:true,stickyFoot:true,blockedRequests:[]},  JSON.stringify(result.evaluate));
});

test("unsaved Plan words stay open after Escape and require an explicit discard at 390px", { timeout: 60000 }, async (t) => {
  const [result] = await render(t, [{
    name: "plan-item-unsaved-close-390", html, width: 390, height: 844, onDocumentStart: ON_START,
    screenshot: "artifacts/phase4b-corrective/plan-item-unsaved-close-390.png",
    evaluate: `(async()=>{
      await __openPlanItem();
      const dialog=document.querySelector('[role="dialog"]'),caption=[...dialog.querySelectorAll('textarea')].find(field=>field.value==='Original caption');
      __setText(caption,'Unsaved browser edit');
      await __waitFor(()=>[...dialog.querySelectorAll('button')].some(button=>button.textContent.trim()==='Save words'&&!button.disabled),2000,'sticky Save words action not updated');
      const background=document.createElement('button');background.textContent='Background-only action';background.style.cssText='position:fixed;left:0;top:0;width:40px;height:40px;z-index:1';document.body.appendChild(background);
      let backgroundActivations=0;background.addEventListener('click',()=>backgroundActivations++);
      const hit=document.elementFromPoint(8,8),backgroundCovered=hit!==background;
      hit.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
      await __waitFor(()=>dialog.innerText.includes('Unsaved word changes will be discarded'),2000,'backdrop tap did not stay inside the dirty editor');
      const backgroundUntouched=backgroundActivations===0&&Boolean(document.querySelector('[role="dialog"]'));
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      await __waitFor(()=>dialog.innerText.includes('Unsaved word changes will be discarded'),2000,'close confirmation did not appear');
      await __sleep(250);
      const discard=[...dialog.querySelectorAll('button')].find(button=>button.textContent.trim()==='Discard changes');
      return {dialogStayedOpen:Boolean(document.querySelector('[role="dialog"]')),backgroundCovered,backgroundUntouched,prompt:dialog.innerText.includes('Unsaved word changes will be discarded'),focusMovedToKeepEditing:document.activeElement.textContent.trim()==='Keep editing',saveAction:[...dialog.querySelectorAll('button')].some(button=>button.textContent.trim()==='Save words'),writes:window.__fetchLog.filter(call=>call.method==='POST').length,blocked:window.__blockedRequests,caption:caption.value,discardColor:getComputedStyle(discard).color,discardBg:getComputedStyle(discard).backgroundColor};
    })()`,
  }]);
  if (!result) return;
  assertClean(result, "plan-item-unsaved-close-390");
  assert.equal(result.evaluate.dialogStayedOpen, true);
  assert.equal(result.evaluate.prompt, true);
  assert.equal(result.evaluate.backgroundCovered, true, "the dialog backdrop is the hit target above the page");
  assert.equal(result.evaluate.backgroundUntouched, true, "a backdrop tap never activates the page behind the dirty editor");
  assert.equal(result.evaluate.focusMovedToKeepEditing, true);
  assert.equal(result.evaluate.saveAction, false, "confirmation replaces the normal footer actions");
  assert.equal(result.evaluate.discardColor, "rgb(192, 53, 45)", "discard remains high-contrast on the light footer");
  assert.equal(result.evaluate.discardBg, "rgb(253, 236, 234)", "discard keeps its semantic danger tint");
  assert.equal(result.evaluate.writes, 0, "attempting to close does not save or discard implicitly");
  assert.deepEqual(result.evaluate.blocked, []);
  assert.equal(result.evaluate.caption, "Unsaved browser edit");
});

test("Plan words-only journey saves a reviewed version; discard and Escape never approve or generate", { timeout: 90000 }, async (t) => {
  const [result] = await render(t, [{
    name: "plan-item-journey-desktop", html, width: 1440, height: 900, onDocumentStart: ON_START,
    screenshot: "artifacts/phase4b-corrective/plan-item-journey-desktop.png",
    evaluate: `(async()=>{
      await __openPlanItem();
      const opener=window.__planOpener,first=document.querySelector('[role="dialog"]');
      const caption=[...first.querySelectorAll('textarea')].find(field=>field.value==='Original caption');
      __setText(caption,'Temporary edit that should be discarded');
      await __waitFor(()=>[...first.querySelectorAll('button')].some(button=>button.textContent.trim()==='Save words'),2000,'dirty state not shown');
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      await __waitFor(()=>first.innerText.includes('Unsaved word changes will be discarded'),2000,'first close attempt not guarded');
      [...first.querySelectorAll('button')].find(button=>button.textContent.trim()==='Keep editing').click();
      await __waitFor(()=>!first.innerText.includes('Unsaved word changes will be discarded'),1000,'Keep editing did not return to the form');
      const sameText=caption.value==='Temporary edit that should be discarded';
      const close=first.querySelector('[data-plan-dialog-close]');close.click();
      await __waitFor(()=>first.innerText.includes('Unsaved word changes will be discarded'),1000,'close control did not guard dirty words');
      [...first.querySelectorAll('button')].find(button=>button.textContent.trim()==='Discard changes').click();
      await __waitFor(()=>!document.querySelector('[role="dialog"][aria-modal="true"]'),2000,'discard did not close the Plan dialog');
      const focusReturned=document.activeElement===opener,bodyRestored=document.body.style.overflow===''&&document.documentElement.style.overflow==='',overscrollRestored=document.body.style.overscrollBehavior===''&&document.documentElement.style.overscrollBehavior==='';
      opener.click();
      await __waitFor(()=>document.querySelector('[role="dialog"]')?.innerText.includes('Review the words'),3000,'reopen after discard failed');
      const second=document.querySelector('[role="dialog"]');
      const reviewedCaption=[...second.querySelectorAll('textarea')].find(field=>field.value==='Original caption');
      __setText(reviewedCaption,'Reviewed caption');
      await __waitFor(()=>[...second.querySelectorAll('button')].some(button=>button.textContent.trim()==='Save words'&&!button.disabled),2000,'Save words action unavailable');
      [...second.querySelectorAll('button')].find(button=>button.textContent.trim()==='Save words').click();
      await __waitFor(()=>second.innerText.includes('Words saved.')&&reviewedCaption.value==='Reviewed caption',3000,'edited words did not save');
      const confirm=await __waitFor(()=>[...second.querySelectorAll('button')].find(button=>button.textContent.trim()==='Confirm words only'&&!button.disabled),2000,'words-only action unavailable after save');
      confirm.click();
      await __waitFor(()=>second.innerText.includes('Words confirmed.'),3000,'words-only confirmation did not complete');
      await __waitFor(()=>![...second.querySelectorAll('button')].some(button=>button.textContent.trim()==='Confirm words only'),2000,'confirmed action still available');
      await __waitFor(()=>[...second.querySelectorAll('fieldset input,fieldset textarea')].every(field=>!field.disabled),2000,'words-only request did not settle');
      const posts=window.__fetchLog.filter(call=>call.method==='POST').map(call=>call.body?.action);
      const finalWords=second.innerText.includes('Final approval is separate')&&second.innerText.includes('Make the picture');
      const requests=window.__fetchLog.filter(call=>call.method==='POST');
      return {sameText,focusReturned,bodyRestored,overscrollRestored,posts,savedCaption:requests.find(call=>call.body?.action==='save')?.body?.words?.caption,saveVersion:requests.find(call=>call.body?.action==='save')?.body?.version,reviewVersion:requests.find(call=>call.body?.action==='review')?.body?.version,reviewFingerprint:requests.find(call=>call.body?.action==='review')?.body?.fingerprint,finalWords,separateFinalApproval:!posts.includes('approve'),noPictureGeneration:!posts.includes('image'),blocked:window.__blockedRequests};
    })()`,
  }]);
  if (!result) return;
  assertClean(result, "plan-item-journey-desktop");
  assert.equal(result.evaluate.sameText, true, "Keep editing preserves the customer's unsaved words");
  assert.equal(result.evaluate.focusReturned, true, "closing returns keyboard focus to the plan card");
  assert.equal(result.evaluate.bodyRestored, true, "background scroll is restored after close");
  assert.equal(result.evaluate.overscrollRestored, true, "overscroll styles are restored after close");
  assert.deepEqual(result.evaluate.posts, ["save", "review"], "the only writes save edited words and explicitly confirm that version");
  assert.equal(result.evaluate.savedCaption, "Reviewed caption", "save sends the exact words the customer edited");
  assert.equal(result.evaluate.saveVersion, 1, "save is based on the opened version");
  assert.equal(result.evaluate.reviewVersion, 2, "review sends the exact newly saved version");
  assert.equal(result.evaluate.reviewFingerprint, "b".repeat(64), "review binds to the exact newly saved fingerprint");
  assert.equal(result.evaluate.finalWords, true, "the next picture step remains separately labelled");
  assert.equal(result.evaluate.separateFinalApproval, true, "words review never grants final approval");
  assert.equal(result.evaluate.noPictureGeneration, true, "the journey does not purchase or generate a picture");
  assert.deepEqual(result.evaluate.blocked, [], "all network traffic stayed inside local fixtures");
});
