# Track A completion candidate — 12 December 2026

Local implementation only. No Track A acceptance or Production readiness is claimed.

Staging variant validated separately on exact deployed source `f51b237`: 207 targeted tests,
190 passed, 0 failed, 17 skipped; TypeScript and real production Webpack build passed. Lint
has no errors, 15 existing warnings; changed-file lint has zero warnings. Evidence:
`docs/evidence/track-a-completion-staging.json` and its matching log directory. Integration
source commit: `f8fe0a7a4cb9d66053664c284daa0848331cf666`. The runtime patch is equivalent;
only the source baseline and this staging evidence differ. Identify this staging commit with
`git rev-parse feature/track-a-completion-staging` in the isolated clone.

## Source and safety

- Integration baseline: `3a8519145b54ebd401a6070e3e7939c9b0e44f55`, latest local source,
  descending from both audited Production `6717c01f3a9109678f9e7fb1ac363a01a1621810`
  and deployed staging `f51b23758104d036b3e87a53413fa187f750df3c`.
- Staging delivery is a separate patch-equivalent branch directly above `f51b237`;
  it does not bring newer PostOnce Production-integration commits into staging.
- Existing staging: `dpl_9dJjBLBkCTCTX8Dgv3FffinSoUDD`, Supabase `qcdpegwjofrqnfudyrqq`.
  Production last audited deployment: `dpl_39CqDEmPyFTgjTnRoHc18TPFebfL`.
  These identities are prior read-only audit evidence, not a new deployment check.
- Preserve Terrace Coffee — QA Test, the historical synthetic publishing records,
  single-send configuration and the engaged PostOnce emergency stop. No hosted data or
  controls were accessed or changed during implementation. No environment secrets copied.
- Original working directories remain untouched. Git metadata is isolated under
  `/tmp/voom-track-a-completion-source` because the original `.git` is read-only.

## Requirement 1: one discovery policy

One shared `NEXT_PUBLIC_VOOM_DEFERRED_FEATURES` switch defaults off. Only `1` enables
new deferred discovery; it is a **build-time** setting and requires a new build.
No live setting has been changed. This flag is not an entitlement or publishing stop.

With the default, the six primary menu entries and five phone tabs remain. Campaigns,
Contacts and audiences are absent from global search; their tables are not queried.
The search placeholder, Plan links, Email setup/flow entry points, channel selectors,
Channels cards and Results' YouTube management link use the common policy. Turning the
switch on restores the relevant deferred discovery, including Campaigns/Contacts menu links.

Compatibility: legacy deep links still resolve. Saved Email choices and active Email work
remain manageable; an owned YouTube selection/connection, including disconnected/expired
history, remains discoverable for that owner. Settings and Brand save the complete selection,
not only visible choices. Historical Library/Calendar/Results records are not filtered out.
Privacy/account email, Google Login, provider permission checks, jobs and billing are unchanged.

## Requirement 2: one-off Create posts in Plan

Plan includes a separate **One-off posts** section. It works without an active generated
Plan. The server uses authenticated owner scope plus an exact current-owner request header.
The opt-in `standaloneOnly` filter selects `source_plan_id IS NULL` before existing bounds;
normal Library reads retain their original scope. Instagram, TikTok, YouTube and LinkedIn
use their existing state readers and open the existing shared Editor.

- Unscheduled drafts say **Draft · Unscheduled**, with no invented date.
- A draft with a proposed time says **Time set**, never falsely Scheduled.
- Canonical scheduled queue states retain their existing labels and business-timezone display.
- These records never enter the generated week, coverage/cadence counts or weekly bulk review.
- Published/rejected records stay in Library history. The section is bounded to 50 recent
  standalone rows per existing channel group and discloses the bound with a Library link.
- Existing drafts need no backfill. Reading Plan does not save, approve, schedule or generate.
- Save events refresh the section. Stale owner responses are ignored; failed reads show a
  retryable error, not an authoritative empty state.

## Regression design and evidence

New behavioral tests execute the real search route with both flag values, verify no hidden
search-table reads, render Channels for new and legacy owners, and preserve full preferences.
Embedded PostgreSQL tests execute the real Library readers and route against isolated fixtures:
multiple owners, planned/standalone drafts, no active Plan, null/proposed dates, unchanged draft
rows/approval versions/queue counts/Calendar counts, read failures and stale-owner refusal.
The browser fixture covers refresh/error/retry, correct shared-editor selection, stale owner
responses and 440/1280px fit. It compiles, but Chromium exits before launch here; browser
acceptance remains NOT TESTED. No live providers or hosted databases are used by these tests.

