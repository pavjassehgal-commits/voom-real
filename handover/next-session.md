# Arena Phase 4 customer experience

Start from development/phase-4-customer-experience. This is a standalone development snapshot. It has no deployment history or private receipts.

The Production application corresponds to release 4178f22ed98290b8e14ad3f6f76e940340940020, including resumable uploads, queue status, publishing safeguards, plan limits and the corrected worker schedule. Migration 0106 adds automatic activation for eligible businesses. The original Production SQL file (before anonymizing one comment) has SHA-256 971b700e4d56b257e3ccb410a499eda3e45d48ae63783062d090f543b2f10c03.

Production already has 0106. Do not reapply it, install another schedule or repeat live sends. Keep the branch opt-out in vercel.json. Use isolated fixtures for development and keep Track B separate.

The expired YouTube diagnostic uses synthetic identifiers. Historical examples and tests have been anonymized. Only comments differ in migrations 0023, 0041 and 0106, and the 0106 rollback. Compare executable SQL when reviewing those files.

## Phase 4 local batch (arena/cbb8dcee-voom-real)

- Base commit: `ac07195ecd7fb9a13bcb57258cda95b61e8b384c` (`development/phase-4-customer-experience`).
- Database migrations: **none added or modified**. `supabase/migrations/0106_postonce_automatic_customer_activation.sql` remains untouched (anonymized repository SHA-256 `10369c8e7b288fec6423f9bd660e89c292a97fbd86c0142e04f589174081b0c2`; original pre-anonymized Production SQL SHA-256 `971b700e4d56b257e3ccb410a499eda3e45d48ae63783062d090f543b2f10c03`). `vercel.json` retains `"development/phase-4-customer-experience": false`.
- Implemented consolidated Workstreams A–L locally (PostOnce TikTok queue/connection/failure-copy/safe-URL integration without widening `pilot.ts` or `lib/social/readiness.ts`; Home DST-safe metrics, midnight greeting, owner-scoped notices; Library numeric sorting, cancelled-queue accuracy, unclipped menu, tab sync, Clear filters; Content detail failure banner + TikTok/PostOnce history + Results link; Calendar week tz/counts, collision-free keys, expandable mobile list, actionable empty cells; business timezone in PublishingQueue, Instagram, TikTok, and Search; Results links + YouTube feature gating; Auth controlled email + confirm-password mismatch; Onboarding progressbar, `inFlightRef`, offerings input preservation, functional asset removal, logo replacement on restart; BrandHub dirty-discard confirm + `beforeunload` + inline section notices; MARA prompt relevance/anti-repetition polish; Modal scroll lock + backdrop-to-close guard for editors; editor dirty-close guards, `Saved`/`Unsaved changes` badges, idempotent retry keys in `PostEditorModal`, safe JSON parsing, `loadSeqRef` + non-auto-switching PostOnce cue in `TikTokPostSheet`; Sidebar owner-scoped cache, PostOnce merge, dark-safe CSS tokens; AppShell skip link; Settings `0106` restart warning + `signOutAcrossTabs`; `app/app/error.tsx`, `app/app/(shell)/error.tsx`, `app/not-found.tsx`).
- Regression test added: `tests/phase4-customer-experience.test.mjs` (15 tests covering all 12 spec areas). `tests/postonce-tiktok-adapter.test.mjs` `ALLOWED` registry updated for the reviewed read-only PostOnce UI/API imports.
- Not pushed, no PR opened, no Vercel deployment, no live DB/OAuth/provider calls.

## Turn 4 — Final verification & release candidate hardening (arena/cbb8dcee-voom-real)

