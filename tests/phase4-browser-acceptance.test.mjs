/**
 * Phase 4 — isolated headless Chromium regression suite.
 *
 * Reuses the repository's CDP harness (`rendered-surface.mjs`) and bundler
 * (`client-bundle.mjs`) with synthetic fixtures only. Every scenario runs on
 * loopback `127.0.0.1` with `fetch` strictly blocking external or unmocked
 * requests — no external providers, OAuth, or live database access.
 *
 * Skips cleanly when no Chromium binary is available (for example under
 * `VOOM_SKIP_BROWSER_PROVISION=1` on a host without a browser).
 */
import { HOLD_JS } from './helpers/hold.mjs';
import assert from "node:assert/strict";
import test from "node:test";
import {
  RenderedSurfaceUnavailable,
  documentFrom,
  findBrowser,
  measureRenderedPages,
  withClientBundle,
} from "./helpers/rendered-surface.mjs";
import { buildClientBundle } from "./helpers/client-bundle.mjs";

let browserChecked = false;
let browserAvailable = false;

function hasBrowser() {
  if (!browserChecked) {
    browserChecked = true;
    browserAvailable = Boolean(findBrowser());
  }
  return browserAvailable;
}

const pageCache = new Map();

async function mountPage(key, entrySource, transform = (html) => html) {
  if (!pageCache.has(key)) {
    const bundle = buildClientBundle(entrySource);
    const html = transform(withClientBundle(await documentFrom('<div id="root"></div>'), bundle));
    pageCache.set(key, html);
  }
  return pageCache.get(key);
}

async function runScenarios(t, buildScenarios) {
  if (!hasBrowser()) {
    t.skip("no Chromium available for rendered Phase 4 browser checks");
    return null;
  }
  try {
    return await measureRenderedPages(await buildScenarios());
  } catch (error) {
    if (error instanceof RenderedSurfaceUnavailable) {
      browserAvailable = false;
      t.skip("no Chromium available for rendered Phase 4 browser checks");
      return null;
    }
    throw error;
  }
}

function assertClean(result, label, { allowConsoleError = false, checkOverflow = true } = {}) {
  assert.equal(
    result.evaluateError,
    null,
    `${label}: evaluateError = ${JSON.stringify(result.evaluateError)} | console=${JSON.stringify(result.consoleMessages.slice(-4))} | body=${JSON.stringify((result.bodyText ?? "").slice(0, 200))}`,
  );
  const bad = result.consoleMessages.filter((message) =>
    message.level === "exception" || (!allowConsoleError && message.level === "error"),
  );
  assert.deepEqual(bad, [], `${label}: unexpected console/page errors: ${JSON.stringify(bad)}`);
  if (checkOverflow) {
    assert.ok(
      result.documentScrollWidth <= result.innerWidth + 1 && result.bodyScrollWidth <= result.innerWidth + 1,
      `${label} (${result.innerWidth}px): overflow doc=${result.documentScrollWidth} body=${result.bodyScrollWidth} offenders=${JSON.stringify(result.overflowing?.slice(0, 5))}`,
    );
  }
}

const STRICT_FETCH_PRELUDE = `
  window.__blockedRequests = [];
  window.__fetchLog = [];
  window.fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : (input && input.url) || String(input);
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) {
      window.__blockedRequests.push(url.href);
      throw new Error("Blocked external fetch: " + url.href);
    }
    const method = (init.method || "GET").toUpperCase();
    const key = url.pathname + url.search;
    let body = null;
    if (typeof init.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    window.__fetchLog.push({ method, path: key, body });
    if (typeof window.__mockFetch === "function") {
      const res = await window.__mockFetch({ method, pathname: url.pathname, search: url.search, path: key, body, headers: init.headers });
      if (res) {
        if (res instanceof Response) return res;
        return new Response(typeof res.body === "string" ? res.body : JSON.stringify(res.body ?? {}), {
          status: res.status ?? 200,
          headers: { "Content-Type": "application/json", ...(res.headers || {}) },
        });
      }
    }
    window.__blockedRequests.push(method + " " + key);
    throw new Error("Unmocked local fetch: " + method + " " + key);
  };
  window.__sleep = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
  window.__waitFor = async (fn, ms = 4000, msg = "timed out") => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = fn();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(typeof msg === "function" ? msg() : msg);
  };
  window.__setInput = (el, value) => {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
`;

const POSTONCE_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { useState } from "react";
  import { PostOnceConnectCard } from "@/components/voom/postonce/PostOnceConnectCard";
  function Harness() {
    const [k, setK] = useState(0);
    window.__remount = (qs = "") => {
      history.replaceState(null, "", "/app/connections" + qs);
      setK((n) => n + 1);
    };
    return <main className="p-4"><PostOnceConnectCard key={k} /></main>;
  }
  createRoot(document.getElementById("root")).render(<Harness />);
`;

test("Phase 4 browser: PostOnceConnectCard states, error recovery, daily limits, voom:data-changed & URL guard", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__statusMode = "unavailable";
    window.__connectUrl = "https://evil.example/oauth";
    window.__dataChangedCount = 0;
    window.addEventListener("voom:data-changed", () => { window.__dataChangedCount++; });
    window.__mockFetch = async ({ method, pathname }) => {
      if (pathname === "/api/integrations/postonce/status") {
        if (window.__statusMode === "unavailable") return { body: { available: false, connected: false, status: null, username: null } };
        if (window.__statusMode === "500") return { status: 500, body: { error: "down" } };
        if (window.__statusMode === "reconnect") return { body: { available: true, connected: false, status: "reconnect_required", username: "ada_shop" } };
        if (window.__statusMode === "connected") return { body: { available: true, connected: true, status: "connected", username: "ada_shop" } };
      }
      if (method === "POST" && pathname === "/api/integrations/postonce/connect") {
        return { body: { authorizationUrl: window.__connectUrl } };
      }
      return null;
    };
  `;
  const evaluate = `(async () => {
    const text = () => document.querySelector("main").innerText;
    await __waitFor(() => __fetchLog.length >= 1, 3000, "initial status");
    await __sleep(60);
    const hiddenWhenUnavailable = text().trim() === "";

    __remount("?postonce_error=account_in_use");
    await __waitFor(() => text().includes("already connected to another Voom business"), 3000, "error alert");
    const hasAlertRole = Boolean(document.querySelector('[role="alert"]'));

    __statusMode = "500";
    __remount("");
    await __waitFor(() => text().includes("Status unavailable"), 3000, "status unavailable");
    __statusMode = "reconnect";
    const retryBtn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Retry");
    retryBtn.click();
    await __waitFor(() => text().includes("Needs reconnecting") && text().includes("Reconnect TikTok"), 3000, "reconnect");
    const hasLimitSummary = /1.*3.*10|Free.*1.*Pro.*3.*Max.*10/s.test(text());

    __statusMode = "connected";
    __remount("?postonce=connected");
    await __waitFor(() => text().includes("@ada_shop") && text().includes("TikTok is connected"), 3000, "connected");
    await __sleep(40);
    const dataChangedFired = window.__dataChangedCount >= 1;

    const reconnectBtn = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Reconnect TikTok"));
    reconnectBtn.click();
    await __waitFor(() => text().includes("couldn't start") && !reconnectBtn.disabled, 3000, "evil url refused");
    const stayedLocal = location.pathname === "/app/connections";

    window.__connectUrl = "javascript:alert(1)";
    reconnectBtn.click();
    await __waitFor(() => !reconnectBtn.disabled && __fetchLog.filter((f) => f.method === "POST").length === 2, 3000, "js url refused");

    return { hiddenWhenUnavailable, hasAlertRole, hasLimitSummary, dataChangedFired, stayedLocal, blocked: __blockedRequests };
  })()`;
  const results = await runScenarios(t, async () => {
    const html = await mountPage("postonce", POSTONCE_ENTRY);
    return [
      { name: "postonce-375", html, width: 375, height: 812, onDocumentStart, evaluate },
      { name: "postonce-1440", html, width: 1440, height: 900, onDocumentStart, evaluate },
    ];
  });
  if (!results) return;
  for (const result of results) {
    assertClean(result, result.name);
    assert.deepEqual(result.evaluate, {
      hiddenWhenUnavailable: true,
      hasAlertRole: true,
      hasLimitSummary: true,
      dataChangedFired: true,
      stayedLocal: true,
      blocked: [],
    }, result.name);
  }
});

