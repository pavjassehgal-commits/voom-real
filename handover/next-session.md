## PostOnce restricted Production pilot preparation — 16 December 2026

The publishing-disabled `b906f5ac` release is live as `dpl_EPiaMMbBzVa5oLuY6e8bNUjbomqP`, with 0103/0104 installed, both stops engaged, no PostOnce env/cron/send. Immediate app rollback is `dpl_FHiZmHRBPJA8iPECR88KUGeDCiPn`. Do not repeat S5/S6 posts or Phase B uploads.

Local-only changes now refuse PostOnce Duet/Stitch ON at customer confirmation and at the pilot sender, and restrict status/connect/callback/post-sheet access to the business allowlist. The original approval/version/consent fingerprint and 0103 send grant remain mandatory. No Production changes or send in this task. Read `docs/postonce-restricted-production-pilot-20261216.md` for the controlled sequence, exact authorization wording, and open business/draft identifiers. The mixed interaction path remains deferred. Do not treat this uncommitted local source as deployed.

---

## Admin release continuation — 13 December 2026

Migration 0093 is installed only in isolated staging. Real service PostgREST acceptance PASS
with original four synthetic fixtures; no reinstallation/new users on recovery. The API run
assigned one fake fixture Max and another 50 credits, reserving 40 without any provider call.
This isolated-test exception should have been clarified against the user's no-grants wording.
No real customer or Production change occurred. Automatic approval review rejected the final
native form Save (five credits to synthetic fixture ending 389d); it was NOT performed. Do not
retry by SQL/API or delete records. Exact pending form/request is in the UI-review evidence.
An explicit user exception is needed for that one test. Form is preserved in Chrome.

Local source now integrates accepted Google Connect 7d8e414. Preserve its code, flags, 0094,
quarantine and all later Production 0101 security corrections. Current live deployment/config
must be reverified before release; Vercel API returns 403 Not authorized in this session.
No production build/deployment is claimed. Read docs/admin-billing-operations.md and existing
API/initial-checkpoint evidence. Installer/recovery commands must not be blindly rerun after
completed API activity. Native 10/10 and completed Auth proofs/suites are not to be repeated.

---

## Admin release resumption — 6 December 2026

User authorized functionality release, forbidding real account upgrades and credit grants.
Original SQL 0093 unchanged; PostgreSQL 17.6 independent-session acceptance 10/10 PASS in the
user Terminal. Screenshot checksum matches exact migration. Combined source merges deployed
Google commit 206f1e601fef66b6299b2e49bde01955a53f4418, archive checksum verified against its
accepted deployment evidence. Three Google runtime files byte-identical. 51 focused tests PASS;
typecheck PASS. Local build blocked by shared node_modules root; webpack fallback blocked by
Google Fonts network. Execution-session DNS fails, normal user Terminal API connectivity works.
Next run `python3 scripts/admin-billing/hosted-acceptance.py` from clean committed source. This
only writes isolated staging and uses fresh synthetic fixtures. Real native Table Editor check,
protected application build, final Production preflight, 0093 and app rollout still pending.
No hosted or Production writes in this resumption. Read docs/admin-billing-operations.md first.

---

## Admin plan/credit functionality — 6 December 2026 (local only)

New isolated branch `codex/admin-plan-credit-grants`, application source base
`0d3a54ca605843fd77791e276fa390ff5ad0f105` (accepted local Wave 2.4 source; serving Production
SHA not reverified for this task). No unrelated uncommitted work or Google/Memory source copied.
Supabase Table Editor controls and service-only RPC are prepared in migration 0093; nothing
installed or granted on hosted projects. Supabase Auth Users cannot host custom project buttons.

Admin controls support plan-only, credits-only and combined operations, immutable receipts,
request-key retries and expected-plan conflicts. Nonexpiring gifts fund explicit images/videos
on Free without enabling modes or automatic media; monthly/starter funding remains separate.
No credentials, hooks, account confirmation, queues, approvals or providers are changed.
Operator/release/rollback instructions: `docs/admin-billing-operations.md`.

Checks: core 57 pass /0 fail /4 intentional skips (20 new admin cases); migration-order 6/6;
TypeScript pass; lint 0 errors/14 inherited warnings. Full final 2964 pass /214 fail /47 skip,
with the exact same failing names in the clean source comparison (66 files). No hosted user
journey, production build or native two-session PostgreSQL evidence claimed.

Next: independent review, native two-session PostgreSQL + safe protected Supabase/PostgREST
acceptance, then separately authorized migration-first rollout. Do not apply migration or issue
real grants before the dependent application is deployed. No push, merge, deployment or hosted
write is authorized by this task. No individual account, including the earlier requested mailbox,
was upgraded. Identify the local commit with `git log -1` on this branch.

---

---

## QA-PLAN-001 — owner confirmed; local one-line correction verified, 12 December 2026

Based on exact deployed staging b93f6010ad5660b0ce89dd2726cf1eb79810c07e. Pav confirmed the
three One-off posts panels/two stuck loaders. Root cause: OneOffPlanPosts and WeeklyReview
shared the same sibling React key. The new section now uses `one-off:${ownerId}`; this is
the only runtime edit. No data/auth/approval/slot/weekly-bulk/PostOnce/migration changes.

New integrated full Plan fixture reproduces the old failure and passes all nine scenarios in
real Chrome after the fix, repeated after reload. Targeted Node: 37 PASS, 0 FAIL, 3 SKIP;
TypeScript, production Webpack build and changed-file lint pass. One separate pre-existing
partial-Replenish attention-harness failure was reproduced on unchanged b93f601. Full suite
is not claimed green and was not rerun. Exact logs/limits: docs/qa-plan-001-correction.md and
docs/evidence/qa-plan-001/results.json.

User explicitly requested implementation and a corrected local commit SHA; this authorizes
that local Git step without a second plan approval. No push, deployment or promotion. The
live staging alias still serves b93f601 and retains the confirmed defect until a separately
authorized corrected release. Keep emergency stop engaged and all test history intact.
Next: authorize exact corrected staging candidate, deploy staging only, then Pav hard-reloads
Plan and confirms one resolved section / same Draft · Unscheduled row / 0 dated planned posts.
Owner reacceptance remains NOT TESTED; QA-BRAND-001 and QA-UX-001 remain open.

---

## Staging variant independently checked — 12 December 2026, local only

This branch is the Track A patch applied directly to deployed staging source f51b237.
It excludes all later PostOnce Production-integration changes. Integration source commit:
f8fe0a7a4cb9d66053664c284daa0848331cf666. Staging targeted 190 PASS / 0 FAIL / 17 SKIP;
TypeScript, production build and changed-file lint pass. Full lint has 15 existing warnings,
0 errors. Exact evidence: docs/evidence/track-a-completion-staging.json. No hosted actions.
All staging migrations, PostOnce integration/stop/single-send source, auth and workflow
writers remain byte-identical to f51b237. Manual acceptance remains NOT TESTED.

---

## Track A two-requirement completion candidate — 12 December 2026, local only

Owner requested isolated implementation, regression checks and exact local commit; this
supersedes the general no-agent-git/second-plan-confirmation rules for this task. Integration
baseline: 3a8519145b54ebd401a6070e3e7939c9b0e44f55 (contains audited Production and staging).
Staging baseline: f51b23758104d036b3e87a53413fa187f750df3c. Identify candidate SHAs from the
local branches `feature/track-a-completion` and `feature/track-a-completion-staging`.

Implemented the common discovery switch and read-only one-off Plan section. Details, exact
UX, test evidence, baseline failures, migration compatibility and acceptance checklist are in
`docs/track-a-completion.md` and `docs/evidence/track-a-completion.json`.

No new migration; every existing migration and PostOnce/auth/approval/workflow writer file
is unchanged relative to its candidate baseline. Do not apply 0099/0100 merely because they
exist in the integration baseline. The staging candidate must contain only this Track A patch
above f51b237; this preserves its single-send configuration and historical publishing records.

Targeted checks are automated evidence, not Pav's manual acceptance. Chromium launch is
unavailable here; do not mark browser cases passed. QA-BRAND-001 and QA-UX-001 remain open.
No generation, credits, external provider test, hosted write, stop change, deployment, push or
Production action was performed. Emergency stop remains untouched. Review, separately
authorized isolated staging deployment and Pav's manual acceptance are next; no Track B work.

The original repository's Git metadata is sandbox read-only. Worktrees use an isolated local
Git clone at `/tmp/voom-track-a-completion-source`, sharing only read-only original objects.
A Git bundle is preserved alongside the worktrees for importing the commits into the existing
repository; it requires the already present source/staging baselines.

---

## Google Connect — accepted release pinned locally, 8 December 2026

The owner explicitly authorized this local release commit, superseding the general no-agent-commit rule for this action only. Identify the exact SHA with `git log -1`. Base is 206f1e601fef66b6299b2e49bde01955a53f4418. Includes Connect API/UI, independent OIDC proof, one-use service-only approval RPC, migration 0094 future password-first protection, expiry/stale-session guard, browser timer correction and NextRequest type correction. No push, deployment or hosted writes.

Reuse 52 + 26 passing checks, two timer regressions, type/lint and real sandbox ownership/approval/same-UUID sign-in acceptance. Sandbox gate closed, no duplicate user. No suites rerun for pinning. Permanent summary: docs/releases/google-connect-acceptance-status.md. Local sandbox evidence/runner/trust-removal notes preserved outside this release worktree in sibling google-connect-local-records-20261208. Historical handover below is preserved.

Next: separately authorize migration 0094, https://voom.today JavaScript origin on the dedicated Production Sign-In client and a pinned protected unpromoted Production-origin candidate. Verify exact source metadata, settings/permissions and current B8XuTzJP6wf2CSP7jwbiR9GEerbg rollback before any promotion request. Keep existing Google Login/provider/gate, individually scoped approvals, quarantine and disarmed controlled window. No blanket approvals. Full sandbox onboarding rebuild is unnecessary; separately authorized owner-account workspace acceptance remains before broad availability. Details: docs/releases/google-self-service-connect.md.

---

## Google release baseline corrected to accepted Wave 2.4 — 5 December 2026

