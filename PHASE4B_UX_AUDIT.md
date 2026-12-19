# VOOM Phase 4B — Premium Customer Experience Audit & Design Plan

**Status:** Audit and design planning only — no implementation, no deployment, no migration, no push.
**Baseline:** GitHub `main` @ `86be36d87387203a0b110bb98720159a04daadbc` ("Sync main with Production Phase 4 release d1f6a22"), inspected via a detached read-only worktree at `/tmp/voom-4b`.
**Date:** 2026-12-17 · Prepared for Gurnoor (owner).

---

## 0. Baseline verification (ancestry & content)

Verified before auditing — this is **not** the old Phase 4 Arena snapshot:

- `ac07195` (Phase 4 orphan baseline) **is an ancestor** of `86be36d`.
- `main` since our branch contains, in order: Instagram 0102 hardening → PostOnce TikTok release with publishing OFF (`c58c2d8`) → image idempotency (`2416a8d`) → fail-closed billing (`bbb524b`) → library ItemMenu portal + Phase 4 browser checks (`c409a0e`) → video-plan hardening (`95679ad`, our `b9673a1` content re-landed) → queued-video poll-race refund fix (`5624ae4`) → **our Phase 4 customer-readiness fixes (`72a95c0`, content of `cd2c74f`)** → `86be36d` Production sync.
- Tree diff `cd2c74f` → `86be36d` is only **9 files, +1054/−16**: `lib/mara/{media-plan,video-generation,video-poll-log,video-ports,video-service}.ts`, 2 new MARA test files, 1 updated MARA test, `vercel.json`. Everything else is identical.
- So the baseline is a strict superset of our pushed work. Audit findings below cite baseline file paths; line numbers refer to `86be36d`.

Local workspace note (informational): after snapshot restore the local branch tip was realigned to the already-pushed `cd2c74f`; the 7 files the snapshot had dropped (`app/{,app/}error.tsx`, `app/not-found.tsx`, `lib/postonce/failure-copy.ts`, 3 Phase 4 test files) were restored from that commit. Nothing was pushed.

---

## 1. Prioritized UX findings (exact files)

Severity: **P0** = owner-mandated / breaks the premium promise · **P1** = journey friction a first-time owner hits daily · **P2** = consistency & polish · **P3** = nice-to-have.

### P0 — Owner-mandated fixes

**F1. Onboarding "Save progress" button is redundant and undermines trust in autosave**
- `components/voom/onboarding/ThreeScreenOnboarding.tsx:249` — visible underlined "Save progress" button in the sticky footer, next to Continue.
- The flow already autosaves: debounced 750 ms `persist()` (lines 47–75), serialized write queue, localStorage resume (`setupCacheKey`, lines 40–47), a status line ("Your progress is saved as you go", lines 199–200), and a sign-out flush (lines 94–96). The button tells customers the opposite: that they must remember to save.
- Fix direction: delete the button; promote the debounced status line into a persistent, polite `aria-live` autosave indicator ("Saved" / "Saving…" / "Couldn't save — retrying"), plus a resume banner when a cached draft is restored.

**F2. Two competing button systems → inconsistent black vs purple actions**
- `components/voom/ui/primitives.tsx:66–73` — `Btn` with `primary`/`dark` = `bg-text` graphite ("Voom 2.0 … primary = graphite"), used by **36 files**: `PostEditorModal`, `SocialEditorModal`, `GenerationPanel`, `TikTokPostSheet`, `LinkedInEditorModal`, `calendar/page.tsx`, `campaigns/page.tsx`, `pricing/page.tsx`, `tiktok|youtube|instagram/page.tsx`, `contacts/Modals.tsx`, campaign modals, etc.
- `components/voom/redesign/ui.tsx:151–164` — `BTN.primary` = purple `voom-create-btn` gradient, used by **21 files**: content/connections/settings/plan pages, `CreatePreview`, `CreateSchedule`, `MakeOnePost`, `ContentLibrary`, `ContactsWorkspace`, `TodayDashboard`, …
- Plus one-offs: raw `voom-create-btn` buttons (onboarding footer), marketing `bg-[#161a2e]` (`app/page.tsx:37`).
- Visible symptom: adjacent flows alternate black and purple primaries — Library "Create content" is purple, the editor's "Save Draft" it opens is black; CreateSchedule's "Schedule" is purple, PostEditorModal's approve is black.
- `DECISIONS.md` (2026-11-02) already records the intent that the primitives are "no longer used by our screens" — the migration is simply incomplete.