const TIKTOK_SHEET_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { ModalShell } from "@/components/voom/ui/Modal";
  import { TikTokPostSheet } from "@/components/voom/modals/TikTokPostSheet";
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <div className="p-4"><ModalShell wide><TikTokPostSheet draftId="d-1" onCancel={() => {}} onPosted={() => {}} /></ModalShell></div>
    </Providers>,
  );
`;

test("Phase 4 browser: TikTokPostSheet keeps the direct account by default, offers a connected account as one explicit action, names no providers", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__mockFetch = async ({ path }) => {
      if (path === "/api/integrations/instagram/status") return { body: { connected: false } };
      if (path === "/api/integrations/tiktok/status") {
        return { body: { connection: { connected: true, configured: true } } };
      }
      if (path === "/api/integrations/postonce/status") {
        return { body: { available: true, connected: true, status: "connected", username: "ada_tt" } };
      }
      if (path.startsWith("/api/social-drafts/d-1/tiktok-post")) {
        if (!path.includes("provider=postonce")) {
          const directCalls = __fetchLog.filter((f) => f.path === "/api/social-drafts/d-1/tiktok-post").length;
          if (directCalls === 1) return { status: 409, body: { error: "Connect your TikTok account to post this video.", code: "tiktok_not_connected" } };
          return {
            body: {
              creator: { nickname: "DirectAda", username: "direct_ada", avatarUrl: null, privacyOptions: ["SELF_ONLY"], commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoPostDurationSec: 60 },
              appAudited: false, caption: "Direct caption", scheduledAt: null, settings: null, contentVersion: 1,
              video: { previewUrl: null, mimeType: "video/mp4", displayName: "clip.mp4", publishable: true },
            },
          };
        }
        return {
          body: {
            provider: "postonce",
            creator: { nickname: "AltAda", username: "ada_tt", avatarUrl: null, privacyOptions: ["SELF_ONLY"], commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxVideoPostDurationSec: 60 },
            appAudited: false, caption: "Connected caption", scheduledAt: null, settings: null, contentVersion: 1,
            video: { previewUrl: null, mimeType: "video/mp4", displayName: "clip.mp4", publishable: true },
          },
        };
      }
      return null;
    };
  `;
  const evaluate = `(async () => {
    const text = () => document.body.innerText;
    await __waitFor(() => text().includes("Connect your TikTok account to post this video"), 3000, "direct failed");
    const offered = text().includes("@ada_tt") && [...document.querySelectorAll("button")].some((b) => b.textContent.includes("Continue with @ada_tt"));
    const radios = document.querySelectorAll('input[type="radio"][name="tiktok-provider"]').length;
    const noProviderWords = !/PostOnce/i.test(text());
    const switchedOnItsOwn = __fetchLog.filter((f) => f.path.includes("provider=postonce")).length > 0;
    [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Continue with @ada_tt")).click();
    await __waitFor(() => text().includes("AltAda"), 3000, "connected account loaded");
    const banner = text().includes("Posting to TikTok as") && text().includes("AltAda");
    const stillNoProviderWords = !/PostOnce/i.test(text());
    return { offered, radios, noProviderWords, switchedOnItsOwn, banner, stillNoProviderWords, blocked: __blockedRequests };
  })()`;
  const results = await runScenarios(t, async () => [{
    name: "tiktok-sheet-375",
    html: await mountPage("tiktok-sheet", TIKTOK_SHEET_ENTRY),
    width: 375,
    height: 812,
    onDocumentStart,
    evaluate,
  }]);
  if (!results) return;
  assertClean(results[0], results[0].name);
  assert.deepEqual(results[0].evaluate, {
    offered: true,
    radios: 0,
    noProviderWords: true,
    switchedOnItsOwn: false,
    banner: true,
    stillNoProviderWords: true,
    blocked: [],
  });
});

const SIDEBAR_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { useState } from "react";
  import { Providers } from "@/app/app/Providers";
  import { AppShell } from "@/components/voom/shell/AppShell";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  function Harness() {
    const [owner, setOwner] = useState("owner-a");
    window.__setOwner = (next) => setOwner(next);
    return (
      <Providers
        key={owner}
        initialOwnerId={owner}
        initialDisplayName={owner === "owner-a" ? "Ada" : "Bob"}
        initialEmail={owner + "@example.com"}
        initialBusiness={businessRecord({ owner_user_id: owner, brand_name: owner === "owner-a" ? "Ada Co" : "Bob Co" })}
      >
        <AppShell><div>Workspace body</div></AppShell>
      </Providers>
    );
  }
  createRoot(document.getElementById("root")).render(<Harness />);
`;

test("Phase 4 browser: Sidebar merges PostOnce TikTok, isolates owner switch, skip link targets #main-content", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__activeOwner = "owner-a";
    window.__holdOwnerA = false;
    window.__releaseA = [];
    window.__mockFetch = async ({ pathname }) => {
      const who = window.__activeOwner;
      if (pathname === "/api/voom/workflow") return { body: { attention: 0, drafts: 0, scheduled: 0, published: 0 } };
      if (pathname === "/api/voom/workflow/counts") return { body: { attention: 0 } };
      if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
      if (pathname === "/api/integrations/tiktok/status") return { body: { connected: false } };
      if (pathname === "/api/integrations/youtube/status") return { body: { connected: false } };
      if (pathname === "/api/integrations/linkedin/status") return { body: { connected: false } };
      if (pathname === "/api/integrations/postonce/status") {
        if (who === "owner-a" && window.__holdOwnerA) {
          return new Promise((resolve) => window.__releaseA.push(() => resolve({ body: { available: true, connected: true } })));
        }
        return { body: { available: true, connected: who === "owner-a" } };
      }
      return { body: {} };
    };
  `;
  const evaluate = `(async () => {
    const asideText = () => document.querySelector("aside")?.innerText || "";
    const skip = document.querySelector('a[href="#main-content"]');
    const main = document.getElementById("main-content");
    const skipOk = Boolean(skip && main && main.getAttribute("tabindex") === "-1");

    await __waitFor(() => asideText().includes("1/3"), 3000, () => "owner A count: " + asideText());
    const ownerASawOne = asideText().includes("1/3");

    window.__holdOwnerA = true;
    window.dispatchEvent(new Event("voom:data-changed"));
    await __sleep(30);
    window.__activeOwner = "owner-b";
    window.__setOwner("owner-b");
    await __waitFor(() => asideText().includes("Bob Co"), 3000, "owner B mounted");
    await __sleep(80);
    while (window.__releaseA.length) window.__releaseA.shift()();
    await __sleep(80);
    const ownerBText = asideText();
    const ownerBNoLeak = ownerBText.includes("0/3") && !ownerBText.includes("1/3");
    return { skipOk, ownerASawOne, ownerBNoLeak, blocked: __blockedRequests };
  })()`;
  const results = await runScenarios(t, async () => [{
    name: "sidebar-1440",
    html: await mountPage("sidebar", SIDEBAR_ENTRY),
    width: 1440,
    height: 900,
    onDocumentStart,
    evaluate,
  }]);
  if (!results) return;
  assertClean(results[0], results[0].name);
  assert.deepEqual(results[0].evaluate, { skipOk: true, ownerASawOne: true, ownerBNoLeak: true, blocked: [] });
});

