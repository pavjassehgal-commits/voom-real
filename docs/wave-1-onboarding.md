# Wave 1 Slice 3 — three-screen resumable setup

Branch `feature/wave-1-linkedin-setup`, starting candidate `a4b5c04ecfa4f097e3233e33e89922a891fa6252`.
Blueprint: `~/Downloads/3-final-plan.html`, section 1 (three-screen setup and first week).

## Customer journey

1. **Show MARA your business** — Website, or describe it in a few lines; logo, product photos,
   past posts. **Let MARA read it** reuses the existing website text/look and description
   extraction actions. A failed read leaves a manual correction path on screen 2. Reading and
   generation happen only on explicit clicks. Uploads/vision must finish before leaving screen 1.
2. **Did MARA get it right?** — Editable business name/type, description, Sells, For, Goal,
   Sounds, summary and found colours. **Looks right** confirms these details. Missing required
   name/description/category/goal still block continuation; no extracted fact becomes confirmed.
3. **Where and how often?** — Instagram, TikTok, LinkedIn; **1 a week**, **3 a week**, **Daily**;
   **Anything to feature this week? (optional)**. **Build my first week** explicitly requests
   real planning-only ideas/captions and ends at `/app/plan` only after a saved week is confirmed.

| Former topic | New location |
| --- | --- |
| Your name | Existing profile name is reused; missing display name falls back to the confirmed business name |
| Logo & photos | Screen 1 |
| Your brand / description | Screen 1; editable on screen 2 |
| Basics | Screen 2 |
| Audience & goal | Screen 2 |
| Voice | Tone on screen 2; three sample-caption preferences remain available on Brand after the first week |
| What to avoid | Brand after the first week; saved rules/words/notes are preserved |
| Pace | Screen 3 |
| Working style | Existing plan/automation entitlement rules; no new mode-selection screen or Autopilot activation |
| Brand Brief | MARA's summary, editable on screen 2; confirmed facts remain on Brand |
| Channels | Screen 3; existing connections remain in Channels after setup |

The former wizard and its component regression tests are retained, but `/app/onboarding`
now renders `ThreeScreenOnboarding`, not the eleven-screen wizard or empty completion summary.
This slice does not claim to add the later Home checklist for deferred brand questions.

## Persistence, preservation and isolation

- Progress goes into `brand_kits.answers.onboarding_setup_v1` via the existing owner-scoped,
  append-only version helper. This requires **no migration** and no new storage service.
  Identical retries reuse a version. Progress does not write a business, profile or confirmed
  Brand Kit fields. Unknown kit fields carry forward through the existing merge.
- Writes are debounced and serialized within the client. A per-owner local recovery copy
  covers refresh/sign-out before the server save finishes. The UI reports whether progress
  was confirmed and offers Save progress/retry. This is ordinary latest-save progress storage,
  not a new collaborative multi-device editor or a cross-tab merge protocol.
- On return, authenticated server reads restore the latest draft; a newer matching-owner local
  copy can recover pending edits. An account change cannot render a different owner's cache.
  Server actions reject mismatched expected owners, validate bounded fields and asset ownership,
  and derive authority from the session, never a client plan or business ID.
- No signed preview URLs, credentials, website body text or executable content go into progress.
  Saved upload paths are restored and previews are signed again with the existing helper.
  Existing physical-deletion deferral remains unchanged; progress references are not a new
  permission to delete assets.
- Unknown/unavailable business/profile/kit reads fail closed. Completed users bypass draft
  reads and return to Plan; stale prepare/progress calls cannot restart their setup.
- Preparing the business reuses `saveOnboarding` with a narrow three-screen option. That option
  preserves uncollected budget, consent, avoid rules, notes, confirmed facts, voice samples and
  unknown kit keys; existing assets are retained alongside new ones within existing limits.
- The existing unique owner constraint prevents duplicate businesses. Repeated preparation
  updates the same row; a duplicate-key insert race retries the owner-scoped update. Kit failure
  never marks completion. Partial successful writes remain retryable.

## First-week handoff and safeguards

The final click flushes progress, saves confirmed business details/kit, then calls the existing
`POST /api/plan` with the authenticated owner guard, `stage: planning_only`, chosen cadence and
bounded optional weekly note. The note reaches the planning prompt as user-request data for
this run only; it is not added to permanent brand facts. Retries reuse existing slots and fill
missing ones. A changed note on a retry affects newly generated slots; it does not silently
rewrite already saved drafts.

The existing text-AI accounting, rate limits, saved-mode/entitlement policy, cadence/slot leases
and content validation remain in place. No image/video generation, credit gift, approval,
schedule, queue or publish action is added. A fresh Free account cannot obtain Assisted or
Autopilot privileges through this flow. Existing account modes/consents are preserved.

Completion is deferred until a fresh owner-scoped workflow read confirms a real nonfailed,
nonrejected item in the first-week horizon. An empty/failed/partial API outcome leaves setup
open with an honest retry error, not an empty success destination. Refresh after a failed
build resumes screen 3; another click reuses saved business/slots. Successful handoff fully
navigates to Plan so the shell's provider initializes from the newly saved owner/business.
The first-render completed flag is captured once, so action revalidation cannot tear down
the in-flight build.

## Validation

- 37 focused tests: new setup behavior, legacy onboarding save/entitlement regression, and
  planning-only workflow boundaries — all pass.
- 1 selected real workflow test: weekly note reaches generated prompts, first-week retry reuses
  the draft, no media/approval/queue side effects — passes.
- 1 selected existing page-contract test updated for the new route — passes.
- TypeScript: `npm run typecheck` passes.
- Targeted ESLint: no errors; one pre-existing unused `network` warning in
  `tests/marketing-plan-channel-assignment.test.mjs:2088`.
- No real browser was run for this slice, as requested. Desktop/phone markup is responsive,
  but interactive layout/upload/refresh QA remains to be batched with Slices 1 and 2.
  No EPERM investigation, server-start retry or hosted request was attempted.

Logs: `/tmp/voom-wave1-setup-tests.log`, `/tmp/voom-wave1-setup-note-tests.log`,
`/tmp/voom-wave1-setup-page-tests.log`, `/tmp/voom-wave1-setup-typecheck.log`,
`/tmp/voom-wave1-setup-lint.log`.

For the batched local browser pass: test a fresh owner at desktop and phone widths; read a
website and manually correct a failed read; upload a photo before Next; refresh after each
screen; sign out/return; switch owners; preserve an existing kit; fail/retry a partial first
week; refresh while building; confirm Plan has actual drafts, correct owner/counts and no
approval/publish side effects. Completed owners must bypass setup. Use stubbed/local test
services only; no Production or staging writes are authorized.

## Remaining decisions and next slice

No new product decision blocks this implementation. The blueprint's starter-credit amount and
Free-plan Assisted entitlement remain unresolved: the existing safe behavior is retained,
without free credits or privilege changes. The optional note is wired for the first week;
the later Plan-level weekly-note editor and two-stage words/pictures workflow remain next.
Recommended next slice: words-first Plan review, instruction-based idea changes and the
explicit, costed picture-generation handoff. Browser acceptance remains a release gate.
