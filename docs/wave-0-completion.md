# Wave 0 completion — local candidate

Baseline: `f588ec15164b08ce866f9fc662842602da3909fe`.
Branch: `fix/wave-0-user-flow`; follows initial checkpoint `b014c299e06d7f65cc52e6796d1111e578dee528`.
This report supersedes the acceptance claims in the initial checkpoint report.

## Corrections and evidence

| Requirement | Implementation | Regression evidence |
| --- | --- | --- |
| Exact schedules | `editor-schedule.ts` enumerates the surrounding timezone offsets and checks the local round trip. `schedule-guard.ts` accepts the original saved instant and still enforces expiration. Post editor, Plan server reschedule, Create schedule and approval edit preserve it. Plan min-date uses the business timezone. | `wave0-editor-acceptance`: actual manual Post save preserves seconds/milliseconds and the later New York fallback occurrence; invalid spring-forward and Lord Howe half-hour inputs fail; unchanged expired input stays blocked. Existing editor, TikTok and scheduling tests remain. |
| Repeated local hours | An unchanged saved input retains its exact occurrence. A new ambiguous input fails with an explicit “occurs twice” message and asks the owner to choose outside the repeated hour. No automatic first/second occurrence selection. | Shared guard tests cover the refusal and unchanged occurrence. This intentionally does not add a first/second-occurrence picker. |
| LinkedIn business time | `LinkedInWorkspace` uses the business timezone to prefill and convert local inputs. Consent, saved-text requirement, reviewed version, recipient profile and server eligibility stay intact. | Actual component approval payload tests run with UTC and Los Angeles device clocks and a Dubai business; 14:30 business time sends 10:30Z. |
| Plan attention | `plan-attention-read.ts` uses the existing owner-marked `/api/voom/workflow?view=badges` GET. It applies snapshot and shared attention counts together, assigns generations before reads, aborts superseded reads, has a 15-second timeout and does not let passive polls abort active reads. RSC props and old mutation/poll payloads trigger a fresh read instead of being applied. Owner changes dispose the previous reader; page keys reset local state. | Real Plan component tests cover changed props, overlapping requests, owner switching, read failure/retry and partial Replenish. Reader tests cover timeout, late resolution, wrong owner and passive reads. No dependence on React transition/refresh completion. |
| Home/sidebar/bell freshness | Existing `voom:data-changed` signals refresh the active server projection through Topbar with a bounded leading/trailing coalescer. Badge reads reject pre-mutation results and old owners. Notification content refreshes on changes, rejects late/wrong-owner results and shows unknown/error rather than zero. | Account/cache and notification component tests. Attention identity, category precedence and approval-versus-problem definitions are unchanged; the Approvals badge is the approvals subset, not the bell's approvals-plus-problems total. |
| Account-safe Plan build | The server compares the optional expected-owner header against the authenticated owner before rate limiting or workflow work. It never uses the header to select an owner. Existing draft mutations still load the authenticated owner's draft IDs. | `wave0-boundaries` executes the real route with synthetic auth, checks mismatch rejection before any work and verifies the matching-owner path reaches the existing rate gate. |
| TikTok manual video | `TikTokVideoUpload` posts a private MP4 through the existing ingestion route, validates selection, blocks duplicate pending requests, and requires a saved-draft read after an ambiguous outcome. The social editor retains unsaved text, renders the saved video and can renew its private preview. `getSocialDraft` signs only an owned, owner-prefixed asset path. | Real ingestion/service/RPC tests in isolated PGlite cover attach → save caption → reopen → signed preview, exact bytes, wrong owner, invalid/truncated/non-MP4/oversize files, replacement revocation, provider-owned rejection, missing RPC, privileges, idempotence and transactional failure rollback. Upload component tests cover pending duplicates, recovery and retained typing. No providers or hosted storage are called. |
| Social approval and Close | Existing save-with-explicit-approval behavior for YouTube and dirty refusal for Instagram are preserved. Close uses modal dismissal; TikTok inner-sheet Close returns to its editor. | Persisted probes check exact caption/version payloads and retained text on failed/stale saves. The actual JSX open expressions from Create, Plan, Calendar, Approvals, Library and content detail are executed, then the real social editor header is closed in loading/loaded/error states. These are controlled handler integration tests, not browser-page claims. |
| Approved caption regeneration | Regeneration continues to make no title/content write and keeps in-flight editor text. A changed visual still needs fresh approval through existing safeguards. | Explicit approved-copy fake-provider regression plus existing concurrent-caption and pending-typing tests. |