const LIBRARY_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { useState } from "react";
  import { Providers } from "@/app/app/Providers";
  import { AppShell } from "@/components/voom/shell/AppShell";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { ContentLibrary } from "@/components/voom/content/ContentLibrary";
  const ITEMS = [
    {
      id: "tt-pub-valid", kind: "tiktok_video", channel: "tiktok", typeLabel: "TikTok Video",
      title: "Valid TikTok Live", excerpt: "Published via PostOnce", hashtags: [],
      scheduledAt: "2026-12-10T10:00:00+04:00",
      createdAt: "2026-12-09T00:00:00Z", updatedAt: "2026-12-10T06:00:00Z",
      sortAt: "2026-12-10T10:00:00+04:00",
      state: "published", stateLabel: "Published", bucket: "published", origin: "own_asset",
      previewUrl: null, mediaName: "a.mp4", mediaReady: true, failureMessage: null,
      platformPostUrl: "https://www.tiktok.com/@ada/video/1234567890", metrics: null,
    },
    {
      id: "tt-pub-evil", kind: "tiktok_video", channel: "tiktok", typeLabel: "TikTok Video",
      title: "Evil Link TikTok", excerpt: "Must strip unsafe url", hashtags: [],
      scheduledAt: "2026-12-10T08:00:00Z",
      createdAt: "2026-12-09T00:00:00Z", updatedAt: "2026-12-10T08:00:00Z",
      sortAt: "2026-12-10T08:00:00Z",
      state: "published", stateLabel: "Published", bucket: "published", origin: "own_asset",
      previewUrl: null, mediaName: "b.mp4", mediaReady: true, failureMessage: null,
      platformPostUrl: "javascript:alert(1)", metrics: null,
    },
    {
      id: "tt-pub-spoof", kind: "tiktok_video", channel: "tiktok", typeLabel: "TikTok Video",
      title: "Spoof Host TikTok", excerpt: "Must strip evil host", hashtags: [],
      scheduledAt: "2026-12-09T08:00:00Z",
      createdAt: "2026-12-08T00:00:00Z", updatedAt: "2026-12-09T08:00:00Z",
      sortAt: "2026-12-09T08:00:00Z",
      state: "published", stateLabel: "Published", bucket: "published", origin: "own_asset",
      previewUrl: null, mediaName: "c.mp4", mediaReady: true, failureMessage: null,
      platformPostUrl: "https://evil-tiktok.example/@ada/video/99", metrics: null,
    },
    {
      id: "ig-pub", kind: "instagram_post", channel: "instagram", typeLabel: "Instagram Post",
      title: "IG Live Post", excerpt: "Has view results", hashtags: [],
      scheduledAt: "2026-12-08T08:00:00Z",
      createdAt: "2026-12-07T00:00:00Z", updatedAt: "2026-12-08T08:00:00Z",
      sortAt: "2026-12-08T08:00:00Z",
      state: "published", stateLabel: "Published", bucket: "published", origin: "mara",
      previewUrl: null, mediaName: null, mediaReady: true, failureMessage: null,
      platformPostUrl: null, metrics: { views: 100, likes: 12, comments: 2 },
    },
    {
      id: "ig-cancelled", kind: "instagram_post", channel: "instagram", typeLabel: "Instagram Post",
      title: "Cancelled IG Post", excerpt: "Rejected item", hashtags: [],
      scheduledAt: "2026-12-07T08:00:00Z",
      createdAt: "2026-12-06T00:00:00Z", updatedAt: "2026-12-07T08:00:00Z",
      sortAt: "2026-12-07T08:00:00Z",
      state: "rejected", stateLabel: "Cancelled", bucket: "rejected", origin: "mara",
      previewUrl: null, mediaName: null, mediaReady: false, failureMessage: null,
      platformPostUrl: null, metrics: null,
    },
    {
      id: "tt-draft", kind: "tiktok_video", channel: "tiktok", typeLabel: "TikTok Video",
      title: "Draft TikTok With Url", excerpt: "Not published so no live link", hashtags: [],
      scheduledAt: null,
      createdAt: "2026-12-06T00:00:00Z", updatedAt: "2026-12-06T08:00:00Z",
      sortAt: "2026-12-06T08:00:00Z",
      state: "draft", stateLabel: "Draft", bucket: "drafts", origin: "own_asset",
      previewUrl: null, mediaName: "d.mp4", mediaReady: true, failureMessage: null,
      platformPostUrl: "https://www.tiktok.com/@ada/video/999", metrics: null,
    },
  ];
  function Harness() {
    const [tab, setTab] = useState("all");
    const [unavail, setUnavail] = useState(false);
    window.__setTab = setTab;
    window.__setUnavail = setUnavail;
    return (
      <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord({ timezone: "Asia/Dubai" })}>
        <AppShell>
          <ContentLibrary items={unavail ? [] : ITEMS} limited={false} unavailable={unavail} performance={null} initialTab={tab} timeZone="Asia/Dubai" />
        </AppShell>
      </Providers>
    );
  }
  createRoot(document.getElementById("root")).render(<Harness />);
