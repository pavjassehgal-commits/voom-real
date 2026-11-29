# Job A Phase 1B — isolated Release A

Local validation is complete: no candidate-only failures. Protected staging QA remains required. No push, merge, deployment or hosted writes occurred.

Baseline: `29c367c9aebeca4821ddcdd116a095a4571e9a59`.
Branch: `fix/job-a-phase-1b-release-a` (no upstream).
Worktree: `job-a-phase-1b-release-a`.

This candidate contains Calendar standalone/date-window visibility, truthful labels,
period loading/error/Retry handling, unified attention summaries, the LinkedIn
future/past label correction and Approvals identity/category consistency. Existing
review cards and decision handlers remain intact.

## Provenance and conflict resolution

| Original commit | Local cherry-pick | Resolution |
| --- | --- | --- |
| `bb417b4f687ece7116841b65a496a751454e2d48` | `d3a1614a48f1ae1a70e0374793afaf591b8f7a14` | Clean: Calendar standalone |
| `2c7f0caf10fa3dc764b51e5b4a4dc4ab2ba01b88` | `32da4355bf8dfefc07eb9d96d1726ea6250623a6` | Only conflict: `app/api/voom/workflow/route.ts`; retain shared attention/compatibility responses AND bounded Calendar reads, as in the reviewed integrated union |
| `868a1b192329365cc709554666500a043ab8df14` | `f7161e59aad023f82e367c5d2df9b0b1f479ac66` | Clean automatic merge; Production editor callbacks retained |
| `1a8e9e611e1c816502cfecb124df69a3ac21c816` | `e9fe16141e1bc88dfabe85d28a789f3fca212f45` | Clean: LinkedIn label and regression |

From `1ad3563cbdf9347bf7b5601a95bd8ddd0893dcd5`, extract only
`decisionKey`, `placedDecisions`, `approvalsSummary`, their tests and Approvals
page/component wiring. Preserve `onDecision={() => router.refresh()}` from
Production. Do not copy the source commit's refresh or sidebar changes.

The Calendar fixture repair is the windowed fixture/response mock from `789781f`
without its Plan owner/loader changes. Route and Approvals integration tests were
selected from the earlier combined suites; refresh/controller/mobile tests were
excluded. Production mutation-handler and navigation equality checks were added.

## Safety and scope

The new Calendar and attention modules read only. Calendar queries filter each
source and join by the authenticated owner. Publication labels require existing
queue/provider facts; nothing here grants approval or makes a job eligible.

Unchanged from Production: `app/api/plan/route.ts`, shell/provider layouts,
Sidebar/BottomBar/nav, PlanItemCard, ApprovalsBoard, editor mutation handlers,
workflow/scheduling/authorization functions, queue workers, migrations, billing,
MARA, Creative Director and Brand Kit runtime. No new editor change signals,
router-refresh infrastructure, cross-tab sync or email E1 changes are included.
The integration branch remains untouched at `ab3aaca94c1190d2578a5bb9d6d708d6da636e73`.

## Remaining limitations

- Freshness remains Production's existing per-page behavior. Cross-tab refresh,
  Plan response-ordering experiments and prefetch invalidation fixes are not
  included; reload other surfaces when comparing the same saved state.
- Home's MARA card counts raw decision cards; shared attention counts unique
  content/decision identities. The sidebar counts approvals; the bell counts
  approvals plus problems; Approvals Retry counts failed-card problems only.
- Calendar reads have a per-source cap; the truncation notice must be checked
  in staging. Existing old-plan filtering is preserved.
- Existing mobile-drawer focus/prefetch limitations and the separate unresolved
  email E1 safety project are not fixed by Release A.
- No new tenant-isolation defect was found in focused checks; protected staging
  must still verify two real owner sessions. Local tests do not certify staging.

## Minimum protected-staging QA

1. With safe pre-existing fixtures, verify standalone Instagram Post/Reel/Story
   and saved calendar entries, business-timezone dates, owner isolation and
   window boundaries. Rejected/old-plan content must stay excluded. Only eligible
   queue reads may say Scheduled; only provider confirmation may say Published.
2. Fail and delay initial/month/week reads. Confirm old entries, totals and empty
   claims are hidden; Retry loads the selected window. Navigate rapidly and
   deliver old success/error responses late; neither may replace the newer view.
3. Compare freshly loaded Home, Plan, Approvals, sidebar and bell against the same
   saved facts: duplicate pending/failed cards, mixed failed+pending for one draft,
   media waits, rejected decisions, and future/past LinkedIn suggestions. Keep
   individual cards reachable; do not execute publish/send/paid-generation actions.
4. Open/close existing editors and check existing callbacks refresh Calendar.
   Confirm URL/navigation/prefetch and mobile behavior remain Production's.
5. Check a range hitting the row cap: show a truncation warning and keep bounded
   month/week requests; no publishing/scheduling inference from saved entries.

## Validation

- Calendar/attention/request-state/Release A integration: **63 passed**.
- Existing approval-safety suites: **119 passed**, none skipped.
- TypeScript: passed (`npm run typecheck`).
- Lint: 0 errors, 16 existing warnings (`npm run lint`).
- Whitespace: `git diff --check` passed.
- Calendar browser tests: 2 attempted, 2 skipped because local Chromium could
  not launch. The 14 controlled request-state component tests passed, including
  real nested views rendered with controlled hooks/network. No live browser or
  staging validation is claimed.