DO NOT DEPLOY stale Google candidate 9f8cf70d6c4d7a8161bfb1efdb1e9c98a6f0941d. Correct baseline is owner-recorded accepted Production 0d3a54ca605843fd77791e276fa390ff5ad0f105, resolved in the separate root Git repository and locally imported into this repository. Isolated branch release/google-controlled-wave24-20261205 starts directly at that commit. Wave 0–2.4 application, YouTube and all 77 baseline migration files are preserved byte-for-byte. Nine Google wiring files already equal tested f57f561, so there are no runtime application changes. Only exact tested SQL/receipt/evidence and release documents are added; this note is the sole existing-file edit.

Integration source/hash/ancestry checks PASS; reuse 17 hosted and 41 local passes, no suites replayed. 0091 is already installed: DO NOT REAPPLY. Wrapper remains unnumbered/disarmed and uninstalled; Google disabled and oauth_open=false. No deployment/Production/account/YouTube changes. Protected deployment prerequisites and exact archive-based --prod --skip-domain command: handover/google-wave24-release.md. Evidence: docs/evidence/google-wave24-integration-20261205.json. Verify protection and current retained rollback reference before separately authorized deployment; current task stops at commit/instructions.

## Wave 2 final Billing display correction — 3 December 2026 (local only)

On `integration/wave-2-starter-youtube`, based on exact
`a3b5415208837e3ad96e2c5d75c4db1cf6531918`; Production baseline remains
`c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`. Identify the new local SHA with
`git log -1`. User explicitly requested local correction, checks, commit and stop.

Billing now uses the existing credit summary and existing pure mode permission
helper through `components/voom/settings/BillingModes.tsx`. Matching eligible Free
accounts see “Modes: Manual, Assisted” and a note: Assisted drafts for approval;
the one-time starter gift covers up to three owner-requested images in total; no
monthly credits, AI video, automatic paid media or Autopilot. Legacy Free stays
“Modes: Manual”; Pro/Max lists are unchanged. Eligibility does not depend on the
remaining image balance, and absent/mismatched eligibility never enables the label.
No permission, plan, pricing, credit, server enforcement or migration code changed.

10/10 focused tests passed (five actual display/Settings wiring checks and five
existing client/server-boundary/authorization/migration checks). Targeted ESLint
has zero ESLint warnings/errors. The normal actual Next.js production Webpack
build completed exit 0 with dummy public Supabase build settings, no font fixture
or application stubs. Separate `npm run typecheck` passed with exit 0. No broad suites or database tests rerun. No browser or hosted test of
this new correction was performed. Migration 0087 retains its accepted SHA-256
`a6c10fe697b2e003902c9a70f599ffaa91b6029c9c0923e2cd0f1e0831b44cee`.

Logs: `/tmp/voom-wave2-billing-{focused,lint,typecheck,build}.log`.
Earlier untracked browser acceptance reports in docs/evidence were preserved and
excluded from this correction commit. They describe a3b5415, not this new SHA.
No Production/staging changes, provider calls, credit mutations, publishing,
deployment, migration application or GitHub push. Reserved 0088–0090 and Creative
Director work untouched. Stop after local commit/report.

## Wave 2 build boundary fixed locally — 3 December 2026

On `integration/wave-2-starter-youtube`, starting at 9e750daeeb35f3b5e386fb1f8cc3bfbe4f3f2796.
The earlier verification missed a P0: Settings imported server-only starter billing
through automation-safety. Pure effectiveAutomationMode now lives in a separate
browser-safe module; Settings imports it directly. The server module retains a
compatibility re-export, is explicitly server-only, and its enforcement functions
are unchanged. No funding, YouTube or migration behavior changed.

43 focused checks and zero-warning targeted lint pass. Actual Next production
Webpack build completes with exit 0 using only a local font-fetch fixture and dummy
public build settings; the ordinary font fetch is DNS-blocked (ENOTFOUND). No
application/module/config stubs. Migration 0087 is byte-identical. Claude's reported
native PostgreSQL 7/7 and real GoTrue/PostgREST 45/45 staging results are reused,
not rerun locally. Ready for Claude to rebuild normally and resume protected-browser
acceptance; local browser acceptance remains unclaimed.

Exact commit: use `git log -1` after this local commit. Full evidence/limitations:
`handover/wave-2-build-boundary-fix.md`. No hosted writes/deployment, push, provider
calls, credit mutations or new migrations. User requested local commit and stop.

## Combined Wave 2 candidate — local integration complete, 3 December 2026

Branch `integration/wave-2-starter-youtube`, worktree `.worktrees/wave-2-starter-youtube`.
Created from exact Production c1d17d41a475e3c5c95a9e21c4d5f00383b523fe, combining
exact accepted f559fd9225e62e2681fa0dd58a51b83a0e020fed and
51341f871158c8c983853f2fad39d421b52bce04. Source trees were verified clean.
Both source commits remain ancestors. Identify the final integration SHA with
`git log -1`. No source branch/main, hosted environment or GitHub remote changed.

Both documentation histories and fixture flags were retained; setup/mutations
application changes compose without dropping starter defaults/provenance or
YouTube history/resume. Migration 0087 is byte-identical, no 0088–0090. Four new
actual-SQL/application integration checks plus 90 focused regressions pass (94
total); TypeScript and zero-warning changed-file lint pass. Browser fixtures
compiled but both listeners failed with listen EPERM. No functional integration
P0/P1/P2 confirmed from runnable tests. Candidate is ready for independently
verified isolated staging after separate authorization; browser, native-session
races and real GoTrue/PostgREST remain explicit acceptance gates.

Full report, changed-file manifest and commands: `handover/wave-2-integration.md`.
No provider/payment/email/publishing calls, push, migration application or deployment
to Production/staging. User requested local commit and stop; do not begin editor
or Creative Director work or perform hosted operations.

## Wave 2.1 starter credits — local implementation complete, 3 December 2026

Branch `feature/wave-2-1-starter-credits`, isolated worktree
`.worktrees/wave-2-1-starter-credits`, from exact Production `c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`.
Approved design at `a22fa1a0` implemented by this commit. Migration 0087 adds the
new-auth receipt, nonexpiring gift attribution and atomic funding, plus scoped
Free Assisted initialization. No hosted migration, deployment or push.

76/76 focused tests and 6/6 migration checks pass; TypeScript and changed-file lint
pass. Native PostgreSQL initialization fails with shmget EPERM; isolated browser
listener fails with listen EPERM. Actual SDK POST serialization is verified,
not real PostgREST HTTP or GoTrue integration. Independent-session runner and
mock-only browser test are checked in. These need isolated acceptance before
release. See `handover/wave-2-1-starter-credits.md` for commands, exact behavior,
evidence and cutover/rollback limitations. No P0/P1/P2 functional defect confirmed;
unverified host acceptance must not be reported as passed.

User asked to commit locally and stop. Do not push or perform staging/Production
work without separate authorization. YouTube/editor/email/Creative Director work
remains outside this slice.

## Wave 2.2 YouTube onboarding visibility — local candidate, 3 December 2026

Branch `feature/wave-2-2-youtube-onboarding`, worktree
`.worktrees/wave-2-2-youtube-onboarding`, based directly on exact Production
`c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`, independently of Wave 2.1.
Fresh setup keeps the three blueprint channels; prior owned YouTube selections or
connection history reveal the legacy option without selecting it automatically.
YouTube-only resume is valid. No saved records were migrated/filtered and no
OAuth/publishing/navigation code changed. No migration, push or hosted change.

37 focused checks pass (32 setup/legacy, four selected YouTube regressions and one
navigation check); TypeScript and changed-file lint pass. Browser fixture compiled
but local listener failed with `listen EPERM`; desktop/375px interactions are still
unverified. See `handover/wave-2-2-youtube-onboarding.md` for behavior, files, commands
and integration risks. Do not claim browser acceptance or run hosted work without
separate authorization. Preserve Wave 2.1 changes when later combining its shared
setup/mutations/docs files; Track B paths and reserved 0088–0090 are untouched.

User requested local commit and stop. Identify this candidate with `git log -1`.

## Wave 0 Studio cancelled-approval correction — 2 December 2026 (local only)

On `fix/wave-0-staging-followup`, based on `384ca6defca08814a76d66cade8f53b9cafe9562`.
Studio now derives cancelled Instagram approval from the existing saved rejected
status. Readiness fails with an explanation; Preview shows Approval cancelled
and blocks continuation to scheduling. Schedule shows the same state, makes no
claim that the post will go live, disables scheduling and guards the handler.
Editing and saving remain available, without sending a status reset. No SQL,
API, queue, publishing or approval-version behavior changed.

Focused validation: **14 passed, 0 failed, 1 browser test opt-in skipped** via
`node --test tests/studio-cancelled-approval.test.mjs tests/redesign-batch-2.test.mjs`.
Coverage includes actual page markup and Schedule handlers for rejected, draft
and approved records, direct cancelled-handler refusal even with stale readiness
props, retained save access and unchanged versioned save/approve behavior.
Browser fixture bundle parses; TypeScript, changed-file ESLint and whitespace
checks pass. Logs: `/tmp/voom-studio-cancelled-focused.log` and
`/tmp/voom-studio-cancelled-typecheck.log`.

Real-browser acceptance was attempted once and blocked before browser launch by
`listen EPERM: operation not permitted 127.0.0.1`; no browser scenarios ran.
Run the smallest Studio browser check locally from this worktree:
```sh
VOOM_RUN_STUDIO_BROWSER=1 node --test --test-name-pattern='Studio real browser' tests/studio-cancelled-approval.test.mjs
```
It covers cancelled save/reload/navigation and normal draft/approved scheduling
using real components and synthetic local APIs only. Hosted acceptance for this
new correction remains pending. Earlier Wave 0 evidence is reused, not rerun.
No push, deploy, migration, hosted write or Production change.
Identify this correction's commit with `git log -1` on this branch.

## Wave 0 final editor recovery — 2 December 2026 (local only)

