# Wave 1 Slice 5 — weekly review and bulk words/pictures

Branch `feature/wave-1-linkedin-setup`; starts at `553a3195efdd57e19f9db3974344d7586a9fd3c1`.
Blueprint: `~/Downloads/3-final-plan.html`, week in words, first yes, pictures, separate final yes.
No migration, new entitlement, starter credits, provider dispatch change or hosted operation.

## Delivered customer flow

Plan now displays a single current weekly review with the actual date range and business timezone.
Every card shows its saved caption, description/script where applicable, picture idea, media preview,
words-review state, media state and final-approval state. Existing final approvals cover legacy
posts without pretending a separate new words receipt existed. Review/edit buttons open the
existing Slice 4 individual workflow and its platform controls.

The owner ticks **I reviewed these words (version N)** per post. Each selected value captures
its exact server version and fingerprint, not merely an ID. There is no automatic Select all
that claims unseen posts were reviewed; refreshing the authoritative view clears selections.

- **Approve selected words only** confirms the selected saved words using Slice 4's existing
  CAS/fingerprint service. No media charge, scheduling or publishing approval.
- **Approve words and make N pictures · C credits** shows the aggregate current central price
  for only selected Instagram image slots needing a new picture. A separate confirmation
  states the maximum cost, exclusions, individual credit checks, separate final approval and
  no automatic retry. Confirmation records words review and invokes the existing explicit
  image handoff. It never calls a picture provider for LinkedIn text, video formats, existing
  visuals or media already in flight.
- Each item receives succeeded, failed, blocked or unknown results. Successful operations stay
  saved if another item fails. Failures may follow saved changes; the refreshed current state
  is shown separately. New paid retries require a new explicit selection and confirmation.

Current first-generation image prices are reused, not hardcoded in the batch. Strict balance
reads fail closed on unavailable/ambiguous ledger data; legacy summary callers retain their
existing display behavior. Full aggregate affordability and entitlement are checked before any
media call. Existing per-item atomic reservation and refund/settlement rules remain authoritative
if credits change concurrently, so partial failure can still occur without overspending.

## Duplicate, interruption and cost boundaries

`planWeeklyBatches` in existing owner-scoped `mara_drafts.content_meta` stores attempt receipts.
No approval/billing table or schema was added. The first sorted selected item claims the request
via content-version/updated-at CAS; other items are claimed before work starts. A request manifest
binds action, reviewed IDs/versions/fingerprints and approved aggregate cost. Changed manifests
cannot reuse the same request identity. Other metadata survives the merge, and these planning
records do not alter publishable content versions or final approvals.

Duplicate execution returns recorded results or unknown; it never resumes a partially processed
request or retries a failed paid item. Concurrent claims allow only one executor for the same
request. Started/unresolved attempts block another bulk operation on the affected item; their
state is visible after refresh. Retained histories are bounded to 100 requests per post, after
which the individual workflow remains available.

A separate read-only status operation reads receipts even if no execution was ever recorded.
The UI does not re-POST an interrupted execution merely to check its status. Rapid duplicate clicks
are suppressed locally, and stale asynchronous reads cannot replace a newer weekly response.

Slow requests stop starting new work after a 45-second submission window, leaving headroom for
the existing provider submission/download timeouts. Unstarted items are explicitly blocked and
uncharged by this request. A hard function/network interruption can still leave an already-started
item unknown; no automatic recovery generation is attempted. Review it individually before any
new paid request. Started receipts are deliberately not reclaimed by a timer.

The authorized image IDs and per-item prices are fixed at initial validation. A previously active
media job failing while this request runs cannot add an unquoted paid retry to the batch. Existing
media becoming ready can reduce actual spend, never increase the confirmed maximum.

## Final bulk approval — deliberately not implemented

The weekly view consolidates final state and links to the existing individual approval controls.
The bulk API rejects `action: approve`; it cannot write final status or infer platform consent.
LinkedIn account binding, TikTok consent/dispatch restrictions and YouTube declarations remain
in their original editors. No queue, schedule or approval is silently revived by weekly actions.

Exact prerequisite: `approve_reviewed_post` in migration 0080 deliberately reopens cancelled
Instagram queues for explicit owner approval. Checking eligibility before calling it cannot
exclude a cancellation that races with that transaction. Passing a pending action ID also
requires the existing executing-action protocol; it is not a generic bulk approval shortcut.
Safe final bulk approval needs a cancellation-refusing option/variant enforced under the same
transaction's action/draft/queue locks, retaining all version, media, expiry and consent checks.
This task forbids migrations, so no DDL or client-side approximation was introduced.

## Validation

- 40 focused tests pass: weekly selection/state, exact versions/fingerprints, mixed formats,
  aggregate cost and affordability, partial failures, concurrent duplicates, interrupted
  receipts, read-only status, corrupt receipts, strict ledger failure, account boundaries,
  unquoted retry prevention and slow-request handling; plus reused Slice 4 gate regressions.
- 1 new isolated embedded-Postgres check passes: receipts survive client recreation, duplicate
  execution does not repeat work, prior metadata/content/version/status are preserved.
- Total: **41 passed, 0 failed**. No broad suites repeated.
- TypeScript passes. Targeted ESLint: 0 errors / 2 pre-existing ledger.ts warnings.
- Real-browser QA remains deferred. Combined acceptance must cover checking selections,
  refreshing/editing after selection, confirmation cancellation, interrupted response/status
  lookup, stale response ordering, media errors, long captions and desktop/phone scrolling.
  No local EPERM investigation or live paid-provider request was attempted.

Logs: `/tmp/voom-wave1-weekly-tests.log`, `/tmp/voom-wave1-weekly-sql.log`,
`/tmp/voom-wave1-weekly-typecheck.log`, `/tmp/voom-wave1-weekly-lint.log`.

Next: implement the narrow cancellation-safe approval transaction prerequisite in a separately
scoped migration change, then wire final bulk approval. Combined Wave 1 browser acceptance
remains necessary before any release; this candidate is local only.