**F3. Customers see PostOnce / direct-provider plumbing they should never have to understand**
- `components/voom/modals/TikTokPostSheet.tsx:243–264, 270, 290, 297` — a **radio choice** between "Your TikTok connection" and "PostOnce" (`providerSwitch`), plus hint copy "Select **PostOnce** above if you want to post with it instead — Voom won't switch automatically."
- `app/app/(shell)/connections/page.tsx:156–190` — "Connected via PostOnce", "Connected through PostOnce", "Available through PostOnce", "TikTok publishing through PostOnce is not currently active…"
- `app/app/(shell)/tiktok/page.tsx:267` — "Via PostOnce" tag.
- `app/app/(shell)/today/page.tsx:97–100` — channel detail "via PostOnce" / "PostOnce".
- `components/voom/modals/SocialEditorModal.tsx:294` — long explainer naming PostOnce and direct apps.
- Keep (required disclosure): `app/privacy/page.tsx:106` (legal), and the underlying consent/confirmation sheets in `TikTokPostSheet` (privacy, viewer, duet/stitch, disclosures) — those are safety features, not branding.
- Fix direction: one customer-facing flow named "Connect TikTok" / "Publishing to TikTok"; provider selection becomes automatic (single configured path) with consent and disclosure steps unchanged.

**F4. The editor does not act like a state machine (draft → approved → scheduled → publishing → published)**
- `components/voom/modals/PostEditorModal.tsx` (957 lines) is one modal doing everything: save, approve, schedule, cancel approval, delete, generate, upload. State is shown as small header `Tag`s (line 529 "Saved / Unsaved changes"; line 40–41 `internalState: draft | approved | scheduled_internal | ready_to_publish`) while the state ladder itself only appears as explainer text (line 820). Footer always offers both "Save Draft" and Approve (`primaryApproveLabel`), regardless of state.
- Two vocabularies coexist: `post.status`/`publishStateLabel` (`lib/voom/content-library.ts:107–136`) vs `internalState` (`PostEditorModal:40–41`), mapped to tones via `PUBLISH_TO_WORKFLOW` (`components/voom/redesign/ui.tsx:63–70`).
- Three editor surfaces behind one entry point: `components/voom/editor/UnifiedEditor.tsx` routes to `PostEditorModal` (Instagram), `SocialEditorModal` (TikTok/YouTube), `LinkedInEditorModal` — same conceptual states, different affordances and copy.
- Duplicate entry points: `components/voom/content/ContentDetailActions.tsx` — "Edit post", "Reschedule" and "Replace media" all open the *same* modal, which then has to guess intent; none of them reflect the post's current state (a published post still shows "Edit post" as primary).

**F5. Primary actions scroll out of view in every long modal**
- `components/voom/ui/Modal.tsx:131` — the whole sheet (`max-h-[88dvh] overflow-y-auto`) includes `ModalFoot` (line 160, plain `border-t` inside the scroller). In the 957-line `PostEditorModal` and 437-line `SocialEditorModal`, Save/Approve leave the viewport mid-scroll.
- The onboarding footer already solves this correctly (`ThreeScreenOnboarding.tsx:388` sticky bottom bar) — the pattern exists and should be generalized.

### P1 — Daily-journey friction