`;

test("Phase 4 browser: ContentLibrary ISO sort, safeTikTokPostUrl, unclipped portaled ItemMenu, filters & unavailable", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__mockFetch = async () => ({ body: {} });
  `;
  const evaluate = `(async () => {
    await __waitFor(() => document.body.innerText.includes("Valid TikTok Live"), 3000, "library rendered");
    const text = () => document.body.innerText;
    const hasAttentionStat = text().includes("Needs attention");

    function checkMenuClip(menu) {
      const mr = menu.getBoundingClientRect();
      const clips = [];
      let el = menu.parentElement;
      while (el && el !== document.documentElement) {
        const cs = getComputedStyle(el);
        const clipX = /hidden|clip|scroll|auto/.test(cs.overflowX);
        const clipY = /hidden|clip|scroll|auto/.test(cs.overflowY);
        if (clipX || clipY) {
          const er = el.getBoundingClientRect();
          if (clipY && (mr.top < er.top - 1 || mr.bottom > er.bottom + 1)) {
            clips.push({ axis: "y", tag: el.tagName, mrTop: Math.round(mr.top), mrBot: Math.round(mr.bottom), erTop: Math.round(er.top), erBot: Math.round(er.bottom) });
          }
          if (clipX && (mr.left < er.left - 1 || mr.right > er.right + 1)) {
            clips.push({ axis: "x", tag: el.tagName, mrLeft: Math.round(mr.left), mrRight: Math.round(mr.right), erLeft: Math.round(er.left), erRight: Math.round(er.right) });
          }
        }
        el = el.parentElement;
      }
      if (mr.top < -1 || mr.bottom > window.innerHeight + 1 || mr.left < -1 || mr.right > window.innerWidth + 1) {
        clips.push({ axis: "viewport", mrTop: Math.round(mr.top), mrBot: Math.round(mr.bottom), mrLeft: Math.round(mr.left), mrRight: Math.round(mr.right), vw: window.innerWidth, vh: window.innerHeight });
      }
      return clips;
    }

    const cardTitles = [...document.querySelectorAll("main ul li")].map((li) => li.innerText);
    const idxEvil = cardTitles.findIndex((entry) => entry.includes("Evil Link TikTok"));
    const idxValid = cardTitles.findIndex((entry) => entry.includes("Valid TikTok Live"));
    const isoNewestOk = idxEvil >= 0 && idxValid >= 0 && idxEvil < idxValid;

    async function openCardMenu(title) {
      const card = [...document.querySelectorAll("main ul li")].find((li) => li.innerText.includes(title));
      const btn = card.querySelector('button[aria-haspopup="menu"]');
      btn.scrollIntoView({ block: "center", inline: "end" });
      await __sleep(60);
      btn.click();
      await __waitFor(() => document.querySelector('[role="menu"]'), 1000, "menu for " + title);
      const menu = document.querySelector('[role="menu"]');
      const info = {
        links: [...menu.querySelectorAll("a")].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute("href"), rel: a.getAttribute("rel"), target: a.getAttribute("target") })),
        clips: checkMenuClip(menu),
      };
      btn.click();
      await __waitFor(() => !document.querySelector('[role="menu"]'), 1000, "close menu " + title);
      return info;
    }

    const mValid = await openCardMenu("Valid TikTok Live");
    const mEvil = await openCardMenu("Evil Link TikTok");
    const mSpoof = await openCardMenu("Spoof Host TikTok");
    const mIg = await openCardMenu("IG Live Post");
    const mDraft = await openCardMenu("Draft TikTok With Url");

    const listBtn = [...document.querySelectorAll("button")].find((b) => /list/i.test(b.getAttribute("aria-label") || b.textContent || ""));
    listBtn.click();
    await __waitFor(() => document.querySelectorAll("table tbody tr").length === 6, 2000, "table view");
    const rows = [...document.querySelectorAll("table tbody tr")];
    const listOrderOk = rows[0].innerText.includes("Evil Link TikTok") && rows[1].innerText.includes("Valid TikTok Live");
    const listClips = [];
    let menuHasBg = false;
    for (const [idx, bucket] of [[0, "first"], [1, "second"], [rows.length - 1, "last"]]) {
      const btn = rows[idx].querySelector('button[aria-haspopup="menu"]');
      btn.scrollIntoView({ block: "center", inline: "end" });
      await __sleep(60);
      btn.click();
      await __waitFor(() => document.querySelector('[role="menu"]'), 1000, "row menu " + bucket);
      const menu = document.querySelector('[role="menu"]');
      if (bucket === "second") menuHasBg = getComputedStyle(menu).backgroundColor !== "rgba(0, 0, 0, 0)";
      listClips.push(...checkMenuClip(menu).map((c) => ({ bucket, ...c })));
      btn.click();
      await __waitFor(() => !document.querySelector('[role="menu"]'), 1000, "close row menu " + bucket);
    }

    // Single-row filtered table (published TikTok with 3 menu items), Escape & scroll dismissal
    const search = document.querySelector('main input[placeholder*="Search content"]');
    __setInput(search, "Valid TikTok Live");
    await __waitFor(() => document.querySelectorAll("table tbody tr").length === 1, 2000, "1 row");
    const oneBtn = document.querySelector('table tbody tr button[aria-haspopup="menu"]');
    oneBtn.scrollIntoView({ block: "center", inline: "end" });
    await __sleep(60);
    oneBtn.click();
    await __waitFor(() => document.querySelector('[role="menu"]'), 1000, "1-row menu");
    listClips.push(...checkMenuClip(document.querySelector('[role="menu"]')).map((c) => ({ bucket: "one-row", ...c })));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await __waitFor(() => !document.querySelector('[role="menu"]'), 1000, "esc closes");
    const escCloses = true;

    oneBtn.click();
    await __waitFor(() => document.querySelector('[role="menu"]'), 1000, "reopen for scroll");
    await __sleep(60);
    window.dispatchEvent(new Event("scroll"));
    await __waitFor(() => !document.querySelector('[role="menu"]'), 1000, "scroll closes");
    const scrollCloses = true;

    __setInput(search, "zzzz-nonexistent-item");
    await __waitFor(() => text().includes("No content matches these filters"), 2000, "filtered empty");
    const clearBtn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Clear filters");
    clearBtn.click();
    await __waitFor(() => text().includes("Valid TikTok Live"), 2000, "cleared");
    const clearRestored = text().includes("Valid TikTok Live");

    window.__setTab("published");
    await __waitFor(() => !text().includes("Draft TikTok With Url"), 2000, "tab synced");
    const tabSynced = text().includes("Valid TikTok Live") && !text().includes("Draft TikTok With Url");

    window.__setUnavail(true);
    await __waitFor(() => text().includes("Content couldn’t load") && text().includes("Try again"), 2000, "unavailable");
    const unavailDash = text().includes("—");

    return {
      hasAttentionStat, isoNewestOk, listOrderOk, menuHasBg, escCloses, scrollCloses,
      validHasTikTok: mValid.links.some((l) => l.text === "View on TikTok" && l.href === "https://www.tiktok.com/@ada/video/1234567890" && l.rel === "noopener noreferrer" && l.target === "_blank"),
      evilStripped: !mEvil.links.some((l) => l.text === "View on TikTok"),
      spoofStripped: !mSpoof.links.some((l) => l.text === "View on TikTok"),
      igHasResults: mIg.links.some((l) => l.text === "View results" && l.href === "/app/results"),
      draftNoTikTok: !mDraft.links.some((l) => l.text === "View on TikTok"),
      clips: [...mValid.clips, ...mEvil.clips, ...mDraft.clips, ...listClips],
      clearRestored, tabSynced, unavailDash,
    };
  })()`;
  const results = await runScenarios(t, async () => {
    const html = await mountPage("library", LIBRARY_ENTRY);
    return [
      { name: "library-375", html, width: 375, height: 812, onDocumentStart, evaluate },
      { name: "library-390", html, width: 390, height: 844, onDocumentStart, evaluate },
      { name: "library-1440", html, width: 1440, height: 900, onDocumentStart, evaluate },
    ];
  });
  if (!results) return;
  for (const result of results) {
    assertClean(result, result.name);
    assert.deepEqual(result.evaluate, {
      hasAttentionStat: true,
      isoNewestOk: true,
      listOrderOk: true,
      menuHasBg: true,
      escCloses: true,
      scrollCloses: true,
      validHasTikTok: true,
      evilStripped: true,
      spoofStripped: true,
      igHasResults: true,
      draftNoTikTok: true,
      clips: [],
      clearRestored: true,
      tabSynced: true,
      unavailDash: true,
    }, result.name);
  }
});

const POST_EDITOR_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { useModal } from "@/lib/voom/modal";
  import { PostEditorModal } from "@/components/voom/modals/PostEditorModal";
  function Launcher() {
    const { open } = useModal();
    return <button type="button" id="open-btn" onClick={() => open(<PostEditorModal postId="p-1" />)}>Open editor</button>;
  }
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <Launcher />
    </Providers>,
  );
