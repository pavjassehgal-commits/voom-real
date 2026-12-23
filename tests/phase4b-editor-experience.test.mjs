/**
 * Phase 4B (B0 + B1) — design-system and editor-experience regression tests.
 *
 * Covers the pure status/next-step model, the ladder + success-check components,
 * the B0 modal/settings primitives, and the four content editors' new behaviours:
 * inline schedule validation (never a silent no-op), milestone celebrations with
 * the optional confirmation chime, in-flight double-submit guards, and the
 * next-step banners. Rendered-visual assertions live in
 * `phase4b-editor-browser.test.mjs`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import React from "react";
import { importApp, renderToStaticMarkup } from "./helpers/rendered-surface.mjs";
import { editor } from "./helpers/editor-harness.mjs";

const stateView = await importApp("lib/voom/editor/state-view.ts");
const {
  PUBLISH_LADDER,
  LINKEDIN_LADDER,
  postLadderStep,
  postEditorNextStep,
  socialLadderStep,
  socialEditorNextStep,
  linkedinLadderStep,
} = stateView;
const { StateLadder } = await importApp("components/voom/editor/EditorState.tsx");
const { SuccessCheck } = await importApp("components/voom/feedback/SuccessCheck.tsx");
const sound = await importApp("lib/voom/sound.ts");

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
/** The editors read `response.json()` — mocks must hand back real Response objects. */
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("publish and LinkedIn ladders use the shared five-step language", () => {
  assert.deepEqual([...PUBLISH_LADDER], ["Draft", "Approved", "Scheduled", "Publishing", "Published"]);
  // LinkedIn words its own queue — Published only appears after LinkedIn confirms.
  assert.deepEqual([...LINKEDIN_LADDER], ["Draft", "Approved", "Scheduled", "Submitting", "Published"]);
});

test("post ladder maps Voom's internal states onto the shared steps", () => {
  assert.equal(postLadderStep({ internalState: "draft" }), 0);
  assert.equal(postLadderStep({ internalState: "approved" }), 1);
  assert.equal(postLadderStep({ internalState: "scheduled_internal" }), 2);
  assert.equal(postLadderStep({ internalState: "ready_to_publish" }), 2);
  // Approval-cancelled posts must sit back at Draft — never claim Approved.
  assert.equal(postLadderStep({ internalState: "approved", approvalCancelled: true }), 0);
  assert.equal(postLadderStep({ internalState: "draft" }), 0);
});

test("post editor next step states what is blocking or what happens next", () => {
  const base = {
    internalState: "draft",
    approvalCancelled: false,
    dirty: false,
    busy: null,
    scheduled: false,
  };
  assert.match(postEditorNextStep(base), /Ready to approve/);
  assert.match(postEditorNextStep(base), /add a date above/);
  assert.match(postEditorNextStep({ ...base, dirty: true }), /unsaved changes/);
  assert.match(postEditorNextStep({ ...base, busy: "save" }), /Saving/);
  assert.match(postEditorNextStep({ ...base, busy: "approve" }), /Approving/);
  const cancelled = postEditorNextStep({ ...base, approvalCancelled: true });
  assert.match(cancelled, /cannot publish/);
  assert.match(cancelled, /create a new post from Create/);
  // Auto-publish wording only for a confirmed connection (channelConnected: true).
  assert.match(
    postEditorNextStep({ ...base, internalState: "approved", scheduled: true, channelConnected: true }),
    /publishes automatically/,
  );
  assert.match(
    postEditorNextStep({ ...base, internalState: "ready_to_publish", scheduled: true, channelConnected: true }),
    /publishes automatically/,
  );
  assert.match(
    postEditorNextStep({ ...base, scheduled: true, channelConnected: true }),
    /never before you approve/,
  );
  assert.match(
    postEditorNextStep({ ...base, internalState: "approved", scheduled: false, channelConnected: true }),
    /Approved without a date/,
  );
  // Disconnected (or unconfirmed) channel: never claim auto-publish — the
  // customer gets the real next step, in customer language, instead.
  for (const disconnected of [false, null, undefined]) {
    const approved = postEditorNextStep({ ...base, internalState: "approved", scheduled: true, channelConnected: disconnected });
    assert.doesNotMatch(approved, /publishes automatically/, `no auto-publish claim when connected=${String(disconnected)}`);
    assert.match(approved, /connect Instagram in Settings → Channels/i);
    const ready = postEditorNextStep({ ...base, internalState: "ready_to_publish", scheduled: true, channelConnected: disconnected });
    assert.doesNotMatch(ready, /publishes automatically/);
    assert.match(ready, /connect Instagram in Settings → Channels/i);
    const draftScheduled = postEditorNextStep({ ...base, scheduled: true, channelConnected: disconnected });
    assert.doesNotMatch(draftScheduled, /Voom publishes at the time above/);
    assert.match(draftScheduled, /never before you approve/);
    const approvedNoDate = postEditorNextStep({ ...base, internalState: "approved", scheduled: false, channelConnected: disconnected });
    assert.doesNotMatch(approvedNoDate, /publish automatically/);
    assert.match(approvedNoDate, /connect Instagram in Settings → Channels/i);
  }
});