**F6. Success moments are text-only; no celebration layer**
- No animated checkmark, no blur/veil, no confirmation sound anywhere (repo-wide grep: zero confetti/Audio/celebrate hits). `SetupComplete` (`components/voom/onboarding/SetupComplete.tsx`) shows a static check circle; `CreateSchedule.tsx:209–224` "Scheduled for …" is a static card.
- Foundations that exist and should be reused: haptics (`lib/voom/haptics`, `components/voom/motion/MotionRuntime.tsx`, Settings → Motion & haptics prefs), toast store (`lib/voom/store.tsx`), 180 `role="status"`/`role="alert"` live regions.

**F7. Loading/saving/generating/uploading vocabulary is ad-hoc**
- Labels in use: "Saving…" (settings, brand, contacts, editors), "Storing…" (`PostEditorModal:676–678`), "Building your plan…" (`PlanWorkspace:278`), "MARA is drafting…" (`MakeOnePost:150`), "MARA is working…" (`PostEditorModal:654`), "Searching…" (`Topbar:150`), "Loading credits…" (`settings/page.tsx:337`), "Checking your plan…" (`SetupComplete`).
- Good pieces to standardize around: route skeleton (`app/app/(shell)/loading.tsx` → `components/voom/workspace/WorkspaceSkeleton.tsx`, `aria-busy` + `motion-reduce`), and `GenerationPanel`'s real phase machine (`preparing | generating | processing | ready | failed | cancelled`, "no simulated progress").

**F8. Long MARA generations are modal-bound; nothing runs visibly in the background**
- `components/voom/modals/GenerationPanel.tsx` lives inside the editor modal. Close the modal and the job continues server-side, but the customer loses all progress UI until they reopen it. There is no shell-level indicator that an image/video job is running (Today shows counts only via `mediaActive` on the MARA page: `app/app/(shell)/mara/page.tsx`).
- This is the hook for the optional flying mini-game: a non-blocking shell chip → expandable mini-game → always dismissible, never in front of work.

**F9. Duplicate destinations & terminology drift**
- `/app/home` re-exports `/app/today` (`app/app/(shell)/home/page.tsx`); `/app/results` re-exports performance (`results/page.tsx`); `/app/content` vs `/app/library?tab=`; legacy `/app/reels|instagram|tiktok|youtube|ads|performance`.
- Naming: nav says **Plan** (`components/voom/shell/nav.ts:15–22`) but copy says "Marketing Plan" (20 refs); nav says **Library** while the context nav label says **Content** (`nav.ts:52–56`, `lib/voom/library-view.ts`); nav says **Results** while the page title maps to **Performance** (`nav.ts` TITLES).
- Campaigns/Contacts are hidden until "discovery usage" (`nav.ts:29`, `lib/voom/feature-visibility.ts`) — correct for focus, but a first-time owner is never told they exist.

**F10. Create flow offers "Save draft" buttons for drafts that are already saved**
- `CreatePreview.tsx:123` quiet "Save draft" (routes to content detail) while the draft exists; `CreateSchedule.tsx:181` another "Save draft". Two of the three steps present a save affordance for something already persisted — reads as if work can be lost.

### P2 — Consistency & polish

- **F11** Focus rings: only 29 `focus-visible` usages across the app; custom `BTN.*`/`Btn` classes don't carry a ring — keyboard focus quality depends on a global fallback (`app/globals.css` outline rule). Needs one ring token on every interactive primitive.
- **F12** `PostEditorModal` sets `escapeToClose={false}` (`Modal.tsx` consumers) while other modals allow Escape — closing semantics differ by screen; the dirty-check must still run on any close path.
- **F13** Emoji in automation choices (`lib/voom/onboardingData.ts:84–86` 🙋✍️🤖) vs the icon system everywhere else (`components/voom/onboarding/onboardingIcons.tsx`).
- **F14** Credit costs surface inconsistently: "5 credits"/"40 credits" explained well in `settings/page.tsx:351`, shown inline on the generate button (`PostEditorModal:654`), absent from `MakeOnePost` and video start button context.
- **F15** `GenerationPanel:237` label "Cancel (nothing started yet)" — honest but developer-flavoured.
- **F16** Plan page duplicates one action as three CTAs ("Build plan" ×2 + "Replenish plan" all call `build(cadence)`: `PlanWorkspace:205, 278, 347`).
- **F17** Marketing page button colour `bg-[#161a2e]` (`app/page.tsx:37`) is outside the palette system (acceptable only if intentionally "marketing ink" — decide and document).