## Migration and cutover

`supabase/migrations/0083_tiktok_manual_video_attachment.sql` adds only
`attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint)`.
All local branch allocations and worktree migration files were checked: 0081/0082
are reserved for paused E1; no other 0083 allocation was found.

The function locks the owned draft then its TikTok queue row, refuses claimed,
provider-owned or published work and active/ambiguous generation, verifies the
expected version and owned bounded MP4 path, clears old TikTok consent/approval,
links bytes and cancels only unclaimed work in one transaction. Existing approval,
claim and publishing functions are not replaced. Same-byte retries do not mutate.
Only service_role receives EXECUTE. Without the function the app fails closed.

Apply 0083 to a separately authorized isolated database before the new upload UI.
No 0081/0082 dependency exists and neither migration is included here.
Rollback: `supabase/rollbacks/0083_tiktok_manual_video_attachment.sql` removes
only the new RPC; deploy the preceding app first. Existing assets/drafts remain.
No migration has been applied to any hosted environment.

Manual uploads use a **4 MiB MP4 cap**, below the existing multipart host limit;
this does not raise storage/provider limits or add a large-video/TUS feature.
Creator duration, preview, privacy, disclosures and explicit consent are still
checked by the existing TikTok review/dispatch path. Uploading never approves,
enqueues, calls AI or publishes.

## Validation

Recovered final local validation on 1 December 2026; this is not release approval.

- Existing final full-suite log `/tmp/voom-wave0-complete-final.tap`: **2,868 tests, 2,794 passed, 32 failed, 42 skipped**. Untouched baseline log `/tmp/voom-wave0-complete-baseline.tap`: **2,762 tests, 2,688 passed, 32 failed, 42 skipped**. All 32 failure names and recorded failure type/error/code/operator fields match; no candidate-only failures. No candidate file was newer than the final full-suite log at recovery. The full suite was not repeated.
- Existing focused checks `/tmp/voom-wave0-complete-checks.tap`: **376 passed, 0 failed**. DST/editor checks `/tmp/voom-wave0-dst-final.tap`: **96 passed, 0 failed**; these overlap the focused/full evidence and are not additional unique tests.
- Existing `/tmp/voom-wave0-complete-typecheck.log` records successful route type generation and no TypeScript errors. `/tmp/voom-wave0-complete-eslint.log` records **0 errors, 16 existing warnings**.
- Recovery reran only `node --test tests/wave0-boundaries.test.mjs`: **2 passed, 0 failed**, and `git diff --check`: passed. Existing implementation and tests were preserved. The recovered patch contains 53 intended files: runtime corrections, new regression coverage/shared harness, migration 0083 and rollback, migration-manifest/source-guard updates and project documentation.
- The clean baseline checkout remains `f588ec15164b08ce866f9fc662842602da3909fe`; the clean paused E1 checkout remains `b006f46eb816efc9931b60c65c05d5e96f9298c0`. No push, merge, deployment, hosted migration or provider operation was performed during recovery. The prior report records 0083 as unapplied; recovery did not query a hosted migration ledger, so its live status is not independently verified.

The shared editor test harness was extracted without removing its existing tests.
Eleven migration-manifest tests were extended to include only 0083; checks that
0080 remains applied, exact allowed filenames and all schema/data assertions stay.
Source guards were updated for original-instant validation, fresh reads instead
of stale response application and the compare-only owner header. The isolated
TikTok route test is required to mock auth/storage and reject all external HTTP.
`wave0-boundaries` checks all previous migration bytes, publishing workers/queues,
cron, billing/email implementation and social approval function remain unchanged.

## Remaining verification gates

- Headless browser startup failed even for a blank loopback diagnostic:
  `RenderedSurfaceUnavailable: browser exited early (null)`. No successful live
  browser acceptance result is claimed.
- No local `psql`, `pg_ctl`, Docker or Postgres.app/Homebrew PostgreSQL installation
  was found. PGlite runs real PostgreSQL SQL/transactions but does not establish
  independent-session concurrency. Before staging promotion, run claim/attachment
  and approve/attachment races with two sessions in an isolated PostgreSQL job.
- Independent review must inspect migration lock ordering, mixed deployment,
  rollback and the small page-local Plan reader. Do not deploy on this report.
- Protected staging must exercise all six Close entry points, typed social approval
  and failed saves, business/device mismatch and DST refusal/unchanged folds,
  delayed Plan and badge responses, owner switch/sign-out with editors open, and
  TikTok attach/save/reopen/playback/recovery. Use synthetic accounts; no publishing
  or paid generation is needed.
