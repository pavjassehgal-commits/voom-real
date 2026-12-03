# Wave 2 — Production build import-boundary correction

Branch: `integration/wave-2-starter-youtube`.
Starting candidate: `9e750daeeb35f3b5e386fb1f8cc3bfbe4f3f2796`.
Production baseline: `c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`.
Final candidate: the local commit containing this report; exact SHA is in handoff.

## Confirmed P0 and exact fix

Settings is a Client Component. It imported `effectiveAutomationMode` from
`automation-safety.ts`, whose new starter eligibility dependency imports
`server-only`. TypeScript and the earlier test harness did not reject that chain;
the actual Next production compiler does. This was missed in earlier verification.

- Move the existing pure function, without changing its body/signature, into
  `lib/voom/effective-automation-mode.ts`. Its entire runtime dependency graph is
  this module, `lib/voom/automation.ts` and public static `lib/billing/plans.ts`.
- Settings imports that pure module directly.
- Keep a compatibility re-export in `automation-safety.ts` for server callers;
  mark the whole safety module explicitly `server-only`.
- All existing server authorization, pause/resume, receipt lookup and plan/mode
  enforcement functions remain unchanged. No sensitive billing module was made
  browser-importable. A display helper's eligibility argument is not a spending
  authorization or trusted source of eligibility.

No credit, provenance, reservation, settlement, refund, account default, YouTube,
approval, publishing, database or media-engine implementation changed.

## Validation

**43 focused tests passed; zero failed:**

- Five new boundary regressions: emitted runtime import traversal (ignores erased
  type imports); a positive control rejecting the server module; Settings and
  Client Component direct-import protection; effective-mode matrix including
  starter Assisted and fail-closed/downgrade behavior; actual server authorization
  using mocked owner receipt/pause/plan data; unchanged migration hash.
  These are five test cases, with related assertions grouped within them.
- 36 existing merged setup/legacy onboarding tests, including starter eligibility,
  resume, Manual preservation, YouTube visibility/history, owner isolation and
  failure handling. These use test doubles, not database credit mutations.
- Two selected existing normalization/authorization regressions (Free/Pro/Max
  caps and legacy/unset values denied autonomous authorization).

Changed-file ESLint passed with zero warnings. Whitespace checks passed.

**Actual Next.js production build: PASS with an isolated local font-fetch fixture.**
`npm run build -- --webpack` executed the real Next.js 16.3.6 production compiler,
TypeScript, page-data collection, static generation, optimization and build traces;
it completed with exit code 0. No application module was stubbed for this build.

The first normal build failed only because `fonts.googleapis.com` DNS resolution
returned ENOTFOUND. To finish the actual compiler pipeline locally, the second
build used Next's existing `NEXT_FONT_GOOGLE_MOCKED_RESPONSES` test hook with a
fixture under `/tmp`, substituting a local system font for the four Google font
fetches. Dummy public Supabase settings pointed to `https://local-build.invalid`;
no private keys, provider configuration or hosted credentials were supplied.
Application font declarations, package/build scripts and Next configuration were
not changed. The fixture and generated `.next` output are local test artifacts;
staging must build the source with its normal fonts/environment.

Commands:

```sh
node --test tests/wave-2-automation-boundary.test.mjs tests/wave-1-setup.test.mjs tests/onboarding-v2.test.mjs
node --test --test-name-pattern='^Free/Pro/Max|^authorization boundaries:' tests/automation-mode-normalization.test.mjs
npm run build -- --webpack
NEXT_TELEMETRY_DISABLED=1 NEXT_FONT_GOOGLE_MOCKED_RESPONSES=/tmp/voom-wave2-font-fixture.cjs NEXT_PUBLIC_SUPABASE_URL=https://local-build.invalid NEXT_PUBLIC_SUPABASE_ANON_KEY=local-build-placeholder npm run build -- --webpack
```

Logs: `/tmp/voom-wave2-boundary-{focused,modes,lint,build,build-offline}.log`.

## Migration and staging handoff

0087 SHA-256 remains:
`a6c10fe697b2e003902c9a70f599ffaa91b6029c9c0923e2cd0f1e0831b44cee`.
The SQL is byte-identical to the accepted source that the user reports applied to
isolated staging. No migration was edited, renumbered or applied by this task.
No 0088–0090 or Creative Director/shared media-engine file changed.

Reuse Claude's reported **7/7 native PostgreSQL** and **45/45 real GoTrue/PostgREST**
staging results; these were not rerun or independently reverified in this local
fix. Local browser hosting remains unavailable from the prior listener EPERM;
no protected-browser acceptance is claimed here.

The confirmed client/server build blocker is fixed. **Ready for Claude to rebuild
this source candidate normally and resume protected-browser acceptance.** The
remaining external build caveat is local Google Fonts DNS; no functional
P0/P1/P2 is confirmed from the focused correction's runnable checks.
No Production/staging writes, deployment, push, provider calls, credit mutations,
emails or publishing occurred. No broader suite or unrelated feature work ran.

## Files changed

- `app/app/(shell)/settings/page.tsx`
- `lib/voom/automation-safety.ts`
- `lib/voom/effective-automation-mode.ts` (new)
- `tests/wave-2-automation-boundary.test.mjs` (new)
- `ARCHITECTURE.md`
- `DECISIONS.md`
- `handover/next-session.md`
- `handover/wave-2-build-boundary-fix.md` (new)
