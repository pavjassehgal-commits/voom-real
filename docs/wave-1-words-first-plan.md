# Wave 1 Slice 4 — words-first Plan and picture handoff

Branch `feature/wave-1-linkedin-setup`, based on `5ff4e3abf50964c20c10bc08025e85139213115d`.
Authority: `~/Downloads/3-final-plan.html`, Plan words-first/pictures-after and separate final yes.

## Customer-visible behavior

Plan shows the week's saved ideas and captions up front, with Review words opening an editable
review panel. Explicit Build/Replenish from Plan now requests the existing `planning_only`
stage, matching first-week setup: it cannot spend on media or approve/schedule content.
Scheduled Autopilot behavior and all existing background/publishing controls are unchanged.

For each unapproved draft:

1. Edit the idea, caption and (for images) picture idea, then **Save words**. Local typing remains
   intact on an error or authoritative refresh. Reload saved words explicitly fetches the latest
   server version; it replaces local typing only after that successful, deliberate reload.
2. **Change idea** accepts an instruction. **Suggest changes** returns a proposal only, using
   saved customer text and the existing Brand Kit rules. It never writes the draft. The customer
   chooses whether to use the proposal, then reviews and saves it. A failed/obsolete suggestion
   leaves saved content untouched and the instruction available for retry. No media credits.
3. **Confirm words only** records a review of the saved snapshot; it grants no final approval.
4. Instagram Posts/Stories can then request **Make picture · N credits**, using the existing
   centralized image price (currently 5), actual plan entitlement and current credit summary.
   No starter gift or proposed future 2-credit edit price is introduced. Uploading one's own
   asset remains available without requiring AI image entitlement.
5. The caption stays unchanged when the visual is generated. The finished item uses the existing
   final-review, approval, schedule and provider-consent controls, never the words-review action.
   Dirty or stale words hide those final controls in this panel until the customer saves/reviews.

LinkedIn text needs no generated picture and no media entitlement. Video formats retain their
existing video editors and published central cost (currently 40); this slice does not redesign
video generation. Existing approved/scheduled/publishing/rejected items keep their previous
controls. Other legacy editors/deep links remain available; content is not silently migrated.

The workflow is per post. The blueprint's whole-week Approve all / Make pictures batch actions
are **not** claimed complete here. Bulk orchestration is deferred until this single-item path
has combined browser acceptance.

## Implementation and authority

- `words.ts`: dependency-free form projection, dirty/version and picture-eligibility gates.
- `words-service.ts`: owner- and plan-identity-scoped reads, CAS text saves, typed suggestions,
  review receipts and explicit image handoff. Writes match owner, draft, draft status,
  content version and updated timestamp; a concurrent edit/approval rejects the stale write.
- `/api/plan/items/[id]/words`: authenticated endpoint with mandatory matching owner header,
  strict action schemas, positive reviewed versions, rate limits and no-store responses.
- `PlanWordsReview`/`PlanWorkspace`: week-in-words presentation, saved/proposed text separation,
  explicit confirmation and costed generation, followed by existing final controls.
- `PlanItemCard` can hide its old image-generation shortcuts in this new review panel so they
  do not bypass the new handoff. Its upload/final controls and legacy callers stay intact.

A receipt lives in existing `mara_drafts.content_meta.planWordsReview`, containing the reviewed
version and a SHA-256 fingerprint of title, full caption, image idea, kind, description and
script. The review request must match both its seen version and fingerprint: scripts are
planning metadata, so an unseen script edit cannot sneak through without a version bump.
The existing database excludes planning metadata from publishable-content fields; recording
this receipt neither advances content version nor writes status/approved_content_version.
A changed fingerprint invalidates words review. An asset attachment can advance content version
without invalidating unchanged words, while final publishing approval still covers its exact
latest complete-content version through Wave 0's existing safeguards.

Only explicit text saves write publishable fields. The existing database triggers advance
content_version and revoke stale final approval where applicable. A concurrently approved draft
cannot pass the new draft-only CAS. Policy-sensitive metadata (TikTok consent, YouTube declarations,
privacy) is carried through unchanged, and only existing platform controls may approve it.

## Paid-picture boundary

The handoff checks current review, exact current version, media type, quoted central credit
requirement, entitlement and balance, then calls the existing `produceWorkflowMedia` with
`explicit: true`, the approved caption/context, picture idea and expected content version.
That engine still performs the atomic credit reservation before any provider call. The optional
reviewed-version guard checks before reservation and again afterward; a newly stale request
releases its unused reservation. Existing in-flight reservations are not refunded by this check.

The words-first image attempt uses the existing unique owner/idempotency key, based on draft,
reviewed version and previous attempt. Concurrent identical attempts cannot both reach the
provider; a losing insertion refunds its reservation. A genuine failed attempt permits a fresh
explicit retry. Legacy calls without a reviewed version retain their prior behavior.

An edit after a provider request has already started does not retroactively cancel that paid
request. Generated art can arrive for its originally authorized snapshot; no saved text is
rewritten, and the current complete post still requires final human approval. Browser acceptance
must cover this interaction. No new creative engine, layer editor or version-history system.

## Validation and limits

- New service/client gates + spend-boundary tests + existing focused Plan action handoff tests:
  **41 passed**.
- Selected existing embedded-Postgres approval/version/metadata tests: **3 passed**.
- New embedded-Postgres words-review metadata test: **1 passed**. It confirms review does not
  grant publishing approval and a real caption edit still increments the content version.
- Total: **45 passed, 0 failed**. No broad suites were run.
- TypeScript passes. Targeted ESLint: 0 errors, 3 pre-existing unused-variable warnings in media.ts.
- No migration. No hosted operation, push or deployment. No TikTok Production restriction changes.
- Real-browser QA is deliberately deferred, not claimed as passed. Remaining acceptance risks:
  dialog refresh versus unsaved typing, suggestion adoption, upload/final-review transitions,
  focus/scroll/phone layout, and an edit while a real generation is in flight. Batch these with
  Slices 1–3 against local/stubbed services before release; no EPERM investigation attempted.

Logs: `/tmp/voom-wave1-words-tests.log`, `/tmp/voom-wave1-words-integrity.log`,
`/tmp/voom-wave1-words-review-sql.log`, `/tmp/voom-wave1-words-typecheck.log`,
`/tmp/voom-wave1-words-lint.log`.

Next implementation slice: consolidate final approvals in Plan and add version-bound batch
review/handoff actions with explicit aggregate cost and partial-failure reporting. Existing
prices suffice for this slice; starter gifts and future Creative Director edit pricing remain
separate unresolved business decisions.
