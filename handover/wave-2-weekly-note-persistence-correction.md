# Wave 2.0 — Weekly-note persistence correction

Local branch: `feature/wave-2-plan-weekly-note`.
Starts at approved proposal `f64a4ca8cfb91d2794cc4bfce1da70e1d29c51d4`.
Production baseline remains `fc9cf6534f3154ee3514f9d3dffb0b9ba6cbcd4c`.
The user explicitly approved LOCAL implementation/testing and the final local commit.
No hosted migration, deployment, push, paid generation or publishing was authorized/performed.

## Implemented

Migration **0086_atomic_plan_weekly_note.sql** adds exactly one function:

`public.save_plan_weekly_note(uuid, uuid, date, text, text) -> jsonb`

It runs as its caller (SECURITY INVOKER) with a fixed search path. PUBLIC, anon
and authenticated have no EXECUTE grant; only service_role receives one. The
existing authenticated route supplies the owner ID. A shared lock pins that
owner's business/timezone; an exclusive Plan row lock selects only the matching
owner, business ID, Plan ID and active status. Foreign/missing/superseded Plans
return not_found without exposing notes. This does not make service credentials
an end-user identity: the existing server authentication/owner-header boundary
remains essential and unchanged.

After lock acquisition, database time determines the current Monday in the
business timezone, falling back to Asia/Dubai for blank/invalid named zones.
A stale/future supplied week is refused. JavaScript validation/trim is retained;
SQL also enforces 800 UTF-16 units, counting supplementary characters as two,
and uses the ECMAScript whitespace set. Malformed retained state fails closed.

The function compares the latest saved note with the previous note supplied by
the caller. Different stale text conflicts; the same desired value succeeds as
an idempotent retry, preserving the accepted text-based conflict semantics.
It merges ONLY weeklyNotes into the latest locked JSON, retaining exactly the
current and immediately previous business Mondays, and preserving unrelated
metadata. Successful idempotent saves also prune old history. SQL errors roll
back both note edits and pruning. No table/column/trigger/RLS changes are made.

The application replaces the old whole-JSON PATCH/CAS loop with a bounded POST
RPC. No summary/history enters the request URL or RPC body. Missing RPC, SQL
error, wrong owner/week/result, conflict and malformed state fail closed; there
is no unsafe fallback. Save-before-first-Build reuses the existing empty header
creation; whitespace-only saves with no Plan remain no-ops. Header creation is
still a separate safe step: a subsequent RPC error may leave an empty header,
but never a partly saved note, generated content, approval or credit charge.
UI, onboarding explicit-note precedence, saved-note generation scoping and
weeklyNoteWeek fencing are unchanged.

Existing 0085 migration bytes and all existing public function definitions are
unchanged. Six legacy migration-order assertions were updated to the new tail;
no unrelated feature test logic was changed.

## Focused validation results

**24 tests pass, 0 fail, 0 skip.** No broad suites were run.

| Checks | Result |
|---|---|
| Existing weekly-note service/API/onboarding/MARA tests, now executing the RPC SQL through PGlite | 8/8 PASS |
| New actual SQL/migration, roles, retention, stale snapshots, Unicode, rollback and protected-row tests | 8/8 PASS |
| Actual installed Supabase SDK serialization and fail-closed transport checks | 2/2 PASS |
| Only six affected migration-order checks, selected by exact name patterns | 6/6 PASS |
| `npm run typecheck` | PASS |
| Targeted ESLint for changed application/test/runner JS and TS | PASS, no warnings |
| Native runner JS and shell syntax | PASS |

SQL tests use real PostgreSQL through PGlite (WASM), with the repository's actual
migrations applied unchanged through 0086. They verify:

- 520 historical weeks prune to two, including idempotent saves; 30 successive
  edits remain bounded and preserve the previous business week and nested metadata.
- Competing requests from one prior note have one winner/one conflict; same-note
  retries are safe. **PGlite serializes transactions: this is not evidence of
  independent native-session lock waiting.**
- Actual anon/authenticated role invocations are denied; service_role invocation
  succeeds. PUBLIC has no execute ACL. Foreign owners/Plans and inconsistent
  business linkage are refused. The scaffold mirrors Supabase's pre-existing
  service_role business-table privileges; 0086 does not broaden table grants.