- Paused email E1 remains unresolved and outside this release. Release B and
  Production are unchanged. This is customer-flow stabilization, not a full
  email-safety or interface redesign release.

## 1 December — targeted TikTok synchronization correction after ddf1b18

The independent audit found that an approval could save, then lose its approval
to a manual attachment, then resume its separate Calendar and queue writes.
That recreated scheduled records for a now-unapproved draft. It established
inconsistent records, not unauthorized publication.

The approval service now passes its saved/rescheduled content version to the
service-only `sync_approved_tiktok_draft` function in migration 0084. Under the
owner-scoped draft lock and then the queue lock, the function checks approved
status, exact current/approved versions and schedule. It commits Calendar and
the existing queue upsert together, or writes neither. Revoked/rejected/stale
approval, provider ownership and cancelled Autopilot work fail closed. A fresh
explicit approval of a replaced video can still schedule the same queue row.
No approval is created by the synchronization function. Existing migrations,
approval/attachment/claim/worker RPCs and provider code remain unchanged.
Eleven existing migration-manifest tests add 0084 to their allocation pins;
the TikTok test bridge and TikTok/social source guards follow the new RPC into
the existing upsert. The boundary guard compares the unchanged approval-decision
and write section byte-for-byte, permitting only returned-version capture; it
still compares native cancellation and YouTube synchronization byte-for-byte.

Actual local validation:

- New `wave0-tiktok-sync-race.test.mjs`: **11 passed** in the final race-only
  run (`/tmp/voom-wave0-sync-final-race.tap`). Real service handlers and
  repository SQL execute on PGlite, with a deterministic barrier immediately
  after the saved approval. Both orderings cover existing/absent queue rows and
  Calendar consistency. Additional probes cover cancellation/fresh reapproval,
  stale versions, owner/schedule mismatch, provider ownership, paused-work
  preservation, owner rescheduling, missing migration, atomic rollback and RPC
  privileges/rollback/reapply.
- Against the exact `ddf1b18` service loaded read-only from Git, both
  attachment-first probes **fail as expected**, recreating Calendar. Source was
  substituted only by a temporary test loader; no checkout files were replaced.
  Evidence: `/tmp/voom-wave0-sync-before.tap`.
- Requested focused run: **154 tests, 153 passed, 0 failed, 1 skipped**:
  `wave0-tiktok-sync-race`, `wave0-tiktok-manual`, `tiktok-provider`,
  `tiktok-publishing-compliance`, `native-approval-review`, `approval-integrity`
  and `approval-pause-reschedule`. The existing skip requires unavailable Git
  history with a `main` branch. Evidence: `/tmp/voom-wave0-sync-final.tap`.
  That run includes the original 9 race probes; the final race-only run adds
  reschedule and missing-migration probes. Across both runs, **155 distinct
  tests passed, 1 skipped, no failures remain**.
- Relevant source/boundary checks: `wave0-boundaries` **2 passed** and the named
  `multi-social-core` social-drafts execution-boundary probe **1 passed**.
  Evidence: `/tmp/voom-wave0-sync-{boundaries,social-boundary}.tap`. Including
  these, **158 distinct tests passed, 1 skipped** across the final checks.
- `npm run typecheck`: passed; `/tmp/voom-wave0-sync-final-typecheck.log`.
  `git diff --check`: passed. The full suite was not repeated; the recovery's
  existing baseline comparison above remains the full-suite evidence. Lint and
  live browser checks were not run for this targeted task.
- No local PostgreSQL server/client or Docker executable was found. These are
  embedded PostgreSQL service/SQL ordering tests, **not independent-session
  concurrency or proof of lock behavior**. No provider or external HTTP calls
  are permitted in the new probes.

Remaining staging gates: independent review; real PostgreSQL attachment/sync
and claim races using independent sessions and barriers; existing browser QA.
0084 is prepared with a capability-only rollback in `supabase/rollbacks/`, and
has not been applied hosted. On a separately authorized staging cutover, apply
0083/0084 before the corrected app and drain old application handlers: older
code can still bypass the new synchronization function. Rolling back to the
preceding application restores the reported race; retain staging restrictions
and review that rollback before using it. Production, paused E1 and Release B
were not modified. Nothing was pushed, merged, deployed or published.

## 1 December — final same-version consent correction after 186b449

