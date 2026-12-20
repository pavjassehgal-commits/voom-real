/**
 * Phase 4C: regression coverage for loading transitions that used to move the
 * Calendar month and Plan content after first paint. These are Chromium
 * browser-emulation checks, not physical iPhone Safari measurements.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, readFileSync } from "node:fs";
import {
  RenderedSurfaceUnavailable,
  documentFrom,
  findBrowser,
  measureRenderedPages,
  withClientBundle,
} from "./helpers/rendered-surface.mjs";
import { buildClientBundle } from "./helpers/client-bundle.mjs";

mkdirSync("artifacts/phase4c-after", { recursive: true });

function assertClean(result, label) {
  assert.equal(result.evaluateError, null,
    `${label}: ${JSON.stringify(result.evaluateError)} | console=${JSON.stringify(result.consoleMessages.slice(-4))}`);
  const failures = result.consoleMessages.filter((message) => message.level === "exception" || message.level === "error");
  assert.deepEqual(failures, [], `${label}: unexpected browser errors`);
  assert.ok(result.documentScrollWidth <= result.innerWidth + 1,
    `${label}: viewport overflow ${result.documentScrollWidth}px > ${result.innerWidth}px`);
}

const NOTE_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { PlanWeeklyNote } from "@/components/voom/operating/PlanWeeklyNote";
  const initial = { ownerId: "owner-a", week: "2026-12-14", until: "2026-12-20", note: "A winter menu launches Saturday." };
  createRoot(document.getElementById("root")).render(
    <main className="p-4">
      <h1>Plan</h1>
      <PlanWeeklyNote ownerId="owner-a" week="2026-12-14" initial={initial} onReady={() => {}} />
      <div id="after-note">The weekly plan</div>
    </main>,
  );
`;

const CALENDAR_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import CalendarPage from "@/app/app/(shell)/calendar/page";
  const business = { owner_user_id: "owner-a", timezone: "America/New_York", preferred_channels: [] };
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={business}>
      <CalendarPage />
    </Providers>,
  );
`;

const CALENDAR_ON_START = `
  // The browser's UTC date is already January 1 while this account is still on December 31.
  const fixedInstant = Date.parse("2027-01-01T00:30:00.000Z");
  const NativeDate = Date;
  class FrozenDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [fixedInstant])); }
    static now() { return fixedInstant; }
  }
  Object.setPrototypeOf(FrozenDate, NativeDate);
  window.Date = FrozenDate;
  window.__calendarCalls = [];
  window.__calendarErrors = [];
  window.addEventListener("error", (event) => window.__calendarErrors.push(String(event.error || event.message)));
  window.addEventListener("unhandledrejection", (event) => window.__calendarErrors.push(String(event.reason)));
  window.__resolveCalendar = null;
  const snapshot = {
    today: "2026-12-31", timeZone: "America/New_York", items: [], planDraftIds: [],
    selectedChannels: [], cadence: "3x_week", mode: "manual", planId: null,
    planValidFrom: null, planValidUntil: null,
  };
  const defaultWindow = { from: "2026-11-24", until: "2027-01-19" };
  window.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.origin);
    const path = url.pathname + url.search;
    window.__calendarCalls.push(path);
    if (url.pathname === "/api/voom/workflow" && url.searchParams.get("view") === "calendar") {
      let windowRange = defaultWindow;
      if (url.searchParams.has("from") && url.searchParams.has("until")) {
        windowRange = { from: url.searchParams.get("from"), until: url.searchParams.get("until") };
      }
      const body = { snapshot, socialItems: [], scheduledPosts: [], standaloneItems: [], savedEntries: [], standaloneTruncated: false, window: windowRange };
      const response = new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
      const workflowCallIndex = window.__calendarCalls.filter((call) => call.startsWith("/api/voom/workflow?view=calendar")).length;
      if (workflowCallIndex === 1) {
        return new Promise((resolve) => { window.__resolveCalendar = () => resolve(response); });
      }
      return response;
    }
    if (url.pathname === "/api/instagram/publishing-queue") {
      return new Response(JSON.stringify({ connected: false, items: [] }), { headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { headers: { "Content-Type": "application/json" } });
  };
`;

const calendarBundle = buildClientBundle(CALENDAR_ENTRY);

const noteBundle = buildClientBundle(NOTE_ENTRY);
const noteHtml = withClientBundle(await documentFrom('<div id="root"></div>'), noteBundle);
const calendarHtml = withClientBundle(await documentFrom('<div id="root"></div>'), calendarBundle);

function rendered(t, scenarios) {
  if (!findBrowser()) {
    t.skip("no Chromium available for Phase 4C loading-stability browser checks");
    return null;
  }
  return measureRenderedPages(scenarios).catch((error) => {
    if (error instanceof RenderedSurfaceUnavailable) {
      t.skip("no Chromium available for Phase 4C loading-stability browser checks");
      return null;
    }
    throw error;
  });
}

test("Plan note arrives in its settled shape; Calendar starts in the account-local period", { timeout: 60000 }, async (t) => {
  let results;
  try {
    results = await rendered(t, [
      {
        name: "plan-weekly-note-initial-rsc-shape",
        html: noteHtml,
        width: 390,
        height: 844,
        onDocumentStart: `window.__noteFetches=[];window.fetch=async(...args)=>{window.__noteFetches.push(String(args[0]));return new Response("{}");};`,
        screenshot: "artifacts/phase4c-after/plan-weekly-note-initial.png",
        evaluate: `(async () => {
          const wait = async (fn) => { for (let index=0; index<150; index++) { const value=fn(); if(value) return value; await new Promise(resolve=>setTimeout(resolve,10)); } throw new Error("Plan note did not render"); };
          const note = await wait(() => document.querySelector('section[aria-label="Week in words"]'));
          const after = document.getElementById("after-note");
          const first = { noteTop: note.getBoundingClientRect().top, noteHeight: note.getBoundingClientRect().height, afterTop: after.getBoundingClientRect().top };
          await new Promise(resolve=>setTimeout(resolve,160));
          const settled = { noteTop: note.getBoundingClientRect().top, noteHeight: note.getBoundingClientRect().height, afterTop: after.getBoundingClientRect().top };
          return {
            settledNoteVisible: note.textContent.includes("A winter menu launches Saturday."),
            noLoadingEditor: !note.textContent.includes("Loading your saved note"),
            noClientRead: window.__noteFetches.length === 0,
            sectionHeight: Math.round(settled.noteHeight),
            followingContentTop: Math.round(settled.afterTop),
            geometryStable: Math.abs(first.noteTop-settled.noteTop) <= 1 && Math.abs(first.noteHeight-settled.noteHeight) <= 1 && Math.abs(first.afterTop-settled.afterTop) <= 1,
            textAreaHiddenUntilEdit: !note.querySelector("textarea"),
          };
        })()`,
      },
      {
        name: "calendar-account-timezone-boundary",
        html: calendarHtml,
        width: 390,
        height: 844,
        onDocumentStart: CALENDAR_ON_START,
        screenshot: "artifacts/phase4c-after/calendar-account-timezone-boundary.png",
        evaluate: `(async () => {
          const wait = async (fn, message) => { for (let index=0; index<250; index++) { const value=fn(); if(value) return value; await new Promise(resolve=>setTimeout(resolve,10)); } throw new Error(message); };
          await wait(() => typeof window.__resolveCalendar === "function", "Calendar workflow read did not start");
          const before = document.querySelector("h1")?.textContent.trim() ?? null;
          const firstRequest = window.__calendarCalls.find(path=>path.startsWith("/api/voom/workflow?view=calendar")) ?? null;
          window.__resolveCalendar();
          await wait(() => document.body.innerText.includes("0 items"), "Calendar workflow read did not settle");
          await new Promise(resolve=>setTimeout(resolve,180));
          return {
            initialHeading: before,
            finalHeading: document.querySelector("h1")?.textContent.trim() ?? null,
            firstRequest,
            workflowRequests: window.__calendarCalls.filter(path=>path.startsWith("/api/voom/workflow?view=calendar")),
            errors: window.__calendarErrors,
            accountLocalToday: "2026-12-31",
            contentReady: document.body.innerText.includes("0 items"),
            noMonthJump: before === document.querySelector("h1")?.textContent.trim(),
          };
        })()`,
      },
    ]);
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      t.skip(String(error));
      return;
    }
    throw error;
  }
  if (!results) return;
  const [note, calendar] = results;
  assertClean(note, "Plan weekly note");
  assert.equal(note.evaluate.settledNoteVisible, true);
  assert.equal(note.evaluate.noLoadingEditor, true);
  assert.equal(note.evaluate.noClientRead, true);
  assert.equal(note.evaluate.geometryStable, true, JSON.stringify(note.evaluate));
  assert.equal(note.evaluate.textAreaHiddenUntilEdit, true);
  assert.ok(note.evaluate.sectionHeight > 0);
  assert.ok(note.evaluate.followingContentTop > 0);

  assertClean(calendar, "Calendar timezone boundary");
  assert.deepEqual(calendar.evaluate.errors, []);
  assert.deepEqual(calendar.evaluate.workflowRequests, ["/api/voom/workflow?view=calendar"]);
  assert.equal(calendar.evaluate.firstRequest, "/api/voom/workflow?view=calendar");
  assert.equal(calendar.evaluate.initialHeading, "December 2026");
  assert.equal(calendar.evaluate.finalHeading, "December 2026");
  assert.equal(calendar.evaluate.contentReady, true);
  assert.equal(calendar.evaluate.accountLocalToday, "2026-12-31");
  assert.equal(calendar.evaluate.noMonthJump, true);
});

test("the Plan page supplies its week-aligned note in the initial render", () => {
  const page = readFileSync(new URL("../app/app/(shell)/plan/page.tsx", import.meta.url), "utf8");
  const workspace = readFileSync(new URL("../components/voom/operating/PlanWorkspace.tsx", import.meta.url), "utf8");
  assert.match(page, /readPlanWeeklyNote\(admin, user\.id\)/);
  assert.match(page, /planNoteWeek\(data\.snapshot\.today\)/);
  assert.match(page, /initialWeeklyNote=\{initialWeeklyNote\}/);
  assert.match(workspace, /initial=\{initialWeeklyNote\}/);
});