`;

test("Phase 4 browser: ModalHost scroll lock + PostEditorModal dirty/busy guards + image idempotency key lifecycle", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__genQueue = [];
    window.__genPending = null;
    window.__genKeys = [];
    window.__post = {
      id: "p-1", contentVersion: 1, timeZone: "Asia/Dubai", kind: "instagram_post",
      typeLabel: "Instagram Post", concept: "Morning espresso", caption: "Original caption",
      cta: "Visit us", hashtags: ["coffee"], format: "1:1", origin: "mara", originLabel: "MARA",
      status: "draft", internalState: "draft", internalStateLabel: "Draft", scheduledAt: null,
      visual: null, visualReady: false, mediaBrief: "Warm latte art on oak table",
    };
    window.__mockFetch = async ({ method, pathname, body }) => {
      if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
      if (pathname === "/api/posts/p-1" && method === "GET") return { body: { post: window.__post } };
      if (pathname === "/api/posts/p-1/generation") return { body: { generation: null } };
      if (pathname === "/api/posts/p-1/versions") return { body: { versions: [] } };
      if (pathname === "/api/posts/p-1/generate" && method === "POST") {
        window.__genKeys.push(body.idempotencyKey);
        const next = window.__genQueue.shift();
        if (next === "HOLD") {
          return new Promise((resolve) => { window.__genPending = resolve; });
        }
        return next;
      }
      return null;
    };
  `;
  const evaluate = `(async () => {
    const overflowBefore = document.body.style.overflow;
    document.getElementById("open-btn").click();
    await __waitFor(() => document.querySelector('[role="dialog"]') && document.body.innerText.includes("Saved"), 3000, "editor opened");
    const overflowOpen = document.body.style.overflow;

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await __sleep(40);
    const stayedOnEsc = Boolean(document.querySelector('[role="dialog"]'));

    const captionArea = [...document.querySelectorAll('[role="dialog"] textarea')].find((el) => el.value === "Original caption");
    __setInput(captionArea, "Edited caption unsaved");
    await __waitFor(() => document.body.innerText.includes("Unsaved changes"), 1500, "unsaved tag");

    document.querySelector('[role="dialog"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await __waitFor(() => document.body.innerText.includes("Discard changes"), 1500, "discard confirm");
    const stillOpenOnDirtyBackdrop = Boolean(document.querySelector('[role="dialog"]'));

    [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Keep editing").click();
    await __sleep(40);
    const keptCaption = captionArea.value === "Edited caption unsaved";

    [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Close" || b.getAttribute("aria-label") === "Close").click();
    await __waitFor(() => document.body.innerText.includes("Discard changes"), 1500, "discard 2");
    [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Discard changes").click();
    await __waitFor(() => !document.querySelector('[role="dialog"]'), 1500, "closed");
    const overflowRestored = document.body.style.overflow === overflowBefore;

    ${HOLD_JS}
    document.getElementById("open-btn").click();
    await __waitFor(() => [...document.querySelectorAll("button")].some((b) => b.textContent.includes("Generate image with MARA")), 3000, "reopened");
    const genBtn = () => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Generate image with MARA") || b.textContent.includes("MARA is working"));
    const waitIdle = async (expectedCount) => {
      await __waitFor(() => window.__genKeys.length >= expectedCount, 3000, "gen count " + expectedCount);
      await __waitFor(() => { const b = genBtn(); return b && !b.disabled && b.textContent.includes("Generate image"); }, 3000, "idle " + expectedCount);
    };

    window.__genQueue.push("HOLD");
    const b = genBtn();
    await __hold(b); b.click();
    await __waitFor(() => window.__genPending !== null, 1500, "held");
    const countDuringDoubleClick = window.__genKeys.length;
    document.querySelector('[role="dialog"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await __sleep(40);
    const stayedOpenWhileBusy = Boolean(document.querySelector('[role="dialog"]'));
    window.__genPending({ status: 409, body: { error: "Already running." } });
    window.__genPending = null;
    await waitIdle(1);

    window.__genQueue.push({ status: 502, body: { error: "Your draft is unchanged.", idempotencyReset: false } });
    await __hold(genBtn()); await waitIdle(2);

    window.__genQueue.push({ status: 502, body: { error: "Your draft is unchanged." } });
    await __hold(genBtn()); await waitIdle(3);

    window.__genQueue.push({ status: 503, body: { error: "Hold on.", post: window.__post, idempotencyReset: false } });
    await __hold(genBtn()); await waitIdle(4);

    window.__genQueue.push({ status: 503, body: { error: "Copy retry.", post: window.__post } });
    await __hold(genBtn()); await waitIdle(5);

    window.__genQueue.push({ status: 400, body: { error: "Bad brief", idempotencyReset: true } });
    await __hold(genBtn()); await waitIdle(6);

    const cap2 = [...document.querySelectorAll('[role="dialog"] textarea')].find((el) => el.value === "Original caption");
    __setInput(cap2, "Keep my caption on gen");
    window.__genQueue.push({ status: 200, body: { post: { ...window.__post, contentVersion: 2, visualReady: true, visual: { url: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png", displayName: "gen.png" } } } });
    await __hold(genBtn());
    await __waitFor(() => window.__genKeys.length >= 7 && !genBtn(), 3000, "gen 7 visualReady");
    const captionPreserved = cap2.value === "Keep my caption on gen";

    const k = window.__genKeys;
    return {
      overflowOpen, stayedOnEsc, stillOpenOnDirtyBackdrop, keptCaption, overflowRestored,
      countDuringDoubleClick, stayedOpenWhileBusy, captionPreserved,
      keyCount: k.length,
      k0_eq_k1_409: k[0] === k[1],
      k1_eq_k2_502false: k[1] === k[2],
      k2_ne_k3_502reset: k[2] !== k[3],
      k3_eq_k4_503false: k[3] === k[4],
      k4_ne_k5_503reset: k[4] !== k[5],
      k5_ne_k6_400reset: k[5] !== k[6],
      blocked: __blockedRequests,
    };
  })()`;
  const results = await runScenarios(t, async () => {
    const html = await mountPage("post-editor", POST_EDITOR_ENTRY);
    return [
      { name: "post-editor-1440", html, width: 1440, height: 900, onDocumentStart, evaluate },
      {
        name: "post-editor-375",
        html,
        width: 375,
        height: 812,
        onDocumentStart,
        evaluate: `(async () => { document.getElementById("open-btn").click(); await __waitFor(() => document.body.innerText.includes("Saved"), 3000, "open 375"); return true; })()`,
      },
    ];
  });
  if (!results) return;
  assertClean(results[0], results[0].name);
  assert.deepEqual(results[0].evaluate, {
    overflowOpen: "hidden",
    stayedOnEsc: true,
    stillOpenOnDirtyBackdrop: true,
    keptCaption: true,
    overflowRestored: true,
    countDuringDoubleClick: 1,
    stayedOpenWhileBusy: true,
    captionPreserved: true,
    keyCount: 7,
    k0_eq_k1_409: true,
    k1_eq_k2_502false: true,
    k2_ne_k3_502reset: true,
    k3_eq_k4_503false: true,
    k4_ne_k5_503reset: true,
    k5_ne_k6_400reset: true,
    blocked: [],
  });
  assertClean(results[1], results[1].name);
});

const SOCIAL_EDITOR_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { useModal } from "@/lib/voom/modal";
  import { SocialEditorModal } from "@/components/voom/modals/SocialEditorModal";
  function Launcher() {
    const { open } = useModal();
    window.__openSocial = (id) => open(<SocialEditorModal draftId={id} />);
    return <div />;
  }
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <Launcher />
    </Providers>,
  );
