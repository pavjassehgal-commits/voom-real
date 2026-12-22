# Marketing recovery migrations (local candidate; not deployed)

These migrations are cumulative and require independent review, isolated
rehearsal and a coordinated application/worker rollout. Do not apply them to a
shared or Production database as part of this work. A schema-only downgrade is
not a safe undo of provider requests, content edits or customer credit activity.

## 0109 — version-fenced Autopilot media approval

The migration adds receipt invalidation and service-only functions to clear a
matching media receipt and approve the exact completed-media draft version.
The approval transaction locks pending actions and the draft, checks the
creation receipt and media provenance, then calls the existing reviewed-post
approval. Browser and anonymous roles cannot execute those functions. Draft
status changes invalidate old receipts. A concurrent customer edit or rejection
wins or makes the version comparison fail; it cannot be approved as if it were
the original work. Migration 0111 replaces the approval function with the same
checks plus a locked Instagram opt-out check.

Rollback requires first stopping all workers that depend on these functions,
then restoring the exact previous function/trigger definitions from the
pre-migration schema in a rehearsed database transaction. Existing approvals,
versions and provider activity are not reversed. Reverting only application
code or dropping a receipt guard while workers run can authorize stale content.

## 0110 — durable plan-slot attempts

The service-only attempt table and RPCs retain submission state, generated
content and rate-limit cooldowns in addition to the existing fenced leases.
Public, anonymous and authenticated roles have no table or RPC access; service
role performs all operations. Owner-row locking serializes cooldown and new
submission decisions, while the lease identity and fence reject stale workers.
An expired lease does not establish provider refusal: unknown submissions remain
held. The scheduled worker selects only due new receipts and does not replay
historical failures.

Rollback requires stopping the resumption worker and all new writers, recording
and resolving all `submitting`, `uncertain`, `retry_wait` and `ready` receipts
without automatically replaying them, and restoring prior function definitions.
Dropping the table prematurely loses the evidence that prevents duplicate paid
requests. Saved content and customer drafts need separate preservation; no
rollback may automatically refund or submit work.

## 0111 — channel defaults and explicit opt-outs

The migration adds a non-null array of social-channel opt-outs. Its backfill
conservatively treats previously unselected social channels as opted out;
new accounts start with no opt-outs. A trigger translates changes to legacy
`preferred_channels` into additions/removals of opt-outs. The owner-scoped
`save_plan_channel_preferences` RPC runs as the authenticated caller, with RLS
and `auth.uid()`; anonymous/public execution is revoked. It compares both old
preference arrays before updating, so cooperating concurrent Settings tabs cannot
silently overwrite a newer choice. The trigger function itself is not callable
by browser roles. The service-only Autopilot approval function holds a shared
business-row lock while checking Instagram opt-out: a committed opt-out before
approval prevents it, while a preference update racing with a transaction that
already holds the lock waits. This does not make all provider submissions or
legacy direct writes atomic with the setting, and does not protect against an
older client deliberately overwriting the legacy array.

Rollback must stop old and new writers/approval workers and first preserve the
current opt-out arrays. Removing the column or trigger loses choices that cannot
be reconstructed from `preferred_channels` alone, including opt-outs of
connected defaults; export and explicitly translate them before a coordinated
application downgrade. Restore the 0109 approval function before dropping the
column, then restore prior preference behavior. Existing scheduled work and
provider calls are not automatically cancelled or reversed. No rollback should
infer consent to re-enable a channel.

## 0112 — atomic workflow image completion

The service-only completion RPC locks the owner draft and generation, checks
the pre-provider content version and previous asset path, and atomically writes
the asset and completed job. A replay after a lost acknowledgement is
idempotent; a later customer replacement is not overwritten. Browser roles
cannot execute it. Concurrent asset writes may block or encounter a database
deadlock and must be retried safely. Unknown completion outcomes remain held;
the RPC does not solve provider/credit reconciliation. Before rollback, stop
new image workers and resolve in-flight and unknown attempts; never drop the
function while new workers depend on it. Storage objects and credit history are
not automatically deleted or refunded.

## 0113 — video preparation and estimated spend (local candidate)

