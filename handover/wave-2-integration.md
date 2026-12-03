# Wave 2 — Local starter credits + YouTube visibility integration

Branch: `integration/wave-2-starter-youtube`.
Worktree: `/Users/pavjassingh/Documents/GitHub/voom-real/.worktrees/wave-2-starter-youtube`.
Production baseline: `c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`.

Exact source tips were verified clean before integration:

- Wave 2.1: `feature/wave-2-1-starter-credits` at `f559fd9225e62e2681fa0dd58a51b83a0e020fed`.
- Wave 2.2: `feature/wave-2-2-youtube-onboarding` at `51341f871158c8c983853f2fad39d421b52bce04`.

Their common ancestor is the exact Production baseline. The integration worktree
was created there, fast-forwarded to the exact Wave 2.1 candidate, then merged
with the exact Wave 2.2 candidate. The resulting merge commit retains both source
commits as ancestors; no source branch or main was changed. Identify the final
integration SHA with `git log -1`; it is also supplied in the final handoff.

## Conflict resolution and changes

Four textual conflicts were resolved:

- `ARCHITECTURE.md`, `DECISIONS.md`, `handover/next-session.md`: retained both
  accepted slices' entries and added integration status.
- `tests/wave-1-setup.test.mjs`: combined Wave 2.1's starter eligibility/reset flags
  with Wave 2.2's empty YouTube connection fixture. All tests from both survive.

The two shared application files merged without a textual conflict and were
reviewed intentionally:

- `lib/voom/mutations.ts` retains receipt-backed Free Assisted checks and INSERT-only
  defaults. Resume and duplicate-insert recovery cannot reset an existing Manual
  choice. Its setup validation also accepts an existing YouTube-only selection.
- `lib/voom/setup-actions.ts` retains Wave 2.1's initialization behavior and adds
  Wave 2.2's owner-only, identity-only connection read/history boolean and legacy
  YouTube-only completion validation. It neither filters preferences nor claims
  starter credits during setup.

No production-code correction beyond the accepted union was needed.
New integration-only files: `tests/wave-2-integration.test.mjs` and this report.
The test drives actual setup actions through disposable embedded PostgreSQL with
actual authenticated RLS on user-side reads/writes, actual grant/default triggers,
actual billing functions and a provider-submission counter. External fetch is
forbidden. The harness admin port has service-style superuser bypass; existing
focused SQL tests independently verify function privileges/browser-role refusal.

The full baseline-to-candidate file manifest appears below. Individual slice
reports remain in `handover/wave-2-1-starter-credits.md` and
`handover/wave-2-2-youtube-onboarding.md`.

## Combined behavior

- Genuinely new auth accounts receive exactly one nonexpiring 15-credit receipt.
  Setup, retries, logins and account switches cannot regrant it.
- New Free accounts default to Assisted, with final human approval retained.
  Three explicit five-credit starter-funded images are allowed; a fourth is
  denied unless independently entitled through a paid plan. Free ordinary credits
  cannot extend the starter image exception. Funding/refunds/replay guards remain.
- Fresh setup offers Instagram, TikTok and LinkedIn. Prior owned YouTube choices
  or connections reveal the legacy option; a connection alone never selects it.
- Existing accounts get no retroactive gift or default reset. Existing credit
  history/balances, paid entitlements and YouTube selections/connections remain.
- Channels management, OAuth, token refresh, queues, publishing, erasure and the
  six-entry navigation are preserved. No new approval/publishing authority exists.

Migration `0087_new_account_starter_images.sql` is unchanged from Wave 2.1:
SHA-256 `a6c10fe697b2e003902c9a70f599ffaa91b6029c9c0923e2cd0f1e0831b44cee`.
No renumbering, new migration or 0088–0090 file was introduced. No Creative Director
folder, shared media provider/overlay or unified editor change was introduced.
The post-generation route contains only the already accepted Wave 2.1 changes.

## Focused evidence on the combined tree

- **90 passed, zero failed, one opt-in browser test skipped** across the merged
  setup fixture, legacy onboarding, Plan words, final-approval SQL, starter funding
  SQL/service guard tests and navigation compatibility.
- **4/4 new integration tests passed**: new signup/setup/three pictures/fourth
  refusal; old YouTube-only resume with unchanged credits/modes/connections;
  concurrent setup retries preserving Manual and one grant; cross-account
  setup/YouTube isolation under actual RLS and owner-bound recovery.
- **94 distinct focused checks passed in total.** No broad suite ran.
- TypeScript, zero-warning ESLint on all changed code/tests, and whitespace checks
  pass. Funding helpers, migration 0087 and Wave 2.2's visibility components are
  identical to their accepted source versions.
- Browser opt-ins were explicitly attempted on the combined tree. Both fixtures
  compiled/parsed, then failed opening the local listener with `listen EPERM:
  operation not permitted 127.0.0.1`. Neither desktop/375px browser scenario ran.
  These are blocked checks, not browser passes. SSR markup checks passed.

Commands:

