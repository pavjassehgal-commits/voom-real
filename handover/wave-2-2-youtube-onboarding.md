# Wave 2.2 — YouTube onboarding visibility (local only)

Branch: `feature/wave-2-2-youtube-onboarding`.
Worktree: `/Users/pavjassingh/Documents/GitHub/voom-real/.worktrees/wave-2-2-youtube-onboarding`.
Exact starting Production baseline: `c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`.
Candidate: the local commit containing this report; exact SHA is reported at handoff.
This branch is independent of Wave 2.1. No hosted changes, push or deployment.

## Behavior and trace

The baseline already offered Instagram, TikTok and LinkedIn to fresh customers.
`emptySetupDraft` has no selected channels; the active website/description
extraction does not fill channel selections. `ONBOARDING_CHANNELS` remains those
three choices, so new setup screens, suggestions and summaries do not introduce
YouTube. No global channel vocabulary was removed or filtered.

`onboardingChannels` is a visibility helper. It adds the existing YouTube option
only for the owner's prior selection or connection history. It is not an
entitlement, connection check, publishing authorization or feature-wide disable.

For incomplete setup, `loadSetupState` reads only `owner_user_id` from the owner's
`youtube_connections` row through the existing authenticated/RLS client. A row of
any status preserves access, including disconnected accounts that may need to
reconnect. No tokens, refresh, OAuth, credentials or provider calls are involved.
The server also recognizes owned business preferences, confirmed kit channels and
saved setup progress. It passes only a history boolean to the client. Unavailable
reads stop restoration rather than inventing an empty editable state. Completed
customers still bypass setup entirely and incur no new connection query.

The active three-screen setup keeps saved channel arrays verbatim and shows an
existing YouTube selection checked. A connection alone reveals an unchecked option;
it does not add YouTube to planning preferences. An owner-bound local recovery
selection also stays visible, including after deselection during that visit.
Another owner's cache/connection cannot reveal or restore it. The server page
retains its owner-keyed remount on account switches.

All three existing setup channel validators now accept a saved YouTube-only
selection, avoiding a resume dead end. This does not offer YouTube to new users
or restrict users from choosing it separately in Channels/Brand. It does not
approve posts, generate paid media, schedule or publish anything.

The retained legacy eleven-screen wizard uses the same visibility helper for
previous selections. Its Brand editor's operating section is already excluded
in onboarding mode; the full post-setup Brand/Settings list stays unchanged.
The actual customer route continues to use three-screen setup.

## Preserved boundaries

- No migration; 0087 remains Wave 2.1, and 0088–0090 remain reserved for Track B.
- No stored preferences, connections, queues, drafts or published content were
  migrated, filtered, removed or rewritten by this slice. Loading setup is read-only.
  Explicit existing setup-save actions retain their normal behavior.
- No YouTube OAuth, token refresh, scheduling, publishing, reconciliation or
  compliance-erasure code changed. Channels/Brand/Settings retain YouTube access.
- The primary navigation remains Home, Plan, Create, Library, Results, Brand;
  Channels and Settings remain utilities. No navigation file changed.
- No Creative Director folders, media provider/overlay or post-generation route
  changed. No starter-credit, automation-mode, price or editor work was included.

## Focused validation

**37 passing checks:**

- 32/32 setup and legacy-onboarding checks, including fresh visibility on all
  three rendered screens, prior preferences/kit/progress resume, connected and
  disconnected history, owner switching, identity-only real SDK GET serialization,
  unavailable reads, preserved connection snapshots and YouTube-only completion.
- 4/4 selected existing YouTube regressions: mocked token refresh, actual SQL
  queue-owner isolation, OAuth route safeguards and sanitized owner-scoped APIs.
- 1/1 navigation/visibility compatibility check.

TypeScript (`next typegen && tsc --noEmit`), changed-file ESLint with zero warnings
and whitespace checks pass. No broad suite was run. Providers/network responses
were mocked; no real payment, paid AI, email or publishing occurred.

**Browser acceptance is BLOCKED, not passed.** The isolated real-component fixture
for 1440px and 375px compiled and parsed, but failed opening its local server with
`listen EPERM: operation not permitted 127.0.0.1`. No browser interactions executed.
SSR markup checks passed. The fixture is opt-in and needs execution in an allowed
local environment or separately authorized isolated staging:

```sh
VOOM_RUN_WAVE22_BROWSER=1 node --test tests/wave-2-2-youtube-onboarding.test.mjs
```

It checks hidden fresh setup, checked legacy selection, deselection without losing
access, connected-but-unselected history, account switches, foreign/owned recovery
and horizontal overflow. It blocks network operations and does not build posts.

Other focused commands:

```sh
node --test tests/wave-1-setup.test.mjs tests/onboarding-v2.test.mjs
node --test --test-name-pattern='^refresh keeps the existing|^owner isolation holds across every queue surface|^the status/queue/settings/performance routes stay|^the connect/callback routes are' tests/youtube-provider.test.mjs
npm run typecheck
```

Logs: `/tmp/voom-wave22-{focused,youtube,browser,typecheck,lint,browser-lint}.log`.

## Files changed

Application:

- `lib/voom/onboardingData.ts` — scoped visibility helper; default/full lists intact.
- `lib/voom/setup-actions.ts` — owner-only history read and YouTube-only completion.
- `lib/voom/setup.ts` — valid legacy planning selection.
- `lib/voom/mutations.ts` — matching setup-save validation only.
- `app/app/onboarding/page.tsx` — forwards owner-scoped history.
- `components/voom/onboarding/ThreeScreenOnboarding.tsx` — existing/history visibility and recovery.
- `components/voom/onboarding/OnboardingWizard.tsx` — retained legacy selection visibility.

Tests/documentation:

- `tests/wave-1-setup.test.mjs`
- `tests/wave-2-2-youtube-onboarding.test.mjs`
- `ARCHITECTURE.md`
- `DECISIONS.md`
- `handover/next-session.md`
- `handover/wave-2-2-youtube-onboarding.md`

## Remaining isolated acceptance and integration

No confirmed functional P0/P1/P2 defect from runnable checks. Browser interaction
and layout acceptance remains open. The extra owner-scoped metadata read depends
on the existing 0047 authenticated SELECT/RLS grant; that migration is already in
the exact baseline. A failed metadata read deliberately blocks setup restoration.

When separately integrating with Wave 2.1, retain its starter eligibility/default
logic in `mutations.ts` and its setup comment change alongside this slice's narrow
channel validator/history changes. Do not replace those files wholesale. Keep
both branches' handover/decision entries. No integration or hosted staging work
was performed here; Track B's reserved files and migrations are untouched.
