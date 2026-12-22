# Automated Marketing Recovery — candidate for independent review

**Status: candidate only, not production-approved.** Review the exact Git commit
and tree supplied in the handoff, based on
`dec84ce45da36dd95ac3c11aaa98dc3be510e71f`. Obtain the complete cumulative file
list using `git diff --name-status dec84ce45da36dd95ac3c11aaa98dc3be510e71f <candidate-commit>`.
Do not apply migrations, deploy, publish or perform paid provider or customer
credit operations as part of this handoff. This is not Track B work.

## Integrated isolated journey

`tests/marketing-recovery-integrated-journey.test.mjs` creates a new eligible
Max/Autopilot synthetic business in isolated PGlite and applies repository
migrations. It runs the real rolling-plan engine for a seven-day daily plan
with simulated connected Instagram and TikTok readiness. Seven durable draft
rows are written by a test adapter. The simulated text provider supplies safe
content. Real workflow media generation, credit reservation and image attach
are exercised with a simulated image provider and in-memory storage; real video
preparation, submission and completion logic uses a simulated video provider.
The image workflow invokes the real media-arrival logic and guarded database
approval, calendar and queue boundaries. For the asynchronous Reel, the test
runs media-arrival with an injected approval adapter that calls the same guarded
approval, calendar and queue RPCs. It checks the approved version and queue,
then runs the real Instagram publish flow with simulated credentials/provider.
The test advances a fake clock to the due time. A simulated lost publish
acknowledgement is recovered by a provider read and cannot cause a second
publication request.

The first image submission has a simulated ambiguous outcome: the credit stays
reserved and rerunning the plan causes no new image/video request. A simulated
operator's documented evidence permits 0114 cancellation/refund; a separately
simulated explicit owner action generates a replacement, which cannot borrow
the original automatic approval. A TikTok native-video request is separately
made explicitly, completed through its real native attachment path and remains
unapproved and unscheduled: Instagram authorization never transfers to TikTok.
These operations are all isolated and fake; no live accounts or paid APIs are
used. The plan database adapter, readiness inputs, media providers, storage,
operator evidence, publishing provider and clock are test fixtures, not a full
browser/deployed-service test. PGlite is single-connection and is not evidence
of native multi-connection locking.

## Evidence and limits

The targeted combined run of recovery, plan-slot, video, native-video,
reconciliation, image, end-to-end integrated-journey and Brand Kit reliability suites passed 191/191.
Typecheck passed; targeted ESLint reported no errors and three existing unused
warnings in `lib/voom/workflow/media.ts`. See the final handoff for broader test
results and exact exported commit/tree. A broad local suite run was stopped
before completion after 807 subtests and 53 observed failures; no complete
full-suite result is claimed. These failures were not all baseline-classified.
Six credit-reconciliation failures were reproduced on the production baseline;
a separate Brand Kit timeout failure was traced to a test adapter lacking the
new guarded query and corrected without changing the assertion (17/17 pass).
The partial broad run also included older migration-order and source-shape
assertions; they remain review items, not assumed harmless. Baseline-inherited failures are not
silently described as passing; no assertions were removed to hide them. Eight
native-video tests now count actual ledger settlement transitions rather than
idempotent RPC invocations, and two expect the intentionally held queued state
and safe 503 instead of old unsafe failed/thrown behavior; their duplicate
submission and held-credit assertions remain in place.

## Independent native PostgreSQL acceptance — outstanding

Claude must validate on disposable, isolated real PostgreSQL with multiple
independent sessions and explicit lock barriers, not PGlite serialization:

1. Same owner/same draft simultaneous 0113 claims and different drafts under a
   single remaining estimated-spend budget: at most one paid-planning entry,
   no overspend and correct losing credit handling. Test crash/ambiguous
   acknowledgements and repeated identity, including same generation UUID.
2. Race 0114 cancellation against the worker's preparation-to-submission
   transition; race orphan cancellation against new reservation/claim, and
   race concurrent reserve/refund/settle operations against reconciliation.
   Check lock order, no deadlock, no paid submission after refunded cancellation,
   timestamp fencing and one durable audit/ledger outcome.
3. Race 0112 image completion against a customer asset insert, update and draft
   edit using distinct sessions. Confirm newer customer assets/edits are never
   overwritten, completion is atomic, and uncertain or deadlocked transactions
   do not cause unsafe refund or duplicate calls. Review 0108 video completion
   and 0109/0111 approval races in the same way where relevant.
4. Verify reconciliation of matching provider handles, documented rejection,
   atomic-image cancellation and strictly proven video orphans; test mismatched
   owners, stale timestamps, duplicate handles and legacy/old-worker boundaries.
   Provider evidence is an operator assertion, not verified by SQL. Establish
   worker quiescence and independent provider evidence; age is never evidence.
5. Review conservative provider-spend claims, including monthly rollover,
   legacy generations and separately incurred planning/image cost. Test schema
   permissions with real service/authenticated/anonymous roles and rehearse
   rollback and an old/new worker cutover. Resolve all material findings before
   considering deployment. Never automatically replay historical jobs.

The operational reconciliation procedure, migration permissions, limitations,
rollback and 0109–0114 details are in `docs/marketing-recovery-migrations.md`.
The change set is cumulative relative to the baseline, not a migration or
production rollout instruction.

## Migration SHA-256

```
95d34df243bf164aed452ee793784db6a255a2ec43d9b687769a91b841dcb174  0109_autopilot_media_approval_guard.sql
0c416a1aaabd76b8768c40fbdd6ea8a6e74cc817e7fdde7461554a1ca3350e89  0110_plan_slot_attempts.sql
bbbce7a5622ffe8647a009fc95ac2d3473bb71f281b4d9e246ec81772d7de4d9  0111_plan_channel_opt_outs.sql
426d322e4ba5f989d2b6e5625378f08411d0440333550c01cd4592a2abb611ab  0112_workflow_image_atomic_attachment.sql
202d0ed6678c4d8d843f032e02405dcc3d60d565360d16ceeab88ff093ff881f  0113_video_preparation_claim.sql
44a436781c740f5b89320555a4d7c8d449a848f0aa3a85a874c3a0abb1bff7b0  0114_media_operator_reconciliation.sql
```

## Corrective migrations and preliminary local evidence — NOT final acceptance

```
242fa330b77f032f3046231a284c53ca2a04ae105469c59f3626e95848820707  0115_plan_slot_definite_recovery.sql
eee7f75e0730f17f711eb29a561c6bf5b1122f2c8b6d83195cd6e549db004ad6  0116_video_planning_recovery.sql
```

Permissions, operator evidence, rollback and native concurrency requirements are
in the companion migration runbook. Probe A (with slot-local delay moved into
past as the supplied probe permits): cases 1–5 recover; transport-unknown case
6 stays blocked. Probe B (delay advanced): two planning calls, one video job,
first 40-credit entry refunded, second 40-credit entry **settled**. Existing
video-submission logic settles the accepted job; this is not a literal
`reserved` ledger state as requested and requires independent reconciliation of
the acceptance wording before declaring the probe a pass. No live provider or
customer credit operation was performed. Full-suite comparison and native
multi-connection verification for 0115/0116 remain outstanding.