`claim_video_preparation` and `abort_video_preparation` are service-only. The
claim locks the business row and checks the reservation before inserting an
active generation and conservative monthly estimated-spend claim, before paid
planning. The owner lock serializes cooperating new claims; the generation row
prevents a second active attempt for a draft. Claims are deliberately not
released on rejection or cancellation, so the cap may be conservative for the
rest of the month. Older generations without claims are included by estimate;
this is not a provider invoice and does not cap non-video spending. An unknown
claim acknowledgement stays held. A worker must not proceed after its
preparation row is cancelled. This does not establish cross-session behavior of
older application versions; stop old workers in any rollout rehearsal.

Before rollback, stop all new and old video writers and pollers, inventory active
and uncertain attempts, preserve the spend-claim table and ledger, and resolve
only with documented evidence. Restore the prior application and RPC definitions
in a coordinated transaction; do not discard claims or automatically retry or
refund. Never run a schema downgrade while a worker still uses the new RPCs.

## 0114 — evidence-based media reconciliation (local candidate)

`reconcile_media_attempt` is service-only; browser roles cannot execute it or
write its audit table. It serializes with credit operations and video claims,
checks the exact generation `updated_at`, locks the draft/generation/ledger,
and commits the action and its audit record together. Its evidence strings are
operator assertions, **not independent verification**. Only current atomic
workflow images can be cancelled this way. Orphan refunds are restricted to
video; historical or legacy workers may not obey the new claim boundary and
must be stopped and investigated separately. It cannot cancel an already
completed image or authorize a new provider submission. This local candidate
has not yet received multi-connection concurrency acceptance.

### Operator procedure — local rehearsal only; do not apply to shared systems

1. Stop the relevant worker and establish that no old-version worker can resume
   the attempt. Obtain a support ticket with operator identity, owner and
   generation IDs, timestamps, ledger history, storage/attachment history and
   the provider's authoritative request record. Do not use age, a timeout,
   missing logs, or an absent handle as proof of rejection or non-delivery.
2. In a service-role SQL session inspect candidates without changing them:

   ```sql
   select l.owner_user_id, l.generation_id, l.media_type, l.status as credit_status,
          g.draft_id, g.status, g.provider, g.provider_status, g.provider_job_id,
          g.workflow_atomic_attachment, g.updated_at::text as exact_updated_at
   from public.voom_credit_ledger l
   left join public.mara_media_generations g
     on g.owner_user_id=l.owner_user_id and g.id::text=l.generation_id
   where l.status='reserved' and l.media_type in ('image','video')
   order by l.created_at;
   ```

   Cross-check the owner and draft, current asset, ledger and provider records.
   Copy the complete database timestamp with its fractional seconds and time
   zone, without round-tripping through a millisecond-only date object. An
   orphan has no generation row or timestamp. Never put a secret, signed URL,
   token, or sensitive provider payload into the evidence reference.
3. Choose **one** action, and document why it is true in the ticket:
   - `recover_video_handle`: provider confirms this exact accepted video job
     and its provider and handle. The RPC records the handle and settles the
     reservation; polling can resume, but no provider request is replayed.
   - `confirmed_video_rejected`: provider confirms this exact submission was
     definitively rejected and no job or charge was accepted. A transport error
     alone is not confirmation.
   - `cancel_video_preparation`: the worker is stopped and this exact row is
     still `preparing`, with no video submission or handle. Planning/base-image
     provider cost, if any, is separate; this action refunds video credits only.
   - `refund_undelivered_image`: only for `workflow_atomic_attachment=true`,
     after checking delivery and confirming cancellation is appropriate. The RPC
     fences any later atomic attachment. Legacy/non-atomic image jobs require
     manual investigation, not this operation.
   - `refund_orphan_reservation`: video only, with no generation row, and only
     after establishing no old worker can issue a provider request. This is not
     proof for historical or legacy attempts.