Recovered the existing three-file uncommitted patch on
`fix/wave-0-staging-followup` at `069fd657805ca5bb7bdb24d5f35dcce2888d97bf`.
No implementation was repeated. Media upload/removal retains unsaved fields,
including typing during the request, while saved version authority and explicit
save/review/approval remain intact. Rejected/cancelled Instagram posts show
"Approval cancelled", disable approval and explain creating a new post, matching
migration 0080. Regression tests cover success, refusal, network failure, retry,
explicit saves, stale approval refusal and cancellation across save/reopen.

Reused saved validation: `/tmp/voom-final-editor-regressions.log` **37/37 PASS**;
`/tmp/voom-final-editor-typecheck.log` PASS; browser fixture bundle parse PASS in
`/tmp/voom-final-editor-browser.log`. Browser acceptance remains unverified:
Chrome failed before launch in the previous session. No suites or browser checks
were rerun during recovery; fresh `git diff --check` passed.

Exact focused browser command (run from this worktree):
```sh
VOOM_RUN_FOLLOWUP_BROWSER=1 VOOM_EDITOR_BROWSER_ONLY=1 node --test tests/wave0-staging-followup.browser.test.mjs
```

Local commit only; no push, merge, deployment or hosted database changes.
Production, E1 and Release B were not touched. Identify the recovery commit with
`git log -1` on this branch.

## Wave 0 staging P2 follow-up — 2 December 2026 (local only)

Branch `fix/wave-0-staging-followup` is isolated from candidate
`e2e089c398bc71957117fcdae1845384f1cc6a16`; identify its exact final local commit
with `git rev-parse fix/wave-0-staging-followup`.

- Reproduced both P2s before correction: cancellation did not refetch the queue;
  an independent tab received no server sign-out notification. Refused cancellation
  already preserved Scheduled state.
- Fixed cancellation with the existing successful-mutation change event. Fixed
  sign-out with a successful server result followed by an owner-scoped browser
  broadcast, reusing account-boundary clearing and full navigation. Failed sign-out
  neither broadcasts nor navigates and offers a retry. No server authorization,
  approval, scheduling, publishing or SQL changes.
- Focused component/auth regressions: **28/28 PASS** (`tests/calendar-request-state.test.mjs`
  and `tests/wave0-attention-account.test.mjs`), including real Node BroadcastChannel
  transport between independent endpoints, wrong-owner rejection and listener cleanup.
  Output: `/tmp/voom-followup-focused.log`.
- `npm run typecheck`: PASS using existing local dependencies; focused ESLint:
  0 errors, 1 pre-existing PostEditorModal navigation warning. Browser bundle
  preparation: 1/1 PASS. Whitespace checked before commit.
- Real Chrome execution attempted once: browser process exited before launch
  (`Failed to launch the browser process: Code: null`, empty stderr). No browser
  acceptance cases ran. The isolated opt-in check remains available:
  `VOOM_RUN_FOLLOWUP_BROWSER=1 node --test tests/wave0-staging-followup.browser.test.mjs`
  from this worktree. It blocks external requests, uses synthetic local APIs and
  strict CSP without unsafe-eval, and checks cancellation success/refusal plus
  successful/failed sign-out across two tabs without returning focus.
- Reuse candidate's existing 31/31 browser and 12/12 PostgreSQL evidence as baseline
  only; neither suite nor staging DB tests rerun. Remaining gates: execute the new
  focused browser check, review this follow-up and separately authorize protected
  staging deployment/rechecks of these two flows. Prior provider-dependent TikTok
  integration limitations remain; no release approval is implied.
- No hosted access or settings changed. Staging jobs 1–3 and Auth email suppression
  were left untouched; their state was not re-queried. No push, deploy, merge or
  Production/E1/Release B change. Original worktree's uncommitted evidence preserved.

## Wave 0 final local acceptance — 2 December 2026

Finalization commit on `fix/wave-0-user-flow`, parent `8a2295a94eb0284cfe285c87302e7083575c239c`. The final SHA is `git rev-parse HEAD` after this local commit.

- Browser acceptance: **31/31 PASS**, verified from `/tmp/voom-wave0-browser-L0eZcb/report.json`; exact report preserved in `docs/evidence/wave0-browser-acceptance.json`. Zero CSP violations, external requests, unexpected requests or browser JavaScript errors. Real Chrome components/media run against isolated synthetic APIs, auth and navigation; this is not live Next/Supabase staging integration.
- Native PostgreSQL 17.6: **12/12 PASS with independent sessions**, user-confirmed evidence reused. Not rerun or independently re-executed during finalization. SQL runner remains pinned to historical candidate `8a2295a` and refuses other HEADs; no SQL changes are in this finalization.
- Application correction: unchanged pure asset helpers moved to `assets-client.ts`; VoomProvider imports that dependency-free module. The existing schema/cleanBrandAssets remain unchanged. Three new boundary/CSP regressions and three existing selected asset regressions passed; TypeScript, syntax, whitespace and browser preparation passed in the targeted correction turns. Full-suite baseline comparison is reused.
- Harness: retain strict CSP/external blocking and unexpected-request rejection; correct only empty YouTube upload status and TikTok input readiness. Consent-reset, stale response, renewed review and exact version checks remain. Finalization changes only candidate metadata/source pinning so the browser runner also works after committing; it verifies the three tested application blob hashes plus unchanged baseline application/migration/helper sources.
- Remaining gates: independent review of the final source; separately authorized protected-staging migration 0083 then 0084 with rollback/reapplication/grant checks; live Next/auth/storage/API integration acceptance using isolated accounts and blocked providers; explicit release approval before any Production cutover. No Production, E1, Release B, provider publishing, push, merge, deployment or hosted write was performed.

This section supersedes the historical pending-browser/concurrency notes below. No browser, PostgreSQL or full-suite rerun during finalization.

## Wave 0 final browser case readiness correction — 2 December 2026

User's `/tmp/voom-wave0-browser-lTUM0Q/report.json`: 30/31 PASS; final consent case failed at upload helper's missing-element assertion before any upload or consent request. Modal shell is visible before asynchronous draft controls. Harness upload now waits for an enabled TikTok input, with a delayed-readiness preparation regression. Consent assertions remain; additionally require the first request's changed Comment setting and no automatic confirmation on reopening. No application change. Focused readiness/fixture/CSP bundle preparation, syntax and whitespace passed; actual browser cases not rerun here. Rerun the same clean-environment 31-case launcher. No full suite or hosted operation.

## Wave 0 browser case 20 fixture correction — 2 December 2026

`/tmp/voom-wave0-browser-oCFYe9/report.json` reports one unexpected bodyless GET to `/api/posts/33333333-3333-4333-8333-333333333333/video-upload`; no external requests or CSP violations. Source initiator is the YouTubeVideoUpload mount effect calling uploadStatus. The report omitted runtime initiator/origin details. Added only the synthetic YouTube draft's empty upload-session GET response (`upload:null`, existing default effective maxBytes), plus future unexpected-request URL/body/initiator diagnostics. Other upload methods, IDs, channels and query operations still fail closed. Focused fixture contract and negative cases, CSP bundle/fixture preparation, syntax and whitespace passed. Browser cases were not rerun here; existing first-19 PASS evidence is retained. No application/approval change, full suite or hosted operation in this correction.

## Wave 0 Zod client CSP correction — 2 December 2026 (local only)

Uncommitted correction on candidate `8a2295a`: `VoomProvider` now imports unchanged pure asset helpers from `lib/brand/assets-client.ts`; `assets.ts` retains its original schema/cleanBrandAssets and re-exports helpers. The 31-case QA client graph no longer includes Zod. New focused CSP/boundary tests: 3 passed; existing selected asset path/validation/editing tests: 3 passed. QA `--check` passes. These are preparation checks, not browser PASS evidence. Actual 31 Chrome cases still need the clean-environment Terminal launcher. CSP/network blocking remain unchanged. No full suite, provider activity, hosted writes, push, merge or deployment.

## Wave 0 final consent correction — 1 December 2026 (local only)

Targeted correction after `186b449`: amend unapplied 0084 in place; no new
migration or function signature. Synchronization compares the original full
confirmation and its queue settings against persisted consent under the draft
lock. A stale same-content-version confirmation fails before either mirror.
Focused run: 146 passed, 0 failed, 1 existing history-dependent skip (147 tests),
including all 20 sync-race probes and worker rejection of stale comment settings.
TypeScript and whitespace pass. Full-suite evidence is reused, not rerun.
See `docs/wave-0-completion.md` for exact evidence and remaining staging gates.
No hosted writes, push, merge, deployment or provider/paid-AI activity. Production,
E1 and Release B remain untouched. Identify the local commit with `git log -1`.

## Wave 0 acceptance corrections — 30 November 2026 (local only)

Latest update, 1 December: the post-recovery P2 TikTok synchronization race has
a targeted local correction after `ddf1b18`. Migration 0084 and rollback are
prepared only. Approved Calendar/queue mirrors now commit under the draft lock
after verifying the saved content version and schedule. Final focused run:
153 passed, 0 failed, 1 existing history-dependent skip (154 tests). TypeScript
and whitespace pass; full-suite baseline comparison is reused, not rerun.
The exact recovered service fails both attachment-first regression probes;
the corrected service passes all 11 new probes (final race-only run, overlapping
the focused run). Three relevant boundary probes also pass; total final distinct
checks: 158 passed, 1 existing skip. PostgreSQL independent-session
concurrency, browser QA and independent review/cutover remain open gates.
No push, merge, deploy, hosted migration, provider call or paid AI usage.
Identify the targeted local commit with `git log -1` on `fix/wave-0-user-flow`.

Continue only on `fix/wave-0-user-flow`. See `docs/wave-0-completion.md` for
scheduling/DST policy, Plan read ordering, manual TikTok ingestion and validation.
Migration 0083 is prepared locally with rollback; **not applied to hosted data**.
0081/0082 remain reserved for paused E1 and are not part of Wave 0.
Independent review, isolated two-session PostgreSQL races and protected browser
QA remain release gates. No push, PR, deployment or hosted writes authorized.

## Wave 0 — 30 November 2026 (local only)

User-flow stabilization is the active priority; content quality is next. Email E1 development/staging is paused.
Candidate: `fix/wave-0-user-flow`, from Production `f588ec15164b08ce866f9fc662842602da3909fe`.
See `docs/wave-0-user-flow.md` for confirmed defects, selective Phase 1A reuse, tests and staging gates.
No Production, E1, Release B, hosted database, provider publishing or paid AI operation is authorized.

