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
