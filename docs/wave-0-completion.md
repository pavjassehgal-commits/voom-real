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
