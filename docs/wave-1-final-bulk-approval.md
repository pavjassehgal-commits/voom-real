# Wave 1 Slice 6 — cancellation-safe final bulk approval

Local branch `feature/wave-1-linkedin-setup`, starting at `41543aa9bf16ff4aa40279a4b2d4fd6b2ea9329f`.
Production baseline remains `374fe11230e38855e92c849fc5e469413606652e`.
Blueprint: `/Users/pavjassingh/Downloads/3-final-plan.html`, Plan stage 2's separate **Approve all**.

## Customer flow

The weekly review keeps the words/picture stages and adds **Final approve selected posts**.
Owners individually tick the current complete posts they reviewed. A separate confirmation
lists each included title, caption, reviewed content version and business-local schedule.
Existing visual previews and an Open complete post action remain available. Only selected,
individually eligible Instagram image/reel/story posts enter the final request. Failed previews,
missing review/media/connection, missing or expired schedules, existing queues, withdrawals,
completed posts and native-consent channels are excluded. Maximum 20 posts per request.

The API independently checks each item and reports succeeded, failed or skipped. Existing
Slice 5 durable manifests/receipts suppress duplicate requests, including concurrent submissions
and partial failures. Unknown attempts are verified through read-only status, never replayed.
Final approval costs zero generation credits and invokes no media provider. No new entitlements.
TikTok, YouTube and LinkedIn keep their individual account/consent editors; individual Instagram
approval remains the fallback, including explicitly reviewing a genuinely saved new version.

`approvePostDraft` accepts a narrow weekly-review context and otherwise preserves its existing
call path. It uses the new weekly RPC, then existing Calendar/queue synchronization. Success is
reported only after the publishing queue is verified. A synchronization failure may follow a
saved approval: its result says so, refreshes current state and does not retry it automatically.
A later edit or cancellation may supersede any recorded successful result.

## Root cause and traced paths

- `approve_reviewed_post` (0080) locks sibling MARA decisions, the owned draft and Instagram
  queue, checks the reviewed version/media/schedule and then explicitly rearms cancelled or
  expired unsubmitted queues when origin is `user`. That last transition let the SAME version
  regain publishing authority. Its idempotent approval path could do this while draft status
  was already approved. A client-side eligibility read cannot close that race.
- `/api/posts/[id]` cancel/reject and Studio cancellation call `rejectPostDraft` ->
  `reject_reviewed_post`; 0059 withdraws unclaimed jobs and Calendar mirrors.
- Plan cancellation resets an approved draft to draft, removes its mirror/queue schedule and
  cancels pending proposal cards. 0059 content/media edits also withdraw the old approved version.
- `cancel_instagram_publish_queue_item` and Pause all can cancel a queue while the draft stays
  approved. Authorized schedule-only rescheduling parks the queue in `failed` before sync;
  Pause all can cancel that intermediate NEW schedule version too.
- Cancelled MARA `propose_calendar_item`/`approve_draft` cards carry versioned snapshots even
  when no queue exists. Their cancellations must not be inferred as consent later.
- Native platform approval/dispatch paths are unchanged; no TikTok barriers or cron changes.

## Migration 0085 and transaction boundary

`0085_cancelled_approval_versions.sql` is additive, after 0084. It adds a service-readable,
non-client-readable withdrawal history and a bound approval-version column on the Instagram
queue. Only security-definer triggers write the history; the application service role cannot
update/delete its records. Draft/account deletion retains existing cascade erasure behavior.

Database triggers record rejection, explicit withdrawal, cancelled decision snapshots,
queue cancellations and schedule expiry. Queue versions remain bound to the version they
actually covered, including the approved new version parked by authorized rescheduling.
Editing a post records the OLD approved version, so an explicitly reviewed new version works.
A cancellation of a version fences that version and earlier versions; no metadata save or queue
deletion can erase it. History is backfilled without modifying captions, schedules or queues.
Historical cancelled queues with ambiguous old versions conservatively fence the current
version: recovery requires a real saved change and fresh review after the migration.

The legacy `approve_reviewed_post` retains its signature, grants and all original checks, and
now checks the withdrawal history UNDER the existing draft/queue locks before approving or
rearming anything. The legacy Calendar synchronization RPC also checks this history. Direct
old status/queue writes meet triggers enforcing the same fence. A tightly limited exception
allows ONLY batch-receipt metadata changes on an already-approved row, preserving every other
field; it cannot authorize/rearm publishing and lets mixed requests record skipped outcomes.

Queue cancellation triggers read the owned draft without locking it. Approval takes draft ->
queue locks, then reads history, so queue-first cancellations do not introduce an inverse
queue -> draft lock dependency. Native independent-session verification remains pending.