test("social ladder and next step cover every channel and blocker", () => {
  assert.equal(socialLadderStep({ effectiveState: "draft", status: "draft" }), 0);
  assert.equal(socialLadderStep({ effectiveState: "draft", status: "approved" }), 1);
  assert.equal(socialLadderStep({ effectiveState: "scheduled", status: "approved" }), 2);
  assert.equal(socialLadderStep({ effectiveState: "submitting", status: "approved" }), 3);
  assert.equal(socialLadderStep({ effectiveState: "send_uncertain", status: "approved" }), 3);
  assert.equal(socialLadderStep({ effectiveState: "published", status: "published" }), 4);

  const tiktokDraft = {
    channel: "tiktok",
    channelName: "TikTok",
    dirty: false,
    busy: false,
    uploading: false,
    locked: false,
    hasAsset: false,
    status: "draft",
    effectiveState: "draft",
  };
  assert.match(socialEditorNextStep(tiktokDraft), /Attach a video to enable Post to TikTok\./);
  assert.match(
    socialEditorNextStep({ ...tiktokDraft, hasAsset: true }),
    /Post to TikTok to review and confirm/,
  );
  assert.match(socialEditorNextStep({ ...tiktokDraft, dirty: true }), /unsaved changes/);
  assert.match(socialEditorNextStep({ ...tiktokDraft, busy: true }), /Saving/);
  assert.match(
    socialEditorNextStep({
      ...tiktokDraft,
      channel: "youtube",
      channelName: "YouTube",
      status: "approved",
      effectiveState: "scheduled",
    }),
    /uploads at the scheduled time/,
  );
  assert.match(
    socialEditorNextStep({
      ...tiktokDraft,
      channel: "youtube",
      channelName: "YouTube",
      status: "published",
      effectiveState: "published",
    }),
    /Published — YouTube confirmed/,
  );
  assert.match(
    socialEditorNextStep({
      ...tiktokDraft,
      channel: "youtube",
      channelName: "YouTube",
      status: "approved",
      effectiveState: "approved",
      scheduleError: "Choose a future time",
    }),
    /Fix the schedule first/,
  );
  assert.match(
    socialEditorNextStep({ ...tiktokDraft, locked: true }),
    /never resends it/,
  );
});

test("LinkedIn ladder reaches Published only from LinkedIn's confirming job status", () => {
  assert.equal(linkedinLadderStep({ jobStatus: null, status: "draft" }), 0);
  assert.equal(linkedinLadderStep({ jobStatus: null, status: "approved" }), 1);
  assert.equal(linkedinLadderStep({ jobStatus: "scheduled", status: "approved" }), 2);
  assert.equal(linkedinLadderStep({ jobStatus: "claimed", status: "approved" }), 3);
  assert.equal(linkedinLadderStep({ jobStatus: "submitting", status: "approved" }), 3);
  assert.equal(linkedinLadderStep({ jobStatus: "published", status: "published" }), 4);
  // A job that never confirmed must NOT claim Published.
  assert.equal(linkedinLadderStep({ jobStatus: "publishing", status: "approved" }), 1);
  assert.equal(linkedinLadderStep({ jobStatus: null, status: "published" }), 0);
});