`;

test("Phase 4 browser: SocialEditorModal locks send_uncertain/unresolved & guards dirty close", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    const base = {
      contentVersion: 1, kind: "tiktok_video", typeLabel: "TikTok Video", channel: "tiktok",
      format: "video", title: "My clip", caption: "Original tt caption", description: null,
      concept: null, script: [], status: "draft", scheduledAt: null,
      publishStateLabel: "Draft", madeForKids: null, privacy: null,
      tiktokPrivacy: null, tiktokPost: null, queueStatus: null, queueFailureMessage: null,
      asset: { displayName: "clip.mp4", mimeType: "video/mp4", previewUrl: null },
    };
    window.__mockFetch = async ({ pathname }) => {
      if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
      if (pathname.endsWith("/tiktok-video-upload")) return { body: { upload: null } };
      if (pathname === "/api/social-drafts/uncertain") return { body: { draft: { ...base, id: "uncertain", publishState: "send_uncertain", publishStateLabel: "Not confirmed by TikTok" } } };
      if (pathname === "/api/social-drafts/unresolved") return { body: { draft: { ...base, id: "unresolved", publishState: "unresolved", publishStateLabel: "Checking status" } } };
      if (pathname === "/api/social-drafts/editable") return { body: { draft: { ...base, id: "editable", publishState: "draft", publishStateLabel: "Draft" } } };
      return null;
    };
  `;
  const evaluate = `(async () => {
    const btn = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    __openSocial("uncertain");
    await __waitFor(() => btn("Save draft"), 3000, "uncertain");
    const uncertainLocked = btn("Save draft").disabled && !btn("Close").disabled;
    btn("Close").click();
    await __waitFor(() => !document.querySelector('[role="dialog"]'), 1500, "closed 1");

    __openSocial("unresolved");
    await __waitFor(() => btn("Save draft"), 3000, "unresolved");
    const unresolvedLocked = btn("Save draft").disabled && !btn("Close").disabled;
    btn("Close").click();
    await __waitFor(() => !document.querySelector('[role="dialog"]'), 1500, "closed 2");

    __openSocial("editable");
    await __waitFor(() => btn("Save draft") && !btn("Save draft").disabled, 3000, "editable");
    const cap = [...document.querySelectorAll('[role="dialog"] textarea')].find((el) => el.value === "Original tt caption");
    __setInput(cap, "Changed caption");
    btn("Close").click();
    await __waitFor(() => document.body.innerText.includes("Discard changes"), 1500, "discard");
    const dirtyGuarded = Boolean(document.querySelector('[role="dialog"]'));
    btn("Keep editing").click();
    await __sleep(30);
    const kept = cap.value === "Changed caption";
    return { uncertainLocked, unresolvedLocked, dirtyGuarded, kept, blocked: __blockedRequests };
  })()`;
  const results = await runScenarios(t, async () => [{
    name: "social-editor-375",
    html: await mountPage("social-editor", SOCIAL_EDITOR_ENTRY),
    width: 375,
    height: 812,
    onDocumentStart,
    evaluate,
  }]);
  if (!results) return;
  assertClean(results[0], results[0].name);
  assert.deepEqual(results[0].evaluate, { uncertainLocked: true, unresolvedLocked: true, dirtyGuarded: true, kept: true, blocked: [] });
});

const LINKEDIN_EDITOR_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { useModal } from "@/lib/voom/modal";
  import { LinkedInEditorModal } from "@/components/voom/editor/LinkedInEditorModal";
  function Launcher() {
    const { open } = useModal();
    window.__openLI = (id) => open(<LinkedInEditorModal draftId={id} />);
    return <div />;
  }
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord()}>
      <Launcher />
    </Providers>,
  );
`;

test("Phase 4 browser: LinkedInEditorModal uncertain status/guidance & dirty close", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__mockFetch = async ({ pathname, search }) => {
      if (pathname === "/api/integrations/instagram/status") return { body: { connected: false } };
      if (pathname === "/api/integrations/linkedin/status") {
        return { body: { connection: { configured: true, connected: true, id: "c1", memberSub: "sub1", displayName: "Ada L", status: "connected" } } };
      }
      if (pathname === "/api/integrations/linkedin/drafts") {
        const isUncertain = search.includes("li-unc");
        return {
          body: {
            drafts: [{ id: isUncertain ? "li-unc" : "li-ed", content: "Hello LinkedIn", status: "draft", content_version: 1, proposed_publish_at: null }],
            queue: isUncertain ? [{ draft_id: "li-unc", status: "uncertain", scheduled_at: "2026-12-20T10:00:00Z", provider_ref: null, failure_code: "uncertain" }] : [],
          },
        };
      }
      return null;
    };
  `;
  const evaluate = `(async () => {
    const btn = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    __openLI("li-unc");
    await __waitFor(() => document.body.innerText.includes("Not confirmed by LinkedIn"), 3000, "uncertain label");
    const hasGuidance = document.body.innerText.includes("Check your LinkedIn profile before retrying");
    btn("Close").click();
    await __waitFor(() => !document.querySelector('[role="dialog"]'), 1500, "closed");

    __openLI("li-ed");
    await __waitFor(() => document.body.innerText.includes("Saved"), 3000, "editable");
    const ta = document.querySelector('[role="dialog"] textarea');
    __setInput(ta, "Hello LinkedIn edited");
    await __waitFor(() => document.body.innerText.includes("Unsaved changes"), 1500, "unsaved");
    btn("Close").click();
    await __waitFor(() => document.body.innerText.includes("Discard changes"), 1500, "discard");
    btn("Discard changes").click();
    await __waitFor(() => !document.querySelector('[role="dialog"]'), 1500, "discarded");
    return { hasGuidance, discarded: true, blocked: __blockedRequests };
  })()`;
  const results = await runScenarios(t, async () => [{
    name: "linkedin-editor-375",
    html: await mountPage("linkedin-editor", LINKEDIN_EDITOR_ENTRY),
    width: 375,
    height: 812,
    onDocumentStart,
    evaluate,
  }]);
  if (!results) return;
  assertClean(results[0], results[0].name);
  assert.deepEqual(results[0].evaluate, { hasGuidance: true, discarded: true, blocked: [] });
});

const ONBOARDING_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { useState } from "react";
  import { ThreeScreenOnboarding } from "@/components/voom/onboarding/ThreeScreenOnboarding";
  function Harness() {
    const [step, setStep] = useState(0);
    window.__setStep = setStep;
    return (
      <ThreeScreenOnboarding
        key={step}
        ownerId="owner-a"
        completed={false}
        initial={{
          step, website: "", name: "Ada Coffee", industry: "Cafe",
          description: "Specialty espresso bar.", offerings: ["Espresso"],
          audience: [], goal: "", tone: [], channels: ["Instagram"],
          colours: [], assets: [], updatedAt: 1700000000000,
        }}
      />
    );
  }
  createRoot(document.getElementById("root")).render(<Harness />);