## Isolated Job A Release A — 29 November 2026

Worktree `job-a-phase-1b-release-a`, branch `fix/job-a-phase-1b-release-a`,
based on exact Production `29c367c9aebeca4821ddcdd116a095a4571e9a59`, no upstream.
The four requested feature cherry-picks survived the Mac power loss. The only
conflict was the workflow route; it uses the previously reviewed semantic union.
The remaining patch extracts only Approvals identity/category consistency and
repairs Calendar windowed test fixtures. See `docs/job-a-release-a.md` for full
provenance, validation, exclusions and the protected-staging checklist.

Production navigation/prefetch, editor mutation handlers and refresh callbacks
are preserved. There is no new router-refresh controller, cross-tab sync, Plan
loader/endpoint, mobile drawer refactor, migration, publishing or E1 change.
The integration branch remains separate and must not be used as Release A.

Validation: 63 focused and 119 approval-safety tests passed; TypeScript passed;
lint has 0 errors/16 existing warnings; whitespace passed. Full candidate:
2688 passed/32 failed/42 skipped (2762 tests), versus exact Production:
2625 passed/32 failed/42 skipped (2699 tests). Every failure name and error
summary matches; no candidate-only failures. Two Calendar browser cases were
skipped because local Chromium could not launch; protected staging QA is still
required. See the release report for the minimum checklist and all changed files.
Logs are under ignored `.next/release-a-validation/`, which survives reboots.
No hosted environments have been changed; this task authorizes local work only.

## Brand asset retention — design gate, 27 November 2026

Reviewed runtime remains `37ff1bf42874beca243a4a5db0c7968c108003d9` on the same isolated
Brand Kit branch. The user reports independent staging and real PostgreSQL validation passed;
this task did not repeat hosted testing. Retention implementation stopped under the user's
explicit substantial-architecture-change condition. No cleanup worker, runtime edits or migration
were introduced. The smallest complete design is `docs/brand-asset-retention-design.md`.

Required before implementation: upload inventory and leases, database-enforced reference/deletion
fencing across every writer, immutable tombstones, email-copy lineage and an explicit deletion
manifest that survives account metadata cascades. Verify Storage upload settlement and the manual
account-deletion integration. Historical references intentionally retain removed images. Physical
cleanup remains deferred; indefinite abandoned-upload retention is still unresolved.

Checks of unchanged runtime: focused 37/37; full 2625 pass /32 fail /42 skip. Fresh baseline
failed-file rerun reproduces 31 failures; the remaining browser-cleanup timing failure also
appeared in prior baseline evidence (details in the design). TypeScript passes; lint 0 errors/16
existing warnings. No tests of a new collector are claimed, because none was implemented.

Only design/decision/handover documentation changed; local commit is identifiable with `git log -1`.
No push, merge, deployment, hosted access or object deletion. No Memory or other worktree edits.
Next: review the coordinated lifecycle design and scope before implementing/applying any migration.

---

## Brand Kit independent-review corrections — 27 November 2026 (local only)

Same isolated branch `codex/brand-kit-reliability-1f619f2`; corrections follow reviewed
`b16aa866a0f4220fba962a828c1999aa5a35ca4c`, preserving Production source base
`1f619f2e79773570169f8d5a3e7390a8835c9d00`. Physical Brand Kit storage deletion is deferred
to protect historical/in-flight saves; saved-version references are verified, never inferred from
a failed pre-read. Required business read failures are retryable. Nonempty kits block legacy
Reel fallback before writes/AI because it cannot enforce arbitrary saved rules. Local polling
timeouts still work during outages. Workflow errors and history unavailable states are accurate.

Validation: focused 320/320; full 2625 pass /32 fail /42 skip. Exact same 32 failure
names reproduced on clean unchanged Production source. TypeScript passes; lint 0 errors/16
existing warnings. No live browser, provider or real multi-session PostgreSQL testing.

See `docs/brand-kit-reliability-review-corrections.md` for exact files, evidence, conservative
trade-offs and known bypasses. Next: independent review, then separately authorized isolated
validation. No new migration is needed or applied. No push, deployment, hosted/customer
operation or provider call; no Memory or other working tree changed. Use `git log -1 --format=%H`
to identify the local correction commit. Older notes below describe historical candidates only.

---

## Brand Kit reliability N01/N02 — 27 November 2026 (local only)

Fresh isolated checkout `.worktrees/brand-kit-reliability-1f619f2`, branch
`codex/brand-kit-reliability-1f619f2`, based on independently verified Production source
`1f619f2e79773570169f8d5a3e7390a8835c9d00`. Production migration metadata includes 0075
and 0080; 0079 is absent. No new migration is needed. No old approval or Memory checkout
was edited. No push, hosted migration, deployment, generation or publishing performed.

Onboarding reports required Brand Kit failures, marks new businesses complete only after
confirmation, and reuses identical snapshots on retry. Version collisions re-read and merge.
Generation distinguishes missing kits from failed reads and returns a retryable error for
unavailable saved restrictions before submitting new generation. Existing success paths,
models/prompts, approval and publishing safeguards are unchanged.

Validation: focused 288/288 plus 3/3 website checks; full 2618 pass /32 fail /42 skipped.
All final failure names reproduce on untouched Production source. TypeScript passes; lint
zero errors/16 warnings, matching baseline. No live UI or real multi-session PostgreSQL test.
See `docs/brand-kit-reliability-review.md` for exact scope, evidence, validation and limits.
Use `git log -1 --format=%H` to identify the local commit containing this handover. Next step:
independent review and separately authorized isolated browser validation; no release authorization.
Older release/status notes below are historical and do not authorize actions in this task.

---

## Step 1C final staging preparation — 24 November 2026

Same isolated branch/base below. Candidate is being committed locally in this task; use
`git log -1 --format=%H` to identify the commit containing this handover and staging plan.
Step 1/1B uncommitted work was preserved and included. No push, hosted migration or deployment.

Cancellation delta: canonical reschedule refuses cancelled IG/TikTok/YouTube rows; unschedule
retains cancellation evidence. Plan/Post/native paths explain fresh explicit platform approval
is required. Provider-owned expired Instagram jobs remain blocked from writes and support only
bounded read-only recovery. Staging plan: `docs/approval-safety-staging-plan.md`.

Checks: focused 260/260 pass, TypeScript pass, lint zero errors/16 warnings, diff check pass.
Full suite not rerun for 1C; prior 1B comparison remains historical (no new failures then).
Next: independent review of this cancellation delta and separately authorized isolated staging.
Real multi-session PostgreSQL, browser/native consent, worker recovery and migration/rollback
matrix remain unexecuted. Fence old workers and approval/scheduling writes through SQL-first
migration/app deployment; revert/drain app before SQL rollback. Baseline publishers remain
fenced on rollback. Do not act on older workflow instructions below as release authorization.

---

## Step 1B independent-review follow-up — 24 November 2026

Same isolated branch/base below; prior uncommitted changes preserved. Implementation and
local checks complete; see `docs/approval-safety-review-followup.md` (supersedes Step 1 report).
Focused: 257/257 pass. Full: 2587 pass /70 fail /5 skipped versus untouched baseline
2528 pass /71 fail /5 skipped: no new failing test names. TypeScript passes; lint zero
errors, 16 warnings. True multi-session PostgreSQL contention and browser/staging journeys
remain unverified. Next: independent code/SQL review, not deployment. Migration 0080 and
its rollback remain unapplied to hosted databases. Do not push, merge, deploy or apply SQL.

---

## Local approval-safety candidate — 24 November 2026

Branch `codex/approval-safety-569f27c`, isolated checkout from production SHA
`569f27c74e247a3568fdbb089cf39c0ed71fdb0a`. Changes are uncommitted and local only.
No push, merge, deployment, hosted database change, paid generation or account change.
See `docs/approval-safety-review.md` for exact scope, validation, files and remaining gates.
Proposed `0080_approval_safety.sql` has only run in embedded test PostgreSQL. Do not apply
it or release this app without separate authorization and migration review. Memory and
Gurnoor's existing checkouts are untouched.

---

# Next session: where we are, what is next, what is open

**Read this after `ARCHITECTURE.md` and `DECISIONS.md`, before doing anything. Update it at the
end of every task** (the "Where we are" numbers, the "What is next" order, the open items). It is
the status board for Gurnoor and for whichever AI tool opens the repo next. It is a separate file
on purpose: a merge from `main` can touch `ARCHITECTURE.md`, `DECISIONS.md` and `AGENTS.md`, and
this file must survive that untouched.

Last updated: 2026-11-07, after answering the teammate's Codex review of our **pull request #111**
(`merge-main-2026-10-31` → `main`, opened 2026-11-06 after the second merge of `main`, head
`1ab2826`). Our part of the review is built (`DECISIONS.md` 2026-11-07): the website text reader
pins the checked address (no DNS rebinding), the homepage screenshot is off unless
`VOOM_WEBSITE_SCREENSHOT=on`, and `vercel.json` opts our branch out of preview deployments.
Gurnoor commits and pushes (section 2, item 1), then the auth overlap with the teammate's PR #108
waits for that PR to land first. **The next task after PR #111 merges is slice 8, Instagram
import, plan first.**

---

## 1. Where we are