4. Execute the following **parameterized** statement in an approved service-role
   environment only after independent review and required operational approval;
   bind the inspected values, not strings assembled into SQL. For an orphan,
   bind NULL as the timestamp; provider and handle are NULL except for handle
   recovery. `operator_ref` identifies the operator, `evidence_ref` is the
   non-secret immutable ticket/evidence reference (12–240 characters).

   ```sql
   select public.reconcile_media_attempt($1::uuid,$2::uuid,$3::timestamptz,
     $4::text,$5::text,$6::text,$7::text,$8::text);
   ```

   A `false`, exception, or lost acknowledgement is **not** permission to retry
   or refund. Read back the exact generation, ledger and audit record and
   independently re-evaluate evidence and timestamp before another decision.
   The audit row is unique per generation. Never automatically replay a job.

Rollback: stop new media writers and reconciliation operators; preserve audit,
ledger, in-flight generation and evidence records, then resolve or explicitly
hold all uncertain cases. Restore compatible application code before removing
RPC/table/column in a rehearsed coordinated downgrade. Dropping the audit or
flag loses safety evidence and does not undo a provider job or credit change.

## 0115 — slot-local definite recovery (unapplied local correction)

SHA-256 `a9d34077d7c02e214dfb5437f31609e983591630cc9d57445ac2c0abea9eebc5`.
Keeps 429 owner-wide cooldown separate from `slot_wait`, bounds definite slot
attempts at three, and never automatically releases an uncertain receipt. The
lease and business row locks fence transitions. The authenticated owner can
explicitly request a reset only for their own active plan's exhausted rows via
the application; the underlying `retry_exhausted_plan_slots` is service-only.

`release_uncertain_plan_slot` is service-only, requires the exact owner, plan,
slot and unrounded database `updated_at`, a non-secret operator reference,
immutable evidence reference and the explicit evidence kind
`provider_confirmed_no_acceptance_or_charge`. It refuses a currently live slot lease and records an audit row in the
same transaction. Before use, establish from provider records that the exact
request was not accepted and did not incur a charge, and that no earlier worker
can still submit. Network timeouts, age, or lease expiry are not evidence. A
false result, error, or lost acknowledgement requires read-back and fresh
reconciliation, never blind retry. The audit table has RLS and service-role
access only; function execution is revoked from PUBLIC, anon and authenticated.
Both audit tables (0115 and 0116) are append-only for the server role: SELECT and
INSERT only, with every default privilege revoked first.

Rollback requires stopping workers and operators, retaining audit/evidence and
inventorying `slot_wait`, `exhausted` and `uncertain` rows. Resolve or explicitly
hold them before restoring pre-0115 functions and constraints; old workers do
not understand new states. Never erase uncertain rows to make rollback succeed.
Native multi-connection race verification and coordinated cutover are required.

## 0116 — refunded video-planning recovery (unapplied local correction)

SHA-256 `64737cd38d7af6c6e00a2c22bd03012b0874b21837388b65311baa8caba3c393`.
Only definite planning failures marked after this migration and confirmed refunded can be retried;
transport/5xx outcomes are not marked, and no historical generation is marked. A 60-second persisted delay and three
failures bound retries. The business lock in the replacement 0113 preparation
claim serializes the budget with the active-job guard. No eligible row may have
a provider handle, an active job or an uploaded asset. New work rechecks mode,
pause, opt-out, entitlement and spend. Marker/check functions are service-role
only, with execution revoked from PUBLIC, anon and authenticated.

Stop new media workers and reconcile/refund state before rollback. Retain ledger,
marker and provider records; restore the exact 0113 `claim_video_preparation`
function and compatible application code before removing 0116 functions and
columns. No rollback authorizes replay or alters an accepted provider job. The
new claims/marker paths require independent native multi-connection testing.

For an uncertain AI planning request, `abort_video_plan_preparation` atomically
holds the generation and refunds only its definitely unsubmitted *video*
reservation; it does not assert that the AI provider made no charge. The
preparation claim refuses all subsequent submissions for that draft, including
explicit customer requests. `release_uncertain_video_plan` is service-only and
requires the exact owner/generation/database timestamp, a named operator,
non-secret evidence reference and `provider_confirmed_no_acceptance_or_charge`.
It writes a unique audit row under owner/draft/generation locks and only enables
a later explicit retry. Do not release based on timeout or absence of a video
job. Preserve this audit table during rollback and rehearse operator/worker
races on native PostgreSQL before acceptance.