`;

/**
 * `client-bundle.mjs` returns a fresh router object on every `useRouter()` call,
 * whereas Next.js 16 provides the module-level `publicAppRouterInstance` singleton.
 * Stabilize the stubbed return value in memory without editing the shared harness.
 */
function stabilizeRouterStub(html) {
  const original = "const useRouter = () => ({ push() { }, replace() { }, refresh() { }, prefetch() { }, back() { } });";
  const replacement = "const useRouter = () => (window.__stableRouter ||= { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {} });";
  const updated = html.replace(original, replacement);
  if (updated !== html) return updated;
  // The harness stub is now a stable module-level reference at the source
  // (tests/helpers/client-bundle.mjs), so the compiled bundle needs no patch —
  // prove that is what shipped before relying on it.
  assert.match(
    html,
    /const router = \{ push\(\) \{ \}, replace\(\) \{ \}, refresh\(\) \{ \}, prefetch\(\) \{ \}, back\(\) \{ \} \}/,
    "expected a stable next/navigation router stub in compiled client bundle",
  );
  return html;
}

test("Phase 4 browser: ThreeScreenOnboarding progressbar steps 1-3 & offerings comma preservation", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__mockFetch = async () => ({ body: {} });
  `;
  const evaluate = `(async () => {
    const bar = () => document.querySelector('[role="progressbar"]');
    await __waitFor(() => bar() && bar().getAttribute("aria-valuenow") === "1", 2000, "step 1");
    const step1 = bar().getAttribute("aria-valuenow") + "/" + bar().getAttribute("aria-valuemax");

    window.__setStep(1);
    await __waitFor(() => bar().getAttribute("aria-valuenow") === "2" && ![...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Sign out")?.disabled, 2000, "step 2 hydrated");
    await __sleep(40);
    const sells = [...document.querySelectorAll("label")].find((l) => l.textContent.startsWith("Sells")).querySelector("input");
    __setInput(sells, "Espresso, ");
    await __sleep(60);
    const sellsVal = sells.value;

    window.__setStep(2);
    await __waitFor(() => bar().getAttribute("aria-valuenow") === "3", 2000, "step 3");
    const step3 = bar().getAttribute("aria-valuenow") + "/" + bar().getAttribute("aria-valuemax");
    return { step1, sellsVal, step3, blocked: __blockedRequests };
  })()`;
  const results = await runScenarios(t, async () => {
    const html = await mountPage("onboarding", ONBOARDING_ENTRY, stabilizeRouterStub);
    return [
      { name: "onboarding-375", html, width: 375, height: 812, onDocumentStart, evaluate },
      { name: "onboarding-390", html, width: 390, height: 844, onDocumentStart, evaluate },
    ];
  });
  if (!results) return;
  for (const result of results) {
    assertClean(result, result.name);
    assert.deepEqual(result.evaluate, { step1: "1/3", sellsVal: "Espresso, ", step3: "3/3", blocked: [] }, result.name);
  }
});

const MISC_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { useState } from "react";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { PublishingQueue } from "@/components/voom/PublishingQueue";
  import { PerformanceView } from "@/components/voom/performance/PerformanceView";
  import { TodayOwnerProvider, DismissibleNotice } from "@/components/voom/today/TodayClient";
  import { TodayDashboard } from "@/components/voom/today/TodayDashboard";
  import { buildPerformanceReport } from "@/lib/performance/insights";
  import { buildTodayView } from "@/lib/voom/today-view";
  import { buildTodayMetrics } from "@/lib/voom/today-metrics";

  const now = new Date("2026-12-17T00:00:00Z");
  const emptyReport = buildPerformanceReport({ measurements: [], publishedWithoutMetrics: 0, now, windowDays: 30 });
  const reelItem = {
    draftId: "reel-42", slotDate: "2026-12-17", localDate: "2026-12-17", status: "scheduled",
    channelLabel: "Instagram", contentTypeLabel: "Reel", concept: "Morning pour",
    localTime: "6:00 PM", dayLabel: "Today", statusLabel: "Scheduled", mediaPreviewUrl: "/api/media/pour.mp4",
  };
  const todayView = buildTodayView(
    { today: "2026-12-17", planValidUntil: "2026-12-23", items: [reelItem] },
    { next: reelItem, needsApproval: [], waitingForMedia: [], failed: [], missed: [] },
    null,
    [{ ...reelItem, publishingJobKey: "instagram:q-42" }],
  );
  const metrics = buildTodayMetrics([], now, "Asia/Dubai");

  function Harness() {
    const [tz, setTz] = useState("Asia/Dubai");
    const [owner, setOwner] = useState("owner-a");
    const [yt, setYt] = useState([]);
    window.__setTz = setTz;
    window.__setOwner = setOwner;
    window.__setYt = setYt;
    return (
      <Providers key={tz} initialOwnerId={owner} initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={businessRecord({ timezone: tz })}>
        <div className="voom-shell space-y-6 bg-bg p-3 text-text">
          <div id="notice-box">
            <TodayOwnerProvider ownerId={owner}>
              <DismissibleNotice id="n-1"><div className="p-2">Owner notice text</div></DismissibleNotice>
            </TodayOwnerProvider>
          </div>
          <div id="queue-box"><PublishingQueue key={tz} /></div>
          <div id="perf-box"><PerformanceView report={emptyReport} youTube={yt} /></div>
          <div id="today-box">
            <TodayDashboard
              ownerId={owner}
              firstName="Ada"
              greeting="Good morning"
              dateLabel="Thu, Dec 17"
              weekNumber={51}
              view={todayView}
              performance={emptyReport}
              metrics={metrics}
              ideas={[]}
              ideaCount={0}
              automationMode="manual"
              channels={[
                { id: "tiktok", name: "TikTok", href: "/app/tiktok", state: "expired", detail: "PostOnce" },
                { id: "instagram", name: "Instagram", href: "/app/instagram", state: "connected" },
              ]}
              recent={[]}
            />
          </div>
        </div>
      </Providers>
    );
  }
  createRoot(document.getElementById("root")).render(<Harness />);
`;

test("Phase 4 browser: PublishingQueue timezone, PerformanceView YouTube gate, TodayOwnerProvider & TodayDashboard", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__mockFetch = async ({ pathname }) => {
      if (pathname === "/api/instagram/publishing-queue") {
        return {
          body: {
            connected: true, canPublish: true, account: "@ada",
            items: [{
              id: "q1", draftId: "d1", title: "Noon UTC post", type: "Instagram Post", account: "@ada",
              scheduledAt: "2026-12-20T12:00:00Z", status: "scheduled", statusLabel: "Scheduled",
              tone: "blue", autoPublish: true, attempts: 0, publishedAt: null, failureReason: null, thumbnailUrl: null,
            }],
          },
        };
      }
      return { body: {} };
    };
  `;
  const evaluate = `(async () => {
    await __waitFor(() => document.getElementById("queue-box")?.innerText.includes("Noon UTC post"), 3000, "queue");
    const dubaiText = document.getElementById("queue-box").innerText;
    const dubaiOk = dubaiText.includes("16:00") || dubaiText.includes("4:00 PM");
    window.__setTz("America/New_York");
    await __waitFor(() => (document.getElementById("queue-box")?.innerText || "").includes("7:00"), 3000, "ny tz did not switch to 7:00");
    const nyOk = true;

    const perf = document.getElementById("perf-box");
    const ytHiddenEmpty = !perf.innerText.includes("YouTube");
    const allContentHref = [...perf.querySelectorAll("a")].find((a) => a.textContent.includes("All content"))?.getAttribute("href");
    window.__setYt([{ id: "v1", title: "Vid", publishedAt: "2026-12-10T00:00:00Z", metrics: { views: 50 } }]);
    await __waitFor(() => perf.innerText.includes("YouTube"), 2000, "yt shown");
    const ytShownWithData = true;

    document.getElementById("notice-box").querySelector("button").click();
    await __waitFor(() => !document.getElementById("notice-box")?.innerText.includes("Owner notice text"), 1500, "dismissed A");
    window.__setOwner("owner-b");
    await __waitFor(() => document.getElementById("notice-box")?.innerText.includes("Owner notice text"), 1500, "visible B");
    const ownerNoticeIsolated = true;

    const tb = document.getElementById("today-box");
    const nextUpLink = tb.querySelector('a[href="/app/content/reel-42"]');
    const noMp4Img = Boolean(nextUpLink && !nextUpLink.querySelector('img[src*=".mp4"]'));
    const expiredDetail = tb.innerText.includes("Reconnect needed") && tb.innerText.includes("PostOnce");
    return { dubaiOk, nyOk, ytHiddenEmpty, ytShownWithData, allContentHref, ownerNoticeIsolated, noMp4Img, expiredDetail };
  })()`;
  const results = await runScenarios(t, async () => [{
    name: "misc-375",
    html: await mountPage("misc", MISC_ENTRY),
    width: 375,
    height: 812,
    onDocumentStart,
    evaluate,
  }]);
  if (!results) return;
  assertClean(results[0], results[0].name);
  assert.deepEqual(results[0].evaluate, {
    dubaiOk: true,
    nyOk: true,
    ytHiddenEmpty: true,
    ytShownWithData: true,
    allContentHref: "/app/library",
    ownerNoticeIsolated: true,
    noMp4Img: true,
    expiredDetail: true,
  });
});