- **Folder and branch:** work happens in `Desktop/voom/voom-merge` on branch
  `merge-main-2026-10-31` (rename later if wanted; Gurnoor's call). It contains everything from
  `gurnoor-dev` (17 commits) plus GitHub `main` at `ea1676b` (73 commits), merged on 2026-11-01:
  merge commit `a958352`, follow-ups `bfaa2a3`, `665caa5`, `07cc603` (B8 docs), then the Phase C
  commit of 2026-11-02, the two polish commits of 2026-11-04, and the second merge of `main`
  (head `1ab2826`, 2026-11-05). Phase C is done, so the old folder `voom-real-main` (branch `gurnoor-dev`,
  tag `pre-merge-2026-10-31`) can be retired when Gurnoor is comfortable: `git worktree remove
  ../voom-real-main` from this folder (the branch and tag stay in git). The `voom-main-check`
  worktree was removed on 2026-11-01.
- **Pushed?** If `git status` says "ahead of origin", push (`git push`).
- **Browser checks:** Phase C passed Gurnoor's pass on 2026-11-02 ("all the screens look fine")
  with a list of polish items, all built on 2026-11-04 (`DECISIONS.md`). His pass of that round
  found three more (the sun-shaped Settings icon, the "Rendering…" dev badge, "breath" still cut),
  fixed the same evening. **Awaiting his pass:** the sidebar's Settings icon is a gear; screen 2
  with the private-jet photo keeps a whole sentence (ends "private jet.") and the box grows with
  the text; badges ("MARA's guess", "In use", "Needs confirmation" count, plan badges on screen 9)
  are round pills; fields on screens 1, 2, 10 and the Brand page match the Settings page's size.
  **New since the 2026-11-05 merge:** screen 9's Autopilot card ends "Starts in Assisted — switch
  Autopilot on in Automations", and the setup-complete card for MARA shows the mode really saved
  (Assisted for an Autopilot pick, with the note "Switch Autopilot on from the Automations page").
  Anything off: a small follow-up, then the pull request (section 2).
  **Since 2026-11-07:** the homepage look needs `VOOM_WEBSITE_SCREENSHOT=on` in `.env.local`;
  without it screen 2 says "The homepage look is off, so no colours from the site." after a read.
- Latest checks (2026-11-07, full run after the website-reader hardening, before its commit):

  | Check | Result | Meaning |
  |---|---|---|
  | `npm test` | 2468 tests: 2443 pass / 21 fail / 4 skipped / 0 todo (about 120 s) | One new test (the pinned connection, against a local server). The 21 are named in `docs/baseline.md` Notes: 14 parked trend tests, 7 of `main`'s own tests that fail identically on a plain copy of `main` (5 old, 2 Vercel branch-list tests). The 3 cleanup flakes did not show this run; when they do, 24. |
  | `npm run typecheck` | clean | |
  | `npm run lint` | 0 errors / 16 warnings | 15 pre-existing plus one of `main`'s (`network` unused in `tests/marketing-plan-channel-assignment.test.mjs`). New work must not add one. |

  `docs/baseline.md` has the rule: pass count never drops, fail stays at the named tests, lint
  errors 0, warnings 16 or fewer. Trend tests pin October dates against the real clock, so more of
  them may age out as days pass; a new trend failure is that, not a regression, if it fails the
  same way alone and names a 2026-10 date.

### What this branch holds

| Where it came from | What | Where to look |
|---|---|---|
| `gurnoor-dev`, 10-16 to 10-29 | Agent rules, architecture map, decisions log, baseline; forgot-password and Google sign-in; delete post and cancel approval; Brand Kit v2 slices 1 to 7 (table below) | `DECISIONS.md` 2026-10-15 to 10-28 |
| `main`, 10-16 to 10-31 | The Figma redesign of every screen (shell, Today, Create, Content, Marketing Plan, Approvals, Automations, MARA, Calendar, Contacts, Channels, Performance, Settings, homepage, login, signup, motion, haptics, notifications); LinkedIn personal text publishing; native TikTok/Shorts plan videos; YouTube MP4 and resumable uploads; Instagram token renewal; AI usage and cost tracking; automation emergency pause and approval integrity; rolling cadence windows and slot leases | `handover/merge-plan.md` section 0 table; `docs/*.md` from `main` (`mara-automation-launch.md`, `scheduled-workers.md`, `linkedin-personal-publishing.md`, `native-plan-video-generation.md`) |
| Merge 2, 11-05 | `main` at `1ab2826` (PRs #103 to #110): automation mode normalisation (onboarding saves Manual or Assisted only; migrations 0071, 0072), MARA launch readiness, app icons, YouTube compliance launch (migrations 0065, 0069, Cloudflare worker folder, nine docs), Google verification file. 6 conflicts; our Autopilot card and `SetupComplete` follow main's rule; 7 migration lists and 5 tests re-pointed | `handover/merge-decisions.md` Merge 2, `DECISIONS.md` 2026-11-05, `ARCHITECTURE.md` "Merged 2026-11-05" |
| The merge itself, 11-01 | 26 conflicts resolved, our migration 0059 renumbered **0075**, 15 tests re-pointed, wizard footer with toast clearance and the haptic warning | `DECISIONS.md` 2026-11-01 |
| Polish round 2, 11-04 evening | Image descriptions stored up to 240, asked under 160, cut at a sentence end by `trimToSentence` (never mid-word), no hard `maxLength` sent to the model; description box grows with its text; `settings` icon is the gear; `FORM` fields match the Settings page (14px, 14px corners, 12px hints); round `Badge` replaces the old `Tag` in our screens | `DECISIONS.md` 2026-11-04 evening |
| Phase C polish, 11-04 | `FORM` + `Pill` form kit in `components/voom/redesign/ui.tsx` used by the images editor, the caption cards, the Brand Hub and the wizard; `MaraMark` (Gurnoor's ribbon, `public/redesign/mara-mark.webp`) replaces the orb in our screens; image descriptions stored up to 180, asked under 150; pace as 2×2 cards; `suppressHydrationWarning` on `<html>` | `DECISIONS.md` 2026-11-04 |
| Phase C, 11-02 | Brand page on `PageHeader` + `voom-card`; the 11-screen wizard in `main`'s setup layout with the 3D icons (Manual / Assisted / Autopilot reuse main's automation icons), inspiration chips, `SetupComplete` at the end with Edit links to the Brand page, `completedOnServer` bypass in the wizard (page no longer redirects); `AnalyzingScreen` deleted; 3 tests back to original intent; `ARCHITECTURE.md` full pass ("What `main` built") | `handover/phase-c-plan.md`, `DECISIONS.md` 2026-11-02 |

### Brand Kit v2: slices built, one line each

The design and the full detail per slice: `docs/brand-kit-v2-design.md`, section "Build order".

| Slice | Built | What it does | Test file |
|---|---|---|---|
| 1 | 10-22 | `brand_kits` table (migration 0075, was 0059) and the one brand reader generation uses (`lib/brand/context.ts`) | `tests/brand-kit-context.test.mjs` |
| 2 | 10-23 | Brand Hub page `/app/brand`: every section editable in place, history | `tests/brand-hub.test.mjs` |
| 3 | 10-24 | New onboarding (now 11 screens), five required answers, Settings links to Brand | `tests/onboarding-v2.test.mjs` |
| 4 | 10-24 | MARA reads the description and prefills the screens; facts wait for one-tap Confirm | `tests/brand-extract.test.mjs` |
| 5 | 10-26 | Logo, product photos, past posts; logo colours; vision reads images; email brand fill | `tests/brand-assets.test.mjs` |
| 5b | 10-28 | Post Studio: MARA looks at an uploaded photo with a brand hint; "What is this post for?" | `tests/post-vision.test.mjs` |
| 6 | 10-27 | Voice screen and Brand page write three sample captions to sort | `tests/brand-voice.test.mjs` |
| fix | 10-28 | Leftover image files swept after Finish and Brand page saves; colours go with the logo | `tests/brand-assets.test.mjs` |
| 7 | 10-29 | "Read my website": text read plus one homepage screenshot for colours and look; MARA drafts the description; colours kept per source | `tests/brand-website.test.mjs` |

All of it was browser-checked by Gurnoor on 2026-11-01 inside the merged app (B7), before the
Phase C restyle: the 11 screens, "Read my website", Finish, `/app/brand`, the Brand entry in the
new sidebar, Google and Forgot password on login. The Phase C look is checked by the tests
(2026-11-02) and awaits Gurnoor's browser pass (section 1).

---

## 2. What is next (agreed order)

Each task follows `AGENTS.md`: a short plan first, wait for Gurnoor's OK, build, `npm test` plus a
browser check, update the docs, print the git commands for Gurnoor.

1. **Get pull request #111 merged.** Done so far: the 2026-11-05 merge committed (`0b9ec7b`) and
   pushed, the four migrations run on dev, the browser check, the PR opened on 2026-11-06. The
   teammate's Codex review (2026-11-05) listed ten points; ours are built on 2026-11-07
   (`DECISIONS.md`): Gurnoor commits and pushes them, adds `VOOM_WEBSITE_SCREENSHOT=on` to
   `.env.local`, edits the PR description to say only migration 0075 is missing on production,
   and posts the review-reply comment. **Order agreed with Gurnoor on 2026-11-07: PR #111 merges
   first.** The teammate applies 0075 and the production Google client (A9) on production, then
   PR #111 is merged (default merge, not squash; merging deploys to voom.today). Their draft
   **PR #108** (secure password recovery and account emails; 30 files, migration 0074) then lands
   on top of `main`, and they resolve the **seven overlapping auth files**
   (`app/auth/callback/route.ts`, `app/forgot-password/{actions.ts,page.tsx}`,
   `app/login/{LoginForm.tsx,page.tsx}`, `app/reset-password/page.tsx`, `app/signup/SignupForm.tsx`):
   their recovery flow wins; ours to keep is only "Continue with Google"
   (`app/components/GoogleButton.tsx`, `app/auth/google/actions.ts`, one line in each of
   `LoginForm.tsx` and `SignupForm.tsx`, and `/reset-password` stays in the callback's allowlist
   only if their flow uses it). Their 0074 also means re-pointing the seven exact-list migration
   tests (`multi-social-core`, `post-studio`, `post-studio-production-0021`,
   `campaigns-v3-unified-channels`, `mara-media-brief`, `post-format-persistence`,
   `email-automation-flows-pglite`), where 0074 is listed as a gap today. The full before/after
   checklist for both sides, and the message sent to the teammate, is **`handover/pr-111-handoff.md`**.
2. **Homepage screenshot through Cloudflare Browser Rendering** (Gurnoor's choice, 2026-11-07):
   move `screenshotWebsite` off our Vercel function onto Cloudflare's isolated browser, so a
   hostile page's requests can reach nothing of ours; then set `VOOM_WEBSITE_SCREENSHOT=on` in
   production. Needs from the teammate: the Cloudflare account that runs the YouTube deletion
   worker, Browser Rendering enabled, an API token with that permission only (goes in Vercel env,
   never in code). Plan first, as always.
3. **Slice 8: Instagram import.** Design: `docs/brand-kit-v2-design.md`, section "Instagram
   import (slice 8)" and build-order item 8. Not yet planned in detail; the plan is the first step.
4. **Slice 9 (optional): the brand kit everywhere** (Reel and Story visuals, campaigns, the
   coordinator still read the old business fields).
5. **Anything from section 4 whose trigger has arrived.**

Beyond Brand Kit v2, the older agreed order (`DECISIONS.md` 2026-10-15 and 10-16) is: 2FA before
onboarding goes public, then LinkedIn company pages (personal text posts exist now, from `main`),
then Stripe billing.

---

## 3. How we work (the short version; `AGENTS.md` is the binding one)

- Gurnoor owns the product and is not a developer: plain language, lead with the result, say
  plainly when a test is red or you are unsure, disagree when needed.
- Plan first, stop, wait for "OK" or "go ahead", then build only what the plan says.
- **The AI tool never runs a git command that changes anything.** It prints the commands in a
  code block; Gurnoor runs them. Commit messages end with
  `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>` (when the tool is Claude).
- Keys only in `.env.local`. Only the dev Supabase project, never production. Ask before deleting.
- Every change: `npm test` (report the counts), typecheck, lint, browser check, update
  `ARCHITECTURE.md` / `DECISIONS.md` / `docs/baseline.md` / this file in the same change.
- Say what you are doing while you work; a long silent stretch is a problem (Gurnoor, 2026-11-01).

---

## 4. Open items (not blocking, each with its trigger)

| Item | What | Trigger / when | Recorded in |
|---|---|---|---|
| Parked trend test failures (14) | `tests/trends-universal.test.mjs` (6), `trends-demo` (4), `trends-gp-replenish` (2), `trends-wikidata-activation` (2, since 2026-11-02): fixtures pin October dates against the real clock; the first 12 fail identically on plain `main`. Not brand work. More may age out as days pass. | Gurnoor parked them until the trend feature is understood. | `DECISIONS.md` 2026-10-23 and 2026-11-01, `docs/baseline.md` |
| `main`'s own 7 red tests | `approval-state-lockdown` (its LinkedIn cron route lacks the Bearer check), `linkedin-production-release` (its `vercel.json`), `perf-regression` ×2 (storage signing), `product-truth-cleanup` (four channels vs LinkedIn); since 2026-11-05 also `worker-schedules` "PR branch opts out…" and `mara-launch-hardening` "PR branch cannot auto-deploy…" (both pin `vercel.json`'s branch list, which main's PRs 103, 104, 107 extended). All identical on a plain copy of `main` (`ea1676b`, then `1ab2826`). | Tell the other developer (the pull request is a good place), or fix on a later merge if `main` fixes them first. | `docs/baseline.md` Notes, `handover/merge-decisions.md` |
| Browser-test helper: leak and no timeout | `tests/helpers/rendered-surface.mjs` leaves one Chrome profile folder per scenario in the system temp dir (803 folders, 4.2 GB, deleted by hand on 2026-11-01 with Gurnoor's OK; they come back a few per run) and has no limit on page scripts, so a script waiting for a missing element hangs `npm test` (happened at the merge). `tests/rendered-surface-cleanup.test.mjs` is a concurrency flake for the same reason. | Fix as a small task when a hang or disk space bites again; a per-scenario timeout plus cleanup of the temp folder. | `docs/baseline.md` Notes, `DECISIONS.md` 2026-10-17 and 2026-11-01 |
| Wizard cards without 3D icons | The six avoid-rules and the LinkedIn "coming soon" channel card are plain white cards; every other answer has the designers' icon. | If the designers draw them, or if Gurnoor wants placeholders. | `DECISIONS.md` 2026-11-02 |
| LinkedIn not configured on dev | The five `LINKEDIN_*` vars (`.env.example`) are unset; the Channels card says "not configured", nothing publishes. | When LinkedIn is to be tested; `docs/linkedin-personal-publishing.md`. | `handover/changes-log.md` 2026-11-01 |
| Worker schedules not re-run on dev | `main` rewrote `supabase/ops/schedule-workers.sql`. | Before relying on scheduled publishing on dev; before production. | `handover/changes-log.md` 2026-11-01 |
| Auth overlap with the teammate's PR #108 | Their PR (secure password recovery, account emails, migration 0074) and ours both change seven login/signup/password files. Agreed order (2026-11-07): **ours lands first**; they resolve the seven files on top, their recovery flow wins, our Google button stays; they re-point the seven exact-list migration tests for 0074. | When they land PR #108; if they ask us to do the resolution instead, Gurnoor merges `origin/main` here after #108 lands. | `handover/pr-111-handoff.md`, `DECISIONS.md` 2026-11-07 |
| Homepage screenshot off in production | `readBrandWebsiteLook` returns "off" unless `VOOM_WEBSITE_SCREENSHOT=on`. The browser's own lookups are not pinned (every image, script and font a page loads). Chosen fix: Cloudflare Browser Rendering (section 2, item 2), then the flag on in production. | After PR #111 merges; needs the teammate's Cloudflare token. | `DECISIONS.md` 2026-11-07, `lib/brand/website.ts` `websiteScreenshotEnabled` |
| Timing flake (1) | "loadPerformanceReport itself stays parallel and dedupe-safe" in `tests/perf-regression.test.mjs` sometimes fails in a full run, always passes alone. | Only if it starts failing alone. | `docs/baseline.md` Notes |
| Website read-again from the Brand page | A site can only be read during onboarding today. | When an owner asks, or with slice 9. | design doc item 7 "Not built" |
| Screenshots of further pages | Only the top of the homepage is looked at for colours and look. | If homepage-only proves too thin in real use. | design doc item 7 "Not built" |
| Chromium memory on Vercel | The homepage screenshot runs a packaged headless Chromium inside the onboarding server action (`maxDuration = 60`). If production logs show out-of-memory or "browser closed", raise the function memory. | Only once `VOOM_WEBSITE_SCREENSHOT=on` is set in production (row above). | `handover/production-setup.md` |
| Production deploy steps not yet done | `handover/changes-log.md`: migration **0075** (the only one of ours still missing on production; the Codex review confirmed 0065/0069/0071/0072 are already there), LinkedIn vars and app, worker schedules, the vision env vars (optional), Google sign-in's production OAuth client (A9), a proper email provider (the teammate's PR #108 covers it). Dev is done for all but LinkedIn and the schedules. | Before the teammate presses merge on PR #111; the teammate owns production. | `handover/changes-log.md`, PR #111 comments |
| Reference images in image generation | Product photos and past posts are described to the image model as text only. | A later design decision. | `ARCHITECTURE.md` "Not built yet" |

---

## 5. Environment facts a new session needs

- Run locally: `npm run dev` at http://localhost:3000, from `voom-merge`. Only one dev server at a
  time (port 3000); the old folder's server must be stopped first. **Restart the dev server after
  any change to `next.config.ts`.**
- Node 26, npm 11, macOS. `npm test` takes about 130 s; the browser tests use the Google Chrome in
  `/Applications` and skip themselves if it is missing. If a run passes 4 minutes, it is hung:
  stop it, find the file (`ps` shows the `node --test` worker and its `--headless=new` Chrome),
  run that file alone.
- `.env.local` (never committed) holds the keys; the names are all in `.env.example`. Brand Kit v2
  uses `AI_PROVIDER`, `AI_API_KEY`, `AI_BASE_URL`, `AI_MODEL`, `AI_VISION_MODEL` plus
  `AI_VISION_PROVIDER` / `AI_VISION_API_KEY` / `AI_VISION_BASE_URL` or `OPENROUTER_API_KEY`,
  `VOOM_CHROMIUM_PATH` (optional). `main` added `LINKEDIN_*` (five) and the optional
  `YOUTUBE_UPLOAD_MAX_BYTES`.
- Models in use on the dev machine: text through Groq, `openai/gpt-oss-120b`; vision through
  OpenRouter, `google/gemini-2.5-flash`. Learned the hard way (`DECISIONS.md` 2026-10-27): the text
  model's reasoning counts against `max_tokens`, so structured calls use caps of 1500; Groq rejects
  the `reasoning: { effort }` field.
- Supabase: the **dev project only**. Migrations run to `0075_brand_kits.sql` with gaps (0052–0054,
  0060, 0065, 0069, 0071–0074). Fifteen tests list the migration files or pin "newest is 0075" and
  must move with any new one (`grep -rln "0075_brand_kits" tests`). Storage buckets `brand-kit`
  (private) and `main`'s YouTube uploads bucket (migration 0066). The nine `main` migrations were
  applied through the SQL editor on 2026-11-01.
- Hourly limits per user (`lib/rate-limit.ts`): extract 10, asset upload 60, vision 40, voice 20,
  website text 10, website look 10. Hitting one shows a plain message; wait an hour or delete that
  user's row for the bucket in the `voom_rate_limits` table on the dev project.
- Browser checks: Gurnoor runs them on a **spare onboarding profile** so the real one is not
  changed. Sites used for the website reader: `https://blabliblulife.com/` (slow, JavaScript-heavy)
  and `https://eatlexis.com/` (fast). The AI tool cannot sign in as Gurnoor.
- Server logs to watch during a website read: `[brand-website] text`, `[brand-website] look`,
  `[brand-website] screenshot failed`.

---

## Combined authentication release candidate — local only

`VOOM_GOOGLE_AUTH_ENABLED` defaults to off and blocks the VOOM Google action;
it does not block direct calls to Supabase. Keep the Supabase Google provider
disabled until the legacy-account linking risk is resolved. Earlier legacy
reconciliation experiments are preserved separately in the local bundle and
are not part of this release candidate. Check Supabase Support's answer on
hosted provider isolation and test it before any Google activation decision.
See `docs/combined-auth-release-readiness.md` for remaining release gates.

## Instagram deauthorize and data-deletion callbacks — local release candidate (2026-11-23)

Branch `fix/instagram-callbacks-narrow` (isolated clone `voom-real-instagram-callbacks`, from
`main` 8c32c5f; opted out of Vercel Previews). **Not committed, pushed, merged, deployed or
migrated.** Purpose: the two Meta callback URLs requested before submitting the three-permission
Instagram App Review (`instagram_business_basic`, `instagram_business_content_publish`,
`instagram_business_manage_insights`). The App Review draft is untouched and not submitted.

- What: migration `0078_instagram_callback_receipts.sql` (one private table, four service-only
  functions; rollback in `supabase/rollbacks/`), routes `/api/integrations/instagram/deauthorize`,
  `/api/integrations/instagram/data-deletion`, `/data-deletion/status`. Off by default
  (`INSTAGRAM_LIFECYCLE_ENABLED`). Publishing, scheduling, renewal, insights and MARA code unchanged.
- Runbook and release sequence: `docs/instagram-callbacks.md`. Decision: `DECISIONS.md` 2026-11-23.
- Deletion operator: **the VOOM owner**, accountable; no access granted to anyone else.
  Final responsibility must be confirmed before Production activation.
- Production read-only facts (2026-11-23): ledger 61 rows ending 0075 (0078 has no conflict; all
  dependencies present); Instagram App ID `1798088134709951`; text AI = Groq, media AI = OpenRouter
  (from `ai_usage_operations`).
- Open before activation: owner authorisations for push, Production migration, three Vercel env
  values, deploy, Meta URLs and one live deauthorize test (confirms Meta's signing secret and id
  mapping); Data Handling answers (add OpenRouter as a processor; name the legal entity in the
  privacy policy). Separate from the full lifecycle work in commit `4aeac7c` (still NO-GO).

## 6. Keeping up with `main`: every 2 or 3 days (Phase D of the merge plan)

The 2026-10-31 merge took a full session because 20 days had passed. The habit that prevents a
repeat, Gurnoor running the git lines, the AI tool resolving conflicts and reading results:

1. `git fetch origin && git log --oneline HEAD..origin/main` to see what is new (and
   `git ls-tree --name-only origin/main supabase/migrations/ | tail -3` for new migrations).
2. `git merge origin/main`. Usually zero or one conflict. Rules when a conflict does appear:
   - `AGENTS.md`, `DECISIONS.md`, `ARCHITECTURE.md`, `handover/*`: keep both sides.
   - `package.json` / `package-lock.json`: keep both dependency lists, then `npm install` and
     commit the regenerated lock file.
   - `components/voom/onboarding/OnboardingWizard.tsx`, `app/app/onboarding/page.tsx`: ours is
     a different flow; if `main` changed its wizard again, re-do the change by hand in ours.
   - `components/voom/shell/nav.ts`: theirs plus our Brand entry after Today.
   - `app/app/(shell)/settings/page.tsx`: theirs, with the brand section as our link card.
   - A new migration numbered 0075 or above on `main`: ours stays 0075 if theirs is higher;
     if theirs is also 0075, ours moves to the next free number and the fifteen test pins with it.
3. `npm install` if the lock file changed, restart the dev server, `npm test`, `npm run typecheck`,
   `npm run lint`. Compare with section 1. A new failure outside the named 20 is either `main`'s
   (check it on a plain `main` worktree) or the merge's (fix it).
4. New `main` migrations: apply them to the dev project (SQL editor) and add a changes-log row.
5. Update section 1 here and add a `docs/baseline.md` row if the counts changed.
6. When a slice is done, open a pull request from this branch to `main` so the other developer
   sees our work. The first one is due after Phase C's browser check (section 2, item 1).
7. Record every place one side's code won over the other's in `handover/merge-decisions.md`
   (one row per file or rule, with what the other side wanted and why). Preview a merge first
   with `git merge-tree --write-tree --name-only HEAD origin/main` (read-only; lists the
   conflicting files). The 2026-11-05 merge took about two hours this way.

## Wave 0 interrupted-run recovery — 1 December 2026 (local only)

Recovered the existing 53-file patch on `fix/wave-0-user-flow` at `b014c299`;
no implementation was repeated. Final saved full-suite evidence: 2,794 passed,
32 failed, 42 skipped; the baseline has the same 32 failure names and recorded
error signatures. Focused evidence: 376/376 passed; typecheck has no errors;
lint has 0 errors/16 existing warnings. Recovery boundary checks: 2/2 passed;
whitespace passed. See `docs/wave-0-completion.md` for exact log paths.
Baseline `f588ec15164b08ce866f9fc662842602da3909fe` and E1
`b006f46eb816efc9931b60c65c05d5e96f9298c0` remain clean and unchanged.
0083 and rollback are local; prior records say unapplied, without a new hosted
ledger query. Independent review, browser QA and two-session PostgreSQL races
remain open. Local commit only is authorized; no push, merge, deploy or hosted
migration. Identify the recovery commit with `git log -1` on this branch.

## Wave 1 kickoff — 2 December 2026 (local only)

Branch `feature/wave-1-linkedin-setup`, based exactly on Production `374fe112`.
Complete blueprint read; baseline gap map, sequence and first-slice criteria are in
`docs/wave-1-customer-flow.md`. LinkedIn is now selectable in setup, with its real status
endpoint and truthful personal-profile text-post description. Existing saving is reused;
no migration or publishing/OAuth/billing changes. Focused onboarding checks and TypeScript
only; browser harness blocked by local loopback EPERM and explicitly reported as skipped.
No push/deploy/hosted write. Next: browser test in a loopback-capable local terminal, then
navigation/visibility slice. Starter gift/pricing/Assisted Free entitlement remain decisions.
Final local checks: 12 passed / 0 failed / 1 browser skipped; TypeScript and focused lint pass.

## Wave 1 Slice 2 — navigation delivered locally (2 December 2026)

Same isolated `feature/wave-1-linkedin-setup` branch. Exact six-entry menu and five phone tabs
implemented, Channels/Settings below workspace card; Plan tools and Library views retain all
folded functionality through existing routes. Old URLs work and highlight their new parent.
Home/Library/Results reuse existing protected loaders. Plan badge uses shared needs-you count.
Mapping of all 14 former entries: `docs/wave-1-navigation.md`. No migrations or hosted writes.
Checks: 49 passed, 0 failed, 1 browser skipped for loopback EPERM; TypeScript and targeted lint
passed. Pending browser command is in that document. Next slice: resumable three-screen setup
and first-week creation; resolve starter-credit/Assisted entitlement before changing defaults.

## Wave 1 Slice 3 — three-screen resumable setup (2 December 2026, local only)

`/app/onboarding` now uses the three blueprint screens and real first-week handoff. Progress
uses existing Brand Kit versions plus an owner-bound local recovery copy; signed URLs are not
persisted. Business creation waits for the final click; completion waits for a confirmed
planning-only week. Retries reuse the unique owner business and existing slots. Uncollected
rules/facts/voice/budget/consent and existing assets are preserved. Completed accounts bypass
setup. Details and 11-topic mapping: `docs/wave-1-onboarding.md`.
Focused checks: 37 + 1 workflow-note + 1 page-contract tests pass. TypeScript passes; targeted
lint has 0 errors / 1 pre-existing warning. Browser QA intentionally deferred to the Slice 1–3
batch; no EPERM troubleshooting. No migration, hosted write, push or deployment. Starter gift
and Free-plan Assisted entitlement remain undecided; current safe rules stay in place.
Next: words-first Plan review/change requests and explicit costed picture-generation handoff.

## Wave 1 Slice 4 — words-first Plan and picture handoff (2 December 2026, local only)

Same isolated branch. Plan now presents saved ideas/captions, editable word review, typed AI
change proposals, words-only confirmation and an explicit costed image handoff. Confirmed
word receipts use existing planning metadata; final approval remains in existing platform
controls. LinkedIn text requires no image. Plan builds are planning_only; scheduled Autopilot
is unchanged. No captions are rewritten by image generation. Expected-version checks around
credit reservation reject/refund unused stale requests. No migration, hosted write, push or
deploy. Exact scope/legacy compatibility and browser risks: `docs/wave-1-words-first-plan.md`.
Validation: 41 focused action/gate tests + 4 selected embedded-Postgres checks pass (45 total);
TypeScript passes; targeted lint has 0 errors / 3 pre-existing media.ts warnings. Browser QA
remains the combined Wave 1 acceptance gate. Whole-week bulk actions are not complete; next
slice is final-approval consolidation and version-bound batch handoff with aggregate costs.

## Wave 1 Slice 5 — weekly review, bulk words and explicit pictures (2 December 2026, local only)

Same isolated branch. Plan now shows the coherent week with full words, previews and separate
word/media/final states. Exact-version checkboxes enable bulk words-only or a separately
confirmed aggregate picture request. Text-only/video/existing/in-flight media are not sent for
new pictures. Existing atomic spend gates remain; strict credit quotes fail closed. Durable
planning-metadata request receipts suppress duplicate/partial paid replays; read-only status
lookup never submits work. Unresolved operations stay visible and require individual verification.
Slow batches report unstarted items without submitting a charge. Single-post editing remains.
Final bulk approval is NOT shipped: existing approve_reviewed_post deliberately rearms cancelled
queues; an atomic cancellation-refusing variant is required before safely batching it. No migration
was introduced under this task. Full gap and test record: `docs/wave-1-weekly-review.md`.
Validation: 40 focused tests + 1 isolated PostgreSQL receipt test pass (41 total); TypeScript
passes; targeted lint 0 errors / 2 existing ledger warnings. Browser acceptance stays deferred.
No hosted write, push, deploy or dispatch/credential change. Next: narrow cancellation-safe
approval transaction prerequisite, then final bulk approval and combined browser acceptance.

## Wave 1 Slice 6 — final weekly approval implemented locally (3 December 2026)

Same isolated branch, starting `41543aa9…`. New migration 0085 records cancelled/rejected/
expired/withdrawn Instagram approval versions, preserves those fences after queue deletion,
and checks them for old RPC/direct queue/status writers. Queue binding covers the reschedule
handoff; a new saved version and fresh explicit review remain supported. Weekly review now
shows withdrawn state and offers a separate exact-post/version/time final confirmation for
eligible Instagram posts. Missing media, unresolved media work, stale words, missing publishing
permission, existing queues and native-consent channels cannot enter the bulk authority.
Per-item results/duplicate suppression reuse Slice 5; final approval requests no generation
credits. Existing individual/native editors remain. No hosted changes, push, deploy, TikTok
barrier or cron edits. `docs/wave-1-final-bulk-approval.md` is the implementation/cutover record.

Focused checks: 91 passed, 0 failed, including embedded PostgreSQL backfill, actual default
service -> approval -> Calendar -> queue -> durable receipt integration, and component handlers.
TypeScript and targeted lint pass (0 lint errors/warnings). Native PostgreSQL startup failed
on sandbox shmget EPERM; the approval policy rejected an unsandboxed launch. The nine-case
independent-session runner is prepared and syntax-checked but NOT run. Browser acceptance is
also pending. Next: run its exact normal-terminal command from the linked document, then
combined Wave 1 browser acceptance. Before any future release, quiesce writers/drain workers,
apply 0085 after 0084, reconcile any backfilled current-version fences on active jobs, and retain
0085 if rolling the application back to known Wave 0. Do not present this as release-validated.

## Wave 1 final UX corrections (3 December 2026, local)

Starts at staging-accepted `c63e0fac74578e15cd4c8b88d6c97bf2fa075df9`, same isolated branch.
Task A: generic failed Replenish copy claimed an existing plan was preserved even for a new,
empty first week, and onboarding forwarded it. Onboarding now explains temporary generation
unavailability, saved setup progress and explicit retry. Empty retryable plan storage stays;
readiness/completion is still blocked until real content exists. No automatic/paid generation.
Task B: caption confirmation reloaded the complete week before EACH sequential item. For seven
selected posts in a seven-post week this meant 8 full snapshots and 56 review reads, excluding
confirmation-service reads. It now uses 1 snapshot and 14 review reads, retaining fresh per-item
withdrawal/version/fingerprint/owner checks and the existing CAS plus durable duplicate receipts.
Paid picture and final approval paths keep their original full snapshots. Successful UI actions
also stop issuing both a parent-refresh callback and the shared event; the parent already listens
to that event. No staging timing/profiling was performed, so actual elapsed time needs recheck.

Validation: 68 focused regressions passed (67 setup/weekly/words/final-UI + 1 onboarding outage
handler); TypeScript passed; targeted lint had 0 errors/warnings. Reuse the user-reported 9/9
native PostgreSQL and seven-area protected-staging acceptance; neither suite was repeated.
0085, TikTok dispatch barriers, pricing and entitlements are unchanged. No provider/hosted call,
push, deployment or migration. Next: targeted staging recheck of fresh/partial first-week outage
copy/resume and multi-caption confirmation timing, result states and updated attention counts.
No local implementation blocker remains for that recheck; hosting the new candidate is a
separate step and was not performed here.

## Final onboarding sign-out and words-confirmation correction (3 December 2026, local)

Starts at `617aff255aa0ef35822408e86632b9c75cf5b0f7`, same Mac worktree/isolated branch.
Hosted feedback: outage copy PASS; words confirmation functionally PASS but 23.3s for four
posts; onboarding lacked the Sign out action promised by its copy. No confirmed P0/P1.

Added the header action to all three screens, with a 44px minimum target and keyboard focus.
It flushes queued progress, uses owner-checked existing server logout + cross-tab notification,
clears only that owner's recovery cache plus in-memory previews/counts, and fully navigates
straight to /login. Durable progress resumes after sign-in. Duplicate clicks, failed saves,
failed logout and an account switch during saving are covered; failures keep recovery state.
Existing Providers account-boundary handling continues to discard old-owner UI in other tabs.

Trace of weekly POST: authentication occurs once at the route, followed by its existing rate
check. No provider call occurs for words-only confirmation. The remaining per-item waterfall
rebuilt picture eligibility/credit summaries before confirmation and again in an unused
post-save DTO. New `confirmPlanWords` reads the owned draft, verifies the live withdrawal and
pending-batch state, and invokes the same words-validation/CAS write: 3 calls instead of 11
for those steps. Including unchanged claim/result storage, item processing drops from 15 to
7 database calls (60 to 28 for four posts, excluding initial preflight and the anchor read).
This is a code-supported query count, not a newly measured hosting latency. Initial preflight,
receipts, sequential mutations, paid generation/final approval and all authority guards remain.

Validation: 93 focused tests passed; TypeScript passed; targeted lint 0 errors/warnings.
After the lint correction to keep the Sign out label independent of refs, the 8 affected UI
handler checks passed again. Includes a focused embedded-Postgres words-path/receipt check.
Reuse existing hosted acceptance and 9/9 native concurrency evidence; no broad suites repeated.
No hosted/provider call, migration, region/config edit, push or deployment. 0085, TikTok barriers,
pricing and entitlements unchanged. Targeted hosted sign-out/resume and four-caption timing
rechecks remain pending; this task stops after the local commit/report.


## Wave 2.0 weekly-note persistence — migration approval gate (3 December 2026)

On `feature/wave-2-plan-weekly-note`, reviewed candidate a0aabd9 is **blocked before
staging**. Whole-JSON CAS URLs grow with all history: actual Supabase SDK capture
measured 1,978 / 43,378 / 430,882 URL bytes for 2 / 52 / 520 stored 800-character
notes. Note-only filters can lose unrelated metadata; updated_at is not a strict
version token under the existing now() trigger (isolated counterexample reproduced).

Prepared proposal: `handover/wave-2-weekly-note-persistence-proposal.md`. One additive
service-only function, no table/column/trigger changes: lock the owned Plan row,
check business-week/current-note conflicts, merge only the note map into current
metadata and keep current/previous business weeks atomically. Existing UI, onboarding,
800-character validation and weeklyNoteWeek fencing remain. Number 0086 is only
locally next; coordinate before assigning. No migration or app change implemented:
the user explicitly required stopping for approval if a migration is needed.

Diagnostics: 3/3 passed (real SDK URL growth, proposed POST-RPC shape, timestamp
counterexample); targeted lint passes. These do not certify an implemented fix.
No broad suite, hosted write, credentials, paid AI, publish, push or deployment.
Real PostgREST verification not achieved; local binaries are unavailable and proposed
RPC does not exist. Next: obtain approval for the linked proposal, implement only
that function and narrow service/test wiring, then run bounded-history/independent
save races and a disposable real-PostgREST save/edit/clear/stale-conflict check.
Separate authorization remains required for staging deployment or hosted migration.


## Wave 2.0 approved atomic weekly-note correction (3 December 2026, local)

The user approved the previous proposal and explicitly authorized local commit.
Migration `0086_atomic_plan_weekly_note.sql` adds only the service-only invoker
`save_plan_weekly_note(uuid,uuid,date,text,text)`. Owned business/Plan locks protect
latest-JSON merging, stale-note detection and retention of current/previous business
weeks. The application uses a bounded POST RPC with no JSON URL filter and no
fallback if unavailable. UI, onboarding and week fencing are unchanged. No changes
to 0085, approvals, credits, providers, queues or publishing.

24 focused tests pass: 8 service/API/onboarding/MARA, 8 actual PostgreSQL SQL/role/
retention/rollback/row-integrity checks via PGlite, 2 real SDK transport checks,
6 selected migration-order checks. TypeScript and targeted lint pass. Every existing
public function definition is unchanged, and note save/edit/clear leaves all other
public-table rows unchanged. History of 520 weeks prunes to two; successive edits
stay bounded. Actual client request URL stays 67 bytes with 2/52/520 stored weeks.

Native PostgreSQL bootstrap failed on sandbox shmget EPERM before server start.
No independent native-session or real PostgREST HTTP PASS is claimed. Prepared
syntax-checked disposable native/optional PostgREST runners are under scripts/wave2.
See `handover/wave-2-weekly-note-persistence-correction.md` for the exact safe command,
results, missing evidence and cutover. No confirmed P0/P1/P2 implementation issue
from local checks. Ready to enter isolated staging validation with separate hosted
migration/deployment authorization; not staging-accepted or Production-ready.
Next acceptance: native two-session races and actual HTTP save/edit/clear/conflict,
then separately authorized isolated staging checks. Apply 0086 after 0085 before app
cutover; keep 0085; do not roll back to unsafe feature candidate a0aabd9. No hosted
write, staging deploy, GitHub push, paid AI or publishing occurred in this task.


## Wave 2.1 starter credits/default approval — design gate (3 December 2026)

New isolated branch `feature/wave-2-1-starter-credits`, worktree `.worktrees/wave-2-1-starter-credits`,
from exact Production baseline c1d17d41a475e3c5c95a9e21c4d5f00383b523fe. Blueprint
read. The user clarified that genuinely new Free accounts must run Assisted and
actually spend 15 starter credits on three AI images; other Free entitlements and
existing customers must be preserved. They explicitly required stopping before the
exception if the current system cannot safely distinguish starter funds/eligibility.

That condition is confirmed: the ledger pools grants/purchases monthly and records
no funding origin per reservation; Free plan-only gates block both Assisted and
media, and ordinary grants expire from balance at the UTC month boundary. No
runtime or migration change is implemented. Do not claim the starter trial shipped.

Concrete minimal proposal: `handover/wave-2-1-starter-credit-design.md`. Account-insert
trigger with durable rollout cutoff/exactly-once grant receipt; one allocation column
on the existing ledger; atomic starter-only explicit image spend (five credits),
refund/idempotency handling and separate starter balance; new-cohort-only Assisted
capability/default with no resume/concurrent-setup preference overwrite. Proposed
one-time image gift remains available until spent, without resetting monthly.
0087 is next locally, not reserved. No global Free entitlement flip or second ledger.

3/3 diagnostic tests pass using actual baseline SQL/PGlite and application gates;
targeted lint passes. These are design-gap evidence, not acceptance of a new trial.
No broad tests, native/browser trial QA, paid providers, publishing, payment, hosted
writes, migrations, deployments or push. Next: review/approve the linked tagged
starter-funding design before implementing the exception, then its focused race,
retry, existing-account, owner-isolation, settlement/refund and mode tests.