- First header creation, edit, clearing, blank note, JS/SQL week fencing, invalid
  timezone fallback, malformed retained state, 800/801 ASCII and 400/401 emoji.
- Injected SQL trigger failure and explicit transaction rollback preserve the
  old note and unpruned history, with a safe retry afterward.
- Every pre-existing public function definition matches before/after 0086.
- Seeded real drafts, word reviews, approval versions, cancellation/revocation
  records, media assets, credits, queues and every other public table's rows are
  unchanged after note save/edit/clear. Only the target Plan's source_summary and
  ordinary updated_at are allowed to change; other Plan fields/rows are unchanged.

Transport evidence is the actual Supabase client calling the actual save service,
with intercepted fetch: **67 URL bytes, no query string, 976 body bytes** for the
same note/previous-note pair with 2, 52 or 520 weeks of legacy history and large
unrelated metadata. This is client serialization evidence, **not real HTTP/server
acceptance**. All error cases use the same bounded call and no PATCH fallback.

## Native PostgreSQL / real PostgREST status

A fresh native PostgreSQL 17.6 cluster was attempted using the existing binaries.
Its bootstrap failed before a server started:

`FATAL: could not create shared memory segment: Operation not permitted`

`Failed system call was shmget(...)`

Disposable log: `/tmp/voom-weekly-note-pg.ldrN4z/init.log`.
No existing cluster or hosted database was contacted. Native multi-session tests
were **not run**. Real PostgREST HTTP was **not achieved**: native PostgreSQL could
not start and no local PostgREST binary was found. No bypass/elevation, staging
migration or deployment was attempted.

Prepared, syntax-checked local runners:

- `scripts/wave2/run-weekly-note-native.sh`: fresh Unix-socket-only cluster,
  no dotenv, TCP database target, existing credentials or pre-existing database.
- `scripts/wave2/weekly-note-concurrency.mjs`: validates the disposable target,
  applies real migrations, records 0086's hash and verifies five independent-session
  races with observed lock waits: conflicting saves, same-note retry, unrelated
  metadata, rollback/waiter success, and foreign-owner refusal while a Plan is locked.
- `scripts/wave2/weekly-note-postgrest.mjs`: optional real local PostgREST process,
  ephemeral in-memory signing material, dynamically allocated loopback port and
  the same verified disposable database. Checks anonymous/authenticated denial,
  service save/edit/clear, competing/stale/foreign requests, large-history pruning
  and SQL failure rollback. Standalone PostgREST uses /rpc; SDK tests separately
  verify Supabase's /rest/v1/rpc gateway prefix. This runner has **not been executed**.

In a normal local terminal that permits PostgreSQL shared memory:

```sh
env -i PATH=/usr/bin:/bin /bin/bash scripts/wave2/run-weekly-note-native.sh /usr/local/bin/node /Users/pavjassingh/Documents/voom-e1-pg/node_modules/@embedded-postgres/darwin-arm64/native/bin /Users/pavjassingh/Documents/voom-e1-pg/node_modules/pg
```

Optionally add the absolute path to an already installed official PostgREST binary
as argument four. Without it the runner explicitly reports HTTP NOT RUN. No
installation or hosted access is performed by these runners.

## Readiness and cutover

No confirmed P0/P1/P2 implementation defect remains from the focused local checks.
The unbounded-URL/history issue is corrected locally. The candidate is ready to
**enter isolated staging validation**, after separate authorization for hosted SQL
and deployment. Native independent-session and real PostgREST evidence remain
open acceptance gates; do not describe the candidate as fully staging-accepted or
Production-ready. Those checks can be completed in the verified disposable local
runner or an explicitly authorized isolated staging environment.

Before app cutover, apply additive 0086 after 0085 and verify schema cache/function
availability plus the existing service_role base table grants. Then deploy the
exact accepted app candidate with providers/publishing kept isolated. A missing
function fails closed. Production baseline app can coexist with the additive
function. Keep 0085 unchanged and installed; do not roll the application back to
the unbounded a0aabd9 writer. Leaving the additive function installed is harmless
if rolling back to the Production baseline without weekly notes.

The deferred starter-credit, YouTube setup and unified-editor decisions remain
unimplemented. No browser rerun is claimed or needed for this SQL/transport-only
correction; prior 1440/375 component evidence is reused, without claiming hosted QA.