const AUTH_ERR_ENTRY = `
  import { createRoot } from "react-dom/client";
  import LoginForm from "@/app/login/LoginForm";
  import SignupForm from "@/app/signup/SignupForm";
  import NotFound from "@/app/not-found";
  import AppError from "@/app/app/error";
  import ShellError from "@/app/app/(shell)/error";
  window.__resets = 0;
  createRoot(document.getElementById("root")).render(
    <div className="space-y-6 p-4">
      <section id="login"><LoginForm initialError="Invalid credentials." initialNotice={null} googleEnabled={false} /></section>
      <section id="signup"><SignupForm googleEnabled={false} /></section>
      <section id="nf"><NotFound /></section>
      <section id="ae"><AppError error={Object.assign(new Error("boom"), { digest: "d1" })} reset={() => { window.__resets++; }} /></section>
      <section id="se"><ShellError error={Object.assign(new Error("boom2"), { digest: "d2" })} reset={() => { window.__resets += 10; }} /></section>
    </div>,
  );
`;

test("Phase 4 browser: LoginForm, SignupForm mismatch check, NotFound, AppError & ShellError", async (t) => {
  const evaluate = `(async () => {
    const login = document.getElementById("login");
    const loginErr = login.innerText.includes("Invalid credentials.");
    const loginEmail = login.querySelector('input[name="email"]');
    __setInput(loginEmail, "ada@voom.test");
    const emailRetained = loginEmail.value === "ada@voom.test";

    const signup = document.getElementById("signup");
    const pw = signup.querySelector('input[name="password"]');
    const cpw = signup.querySelector('input[name="confirmPassword"]');
    __setInput(pw, "StrongPass123!");
    __setInput(cpw, "Mismatch!");
    await __waitFor(() => signup.innerText.includes("Passwords don't match yet."), 1500, "mismatch");
    const mismatchInvalid = cpw.getAttribute("aria-invalid") === "true";
    __setInput(cpw, "StrongPass123!");
    await __waitFor(() => !signup.innerText.includes("Passwords don't match yet."), 1500, "match cleared");
    const matchCleared = cpw.getAttribute("aria-invalid") !== "true";

    const nfLinks = [...document.querySelectorAll("#nf a")].map((a) => a.getAttribute("href"));
    const aeAlert = Boolean(document.querySelector('#ae [role="alert"]'));
    const seAlert = Boolean(document.querySelector('#se [role="alert"]'));
    document.querySelector("#ae button").click();
    document.querySelector("#se button").click();
    return { loginErr, emailRetained, mismatchInvalid, matchCleared, nfLinks, aeAlert, seAlert, resets: window.__resets };
  })()`;
  const results = await runScenarios(t, async () => {
    const html = await mountPage("auth-err", AUTH_ERR_ENTRY);
    return [
      { name: "auth-err-375", html, width: 375, height: 812, onDocumentStart: STRICT_FETCH_PRELUDE, evaluate },
      { name: "auth-err-1440", html, width: 1440, height: 900, onDocumentStart: STRICT_FETCH_PRELUDE, evaluate },
    ];
  });
  if (!results) return;
  for (const result of results) {
    // AppError and ShellError intentionally log the digest with console.error on mount.
    assertClean(result, result.name, { allowConsoleError: true });
    assert.deepEqual(result.evaluate, {
      loginErr: true,
      emailRetained: true,
      mismatchInvalid: true,
      matchCleared: true,
      nfLinks: ["/app/home", "/"],
      aeAlert: true,
      seAlert: true,
      resets: 11,
    }, result.name);
  }
});

const BRAND_HUB_ENTRY = `
  import { createRoot } from "react-dom/client";
  import { Providers } from "@/app/app/Providers";
  import { businessRecord } from "@/tests/helpers/shell-surface";
  import { BrandHub } from "@/components/voom/brand/BrandHub";
  import { brandHubValues } from "@/lib/brand/sections";
  const business = businessRecord();
  const initialValues = brandHubValues(business, null);
  createRoot(document.getElementById("root")).render(
    <Providers initialOwnerId="owner-a" initialDisplayName="Ada" initialEmail="ada@example.com" initialBusiness={business}>
      <div className="voom-shell bg-bg p-3 text-text">
        <BrandHub mode="hub" initialValues={initialValues} history={[]} plan="pro" automation="manual" persist="local" />
      </div>
    </Providers>,
  );
`;

test("Phase 4 browser: BrandHub inline dirty-cancel guard", async (t) => {
  const onDocumentStart = `
    ${STRICT_FETCH_PRELUDE}
    window.__mockFetch = async () => ({ body: {} });
  `;
  const evaluate = `(async () => {
    const btn = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    await __waitFor(() => btn("Edit"), 3000, "edit button");
    btn("Edit").click();
    await __waitFor(() => btn("Cancel"), 1500, "cancel 1");
    btn("Cancel").click();
    await __waitFor(() => !btn("Cancel"), 1500, "clean cancel exited");
    const cleanExited = !document.body.innerText.includes("Discard changes");

    btn("Edit").click();
    await __waitFor(() => btn("Cancel"), 1500, "cancel 2");
    const input = document.querySelector('input[type="text"], input:not([type]), textarea');
    const orig = input.value;
    __setInput(input, orig + " UPDATED");
    btn("Cancel").click();
    await __waitFor(() => document.body.innerText.includes("Discard changes"), 1500, "discard banner");
    btn("Keep editing").click();
    await __sleep(30);
    const keptInEdit = Boolean(btn("Cancel")) && input.value === orig + " UPDATED";
    btn("Cancel").click();
    await __waitFor(() => document.body.innerText.includes("Discard changes"), 1500, "discard banner 2");
    btn("Discard changes").click();
    await __waitFor(() => !btn("Cancel"), 1500, "discarded");
    const reverted = !document.body.innerText.includes(orig + " UPDATED");
    return { cleanExited, keptInEdit, reverted, blocked: __blockedRequests };
  })()`;
  const results = await runScenarios(t, async () => [{
    name: "brand-hub-375",
    html: await mountPage("brand-hub", BRAND_HUB_ENTRY),
    width: 375,
    height: 812,
    onDocumentStart,
    evaluate,
  }]);
  if (!results) return;
  assertClean(results[0], results[0].name);
  assert.deepEqual(results[0].evaluate, { cleanExited: true, keptInEdit: true, reverted: true, blocked: [] });
});