### P3 — Mobile / accessibility spot-checks (foundations are decent; finish the job)

- Positives: fixed `BottomBar` on mobile (`components/voom/shell/BottomBar.tsx`), tables wrapped in `overflow-x-auto` (`ContentLibrary:384`, `PlanWorkspace:316`, `content/[id]:232`), `min-h-11` = 44 px targets on onboarding, labelled progressbars, `sr-only` labels (30), dialog a11y fixed in Track A F2 (`8c36cf3`), `hidden sm:table-cell` progressive disclosure in Performance.
- Gaps: only 5 explicit responsive show/hide rules — layouts are fluid but density isn't tuned for phones (editor modal at 88 dvh with two-column sections); no sticky bottom action bar inside editor sheets on mobile; haptic/motion prefs exist but sound has no preference slot yet (needed for F6).

---

## 2. Proposed redesigned customer journeys

### J1 · First run (onboarding)
1. Sign up → verify → `/app/onboarding`. Step indicator + autosave chip ("Saved just now", aria-live) replace any Save button (**F1**).
2. Step 1 describe business: website read is progressive ("Reading…" → results inline); failures degrade to manual entry (current behaviour kept).
3. Step 2 confirm: chips + editable fields; per-screen Skip stays (existing product decision, `DECISIONS.md`).
4. Step 3 channels: **one TikTok row** — "TikTok — connect when you're ready", no provider names (**F3**). Then build first week (existing `prepareSetupWeek`).
5. `SetupComplete`: animated check + optional soft sound (opt-in), first week preview, two clear CTAs (Connect channels / Go to Home).
6. Re-entry at any time: resume banner if a cached draft exists; sign-out flush stays.

### J2 · Create → approve → schedule → publish (the core loop)
1. **Create** (`/app/studio`): one compose surface (MARA draft or write-it-myself), inline credit costs (**F14**), autosave status.
2. **Preview**: readiness card states the *state* ("Ready to schedule" / "Needs a channel" / "Reconnect TikTok") — no redundant "Save draft" (**F10**).
3. **Schedule**: pick time → primary "Schedule" → success celebration (animated check + blur veil + haptic/sound) then two exits (View in calendar / Create another) — keep current confirmation content, add the celebration layer (**F6**).
4. **Editor** (any entry point): actions are *derived from state* (**F4**):

   | State | Primary action | Secondary | Never shown |
   |---|---|---|---|
   | draft | Approve & schedule (or Approve) | Save, Delete | Publish, Reschedule-after-publish |
   | approved (unscheduled) | Schedule | Edit, Cancel approval | Save (auto) |
   | scheduled | Reschedule / Cancel schedule | Edit | Approve again |
   | publishing | (disabled) "Publishing…", live status | Edit (text only) | any state-changing button |
   | published | View post on network | Edit copy → new version | Approve/Schedule |
   | rejected/cancelled | Create a new post | View | Approve |

   Footer is **sticky** inside the scroll area (**F5**); one vocabulary everywhere (`status` + `stateLabel` from `lib/voom/content-library*`, tones via `StatusChip`).
5. **Detail page**: "Edit" opens the editor *in the mode the state allows* (single action + state-aware overflow menu instead of three identical openers).

