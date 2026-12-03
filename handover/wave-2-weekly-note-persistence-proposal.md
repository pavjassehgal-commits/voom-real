# Wave 2.0 — Atomic weekly-note persistence proposal

Status: **Approved and implemented locally in migration 0086; this is the historical proposal.**
See [the correction report](wave-2-weekly-note-persistence-correction.md) for current
results and remaining native/PostgREST validation gates. Candidate a0aabd9 is superseded.
Baseline: `fc9cf6534f3154ee3514f9d3dffb0b9ba6cbcd4c`.
Reviewed candidate: `a0aabd9df1d784dd95787aea180428834cdef2c7`.
Branch: `feature/wave-2-plan-weekly-note`.

## Finding and measured request shape

`savePlanWeeklyNote` sends the entire prior source_summary in a PostgREST URL
filter and writes an ever-growing weeklyNotes map. Confirmed with the actual
installed Supabase client and real service method, using an intercepted fetch
transport and dummy credentials. No HTTP request was sent.

| Stored weeks, 800 ASCII characters each | Current PATCH URL bytes | Current PATCH body bytes |
|---|---:|---:|
| 2 | 1,978 | 939 |
| 52 | 43,378 | 41,739 |
| 520 | 430,882 | 423,627 |

The proposed Supabase RPC (database function) call serializes as:

- Method/path: `POST /rest/v1/rpc/save_plan_weekly_note`.
- No query string or source_summary filter.
- JSON body fields: `p_owner_user_id`, `p_plan_id`, `p_week`, `p_note`, `p_previous_note`.
- Measured URL: 67 bytes at the dummy test host, independent of history size.
- Body: 1,764 bytes for two 800-character ASCII notes and the IDs/week. Unicode
  and JSON escaping change body size, still bounded by the two validated notes.

These are serialization measurements, not assertions about a particular hosted
proxy's exact URL limit or proof that the proposed function already exists.

## Why a migration is needed

There is no existing database function that atomically patches Plan notes.
An ordinary PostgREST PATCH replaces the JSON column; checking only this week's
note or an application-managed note token cannot detect an unrelated metadata
write between read and update. It could replace that newer metadata with an old
client snapshot. A hash cannot be filtered server-side without adding a database
expression/function or column.

The existing updated_at trigger uses now(), which is a transaction-start timestamp,
not a strictly increasing version. An isolated PGlite reproduction using the real
trigger definition demonstrates a legal same-transaction write sequence where a
stale timestamp still matches and an intervening metadata change is lost. Separate
transactions can also share timestamp precision; no uniqueness invariant is defined.
The same-transaction reproduction demonstrates the missing invariant; it does not
claim that two normal PostgREST requests share a transaction. A timestamp-only
filter would be a weaker concurrency contract than the existing full-value check.

A bounded database function avoids both problems without a new table, column,
version-counter trigger, or broad change to existing Plan writers.

## Smallest proposed additive migration

Add **one new service-only function**, `public.save_plan_weekly_note`.
Do not create it, apply SQL, or change application writers until this proposal is
approved. Migration number **0086 is the next local number only**, not a reserved
cross-track number; verify availability across active work before assigning it.

Proposed signature:

`save_plan_weekly_note(p_owner_user_id uuid, p_plan_id uuid, p_week date, p_note text, p_previous_note text) -> jsonb`

Permissions and scope:

- SECURITY INVOKER with a fixed search_path and qualified application tables.
- Revoke EXECUTE from PUBLIC, anon and authenticated; grant it only to service_role.
  It adds no client database access. Existing route session and X-VOOM-Owner checks
  remain, and the server supplies the authenticated owner ID, never an owner from
  the request body.
- No existing table, trigger, RLS policy or publishing/billing function changes.
- Function outcomes contain only the caller's owner/week/note and a small status;
  they do not return all source_summary metadata or another owner's existence.

Atomic operation to implement after approval:

1. Validate required arguments and note limits. Keep the application's existing
   800-JavaScript-character validation and trim/whitespace normalization unchanged;
   add database argument validation as defense in depth. Pass only normalized
   note/previous-note strings, without silently substituting an empty value for
   invalid JSON or a database error.
2. Read/lock the authenticated owner's business timezone consistently, then lock
   the requested active marketing_plans row by BOTH owner and plan ID. Revalidate
   account/business ownership. Missing/superseded/foreign rows return a non-saving
   result. Define a consistent business-then-plan lock order.
3. After acquiring the locks, derive the current Monday in that business timezone
   from the database clock. Preserve the accountTimezone fallback policy. Refuse
   p_week if it differs; use the current clock after lock waits so a request that
   crosses Monday cannot save into the old week.