- Security & correctness fixes applied on top of `b5aea0c0303fc3d90475fae861fe3d89c0e870a3` (bringing the total diff vs. `ac07195ecd7fb9a13bcb57258cda95b61e8b384c` to **50 files: 45 modified, 5 added**, 0 migrations):
  - **PostOnce URL & redirect safety:** `safeTikTokPostUrl` hardened (rejects ports, userinfo, bare `/` & `//`, `/link` & `/link/`, control/whitespace/backslash chars); `postOnceFailureMessage` returns `null` when `status === "published"`; added `safeTikTokAuthUrl`; guarded `authorizationUrl` in `PostOnceConnectCard.tsx` and `platformPostUrl` in `ContentLibrary.tsx` (registered in `tests/postonce-tiktok-adapter.test.mjs`).
  - **PostOnce release & business scoping:** added `resolveOwnerBusinessId`, `hasPostOnceTikTokRelease` (scoped to `business_id` + `owner_user_id` + `revoked_at is null` + integer `daily_send_limit` 1–10), and `readPostOnceTikTokSummary` cross-checking `businesses.id`, `conn.business_id`, and active release (returning `inactive` when lacking a release and attaching `businessId`). Wired into `connections/page.tsx`, `today/page.tsx`, `plan/page.tsx`, `lib/voom/today-schedule.ts` (throws `today_schedule_read_failed` on `unreadable`), and `app/api/integrations/tiktok/queue/route.ts` (adds `providerNote` on unreleased `scheduled` rows).
  - **Modal, shell & editor safety:** `Modal.tsx` backdrop clicks never bypass disabled `[data-modal-close]` inside `[data-escape-close='false']`; `Sidebar.tsx` guards `refreshChannels`/`subscribeChannels` on `channelOwner`, clears `channelInFlight` only when matching the active run, and preserves `useVoomState()` destructuring; `PostEditorModal.tsx` adds `genInFlightRef`, preserves `idempotencyKey` on `408`/`409`/network/non-refunded `5xx`, resets on `body.idempotencyReset` or refunded `503` (with `body.post`), guards `requestClose` during `videoJob?.preparing`, clears `confirmDiscard` on save/approve; `SocialEditorModal.tsx` locks `send_uncertain`/`unresolved`, disables YouTube approve when locked, clears `confirmDiscard` on load/save; `LinkedInEditorModal.tsx` clears `confirmDiscard` on reload; `app/app/(shell)/settings/page.tsx` routes sign-out hard navigation through `navigateAcrossAccountBoundary` in `lib/voom/account-boundary.ts`.
  - **Backend image-generation idempotency:** `app/api/posts/[id]/generate/route.ts` hashes caller-supplied `idempotencyKey` (8–200 chars) to `post-studio-img:${id}:${sha256}` (117 chars, within `0008`'s `16..200` check and `unique (owner_user_id, idempotency_key)`), deduplicating `completed` (200) and `processing` (409) before `guardAndReserveMedia`, handling `23505` insert races with `releaseReservationOnFailure`, and minting a fresh key after `failed` attempts.
  - **Defensive timezone & contract compatibility:** `DEFAULT_TIMEZONE` fallback in `tiktok/page.tsx` and `instagram/page.tsx`; preserved `formatDateTime(item.scheduledAt)` closure in `PublishingQueue.tsx`, `onChanged?.(); close();` ordering in `PostEditorModal.tsx`, `xl:grid-cols-4` literal branch in `ContentLibrary.tsx`, and exact final 503 JSON shape in `app/api/posts/[id]/generate/route.ts`.
  - **Tests:** expanded `tests/phase4-customer-experience.test.mjs` to **18 tests** (all passing), including direct unit tests for `readPostOnceTikTokSummary`/`hasPostOnceTikTokRelease` and a runtime behavioral test for `POST /api/posts/[id]/generate` idempotency.
- **Verification summary:** 183 of 278 `tests/*.test.mjs` executed (all 122 directly referencing changed files, all 46 additional security/auth/Google/PostOnce/approval/credit suites, 14 extra boundary/contract suites, plus `wave0-attention-account.test.mjs`). After fixing 6 regressions vs. baseline `ac07195ecd7fb9a13bcb57258cda95b61e8b384c`: **132 passed, 51 failed** — all 51 failing files verified against unchanged baseline `ac07195` (0 remaining Phase 4 regressions; 1 fewer failure in `perf-regression.test.mjs` than baseline). 95 unrelated `tests/*.test.mjs` files remain unverified.
- **Browser automation limitation:** unavailable in sandbox (no Playwright/Chrome/Firefox; `@sparticuz/chromium` + `puppeteer-core` exit 127, missing `libnspr4.so`).
- **Build & static gates:** `npm run typecheck` (0 errors), `npm run lint` (0 errors, 18 pre-existing warnings), `npm run build` with offline `next/font/google` mock and synthetic Supabase env vars (79/79 routes).
- **Transfer:** kept strictly local on `arena/cbb8dcee-voom-real` (do NOT push `arena/cbb8dcee-voom-real` directly, as it is not listed in `vercel.json` `git.deploymentEnabled: false`). Transfer via `git bundle` or `git format-patch` onto `development/phase-4-customer-experience` (which has `"development/phase-4-customer-experience": false`).


## Automated marketing recovery — incomplete local work (arena/62570ccf-voom-real)

- Baseline `dec84ce45da36dd95ac3c11aaa98dc3be510e71f`. This is **not a recovery release** and must not be deployed as one.
- The OpenAI-compatible adapter now parses both seconds and HTTP-date Retry-After headers and returns a rate-limit error rather than retrying early when the cooldown exceeds its two-second in-request budget. This does not persist or schedule a retry; `lib/voom/workflow/service.ts` currently discards the hint when converting the error to `content_rate_limited`.
- Existing migration 0070 supplies slot leases, not durable attempt/outcome records. Latest migration is 0108; no migration was added. Any proposed 0109+ migrations still need a complete design for crash/uncertain outcomes, opt-outs, idempotency, and isolated tests.
- Newly created Instagram plan drafts omit `content_version` from the returning select. Media attachments also advance content versions, so fixing approval requires a concurrency-safe reviewed snapshot: do not just re-read and approve customer edits. The media-arrival marker currently has no baseline content identity; this requires particular care.
- Still unimplemented/unverified: Reel bounded recovery, actual Groq 400 diagnosis, durable plan recovery, channels and opt-outs, legacy modes, credit/provider reconciliation, customer messages, and the full simulated journey. Never replay historical jobs automatically.
- Verification: simulated `tests/mara-post-structured-output.test.mjs` 21/21 passed; typecheck passed; lint on changed code passed. Full lint fails in unchanged `lib/voom/dialog-boundary.tsx:121` (ref accessed during render), plus 19 warnings; the file, lint config, and lockfile are unchanged from baseline. Full test suite and browser tests not run. No deployment, production access, migrations, paid generations, publications, or customer-credit changes.

### Approval and Reel checkpoint (continuation, still incomplete)

- Local migration `0109_autopilot_media_approval_guard.sql` adds a service-role-only receipt clear and an approval RPC wrapping 0080's existing locked approval boundary. A lifecycle trigger clears the receipt on status changes. New Instagram Autopilot plan drafts carry their original content version; approval requires exactly the first automatic media attachment, matching the completed automatic generation's storage path. Old unversioned receipts fail closed. Edits, even reverted edits, require review. Do not deploy this partial checkpoint without full integration review and isolated migration testing.
- The workflow now returns new draft content versions, uses the same receipt-checked path for synchronous and asynchronous media, and no longer bulk-confirms newer approval cards after the approval transaction. Reel recovery rechecks the same stale job before its hard timeout, and terminal media attempts do not auto-replay. Media-start failures no longer masquerade as waiting for media. Timeout enforcement failures are reported as unresolved.
- Groq JSON-validation failures are recognized before unsupported-mode detection; invalid schemas no longer automatically degrade. One run stops submitting further slots after a content rate limit. This is **not durable resumption**: `Retry-After` is still lost in `generateWorkflowPlannedContent`, there is no persisted attempt or scheduler recovery, and unknown provider outcomes remain unresolved.
- Tests: complete-content-approval 11/11 (PGlite using all migrations), workflow-end-to-end 14/14 (in-memory ports, NOT the requested full service-wired acceptance), structured-output suites 30/30, approval-safety 22/22; typecheck passed. workflow-waiting-media 23/27: the same four failures occur on baseline `dec84ce`; workflow-video-hard-timeout 19/25: the same six failures occur on that baseline. Two expectations in the latter were updated to assert the new bounded same-job recheck and terminal failure reporting, rather than the prior behavior. Changed-code lint passed with three existing media.ts warnings.
- Still required: durable resumable plan attempts and provider uncertainty; completed full service-wired plan/media/publish/credit acceptance; connected channels and explicit opt-outs; legacy mode policy; accurate credit settlement/refunds and real provider expenditure; customer recovery messaging; real Groq 400 diagnosis. Existing image/video refund handling on unknown provider outcomes is not verified and may be unsafe. No production calls, shared migrations, credit changes or replay were performed.

## 2026-12-21 — durable Plan recovery in progress (NOT release-ready)

Local-only migration 0110, authenticated five-minute Plan resumption route, fenced
slot receipts and saved-output recovery are in this checkpoint. The cron operates
only on newly recorded attempts, preserves plan ID, exact slot and original stage,
and never replays unknown submissions. A service-only receipt reconciliation
closes ready receipts after a crash between draft insert and receipt completion.
Plan failure messages distinguish known rate limits and uncertain submissions.
No hosted migration, deploy, paid provider call, publication or credit adjustment.

Latest checks: focused slot/approval/structured-output/security suites 53/53;
`npm run typecheck` and changed-file ESLint passed. Channel assignment 67/75,
with the exact same eight failed test names as Production baseline; lifecycle 7/8,
the same failing test as baseline. Full lint still has inherited
`lib/voom/dialog-boundary.tsx` react-hooks/refs error. Earlier Reel suites have
four and six inherited failures respectively. The intentional new cron and
branch opt-out require a targeted schedule assertion; the historical full-config
assertion already fails on baseline and must not be weakened.

Outstanding before acceptance: complete default-connected-channel and durable
opt-out behavior; establish safe legacy mode compatibility (0071 explicitly
says onboarding strings grant nothing; do not simply promote them); review
unbounded/stuck due-attempt fairness, timing and permission/channel races;
validate secure cron, ready-receipt race/retirement and stage/slot fences with
additional tests; reconcile customer-credit reservations and provider-cost
accounting, including unknown video provider submission. In particular,
`lib/mara/video-generation.ts` catches a submission transport/5xx failure and
currently marks the job failed/refunds; the native-only `submitting` guard in
0063 does not protect standard Reels and hard timeout may release the active-job
barrier. Do not claim this is safe without fixing and testing it. Existing image
asset attachment also needs race review for intervening owner changes. Complete
simulated eligible-user journey and recovery, full regression comparison, and
report migrations, limitations and deployment prerequisites. Nothing here is an
acceptance or deployment approval.

## 2026-12-21 continuation — video uncertainty work, still incomplete

The workspace arrived with all checkpoint file changes intact, but `HEAD` is
`dec84ce` and Git cannot resolve checkpoint `79751228554da57c989a886dd4e6632b08a95fae`;
the accumulated file changes were restored from the workspace snapshot. The
continuation checkpoint is the current branch HEAD; do not reset or replace it.
The prior commit hashes were real in the preceding sandbox but are not present
in this checkout's object database.

Video start now retains the active queued row and reservation on transport,
5xx, malformed or otherwise uncertain submission; it records provider usage as
`unknown` rather than a definite failure. Hard-timeout enforcement cannot turn
such a row terminal and release the one-active-job barrier, including a race
with an in-progress submission. A returned provider handle is written with one
conditional retry/read-back after a lost database acknowledgement, never a new
provider request. Once a handle is durable, polling reasserts idempotent credit
settlement. Repeated generation UUIDs no longer refund the already completed
job or settle a prior failed attempt. Plan's Instagram card and native-video
card now show a support/reconciliation message for unknown submissions and do
not offer a new paid retry. The authenticated Plan cron has a focused fail-
closed/schedule regression. These changes do not offer an operator interface or
provider-side lookup to recover a handle that was never persisted; credits and
the active barrier remain held until manual reconciliation. This is a deliberate
safety hold, not complete reconciliation or release readiness.

Checks: combined approval, slots, security, structured output and video suites
passed 116/116 before the final UUID-refund test; video generation and poller
then passed 63/63. Video hard-timeout suite 22/28, with the same six named
failures recorded against the baseline; new timeout/unknown-display tests pass.
Typecheck, changed-file ESLint and diff whitespace passed. No full suite,
browser journey, deployment, shared DB migration or real provider work.

Still open: default connected channels with durable explicit opt-outs; safe
legacy-mode compatibility; image reservation/attachment and video pre-claim
provider-spend races; settlement/reconciliation tooling and provider usage
write failures; review Plan resumption starvation and concurrent permission/
channel changes; complete end-to-end simulated weekly plan through publication,
including rate limits, failures, interruption and insufficient credits. The
current standard video path still performs plan/base-image work before its
active-job insert, so parallel starts may incur extra provider expenditure.
The Plan read still uses existing status derivation beneath its more truthful
uncertainty label, so other surfaces and actions require review. Do not claim
completion or staging acceptance.

## 2026-12-21 continuation — channel defaults and legacy mode (incomplete)

Starting checkpoint `7f3559c5ea1392a116ba7661e763a5a1bb1abe3d` is preserved; see current branch HEAD for next checkpoint. Local-only 0111 introduces conservative old-account opt-outs and owner-scoped compare-and-swap Settings persistence. Effective connected defaults and opt-outs now feed service, snapshot and coordinator, with incomplete readiness failing closed. Instagram media-arrival approval checks the opt-out under a DB lock. Other provider/draft boundaries are not fully atomic with preference changes. The CAS prevents stale updates from cooperating clients; legacy direct writes can still overwrite choices, and Settings saves other fields before CAS, reporting partial save on conflict. Re-evaluate product semantics and validate real concurrency/RLS before release.

Legacy onboarding answers remain unconfirmed, never grant automation. Plan now links to confirmation with truthful copy, and scheduled Manual/unconfirmed workflows exit before creating workflow conversations. The real-workflow test covers unconfirmed then confirmed Assisted without paid media. This is not authorization to elevate onboarding labels.

Video workflow wrapper now preserves reservations on thrown/uncertain/db-failure start responses, and the video service forwards the orchestrator error code. **This particular wrapper change has not yet been behaviorally tested.** Verify definite refusal/conflict handling and reservations, including 409 without a code, early exceptions before a durable job, and reconcile orphan reservations. Crucially this does NOT solve standard Reel pre-claim paid planning/base-image races, image asset overwrite and provider-spend accounting, or a durable operator reconciliation mechanism. These remain P0; don't present as ready. No simulated complete journey yet.

Tests: channel/approval PGlite 13/13; channel real-workflow 70/78 with eight named failures matching Production baseline. Coordinator 26/27, one `no mode` failure reproduced baseline (10/11 in DB subset); automation normalization 11/14, same three named failures reproduced baseline. Current combined automation/channel/video 60/63. Typecheck and changed-file ESLint pass (three pre-existing media unused warnings), `git diff --check` clean. No Production work, paid calls, shared migrations or historical replay.

Local migration SHA256 at this checkpoint: 0109 `95d34df243bf164aed452ee793784db6a255a2ec43d9b687769a91b841dcb174`, 0110 `0c416a1aaabd76b8768c40fbdd6ea8a6e74cc817e7fdde7461554a1ca3350e89`, 0111 `bbbce7a5622ffe8647a009fc95ac2d3473bb71f281b4d9e246ec81772d7de4d9`. Recalculate after any edit.

## 2026-12-21 continuation — partial image safety / wrapper tests

Starting at `485284c`, uncommitted workspace changes add image provider-intent
recording (`provider_status=submitting`), retain active image jobs and reserved
credits on unknown submission/delivery, and refuse to retire a stale active
image merely due to age. Definite provider refusals refund only after confirmed
failure update. Usage for an unknown image response is `unknown`. Plan surfaces
uncertain image jobs without offering another paid retry. These are interim
safety holds, NOT complete: `putPostAsset` still lacks a customer-edit/asset
compare-and-swap and atomic generation completion, so it can overwrite a newer
customer asset or lose attachment acknowledgement. Unknown image and video
reservations may remain held indefinitely because no operator reconciliation
path exists. Standard Reel planning/base-image provider calls still happen
before its active-job claim, and per-owner monthly provider-spend checks are not
atomic. Lost usage-record writes, missing video handles, and orphan reservations
also need recovery. No integrated first-plan-to-publication journey exists.

Video wrapper behavior is tested with successful concurrent starts, known
refusals, active conflict, unclassified errors, lost DB acknowledgement and
thrown calls; only a known safe code refunds. The in-memory credit-ledger fake
was updated to match the current SQL `starterFunded` return and entitlement
state; its previously failing stale video suite now passes without changing the
ledger or safety assertions. Image tests cover unknown/429/rejection and an
hour-later retry with no second submission or charge. The existing waiting-media
suite retains four previously reproduced baseline `db.rpc is not a function`
failures. The new safety policy required changing two old tests that had assumed
age meant an image was dead.

Evidence: 113/113 combined workflow timeout, video generation/poller, slot
recovery, and existing mocked rolling-plan/publishing suites; this is NOT the
requested integrated full-service, multi-channel journey. Typecheck and
changed-file ESLint pass, with three existing unused-variable warnings in
`workflow/media.ts`; `git diff --check` clean. No full npm test or browser
validation. No provider calls, real publishing, Production changes, shared
migrations or customer-credit adjustments. Local SHA256 unchanged from 485284c:
0109 `95d34df243bf164aed452ee793784db6a255a2ec43d9b687769a91b841dcb174`,
0110 `0c416a1aaabd76b8768c40fbdd6ea8a6e74cc817e7fdde7461554a1ca3350e89`,
0111 `bbbce7a5622ffe8647a009fc95ac2d3473bb71f281b4d9e246ec81772d7de4d9`.

## 2026-12-21 continuation — atomic workflow image attachment (partial checkpoint)

Local migration 0112 adds service-only atomic image completion. Before a paid
image call, the workflow reads the draft content version and previous asset
path. It uploads generation-specific bytes without linking them, then the RPC
locks draft/generation/asset, checks both fences and commits attachment plus
completion together. On rejection or ambiguous DB response the prior asset is
left intact and the generation/credit hold remains. Replaying a committed RPC
is idempotent even after a later customer replacement. It deliberately does not
refund a conflicting or unknown delivery without reconciliation. Isolated
PGlite tests exercise the actual workflow/provider seam, a customer upload
while the provider runs, a customer text edit, replay, owner scoping and grants.

`docs/marketing-recovery-migrations.md` documents 0109–0112, permissions,
concurrency and rollback precautions; no migration was applied outside local
PGlite. This does NOT resolve standard video pre-claim paid planning/base-image
races, monthly provider-spend concurrency, the actionable operator path for
uncertain submissions and reserved credits, or the integrated multi-channel
first-plan-to-publication journey with failures. Do not treat this checkpoint as
release-ready or independent acceptance. No customer credits were changed
outside synthetic isolated tests. No real provider or publication was invoked.

Test evidence: 31/31 combined image atomic/approval/channel/atomic video DB
checks; 113/113 timeout, video generation and poller, plan-slot recovery, and
existing mocked rolling-plan/publishing suites. The latter is not an integrated
service journey. Typecheck and targeted ESLint pass (three existing media unused
warnings), and git diff whitespace is clean. No browser or full npm test run.
Migration 0112 SHA256: `426d322e4ba5f989d2b6e5625378f08411d0440333550c01cd4592a2abb611ab`.

## Continuation checkpoint — local candidate still NOT accepted

The uncommitted continuation after `242b17b1babf7cca50c5ed80b439d7f1542eeffe`
adds local-only 0113/0114, video claim/reconciliation implementation, operator
SQL runbook and focused tests. No deployment, shared DB, paid provider, real
publication or customer-credit change was performed. See
`docs/marketing-recovery-migrations.md` for the runbook and rollback notes.

Recent evidence: the existing five-suite recovery run remains 113/113; isolated
native + claim + operator + image tests 60/60; typecheck and changed-file ESLint
pass (three existing unused-variable warnings in workflow/media); diff check
passes. Ten native failures seen at the previous checkpoint were investigated:
eight counted *calls* to an intentionally idempotent settlement rather than
actual ledger transitions (now assert exactly one transition); two expected
unsafe old failed/thrown submission states rather than the deliberately held
queued/503 states (now assert hold and no second provider submission). The test
also filters unrelated starter-image grant rows, not video reservations.

Review found and fixed an advisory/business row lock inversion in 0114, and
added an isolated test that cancels a preparing job while its worker is paused,
then proves the resumed worker cannot submit video. Provider name is recorded at
claim and recovered handles must match; duplicate handle adoption is guarded.
PGlite uses a serialized single connection: these are NOT proof of true
multi-connection concurrency or all lock order combinations. Image orphan
refunds are intentionally disallowed because old image workers have no durable
pre-call claim. Video orphan procedures require proof all old workers stopped.

Still required before acceptance: perform independent real PostgreSQL
multi-connection tests (including reservation vs reconciliation and customer
asset write vs 0112), scrutinize all worker/credit race windows and the legacy
rollout boundary; finish the requested integrated simulated first weekly plan
across connected channels, actual image and video generation, authorized
approval, scheduling and simulated publication with failure recovery; run full
appropriate checks and report inherited failures. The existing end-to-end
suite uses in-memory mocked media/approval and Instagram-only publication and
is not a substitute for that journey. Verify operator action assumptions and
spend-accounting semantics. Do not label ready or deploy. Produce exact final
cumulative commit SHA, changed files, migration checksums and evidence only
when complete. Previous migration hashes remain documented in the session;
recalculate since 0113/0114 are not final.

## Integrated candidate handoff

The local integrated journey is now implemented in
`tests/marketing-recovery-integrated-journey.test.mjs`; it passed. See
`docs/marketing-recovery-acceptance.md` for exact scope, seams, evidence and
native PostgreSQL acceptance still assigned to Claude. The combined focused run
is 191/191, typecheck passes, and changed-file ESLint has three existing
workflow/media warnings. This remains a review candidate, **not** deployment
approval. Preserve every production/shared/paid/publication/credit/Track B
exclusion. Use the final response's exact exported SHA and tree for retrieval;
this file cannot contain its own enclosing commit SHA.

A broad full-suite run was stopped before completion: at that point 807 subtests
had run and 53 had failed; not all were compared to baseline. Six credit
reconciliation failures were independently reproduced on baseline. A genuine
Brand Kit suite test-adapter incompatibility with the new timeout guard was
fixed with a faithful SQL predicate; the original assertion now passes 17/17.
Do not describe the full suite as passing.

## P0 corrective work in progress — NOT accepted or complete

HEAD is now `bec859d45a590761121f653abafaff2440b28e91`; corrective work
remains uncommitted. `git reset --mixed` aligned the index to the existing
candidate without discarding edits. No migration 0109–0114 has been changed.
Claude's report was provided and its corrective scope approved; do not wait
for new approval. The condensed context lists the six cases and broad failure
areas but not the complete report text, exact 14 named assertions, or runnable
probe scripts; locate the original report or request those missing details if
necessary for final acceptance.

Partial changes: owner-scoped readiness/Instagram and business reads are shared
concurrently on Today. Performance tests 14/15 pass; the sole shell-navigation
failure also occurs on Production baseline. Page-only Today profiler recorded
39 reads; full cold render 42 including 3 auth calls, and no performance limit
was raised. Reel planning has a 3000-token budget and bounded opt-in invalid
output resampling, no uncertain 5xx/transport replay; Reel tests passed 9/9.
Bounded SQLSTATE 40P01-only retries wrap customer asset upsert and image
completion RPC, not provider/storage calls; standalone test passed 1/1.

Readiness outage behavior is partially implemented: snapshot preserves plan,
flags unavailable, and does not label unknown Instagram authorization as
disconnected; an isolated outage test passed. Coordinator already fails closed
on this read, and the planner fails closed. Automated plan/coordinator channel
selection now filters disconnected/unconfigured channels, but needs direct
behavioral tests, consent verification and regression review. These edits are
not yet accepted. `performance-intelligence` and weekly-note fixtures were
updated for opt-out/readiness data and passed together 27/27. Typecheck passed;
changed-file ESLint has zero errors and three prior media warnings; diff check
passed. The outage test's other horizon tests fail on an inherited missing fake
RPC; only the new case was run independently and passed.

Still essential: typed definite/uncertain plan-slot outcomes, slot-only bounded
retry and customer Retry, evidence-fenced operator release, safe delayed
refunded Reel retries and independent adapter test, all 14 named failures, both
local probes, integrated/full-suite and baseline comparison, documentation and
checksums if migrations change, native PostgreSQL review as needed, then export
an exact new commit/tree. Never automatically replay uncertain submissions or
historical jobs. No deployment, shared DB, paid provider, publication, customer
credit changes or Track B changes were performed.

### Subsequent corrective work (handoff received and persisted)

The owner supplied the full report again. It is saved, with both runnable probes
and the newer connected-only owner decision, at `docs/marketing-corrective-handoff.md`.
The doc is the authoritative acceptance checklist: do not ask the user for it.
Note: after a turn reset, Git metadata reverted to baseline despite workspace
patch persistence; `git fetch origin arena/62570ccf-voom-real && git reset --mixed
bec859d45a590761121f653abafaff2440b28e91` restored candidate HEAD while retaining
all edits. Recheck this at the next turn; never discard changes.

The 14 report-named test cases now pass in two targeted runs: 5/5
`/tmp/corrective-five.log` (two perf plus three fixture gaps), and 9/9
`/tmp/corrective-nine-final.log` (equally strong updated assertions, including
real PGlite approval-card version behavior, CAS-channel stale save and active
uncertain video submission refusal). These are local synthetic tests; do not
infer that the broader full suite passes. Reel adapter now has an additional
truncated JSON test; structured Reel suite 10/10. Typecheck passed
`/tmp/corrective-type2.log`.

In-progress slot work: `AiError.outcome` identifies definite vs uncertain,
`generateWorkflowPlannedContent` propagates it while preserving public error
codes, and a real channel opt-out precheck happens before beginAttempt; the
later check remains. `tests/plan-slot-outcome.test.mjs` passes 2/2 and tests
400/401, validation, transport/5xx and the real opt-out before attempt. **The
planner does not yet consume the outcome**, so these are not recovery fixes.
No schema migration or retry/release/customer UI was added. In particular a
late opt-out can still become uncertain and must be fixed without replaying a
possibly submitted request. Keep uncertain-by-default.

Both supplied probes were run before correcting slot/Reel recovery: probe A
all 6 BLOCKED (`/tmp/corrective-slot-before.log`); probe B run 2 remains
`planCalls=1 jobs=0` with first reservation refunded (`/tmp/corrective-reel-before.log`).
Persisted runnable scripts are fenced in the handoff and were also copied to
`/tmp/slot-recovery-probe.mjs` and `/tmp/reel-plan-failure-probe.mjs` in this
sandbox; /tmp may not survive turns. Need implement slot bounded per-slot delay,
exhaustion and customer retry, audited evidence-gated operator release, safe
bounded refunded Reel planning retry with fresh guards, and then rerun probes,
focused/integrated/full baseline comparisons, checksums and export. Neither
migration nor provider operations were applied externally. Never classify this
worktree as final or independently accepted.

Latest combined targeted check: 21/21 passed (`/tmp/corrective-targeted2.log`):
slot recovery, channel defaults, Reel structured, integrated journey, deadlock
retry, outcome/precheck. The first run failed one existing fixture because its
slot used UTC while the business defaulted to Dubai and current UTC time was
past 20:00; explicitly seeded business timezone UTC (assertion unchanged),
then passed. This does not prove the new six-case or Reel recovery, which are
still failing as documented above.

### Latest continuation — local recovery implementation, not yet accepted

Added unapplied 0115/0116 with checksums, permissions, evidence criteria and
rollback notes in both recovery docs. Slot definite outcomes now use a distinct
slot-only delay, three-attempt exhaustion, explicit authenticated-owner Retry,
pre-request opt-out/config checks, late opt-out as not-started, and service-only
stale-state/evidence/operator-audited uncertainty release that rejects live
leases. `tests/plan-slot-definite-recovery.test.mjs` and
`tests/plan-slot-outcome.test.mjs` cover owner scope, rate-limit separation,
exhaustion/reset, unsafe evidence, stale and live-lease rejection, network vs
response outcomes and real pre/late opt-outs. Probe A with `slot_wait` delay
advanced: cases 1–5 RECOVERS, 6 BLOCKED (`/tmp/probe-a-final.log`).

0116 marks only newly failed Autopilot Reel planning after verified refund,
then checks provider handle, asset, active jobs, delay and bounded failures;
the 0113 claim is replaced with same definition plus a business-locked budget
check. Fresh pause/mode/opt-out/spend checks precede new work, with opt-out
recheck immediately before submission. Probe B advanced delay: 2 plan calls,
1 video job; ledger first 40 refunded, second 40 **settled**, not literally
`reserved`, because existing accepted-provider behavior settles on submission.
This acceptance discrepancy remains unresolved and must not be represented as
an exact pass. `tests/autopilot-reel-plan-recovery.test.mjs` exercises local
success, delay, provider-handle hold, budget, opt-out, pause and mode change.
Native multi-connection review of new SQL remains required.

Latest 14 named cases 14/14 (`/tmp/fourteen-rerun.log`); 11 relevant recovery
suites 175/175 (`/tmp/focused-cumulative.log`, not the exact previous 191 list);
additional slot/reel tests passed; typecheck and targeted lint passed (3 existing
media warnings). Independent exact prior-191 re-run and user-required completed
full suite comparison remain outstanding. Two simultaneous full runs exceeded
memory and were stopped (their SIGKILL failures are not evidence). A subsequent
sequential Production-then-candidate full comparison is running via process
`full-suite-baseline-comparison-1d8ce310`, logging to
`/tmp/production-full-sequential.log` and `/tmp/corrective-full-sequential.log`;
only use complete runs, capture failures by file and test, and compare. Process
and /tmp logs may not survive a sandbox reset. Do not export as final while
checks or reservation-status discrepancy remain unresolved. No external provider,
Production/shared migration, deployment, publication or customer credits touched.

After the checkpoint above: the 0115 operator release additionally refuses a
currently live slot lease; SHA-256 changed and both migration docs are updated.
AI response-body transport interruption is classified uncertain rather than
malformed/definite. Reel auto-recovery now marks only definite AI planning
failures, never 5xx/transport, despite refunding the unsubmitted video; final
channel opt-out and autonomy rechecks were added around retry. An AI planning
unknown is not automatically retried, but review the **explicit customer Retry**
path for that uncertain AI outcome: it currently may permit another attempt
without operator evidence. Do not claim the evidence requirement complete until
this is resolved. Also verify publishing-consent interpretation: a search found
legacy `businesses.publishing_permission` is not read by the Autopilot gate;
confirmed canonical Autopilot is the existing authorization, but the owner's
consent rule requires independent confirmation before acceptance.

Focused verification after these edits: 113/113 current changed-path tests
(`/tmp/current-changes-focused.log`); Reel structured 11/11 including uncertain
AI failure marker test; separate late opt-out tests 3/3. Last 14 named cases
14/14 and 175/175 recovery suites passed earlier this continuation. The full
sequential baseline/candidate suite is still running; capture actual results,
not partial failure counts. 0115 hash as recorded in the docs is
`242fa330b77f032f3046231a284c53ca2a04ae105469c59f3626e95848820707`;
0116 is `eee7f75e0730f17f711eb29a561c6bf5b1122f2c8b6d83195cd6e549db004ad6`.

Subsequent uncertainty safeguard: 0116 now atomically holds a Reel generation
with unknown AI planning outcome while refunding only its unsubmitted video
reservation. The shared preparation claim refuses all retries (including explicit
ones) until a service-only, owner/stale/evidence-fenced operator release records
an audit row. `tests/video-plan-uncertain-reconciliation.test.mjs` passes 1/1;
native multi-connection verification is still outstanding. The previous warning
about explicit Retry bypass is superseded by this implementation, not by native
acceptance. Final 0116 checksum changed to the value above; both docs updated.

Final safeguard refinement: 0116 preparation claim returns distinct
`planning_uncertain` / `retry_exhausted` statuses; the adapter recognizes these
and safely refunds only the losing new reservation rather than interpreting a
known refusal as a lost acknowledgement. Failed/ambiguous atomic-abort RPCs
remain held; no outer refund/replay is authorized. The uncertainty is visible
in Plan as a support hold with the accurate message that the unsubmitted video
credits were refunded; the generation action is disabled. Current 0116 hash is
`eee7f75e0730f17f711eb29a561c6bf5b1122f2c8b6d83195cd6e549db004ad6`.
The 14 named tests passed 14/14, 175/175 relevant suites passed earlier, and
113/113 changed-path suites subsequently passed; uncertain AI UI/SQL tests
passed 5/5, and the Reel structured suite passed 12/12. These runs overlap;
do not add the counts or describe them as the prior exact 191.

Latest read refinements: Today consumes the same request-scoped readiness promise
as Plan and coordinator, renders an explicit availability alert on failure, and
shows unknown channels as unavailable (not disconnected). The uncertain Reel
hold appears on Plan with refunded-credit copy and disabled generation. Latest
typecheck and targeted lint pass; local integrated/recovery 24/24 and outcome
16/16; perf/channel suites 17/18, sole failure the previously baseline-confirmed
shell navigation assertion. Probe outputs persisted in
`docs/marketing-recovery-local-probes.md` including the settled-vs-reserved gap.
Sequential baseline full run was still running at test 2921 when noted; do not
claim complete comparison. User's separate publishing-consent criterion remains
unresolved: canonical confirmed Autopilot exists but `publishing_permission`
is not read by the automation gate. Independent owner/reviewer interpretation
and native multi-connection validation of 0115/0116 are mandatory before GO.