### J3 · Daily home loop
Home (`/app/today`) → "Needs you" is the single queue (approvals, reconnects, gaps) → one tap lands in the right editor/modal → back returns to Home with refreshed counts. Background jobs (plan build, image/video generation) show a **shell chip** with live phase; chip expands to the GenerationPanel detail (**F8**).

### J4 · Recovery journeys (each must state: what happened, what Voom did, what to do next)
- Publish failed → content detail History (exists) + Library "Needs attention" → Retry (existing queue semantics untouched).
- TikTok reconnect → single "Reconnect TikTok" CTA, provider-neutral copy (**F3**).
- Autosave failed → persistent amber chip "Not saved yet — retry" (never a silent loss; localStorage already holds the draft).
- Insufficient credits → inline price + link to Billing (reuse `settings/page.tsx` copy; no new billing logic).

### J5 · Long MARA generation (non-blocking + optional mini-game)
Generate → editor stays usable; shell chip shows phase steps (from `GenerationPanel.STEPS`). Optional **flying mini-game** (original, VOOM-styled): launches only while `phase ∈ {generating, processing}`; dismissible at any time; finishing or dismissing returns to the exact prior context; never blocks navigation, never auto-plays, sound follows the same opt-in setting as confirmation sounds. Implementation stays presentation-only over the existing job API — no changes to media providers, credits, or polling.

---

## 3. Reusable design & interaction system (Phase 4B kit)

All foundations already exist in the repo; Phase 4B consolidates rather than invents.

1. **Colour tokens** (keep as canonical, `app/globals.css`): `--brand: #6248ff`, gradient `#8645fa → #cc40ea` (`voom-create-btn` / `voom-grad`), `--surface/--line/--text` ladder, `--green` success, coral warning, `--red` danger, dark-theme overrides. Rule: **purple gradient = the only primary fill**; graphite `bg-text` demoted to *neutral emphasis* (e.g. selected tab `VersionStrip:47`), never a CTA.
2. **One button system**: `BTN` in `components/voom/redesign/ui.tsx` (primary / quiet / outline / field / danger) is canonical. `primitives.tsx Btn` becomes a thin re-export shim during migration (36 files), then deprecated. Every variant gets the shared focus ring (**F11**).
3. **Status vocabulary**: `status` (public) + `stateLabel` + `bucket` from `lib/voom/content-library*`, rendered only by `StatusChip`/`Tag` with `PUBLISH_TO_WORKFLOW` tones. New states must be added there first — never ad-hoc label strings in pages.
4. **Async state kit** (new, small): `useAsyncAction` helper standardising: disabled control + `{verb}…` present-continuous label + `role="status"` success + `role="alert"` error with Retry + haptic signal. Wraps the existing patterns (`busy === "save" ? "Saving…" …`) so migration is mechanical.
5. **Feedback layer**: toasts (existing store) for cross-page events; inline `role=status` for in-form events; **success moment** component (animated SVG check + optional backdrop blur + optional sound) for milestone completions only (scheduled, published, setup complete, plan built). Sound: opt-in toggle beside existing Motion & Haptics prefs (`settings/page.tsx:505–557`); respects `prefers-reduced-motion`.
6. **Loading layer**: keep route `WorkspaceSkeleton`; add skeletons for card grids currently showing bare text ("Checking your plan…"); button-level states come from (4).
7. **Surfaces**: `voom-card`, `voom-create-btn`, existing shadow/line tokens; modals keep `ModalShell` but gain a **sticky foot** slot (scroll container ends above it).
8. **Icons/motion**: existing `Icon` set + `MotionRuntime` haptics; `motion-reduce` honoured everywhere (already the skeleton pattern).

---

## 4. Permanent repository-level UX rules (for future coding agents)

*Proposed as `docs/UX_RULES.md` plus a one-line pointer in `AGENTS.md`, to be added when implementation is authorized (this step changes no files beyond this report).*