test("StateLadder marks exactly one step as current and shows the status note", () => {
    const html = renderToStaticMarkup(
    React.createElement(StateLadder, {
      steps: PUBLISH_LADDER,
      current: postLadderStep({ internalState: "scheduled_internal" }),
      note: "Approval cancelled — choose a new time to publish.",
    }),
  );
  assert.match(html, /aria-label="Publishing progress"/);
  assert.equal(html.split('aria-current="step"').length - 1, 1, "exactly one current step");
  assert.match(html, /Approval cancelled/);
  assert.match(html, /Scheduled/);
  // Done steps carry the check mark before their label; future steps show numbers.
  assert.match(html, /<svg/);
  assert.match(html, /bg-\[var\(--green-soft\)\]/);
  assert.match(html, />3</);
});

test("SuccessCheck renders the animated mark used by milestone moments", () => {
  const html = renderToStaticMarkup(React.createElement(SuccessCheck, { size: 30 }));
  assert.match(html, /<svg[^>]*class="voom-success-check/);
  assert.match(html, /<path[^>]*class="voom-success-check__mark/);
  assert.match(html, /aria-hidden="true"/);
});

test("the confirmation chime is inert until enabled and never throws without a window", () => {
  // Default OFF, and calling it outside the browser must be a no-op.
  assert.equal(sound.soundEnabled(), false);
  sound.successChime(); // must not throw in Node (no window / no AudioContext)

  const globals = globalThis;
  const hadWindow = "window" in globals;
  const originalWindow = globals.window;
  try {
    globals.window = { localStorage: { getItem: () => "on", setItem() {} } };
    assert.equal(sound.soundEnabled(), true);
    // Still safe: no AudioContext in this fake window — guarded by try/catch.
    sound.successChime();
    globals.window = { localStorage: { getItem: () => null, setItem() {} } };
    assert.equal(sound.soundEnabled(), false);
  } finally {
    if (hadWindow) globals.window = originalWindow;
    else delete globals.window;
  }
});

// ---------------------------------------------------------------------------
// PostEditorModal — banner, inline validation, celebration, double-submit
// ---------------------------------------------------------------------------

function igPost(extra = {}) {
  return {
    id: "p-1",
    contentVersion: 1,
    timeZone: "Asia/Dubai",
    kind: "instagram_post",
    typeLabel: "Instagram Post",
    concept: "Morning espresso",
    caption: "Original caption",
    cta: "Visit us",
    hashtags: ["coffee"],
    format: "1:1",
    origin: "mara",
    originLabel: "MARA",
    status: "draft",
    internalState: "draft",
    internalStateLabel: "Draft",
    scheduledAt: null,
    visual: null,
    visualReady: false,
    mediaBrief: "Latte on a marble counter",
    ...extra,
  };
}

function igEditor({ finalPost = igPost(), gate } = {}) {
  const requests = [];
  let post = finalPost;
  const ui = editor(
    "components/voom/modals/PostEditorModal.tsx",
    { postId: "p-1" },
    async (url, init = {}) => {
      const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url, method: init.method ?? "GET", body });
      if (url.endsWith("/generation")) return response({ generation: null });
      if (url.endsWith("/versions")) return response({ versions: [] });
      if (init.method === "PATCH") {
        if (gate) await gate;
        post = {
          ...post,
          contentVersion: post.contentVersion + 1,
          caption: body.caption ?? post.caption,
          scheduledAt: body.scheduledAt !== undefined ? body.scheduledAt : post.scheduledAt,
          ...(body.action === "approve" ? { status: "approved", internalState: "approved" } : {}),
        };
        return response({ post, message: body.action === "approve" ? "Approved inside Voom." : undefined });
      }
      return response({ post });
    },
    "Asia/Dubai",
  );
  return {
    ui,
    requests,
    patches: () => requests.filter((request) => request.method === "PATCH"),
    get post() { return post; },
  };
}

function errorText(ui, needle) {
  const node = ui.all().find(
    (candidate) => typeof candidate.props?.error === "string" && candidate.props.error.includes(needle),
  );
  return node ? node.props.error : null;
}

test("PostEditor shows the shared ladder banner and flips to unsaved when edited", async () => {
  const { ui } = igEditor();
  await ui.settle();
  await ui.settle();
  await ui.settle();
  assert.match(ui.text(), /Ready to approve/);
  assert.match(ui.text(), /Save Draft/);
  assert.ok(ui.button("Save Draft"), "primary save stays");
  assert.match(ui.button("Approve").props.children, /^Approve$/);

  ui.change("Caption", "Edited caption");
  assert.match(ui.text(), /unsaved changes/, "banner flips to the unsaved guidance");
  assert.match(ui.text(), /Save Draft/);

  ui.unmount();
});

