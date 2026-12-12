# QA-PLAN-001 correction — 12 December 2026

Status: owner-confirmed defect; local correction verified; corrected staging deployment and
owner acceptance remain pending. Existing deployed staging is still b93f601 / deployment
`dpl_FqoxMN1f5TpTnZNWFPx3NhLDWSk2`. No deployment is part of this correction task.

## Owner observation

Pav confirmed after reloading Plan: three One-off posts sections, the first two stuck on
Updating one-off posts…, the third showing the existing Terrace Coffee draft correctly as
Instagram Post · Draft · Unscheduled. No generation, editing, approval, scheduling or
publishing occurred. This confirms the defect, not acceptance of the one-off Plan requirement.

## Root cause and correction

`OneOffPlanPosts` and `WeeklyReview` are direct siblings in `PlanWorkspace` and both had
`key={ownerId}`. React requires sibling keys to distinguish component identity. When Plan's
attention refresh inserts/removes the loading paragraph before those siblings, its keyed
reconciliation cannot distinguish them. Old one-off panels remain in the DOM without a live
component to update them, so their loading labels remain stuck. The request itself completes
in the current panel, explaining the correctly rendered draft in the third section.

A full PlanWorkspace fixture in real Chrome reproduced three sections initially and further
duplicates on attention refreshes. React reported the duplicate qa-plan-owner key. The old
isolated OneOffPlanPosts fixture omitted its WeeklyReview sibling, so it could not catch this
collision. Its skipped headless execution was never evidence of integrated browser acceptance.

The production-code correction is **one line**: give OneOffPlanPosts the stable, owner-scoped
key `one-off:${ownerId}`. WeeklyReview and the component's read/loading/error logic are unchanged.
Owner changes still remount the section. One-off drafts remain separate from dated slots,
cadence/coverage counts and weekly bulk approvals. No reader/writer, auth, approval/version,
Brand Kit, billing, visibility policy, PostOnce or migration code is changed.

## Regression evidence

- New direct-sibling identity regression fails on b93f601 (two unique keys among three keyed
  siblings), then passes after the correction. Full Plan SSR has exactly one section and one
  initial loading status.
- Focused Node run: **40 tests, 37 passed, 0 failed, 3 skipped**. Covers the new regression,
  existing one-off readers/owner guards, status mapping, persistence invariants and rolling-plan
  lifecycle. Skips include the unavailable headless browser and existing layout checks.
- Real Chrome, local synthetic full Plan fixture: **9/9 checks pass**, repeated after browser
  reload. Covers initial state, three attention refreshes, Week/List switching, unavailable read,
  retry and a fresh mount/refresh. Exactly one section and zero stale loaders after every settled
  response; one Draft · Unscheduled row on success, a retryable error on failure; no one-off
  draft appears in weekly bulk review. All 22 fixture requests are mocked GETs.
- `npm run typecheck`: PASS. `npm run build -- --webpack`: PASS with dummy public Supabase
  build values, no credentials or application stubs. Changed-file lint: zero errors/warnings.
- Additional attention diagnostic: 24 passed, 1 failed, 2 skipped. The unrelated `partial
  Replenish refreshes saved recommendations` test fails identically on unchanged b93f601 with
  a TypeError reading undefined.init. Its harness invokes a now-gated Build control without the
  required note-ready setup. It is not changed here. The historical full suite remains red;
  no full-suite or broader acceptance claim is made or repeated for this focused correction.

Logs and browser summaries: `docs/evidence/qa-plan-001/`. No live data or provider was used.
The real Chrome test uses React/actual Plan components with synthetic responses; it does not
verify a hosted Next/Supabase integration or substitute for Pav's manual acceptance.

To repeat the integrated browser fixture locally:

```sh
node scripts/qa/serve-plan-one-off-regression.mjs
```

Open the printed loopback URL in Chrome. The page runs its checks automatically and displays
PASS plus the JSON report. It rejects writes and has a CSP blocking real network connections.
No generated content, credentials or hosting settings are required.

## Scope and next acceptance action

No migrations or backfill are required. Existing PostOnce code/configuration, emergency-stop
controls, publishing history and hosted application data were not accessed or changed. The
staging worktree alone contains the correction; Production and the integration branch remain
unchanged. QA-BRAND-001 and QA-UX-001 remain open.

After separately authorizing deployment of the corrected SHA to isolated staging, hard-reload
`/app/plan`. Confirm **one** One-off posts section, loading clears, and the existing Terrace
Coffee row remains **Instagram Post · Draft · Unscheduled** while the dated week still shows
0 planned posts. Capture that result. Do not click Build/Replenish, save, approve, schedule,
generate, connect channels or publish. This replacement-candidate manual check is NOT TESTED.