The full suite ran sequentially in the candidate and untouched baseline
worktrees, using the same command:

```sh
node --test --test-concurrency=2 --test-timeout=60000 tests/*.test.mjs
```

| Source | Tests | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: | ---: |
| Exact Production `29c367c9aebeca4821ddcdd116a095a4571e9a59` | 2699 | 2625 | 32 | 42 |
| Isolated Release A | 2762 | 2688 | 32 | 42 |

All 32 failure names AND their first error/assertion summaries match exactly.
There are no candidate-only failures, baseline-only failures or changed error
summaries. Release A adds 63 passing tests. The suite is not globally green:
existing source-assertion, browser/environment and other baseline failures are
retained, not removed or reclassified as successes.

The complete final source diff was inspected. New read paths retain owner
predicates and no writes; the route conflict is exactly the reviewed semantic
union. An integration test byte-compares unchanged Production navigation,
layouts, editor handlers and Plan API; a separate AST comparison confirmed the
Plan's build and refresh callbacks are identical to Production. The scope guard
requires the baseline Git object when run in a fresh clone. No upstream is set.

Durable local evidence (ignored, not committed):
`.next/release-a-validation/{focused,safety,typecheck,lint,calendar-rendered,baseline-full,candidate-full}.log`,
`comparison.json` and `baseline-failures.json`. These survived through the entire
recovered run and can be inspected locally.


## Changed files

- `ARCHITECTURE.md`
- `DECISIONS.md`
- `app/api/voom/workflow/route.ts`
- `app/app/(shell)/approvals/page.tsx`
- `app/app/(shell)/calendar/page.tsx`
- `app/app/(shell)/plan/page.tsx`
- `components/voom/modals/NotificationsModal.tsx`
- `components/voom/operating/ApprovalsWorkspace.tsx`
- `components/voom/operating/PlanWorkspace.tsx`
- `components/voom/shell/Topbar.tsx`
- `docs/job-a-release-a.md`
- `handover/next-session.md`
- `lib/voom/attention-server.ts`
- `lib/voom/attention.ts`
- `lib/voom/calendar-events.ts`
- `lib/voom/calendar-standalone-view.ts`
- `lib/voom/calendar-standalone.ts`
- `lib/voom/operating-data.ts`
- `lib/voom/today-view.ts`
- `tests/attention-model.test.mjs`
- `tests/calendar-request-state.test.mjs`
- `tests/calendar-standalone.test.mjs`
- `tests/helpers/workspace-surfaces.tsx`
- `tests/production-readiness.test.mjs`
- `tests/release-a-integration.test.mjs`
- `tests/voom-core-workspace-v2.test.mjs`

## Matching full-suite failures

- 7. migrations 0040–0044 remain additive and owner-scoped
- Free and provider-owned drafts explain disabled generation; long-form and LinkedIn have no new generation control
- LinkedIn draft deep link loads saved text and future time without implicitly granting consent
- MARA: flag off by default; with evidence, the real prompt and payload carry only the verified facts
- Marketing Plan shows disconnected LinkedIn text and opens the same draft for explicit review
- PR branch cannot auto-deploy and all existing Vercel settings remain unchanged
- PR branch opts out of automatic shared-credential Previews without altering Production, TikTok or schedules
- Replenish evidence is tailored across unrelated industries (restaurant, fashion, automotive, beauty, home, pets)
- Wikipedia attention can never be presented as Instagram, TikTok, search or general popularity
- a provider passed to the demo receives exactly one MARA request, and its output is validated and claim-checked
- a reply that fails MARA's output validation is reported, not used
- a scenario that throws still cleans up everything
- after activation the first collection stores and serves the two real event records
- an abandoned run (a hung scenario hitting a timeout) is cleaned up when its process exits
- approved sources are collected once, rate-limited, and stored through the governed RPC
- before activation the source stays disabled: collection stores nothing
- end to end: real evidence becomes a stored, readable, cited recommendation for the test business
- every cron worker uses the constant-time Bearer check
- every fact is written from stored, attributed data and carries the right caveats
- every stored visual is signed in ONE batched storage round trip
- folders of other processes are never touched
- invalidated or expired evidence disappears from matching immediately; no evidence means evergreen
- matched ideas pass MARA's real grounding and claim checks for every industry's Reel/video slot
- network-ambiguous retry retains the click token, never invents a second operation
- normal completion: the browser exits and its profile and page folder are removed
- onboarding offers exactly the four supported V1 channels, from the canonical vocabulary
- release preserves both production schedules and adds exactly one bounded LinkedIn schedule
- the deterministic fixture passes MARA's real grounding and claim checks for every planned format
- the production loader returns the context only while its observation is usable
- tiktok: real Generate control sends exact UUID; pending disables; completion shows private preview and review
- workflow snapshot reads and signed URLs overlap the rest of the request
- youtube: real Generate control sends exact UUID; pending disables; completion shows private preview and review