1. **One primary action per view.** It uses `BTN.primary` (purple gradient). If two things look primary, the screen is wrong.
2. **No black/graphite CTA.** `bg-text` fills are for selected states and media wells only.
3. **Never expose infrastructure names** (PostOnce, provider app names, internal job ids) in customer UI — except legal pages (`privacy`, `terms`) and required consent/disclosure text.
4. **Actions follow state.** Derive buttons from the state matrix (§2 J2). Never render an action the current state cannot honour; never show both "Save" and "Approve" for content that autosaves.
5. **Autosave by default; explicit Save only for versioned objects** (Brand Kit sections) — and then label the version ("Saved · v4"), never a bare "Save progress".
6. **Sticky primary actions.** Any scroll container taller than the viewport must pin its primary/secondary action bar (onboarding footer is the reference implementation).
7. **Every async interaction shows all three states**: pending (disabled + `{verb}…`), success (`role=status`, one sentence, what changed), failure (`role="alert"` + Retry, nothing silently lost).
8. **Milestones celebrate once.** Scheduled/Published/Setup-complete get the success moment (check animation + haptic; sound only if the user enabled it). No confetti on routine saves.
9. **One glossary.** UI copy uses: Home, Plan, Create, Library, Results, Brand, Channels, Settings. "Marketing Plan" and "Performance" are page headlines only where they already exist; new copy must not add synonyms. Legacy routes stay redirect-only.
10. **Terminology for states**: draft → approved → scheduled → publishing → published (+ "needs attention", "reconnect"). Copy must use these exact words; `StatusChip` is the only renderer.
11. **Long tasks never trap the customer.** Anything > ~5 s runs in the background with a shell chip; modals may show detail but must be closable.
12. **Mobile floor**: 44 px targets (`min-h-11`), tables `overflow-x-auto` with `min-w`, primary action full-width under 640 px, no hover-only affordances.
13. **Accessibility floor**: focus ring on every interactive primitive, Escape closes unless unsaved changes (then confirm), labelled progressbars, `aria-live` for autosave/job status, `motion-reduce` guards on all animation.
14. **Copy is pinned by tests.** When tests pin exact strings, update assertions deliberately in the same change; never weaken a test to go green (existing repo rule).
15. **Scope guardrails stay**: presentation layer only — no changes to auth, RLS, credit accounting, publishing/approval safety, media providers, migrations, or `lib/postonce` decision logic when doing UX work.

---

## 5. Batched implementation roadmap

Principles: presentation-layer only; each batch independently shippable; focused tests + `npm run typecheck` + `npm run lint` per batch (reuse existing evidence; no full-suite reruns); no migrations, no deploys, no pushes without authorization. Track B (Gurnoor — Creative Director / media-engine, explicitly *not* in this baseline per `ARCHITECTURE.md`) owns creative-generation surfaces; batches below touch only feedback chrome there and must be coordinated before touching `GenerationPanel` visuals.