4. Read the latest locked source_summary. Require weeklyNotes, if present, to be
   an object; validate retained values rather than interpreting malformed data as
   empty. Read the current note using existing no-note/empty semantics.
5. Keep the existing text-based stale-tab contract: if the desired note already
   equals the saved note, treat it as idempotent success. Otherwise, if previous
   note differs from the saved note, return conflict with no writes. Concurrent
   different saves from the same prior value therefore have one winner; a repeat
   of the same desired value remains safely retryable.
6. Rebuild ONLY weeklyNotes, retaining exactly the current business Monday and
   the immediately previous business Monday (current minus seven local dates).
   Keep the previous week's value if present, set/clear the current value, and
   remove older history. Do this on successful idempotent saves too, so unchanged
   notes do not bypass pruning. Empty current notes remain no-note semantically.
7. Merge that bounded map into the LATEST locked JSON, preserving every unrelated
   source_summary key/value. Update only source_summary (plus the existing
   automatic updated_at timestamp). Commit note, conflict check and retention as
   one transaction. No content, approval, credits, media or workflow operations.

Concurrent unrelated writers are serialized by the Plan row lock. The function
merges against their latest committed metadata, rather than a caller snapshot.
Writers that later replace whole JSON still need their own concurrency protection;
this proposal does not give an unconditional external writer protection against
its own stale replacement. The current candidate's full-JSON CAS would conflict
and reread after the function changes the summary.

## Narrow application follow-up after approval

- `weekly-note-service.ts`: keep account/week validation and existing first-Build
  header creation; replace only the JSON read/modify/CAS loop with this RPC and
  map its saved/conflict/week-changed/missing/error outcomes to the current UX.
- No fallback to the old writer if the function is unavailable. Fail closed.
- Preserve empty-before-first-Build as a no-op. A nonempty note still creates the
  existing empty header, then calls the function; a creation race reuses the
  unique active Plan. Do not rewrite existing plan/cadence fields for note edits.
- Keep `weeklyNoteWeek`, onboarding precedence, generation scoping, and all UI code
  unchanged. No additional AI/provider call.
- No bulk cleanup/backfill is required: each successful save prunes that account's
  existing history atomically. Accounts with no further writes do not keep growing.
  Pruning removes old note history only; it never touches posts or other metadata.
- Apply the approved additive function before any future app cutover. Do not roll
  the app back to the unbounded a0aabd9 writer; Production's baseline has no weekly
  note writer. Deployment and hosted application of SQL need separate authorization.

## Required regressions after approval

- Repeated saves across many business weeks retain at most the two specified keys;
  previous/current notes survive, old weeks expire, and idempotent saves prune too.
- Save before first Build, edit, clear, whitespace and Monday rollover still work.
- Two independent saves of different notes from the same base produce one winner
  and one conflict; duplicate same-note requests succeed without duplicate effects.
- Concurrent unrelated metadata writes survive; foreign owners/plan IDs cannot read
  or change another account's data; missing/malformed data fails closed.
- 800/801 characters, Unicode, and week fencing match current behavior.
- Real Supabase client capture proves constant URL/path and bounded POST arguments,
  even with large legacy history and unrelated source_summary metadata.
- Disposable real PostgREST: save/edit/clear/stale-conflict and concurrent-save check,
  including permissions/schema-cache availability. No paid provider or publishing.

## Work completed in this proposal commit

- 3/3 diagnostic tests pass in `tests/wave-2-weekly-note-postgrest-audit.test.mjs`:
  current-writer URL/history growth, proposed SDK RPC request serialization, and
  the timestamp-token counterexample using the existing trigger definition.
- Targeted lint is checked for that diagnostic test. No broad QA suite is rerun;
  application TypeScript/UI files are unchanged.
- These tests characterize the problem and proposed transport. They do NOT prove
  bounded persistence or concurrency of an implemented RPC; those regressions wait
  for implementation approval and must replace/supersede the current-writer audit.
- **Real PostgREST verification: not achieved.** No local postgrest/docker/psql
  executable is available on the task PATH. PGlite is not a PostgREST server.
  No hosted write or staging deployment was attempted while migration approval is
  pending, and no credentials were requested or printed.
- No SQL migration file, database function, application correction, hosted change,
  GitHub push or deployment is included. Candidate a0aabd9 remains blocked for staging.

Reproduce the diagnostics:

```sh
node --test tests/wave-2-weekly-note-postgrest-audit.test.mjs
npx eslint tests/wave-2-weekly-note-postgrest-audit.test.mjs
```

Approval requested: the single additive service-only database function described
above and its narrow application/test wiring. This is the stop required by the
user's requirement 9; approval to implement is distinct from hosted SQL/deployment.