```sh
node --test tests/wave-2-integration.test.mjs
node --test tests/wave-1-setup.test.mjs tests/onboarding-v2.test.mjs tests/wave-1-plan-words.test.mjs tests/wave-1-final-approval-sql.test.mjs tests/wave-2-1-starter-design-audit.test.mjs tests/wave-2-2-youtube-onboarding.test.mjs
npm run typecheck
VOOM_STARTER_BROWSER=1 VOOM_RUN_WAVE22_BROWSER=1 node --test tests/wave-2-1-starter-browser.test.mjs tests/wave-2-2-youtube-onboarding.test.mjs
```

Logs: `/tmp/voom-wave2-{integration,focused,typecheck,lint,browser}.log`.
Embedded PostgreSQL serializes execution. Concurrent Promise submissions test
application retry behavior and funding bounds, not independent backend-session
races. Reuse the existing native runner and unresolved Wave 2.1 native acceptance
gap rather than claiming native concurrency passed here. Real GoTrue/PostgREST
HTTP integration was not exercised; only isolated SQL and SDK serialization.

## Independent staging handoff

**Ready for independent isolated staging verification, subject to separate
staging authorization. No confirmed integration P0/P1/P2 issue remains from the
runnable focused checks. This is not Production release approval.**

Claude's acceptance should cover:

1. Real GoTrue signup/confirmation and PostgREST role/privilege behavior with 0087,
   including existing accounts excluded and grant failure rolling back signup.
2. Independent-session reserve/retry/settle/refund races (the seven-case native
   runner remains available), three explicit pictures with mocked providers and
   denial of a fourth, funding history and cross-account isolation.
3. Desktop/375px new Free setup (15 credits, Assisted, no YouTube), Manual choice
   and setup retry/resume, and old selected/connected YouTube resume without
   changing balances/modes/connections. No paid providers/publishing/emails.
4. Missing/unavailable history and entitlement reads fail closed; preserve the
   existing authenticated YouTube metadata SELECT/RLS grant already in baseline.

Apply the unchanged 0087 only in a separately authorized isolated environment,
refresh its PostgREST schema cache and deploy this combined application candidate
there. The existing Wave 2.1 rollout lock/signup and rollback cautions still apply:
do not remove provenance/replay guards or drop funding attribution after grants
are issued. The new YouTube history read intentionally blocks setup restoration
if metadata cannot be verified. No hosted migration/application/deployment,
Production/staging write, GitHub push, payment, provider call, email or publishing
was performed by this integration task.

## Full changed-file manifest versus Production baseline

- `ARCHITECTURE.md`
- `DECISIONS.md`
- `app/api/automation-mode/route.ts`
- `app/api/mara/media/[id]/route.ts`
- `app/api/posts/[id]/generate/route.ts`
- `app/app/(shell)/automations/page.tsx`
- `app/app/(shell)/brand/page.tsx`
- `app/app/(shell)/mara/page.tsx`
- `app/app/(shell)/settings/page.tsx`
- `app/app/(shell)/today/page.tsx`
- `app/app/onboarding/page.tsx`
- `components/voom/brand/BrandHub.tsx`
- `components/voom/mara/MaraOverview.tsx`
- `components/voom/onboarding/OnboardingWizard.tsx`
- `components/voom/onboarding/ThreeScreenOnboarding.tsx`
- `components/voom/operating/AutomationMode.tsx`
- `components/voom/today/TodayDashboard.tsx`
- `handover/next-session.md`
- `handover/wave-2-1-starter-credit-design.md`
- `handover/wave-2-1-starter-credits.md`
- `handover/wave-2-2-youtube-onboarding.md`
- `handover/wave-2-integration.md`
- `lib/billing/entitlement-guard.ts`
- `lib/billing/ledger.ts`
- `lib/billing/plans.ts`
- `lib/billing/starter.ts`
- `lib/coordinator/service.ts`
- `lib/coordinator/state.ts`
- `lib/voom/automation-safety.ts`
- `lib/voom/mutations.ts`
- `lib/voom/onboardingData.ts`
- `lib/voom/server-data.ts`
- `lib/voom/setup-actions.ts`
- `lib/voom/setup.ts`
- `lib/voom/types.ts`
- `lib/voom/workflow/read.ts`
- `lib/voom/workflow/service.ts`
- `lib/voom/workflow/words-service.ts`
- `scripts/wave21/run-starter-native.sh`
- `scripts/wave21/starter-concurrency.mjs`
- `supabase/migrations/0087_new_account_starter_images.sql`
- `tests/ai-usage-cost-tracking.test.mjs`
- `tests/brand-kit-context.test.mjs`
- `tests/campaigns-v3-pglite.test.mjs`
- `tests/campaigns-v3-unified-channels.test.mjs`
- `tests/multi-social-core.test.mjs`
- `tests/wave-1-plan-words.test.mjs`
- `tests/wave-1-setup.test.mjs`
- `tests/wave-2-1-starter-browser.test.mjs`
- `tests/wave-2-1-starter-design-audit.test.mjs`
- `tests/wave-2-2-youtube-onboarding.test.mjs`
- `tests/wave-2-integration.test.mjs`
- `tests/youtube-provider.test.mjs`