| Batch | Content | Key files | Depends on |
|---|---|---|---|
| **B0 — Foundation** | Add `docs/UX_RULES.md` + AGENTS pointer; focus-ring token on `BTN`/`Btn`; sticky `ModalFoot` slot | `components/voom/ui/Modal.tsx`, `redesign/ui.tsx`, `ui/primitives.tsx` | — |
| **B1 — Editor workflow (first priority)** | Sticky action bar; state→action matrix; unify `status`/`internalState` labels behind `StatusChip`; state-aware `ContentDetailActions`; drop redundant "Save draft" in Create steps | `PostEditorModal.tsx`, `SocialEditorModal.tsx`, `LinkedInEditorModal.tsx`, `editor/UnifiedEditor.tsx`, `content/ContentDetailActions.tsx`, `create/CreatePreview.tsx`, `create/CreateSchedule.tsx`, `lib/voom/content-library*.ts` | B0 |
| **B2 — Onboarding** | Remove `Save progress` (line 249); autosave chip with aria-live; resume banner; copy pass ("Send to MARA" wording); success moment on SetupComplete | `ThreeScreenOnboarding.tsx`, `SetupComplete.tsx`, `lib/voom/setup*` (read-only) | B0 |
| **B3 — Loading & feedback** | Async-state kit + adopt across Save/Generate/Upload labels; toast adoption for cross-page events; success moment component + sound opt-in setting; shell chip for background jobs | new `components/voom/feedback/*`, `settings/page.tsx`, `motion/`, touched call-sites | B0 |
| **B4 — One TikTok flow** | Remove `providerSwitch` radio; provider-neutral copy on Connections/TikTok/Today/editor; keep consent/disclosure sheets & privacy text verbatim | `TikTokPostSheet.tsx`, `connections/page.tsx`, `tiktok/page.tsx`, `today/page.tsx`, `SocialEditorModal.tsx` | B1 (editor states) |
| **B5 — Palette unification** | Migrate 36 `Btn`-using files to `BTN` (mechanical, ~6 mini-commits by area: modals, channel pages, campaigns/contacts) | files in §1 F2 list | B0, B1 |
| **B6 — Journey polish** | Terminology sweep (glossary), Campaigns/Contacts discovery hint, Plan CTA dedup, credit-cost copy consistency, mobile editor pass, emoji→icons | `nav.ts`, `PlanWorkspace.tsx`, `onboardingData.ts` | B1–B5 |
| **B7 — Optional: flying mini-game** | Non-blocking shell chip → original mini-game over existing job phases; opt-in sound shares B3 setting | new `components/voom/game/*`, shell | B3 |

Suggested order for the first three deliveries: **B0 → B1 (editor) → B2 (onboarding) → B3 (loading experience)**, matching the owner's priority. Each batch reports: files changed, focused test results, typecheck, lint, and a plain-language note of anything deferred.

---

## 6. Coverage appendix — areas inspected on `86be36d`

Onboarding (`app/app/onboarding`, `components/voom/onboarding/*`, `lib/voom/setup*`) · Auth (`app/login`, `app/signup`, `LoginForm`, `SignupForm`, verify/recovery) · Home (`today/page`, `TodayDashboard`) · Plan (`plan/page`, `PlanWorkspace`, `PlanItemCard`, `OneOffPlanPosts`) · Create (`studio/*`, `MakeOnePost`, `CreatePreview`, `CreateSchedule`) · Editors (`UnifiedEditor`, `PostEditorModal`, `SocialEditorModal`, `LinkedInEditorModal`, `GenerationPanel`, `VersionStrip`, `ChangeBox`) · Library (`content/page`, `ContentLibrary`, `content/[id]`, `ContentDetailActions`) · Calendar (`calendar/page`, month/week + mobile) · Search (`Topbar` AppSearch + `/api/search`) · Results (`results/page` → `PerformanceView`) · Brand (`BrandHub`, `BrandAssetsEditor`) · Channels (`connections/page`, channel pages, `PostOnceConnectCard`) · Settings (`settings/page` incl. billing & credits) · Campaigns (`campaigns/page`, 4 campaign modals) · Contacts (`ContactsWorkspace`, `Modals`) · Billing (`BillingModes`, credit ledger copy, `pricing/page`) · Shell (`AppShell`, `Sidebar`, `Topbar`, `BottomBar`, `nav.ts`, route `loading.tsx`) · Motion/haptics (`MotionRuntime`, `lib/voom/haptics`) · Docs (`AGENTS.md`, `ARCHITECTURE.md`, `DECISIONS.md` for Track B boundaries).

Guardrail confirmation: nothing in this audit modifies authentication, tenant isolation, credit accounting, publishing/approval safety, media providers, PostOnce decision logic, customer data, or Track B surfaces. This document is the only artifact produced; no repository file was changed.