The new service-only `approve_weekly_reviewed_post` follows the same sibling-action -> draft ->
queue order. Under those locks it validates owner, exact content version, saved words receipt,
structural expected words/script, Instagram kind, publishable complete media with no unresolved
media operation, required schedule, absence of an existing
queue and current connection publishing scope/expiry. It then calls the existing authority.
The server separately recalculates the SHA fingerprint. This also catches script changes that
0059 intentionally does not include in the publishable content version. Existing media,
version, timezone and scheduling checks remain in 0080; the worker retains final authorization
checks before any provider activity.

## Required future cutover / rollback restrictions (not executed)

1. Pass the native concurrency runner and combined Wave 1 browser acceptance before release.
2. Quiesce approval/cancellation/queue writers and drain active publishing workers for schema
   cutover. Apply 0085 AFTER 0084, then deploy the candidate. Applying only the application first
   leaves its withdrawal-history reads/final RPC unavailable; it fails closed.
3. Backfilled fences may cover an already-approved historical version. Inspect affected active
   jobs while writers remain quiesced. Keep them unschedulable and resolve through a new saved
   version and explicit review; never delete a fence or reset a queue as a recovery shortcut.
   An active queued fenced version causes the new claim guard to reject the claim transaction,
   which can block other items in that claim batch. Clear this cutover gate before resuming workers.
4. The exact known compatible old app is Production `374fe112…` (Wave 0, 0080/0083/0084 authority).
   A rollback to that application must RETAIN 0085. Older Wave 0 error handlers may show a generic
   failure for the new refusal code; they still fail closed. Do not run the 0080 schema rollback, rerun an
   older migration definition over the guard, disable triggers or restore broad table grants.
   Pre-Wave-0 writers that lack reviewed-version authority are not supported by this cutover;
   drain/disable their endpoints and workers rather than claiming the migration fixes every old
   content writer. Arbitrary privileged SQL/DDL is outside application-writer protection.
5. Already provider-submitted work cannot be recalled by a database guard. Preserve provider
   identities and reconcile it through the existing worker; do not resubmit it. No hosted
   migration, preflight query or publishing action was performed during this task.

Read-only identification query for the FUTURE quiesced cutover (do not execute hosted here):

```sql
select d.id, d.content_version, d.status, q.status as queue_status,
       q.claimed_at, q.container_id, q.instagram_media_id
from public.mara_drafts d
left join public.instagram_publish_queue q on q.draft_id=d.id and q.owner_user_id=d.owner_user_id
where d.status='approved' and exists (
  select 1 from public.post_approval_revocations r
  where r.draft_id=d.id and r.owner_user_id=d.owner_user_id and r.content_version>=d.content_version
);
```

## Validation

Focused coverage includes SQL backfill/reproduction, legacy/direct writer fencing, rejection,
queue deletion, expired versions, pending decisions, reschedule/Pause handoff, fresh-version
recovery, permission/expiry checks, stale version/fingerprint/script, missing media, ownership,
exact final UI confirmation, native-channel exclusions, partial failures and duplicate requests.
The default service integration executes real approval -> Calendar -> queue -> durable receipt
against isolated embedded PostgreSQL and confirms a client-recreated replay submits no new job.

**Results: 91 focused tests passed, 0 failed. TypeScript passed; targeted lint had 0 errors and 0 warnings.**
A final focused action/component rerun also passed after the error-message mapping change. Broad application/browser/database suites are not
repeated. Embedded PostgreSQL tests do NOT establish independent-session concurrency safety.

Native PostgreSQL 17.6 startup was attempted once in a NEW `/tmp/voom-wave1-slice6-pg.*` cluster,
using the already-installed binary only. macOS sandbox `shmget` returned EPERM. An unsandboxed
request was rejected by approval policy; no existing database was opened and no native scenario
ran. The prepared runner has nine independent-session scenarios with observed lock barriers.
Run from this worktree in a normal local terminal, with no application/credential environment:

```sh
env -i PATH=/usr/bin:/bin /bin/bash scripts/wave1/run-final-approval-native.sh /usr/local/bin/node /Users/pavjassingh/Documents/voom-e1-pg/node_modules/@embedded-postgres/darwin-arm64/native/bin /Users/pavjassingh/Documents/voom-e1-pg/node_modules/pg
```

The helper initializes a FRESH mode-0700 temporary cluster, listens ONLY on a Unix socket (no
TCP), creates a NEW synthetic database, applies the exact starting candidate's migrations and
0085, runs only the nine guard scenarios, stops that new server and retains its logs. It never
loads dotenv, hosted credentials/URLs or provider services. Installed binaries are reused;
no E1 database or source is used/changed. JavaScript and shell syntax checks pass. Native
results and browser acceptance are release blockers, not substituted by mocks or WASM results.