Final targeted command (run in the candidate worktree):

```sh
node --test tests/track-a-visibility.test.mjs tests/track-a-plan-one-off.test.mjs tests/track-a-plan-one-off-browser.test.mjs tests/one-off-post.test.mjs tests/wave-1-navigation.test.mjs tests/voom-2-shell.test.mjs tests/voom-core-workspace-v2.test.mjs tests/production-readiness.test.mjs tests/marketing-plan-lifecycle.test.mjs tests/wave2-3-unified-editor.test.mjs tests/home-needs-you.test.mjs tests/teach-mara.test.mjs tests/library-timezone.test.mjs tests/unified-library.test.mjs tests/wave-2-2-youtube-onboarding.test.mjs tests/email-sms-provider-security.test.mjs
```

Integration candidate: **207 tests: 190 passed, 0 failed, 17 skipped**. Skips are not passes.
`npm run typecheck` and the production Webpack build pass. Build used dummy public Supabase
settings, no credentials or application stubs. `npm run lint` exits 0: no errors, 15 existing
warnings outside the changed files. Changed-file lint must remain warning-free.

The full `npm test` diagnostic ran once during implementation: 3597 tests, 3334 passed,
224 failed, 39 skipped. Its introduced import-resolution/changed-copy assertions were
corrected; the full suite is not claimed green. A separate unchanged-baseline replay and
final candidate comparison of the 60 historically failing files is recorded in the evidence
JSON. Existing failures include legacy source/migration/entitlement expectations, trend/date
fixtures and browser availability. Do not expand this change into unrelated fixes.

## Migrations, rollback and compatibility

**No new or modified SQL migration; no data migration/backfill.** No auth, approval, worker,
provider, credit or PostOnce writer change is introduced by this patch. The default optional
reader argument preserves existing callers. Reverting the application patch removes only
presentation/read integration and leaves all customer content intact.

The integration baseline already contains PostOnce 0099/0100 and associated source changes;
this task neither applies nor authorizes them. Use the f51b237-based staging candidate to
preserve current staging source. Do not deploy the integration branch over that staging
merely to test Track A. Any later deployment/alias change needs separate owner authorization.

## Manual staging acceptance — all NOT TESTED on this candidate

| Order | Exact action after separately authorized staging deployment | Expected result | Status |
|---|---|---|---|
| 1 | Confirm deployment SHA, staging Supabase binding, fictional workspace and engaged stop | Correct isolated candidate; prior history/configuration retained | NOT TESTED |
| 2 | Open `/app/home`; inspect desktop menu, mobile drawer and search placeholder | Six default entries, five phone tabs, no deferred-feature invitations | NOT TESTED |
| 3 | Search a known synthetic Campaign/Contact term, then `terr` | No hidden groups; normal content search remains usable | NOT TESTED |
| 4 | Open `/app/connections`, Settings → Channels and Brand → posting preferences without editing | Fresh discovery omits deferred choices; legacy owned history/selections remain manageable | NOT TESTED |
| 5 | Open `/app/plan` with the existing Terrace Coffee draft | One-off section shows same title/channel, Draft and Unscheduled; dated-week/coverage counts unchanged | NOT TESTED |
| 6 | Click that row's Open editor, inspect caption, then Close without saving | Existing shared Editor opens exact saved draft; no new approval/schedule/media | NOT TESTED |
| 7 | Open Library → Drafts and Calendar | Same saved draft remains; unscheduled draft is not plotted on a date; earlier records intact | NOT TESTED |
| 8 | With separately approved fixture writes, make/save a text-only manual draft and return to Plan | It appears once; edited text persists without approval or schedule | NOT TESTED |
| 9 | With two approved test accounts, switch owners while a read is pending | Other owner's records never appear or open | NOT TESTED |
| 10 | Repeat steps 5–7 at 440 × 956 and desktop; simulate read failure/retry locally | Fits viewport, explicit unavailable state, safe recovery | NOT TESTED |
| 11 | In a separate local/mock build only, build with flag `1` | Deferred menu/search/discovery returns consistently; permissions unchanged | NOT TESTED |

Do not generate, connect channels, approve, schedule, publish, alter billing or change the
emergency stop for this checklist. Steps requiring fixture writes need separate authorization.
QA-BRAND-001 and QA-UX-001 remain open; no existing manual PASS is broadened.