test("PostEditor shows schedule problems beside the field instead of failing silently", async () => {
  const { ui, patches } = igEditor();
  await ui.settle(); await ui.settle(); await ui.settle();

  ui.change("Schedule date", "2020-01-01"); // already past
  await ui.click("Save Draft");
  assert.equal(patches().length, 0, "no write for an invalid schedule");
  assert.match(errorText(ui, "already passed") ?? "", /already passed/);
  assert.match(ui.text(), /Save Draft/, "editor stays open with the guidance");

  ui.change("Schedule date", "2035-06-10");
  ui.change("Time", "10:00");
  assert.equal(errorText(ui, "already passed"), null, "a valid pick clears the error");
  await ui.click("Save Draft");
  assert.equal(patches().length, 1, "valid save writes once");
  // 10:00 in Asia/Dubai (+04) is 06:00 UTC — business timezone, never device-local.
  assert.equal(patches()[0].body.scheduledAt, "2035-06-10T06:00:00.000Z");
  assert.match(ui.text(), /Saved as a draft\./, "milestone celebration replaces the plain notice");

  ui.unmount();
});

test("PostEditor disables Save Draft while a save is in flight (no double submit)", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { ui, patches } = igEditor({ gate });
  await ui.settle(); await ui.settle(); await ui.settle();

  const click = ui.click("Save Draft");
  await new Promise((resolve) => setTimeout(resolve, 15));
  ui.render();
  assert.equal(patches().length, 1, "exactly one request while in flight");
  // The button swaps to its in-flight label and stays disabled.
  assert.equal(ui.button("Saving…").props.disabled, true, "in-flight button disabled");
  await ui.click("Saving…"); // disabled → the harness refuses to fire onClick
  assert.equal(patches().length, 1, "a click while saving writes nothing");

  release();
  await click;
  await new Promise((resolve) => setTimeout(resolve, 25));
  ui.render();
  assert.equal(ui.button("Save Draft").props.disabled, false, "available again after saving");
  assert.match(ui.text(), /Saved as a draft\./);

  ui.unmount();
});

// ---------------------------------------------------------------------------
// SocialEditorModal — channel banner, schedule field error, celebration
// ---------------------------------------------------------------------------

function socialDraft(extra = {}) {
  return {
    contentVersion: 1,
    id: "d-1",
    kind: "tiktok_video",
    typeLabel: "TikTok Video",
    channel: "tiktok",
    format: "video",
    title: "My clip",
    caption: "Original caption",
    description: null,
    concept: null,
    script: [],
    status: "draft",
    scheduledAt: null,
    publishStateLabel: "Draft",
    madeForKids: null,
    privacy: null,
    containsSyntheticMedia: null,
    maraGeneratedVideo: false,
    tiktokPrivacy: null,
    tiktokPost: null,
    queueStatus: null,
    queueFailureMessage: null,
    asset: null,
    ...extra,
  };
}

function socialEditor({ draft = socialDraft() } = {}) {
  const requests = [];
  let current = draft;
  const ui = editor(
    "components/voom/modals/SocialEditorModal.tsx",
    { draftId: "d-1" },
    async (url, init = {}) => {
      const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url, method: init.method ?? "GET", body });
      if (init.method === "PATCH") {
        current = { ...current, ...body, contentVersion: current.contentVersion + 1 };
        return response({ draft: current });
      }
      return response({ draft: current });
    },
    "Asia/Dubai",
  );
  return { ui, requests, patches: () => requests.filter((request) => request.method === "PATCH") };
}

test("TikTok editor says exactly what blocks Post to TikTok", async () => {
  const { ui } = socialEditor();
  await ui.settle(); await ui.settle();
  assert.match(ui.text(), /Attach a video to enable Post to TikTok\./);
  assert.equal(ui.button("Post to TikTok…").props.disabled, true);
  assert.match(ui.text(), /Save draft/);

  ui.change("Caption", "New caption");
  assert.match(ui.text(), /unsaved changes/);

  ui.unmount();
});