The previous synchronization guard checked content version but consumed settings
from an earlier confirmation. Comment/interaction/disclosure consent changes do
not necessarily change that version, allowing delayed A to overwrite queue
settings after B saved and synchronized its newer confirmation. The worker
correctly blocked publication, but the mismatched queue stranded confirmed work.

Unapplied 0084 is amended in place; its function signature, service-only grants
and rollback stay unchanged. The service includes its original full confirmation
in the JSON payload. Under the draft lock, SQL compares it to persisted consent
(including fingerprint, settings and confirmation time/identity) and validates
the queue fields against those stored settings. Any mismatch returns false before
Calendar or queue writes. No new consent is inferred from a later database read;
no-token callers fail closed. Explicit null consent retains the existing
undeclared-work behavior. Version/schedule checks, atomic mirrors, tenant scope,
0083, existing approvals/claims and worker publishing safeguards are unchanged.

Validation actually run:

- Before correction, the 9 new targeted probes on the original `186b449` runtime
  and SQL produced 2 expected normal-order passes and 7 expected failures,
  including both reverse-order and both newer-saved/not-yet-synchronized cases.
  Evidence: `/tmp/voom-wave0-consent-before.tap`.
- Final focused run: **147 tests, 146 passed, 0 failed, 1 existing skip**:
  `wave0-tiktok-sync-race`, `wave0-tiktok-manual`, `tiktok-provider`,
  `tiktok-publishing-compliance`, `native-approval-review`, `wave0-boundaries`.
  All 20 synchronization probes pass, including same-version confirmations in
  both orderings, existing/absent rows, unchanged mirrors on stale attempts,
  equal-fingerprint/different confirmation times, field/token mismatch,
  replacement/revocation, provider ownership, cancellation, rollback and grants.
  A new real-worker/fake-provider test rejects stale queue comment settings
  without creator-info, publish-init or upload calls. The skip is the existing
  missing-`main`-history check. Evidence: `/tmp/voom-wave0-consent-focused.tap`.
- TypeScript (`npm run typecheck`) and whitespace (`git diff --check`) pass.
  TypeScript log: `/tmp/voom-wave0-consent-typecheck.log`. Full-suite baseline
  results above are reused; no full suite, lint or live browser was rerun.

PGlite probes demonstrate service/SQL operation ordering, not independent-session
PostgreSQL concurrency. That concurrency gate, independent review, protected
browser QA and separately authorized 0083/0084 staging cutover remain open.
0084 was not applied hosted. No other migration or provider implementation was
changed; Production, E1 and Release B were not modified. Local commit only.

## Wave 0 final local acceptance — 2 December 2026

Finalization commit on `fix/wave-0-user-flow`, parent `8a2295a94eb0284cfe285c87302e7083575c239c`. The final SHA is `git rev-parse HEAD` after this local commit.

- Browser acceptance: **31/31 PASS**, verified from `/tmp/voom-wave0-browser-L0eZcb/report.json`; exact report preserved in `docs/evidence/wave0-browser-acceptance.json`. Zero CSP violations, external requests, unexpected requests or browser JavaScript errors. Real Chrome components/media run against isolated synthetic APIs, auth and navigation; this is not live Next/Supabase staging integration.
- Native PostgreSQL 17.6: **12/12 PASS with independent sessions**, user-confirmed evidence reused. Not rerun or independently re-executed during finalization. SQL runner remains pinned to historical candidate `8a2295a` and refuses other HEADs; no SQL changes are in this finalization.
- Application correction: unchanged pure asset helpers moved to `assets-client.ts`; VoomProvider imports that dependency-free module. The existing schema/cleanBrandAssets remain unchanged. Three new boundary/CSP regressions and three existing selected asset regressions passed; TypeScript, syntax, whitespace and browser preparation passed in the targeted correction turns. Full-suite baseline comparison is reused.
- Harness: retain strict CSP/external blocking and unexpected-request rejection; correct only empty YouTube upload status and TikTok input readiness. Consent-reset, stale response, renewed review and exact version checks remain. Finalization changes only candidate metadata/source pinning so the browser runner also works after committing; it verifies the three tested application blob hashes plus unchanged baseline application/migration/helper sources.
- Remaining gates: independent review of the final source; separately authorized protected-staging migration 0083 then 0084 with rollback/reapplication/grant checks; live Next/auth/storage/API integration acceptance using isolated accounts and blocked providers; explicit release approval before any Production cutover. No Production, E1, Release B, provider publishing, push, merge, deployment or hosted write was performed.

This section supersedes the historical pending-browser/concurrency notes below. No browser, PostgreSQL or full-suite rerun during finalization.
