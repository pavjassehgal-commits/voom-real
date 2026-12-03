# Wave 2.0 — Plan weekly note

> **Superseded readiness finding:** a0aabd9 is blocked before staging because its
> whole-JSON CAS URL and retained note history are unbounded. See
> [the atomic persistence proposal](wave-2-weekly-note-persistence-proposal.md).
> A single additive service-only function requires approval before implementation.
> The original validation below is historical and does not validate that correction.

Baseline: `fc9cf6534f3154ee3514f9d3dffb0b9ba6cbcd4c`.
Local branch: `feature/wave-2-plan-weekly-note`.
Worktree: `/Users/pavjassingh/Documents/GitHub/voom-real/.worktrees/wave-2-plan-weekly-note`.

## Behavior and storage

Plan Stage 1 now contains the optional “Anything happening this week?” textarea,
its example placeholder, an 800-character counter, and an explicit save button.
Unsaved or unavailable notes block Build/Replenish rather than being silently ignored.

Reuse `marketing_plans.source_summary.weeklyNotes[YYYY-MM-DD]` on the authenticated
owner's active plan. Keys are Monday dates in the account's saved timezone; the
field displays Monday–Sunday dates. Old weeks remain separate and are not copied
forward. Blank/whitespace notes normalize to no note. The existing database RLS
and explicit owner filters remain in place. There is no browser-only persistence.

If no plan exists, the first nonempty note creates only the existing empty Plan
header using the planner's shared helper; it does not create a conversation,
post, approval, picture job or credit operation. This establishes the plan header
(and its existing cadence anchor) when the first note is saved. Empty saves need
no header. Existing-plan edits change only source_summary and its update timestamp.

Writes compare-and-swap the entire JSON while checking the previous note. A
concurrent unrelated metadata update is retried; conflicting edits to this week's
note fail with an explicit reload path. Notes, other metadata and other weeks are
preserved. Stale-owner requests and old-week saves fail closed.

`runOwnerWorkflow` reads the saved note once, alongside the existing active-plan
read. Its established `weeklyNote` context reaches MARA's existing user payload
once per generated post prompt, without an additional AI request or brand-context
injection. Saved notes are restricted to slots in the matching calendar week,
including when a rolling horizon spans two weeks. Explicit onboarding weeklyNote
input retains precedence and its existing run-wide behavior, including empty input.
A Plan tab also supplies its week key so a stale-week Build cannot silently run.

No new migration or further product decision is required. Starter credits,
YouTube setup hiding and editor unification are recorded in DECISIONS.md for later
slices, with no implementation in this commit. Creative Director is untouched.

## Validation

- 59/59 focused tests pass, no skips: 8 new persistence/API/MARA tests plus 51
  existing Plan lifecycle, words-review, planning-only and cost-safety regressions.
- New persistence tests execute the real note service and API against PGlite with
  migration 0009's existing table/constraints. They cover account/week separation,
  refresh/new-client reads, 800/801 characters, whitespace, exact metadata-only
  edits, stale tabs, concurrent metadata and same-note writes, failed reads,
  calendar rollover, onboarding precedence and exactly one note per MARA prompt.
- MARA handoff tests use the real workflow service and prompt builder with a
  mocked provider and a narrow rolling-engine test double. Existing regression
  suites exercise the real rolling engine/service and mocked external providers.
- TypeScript: `npm run typecheck` passes.
- Targeted ESLint across the changed TS/TSX and test files passes without warnings.
- Real Chrome checks of the actual PlanWorkspace/PlanWeeklyNote components and
  compiled application CSS at 1440px and 375px: save, remount/navigation-equivalent
  reload, account switch, dirty-state Build blocking, empty save, owner/week Build
  payload, and no horizontal overflow. API responses were mocked. Both fixtures
  completed and returned the expected values with no alert errors.
- The standard browser runner cannot bind localhost in this sandbox (EPERM).
  The browser test has an optional self-contained fixture output mode used for
  the connected-browser checks; that mode intentionally reports a test skip,
  not a Node browser-test pass. No hosted app or live sign-in QA is claimed.
- No paid generation, publishing, deployment, push, Production or staging changes.

Focused commands:

```sh
node --test tests/wave-2-weekly-note.test.mjs tests/wave-1-plan-words.test.mjs tests/planning-only-execution.test.mjs tests/marketing-plan-lifecycle.test.mjs tests/manual-replenish-cost-safety.test.mjs
npm run typecheck
node --test tests/wave-2-weekly-note-browser.test.mjs
```

The last command needs a local environment allowing loopback and Chromium.
For a self-contained fixture instead:

```sh
VOOM_WEEKLY_NOTE_BROWSER_FIXTURE=/tmp/voom-wave2-browser-acceptance.html node --test tests/wave-2-weekly-note-browser.test.mjs
```

## Files changed

- `DECISIONS.md`
- `app/api/plan/route.ts`
- `app/api/plan/weekly-note/route.ts`
- `components/voom/operating/PlanWorkspace.tsx`
- `components/voom/operating/PlanWeeklyNote.tsx`
- `lib/voom/workflow/service.ts`
- `lib/voom/workflow/plan-header.ts`
- `lib/voom/workflow/weekly-note.ts`
- `lib/voom/workflow/weekly-note-service.ts`
- `tests/planning-only-execution.test.mjs`
- `tests/wave-2-weekly-note.test.mjs`
- `tests/wave-2-weekly-note-browser.test.mjs`
- `handover/wave-2-plan-weekly-note.md`