test("YouTube schedule errors appear beside the field and block both saves", async () => {
  const { ui, patches } = socialEditor({
    draft: socialDraft({ kind: "youtube_short", channel: "youtube", asset: { ready: true, url: "https://cdn.example/clip.mp4" } }),
  });
  await ui.settle(); await ui.settle();

  ui.change("Schedule (optional)", "2035-02-30T10:00"); // impossible calendar date
  assert.match(errorText(ui, "valid") ?? "", /valid/);
  assert.equal(ui.button("Save draft").props.disabled, true, "save blocked while the schedule is invalid");
  assert.equal(ui.button("Save and approve").props.disabled, true, "approve blocked too");
  assert.match(ui.text(), /Fix the schedule first/);
  assert.equal(patches().length, 0);

  ui.change("Schedule (optional)", "2035-06-10T10:00");
  assert.equal(errorText(ui, "valid"), null, "a valid pick clears the field error");
  assert.equal(ui.button("Save draft").props.disabled, false);

  await ui.click("Save draft");
  assert.equal(patches().length, 1);
  assert.match(ui.text(), /Saved as a draft\./, "save celebrates");

  ui.unmount();
});

// ---------------------------------------------------------------------------
// LinkedInEditorModal — ladder + celebration wiring (labels stay pinned by
// wave2-3-editor-slice2; this file covers the new behaviour only)
// ---------------------------------------------------------------------------

function linkedinEditor() {
  const requests = [];
  let current = { id: "ln-1", title: "Note", content: "Ready post", status: "approved", content_version: 4, proposed_publish_at: null };
  const ui = editor(
    "components/voom/editor/LinkedInEditorModal.tsx",
    { draftId: "ln-1" },
    async (url, init = {}) => {
      const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url, method: init.method ?? "GET", body });
      if (url.endsWith("/status")) {
        return response({ connection: { configured: true, connected: true, id: "conn-1", memberSub: "member-1", displayName: "Owner Profile", status: "connected" } });
      }
      if (url.includes("/drafts?draft=")) return response({ drafts: [current], queue: [] });
      if (init.method === "PATCH") {
        current = { ...current, content: body?.text ?? current.content, content_version: current.content_version + 1 };
        return response({
          message: body?.action === "approve"
            ? "Approved in Voom. Nothing is Published until LinkedIn confirms."
            : "Saved.",
        });
      }
      return response({}, 404);
    },
  );
  return { ui, patches: () => requests.filter((request) => request.method === "PATCH") };
}

test("LinkedIn save lands in the celebration box with the pinned wording", async () => {
  const { ui, patches } = linkedinEditor();
  await ui.settle(); await ui.settle();
  ui.change("Post text", "Edited post");
  await ui.click("Save draft");
  assert.equal(patches().length, 1);
  assert.match(ui.text(), /Saved\./, "celebration carries the server message");

  // Consent must be ticked before LinkedIn approving is even possible.
  const consent = ui.all().find((node) => node.type === "input" && node.props.type === "checkbox");
  assert.ok(consent, "confirmation checkbox present");
  consent.props.onChange({ target: { checked: true } });
  ui.render();
  await ui.click("Slide to approve and post now");
  assert.match(ui.text(), /Approved in Voom\. Nothing is Published until LinkedIn confirms\./);

  ui.change("Post text", "");
  assert.match(ui.text(), /Save your text first/); // unchanged blocker line when empty

  ui.unmount();
});

// ---------------------------------------------------------------------------
// CreateSchedule — invalid picks refuse visibly; success celebrates
// ---------------------------------------------------------------------------

test("CreateSchedule never schedules silently on an invalid pick", () => {
  const source = read("components/voom/create/CreateSchedule.tsx");
  assert.match(source, /refuseInvalidTime/);
  assert.match(source, /Pick a date and time first/);
  assert.match(source, /role="alert"/);
  assert.match(source, /timeRef\.current\?\.focus\(\)/);
  // Success moment uses the shared check + chime.
  assert.match(source, /successChime\(\)/);
  assert.match(source, /<SuccessCheck/);
});

// ---------------------------------------------------------------------------
// B0 design-foundation source contracts
// ---------------------------------------------------------------------------

test("modal chrome keeps the primary actions visible while the body scrolls", () => {
  const modal = read("components/voom/ui/Modal.tsx");
  const footAt = modal.indexOf("export function ModalFoot");
  const headAt = modal.indexOf("export function ModalHead");
  assert.ok(footAt > 0 && headAt > 0, "modal chrome functions present");
  assert.match(modal.slice(footAt, footAt + 500), /sticky bottom-0/);
  // Opaque bar — the sticky foot/head use the opaque theme-aware siblings.
  assert.match(modal.slice(footAt, footAt + 600), /bg-\[var\(--surface-2-solid\)\]/, "sticky foot is opaque and theme-aware");
  assert.match(modal.slice(headAt, headAt + 1000), /sticky top-0/);
  assert.match(modal.slice(headAt, headAt + 1000), /bg-\[var\(--surface-solid\)\]/, "sticky head is opaque and theme-aware");
  // The shell marks protected editors, and the shared boundary honors that
  // marker for both Escape and backdrop dismissal.
  assert.match(modal, /data-escape-close=\{escapeToClose \? undefined : "false"\}/);
  assert.match(read("lib/voom/dialog-boundary.tsx"), /\[data-escape-close='false'\]/);
  assert.match(modal, /data-page-scroll-lock-scrollable/);
  assert.match(read("lib/voom/scroll-lock.ts"), /body\.style\.overflow = "hidden"/);
});

test("focus rings stay visible without forcing a radius, and the check animation respects reduced motion", () => {
  const css = read("app/globals.css");
  assert.doesNotMatch(css, /:focus-visible\s*\{[^}]*border-radius/, "no radius override on the focus ring");
  assert.match(css, /:focus-visible\s*\{/, "the focus-visible rule itself stays");
  assert.match(css, /\.voom-success-check/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.voom-success-check \{[\s\S]*animation: none/);
  assert.match(css, /html\[data-motion="reduce"\][\s\S]*\.voom-success-check \{[\s\S]*animation: none/);
});

test("the permanent UX rules document exists and agents are pointed at it", () => {
  const rules = read("docs/UX_RULES.md");
  assert.match(rules, /One primary action/);
  assert.match(rules, /reduced[- ]motion/i);
  assert.match(read("AGENTS.md"), /docs\/UX_RULES\.md/);
});

test("settings exposes the optional confirmation chime behind the sound preference", () => {
  const settings = read("app/app/(shell)/settings/page.tsx");
  assert.match(settings, /SOUND_STORAGE_KEY/);
  assert.match(settings, /successChime/);
  assert.match(settings, /Confirmation chime/);
  assert.match(settings, /full\|on\|off\|0/, "server snapshot carries the sound segment");
});

test("editor surfaces carry the new state wiring", () => {
  const post = read("components/voom/modals/PostEditorModal.tsx");
  assert.match(post, /postEditorNextStep/);
  assert.match(post, /<StateLadder/);
  assert.match(post, /fieldError/);
  assert.match(post, /celebrate\(/);
  // Pinned protections untouched.
  assert.match(post, /imageIdemRef/);
  assert.match(post, /videoIdemRef/);
  assert.match(post, /genInFlightRef/);
  assert.match(post, /response\.status !== 408 && response\.status !== 409/);
  assert.match(post, /disabled=\{busy !== null \|\| videoJobActive\}/);

  const social = read("components/voom/modals/SocialEditorModal.tsx");
  assert.match(social, /socialEditorNextStep/);
  assert.match(social, /<StateLadder/);
  assert.match(social, /youtubeScheduleError/);
  assert.match(social, /"Save draft"/);

  const linkedin = read("components/voom/editor/LinkedInEditorModal.tsx");
  assert.match(linkedin, /LINKEDIN_LADDER/);
  assert.match(linkedin, /linkedinLadderStep/);
  assert.match(linkedin, /"Save draft"/);
});

test("editor entry points shed the redundant actions without losing routing pins", () => {
  const preview = read("components/voom/create/CreatePreview.tsx");
  assert.match(preview, /View saved post/);
  assert.doesNotMatch(preview, /"Save draft"/, "no second Save draft CTA in Preview");
  assert.match(preview, /Continue to schedule/);

  const actions = read("components/voom/content/ContentDetailActions.tsx");
  assert.match(actions, /<UnifiedEditor /);
  assert.doesNotMatch(actions, /Reschedule/, "lifecycle owns Reschedule — detail header does not");
  assert.match(actions, /Edit post/);

  const page = read("app/app/(shell)/content/[id]/page.tsx");
  assert.doesNotMatch(page, /canReschedule/, "stale prop fully removed");
});
