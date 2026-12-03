# Wave 2.1 — New-account image trial: design approval gate

Branch: `feature/wave-2-1-starter-credits`.
Worktree: `/Users/pavjassingh/Documents/GitHub/voom-real/.worktrees/wave-2-1-starter-credits`.
Exact starting Production baseline: `c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`.
Blueprint read: `/Users/pavjassingh/Downloads/3-final-plan.html`.

**Status: design only; no starter-credit grant, migration, entitlement exception,
automation initialization or application change has been implemented.** The user
explicitly instructed stopping before the exception if current accounting cannot
safely distinguish starter eligibility/funds from general Free access. The checks
below establish that condition. This proposal is the concrete result for review.

## Approved intent and newly established gap

The user clarified that genuinely new Free accounts must actually run Assisted
and spend their 15 starter credits on three five-credit AI images. Existing
customers keep balances/settings/entitlements. Free must not gain general images,
video, Autopilot, automatic paid generation or other paid features.

Current code has two independent barriers:

1. `PLAN_CONFIGS.free` allows only Manual and no explicit media. Merely saving
   Assisted is capped to Manual by `effectiveAutomationMode`. Setup also caps its
   requested default, and migration 0071 blocks unentitled browser mode writes.
2. `voom_credit_ledger` has no funding attribution. SQL reservation and the summary
   aggregate all grants/purchases into the current UTC month's pool. They cannot
   limit a Free exception to starter funds, or tell which grant funded a particular
   reservation. Ordinary grants disappear from usable balance at month rollover.

Making Free globally Assisted/media-entitled would change existing accounts and
permit spending nonstarter grants/purchases. A prefix on a grant identifies the
receipt, but does not by itself record which funds each generation consumed.
Therefore a grant-only implementation would not meet the clarified requirement.

## Smallest proposed coherent correction

Use the existing ledger and reservation/refund lifecycle, with **one new funding
amount column**, rather than a second credit ledger or a new payment system.
No historical credit amounts, sources, statuses or timestamps are rewritten.

### 1. Durable post-rollout cohort and exactly-once grant

- Authority is the database insert of `auth.users`, not the signup action's HTTP
  result, callback/login, profile save, workspace creation or setup completion.
  Auth creation covers supported sign-in methods without modifying their flows.
- Install an AFTER INSERT trigger in an additive migration, with a fixed,
  protected rollout cutoff captured once at installation (a trigger argument can
  persist it without a configuration table). Coordinate the write boundary with
  an auth.users table lock. Validate the stored account creation time against the
  cutoff too, so backdated/imported pre-rollout accounts fail closed.
- Existing auth rows are never backfilled, even if they have no business yet.
  Confirmation/login updates, onboarding retries and recreated workspaces do not
  fire the account-creation grant. Transactions/account timestamps from before
  the boundary remain excluded; test the rollout boundary explicitly.
- Insert exactly one normal ledger row: source=grant, status=granted, credits=15,
  deterministic reserved generation key such as `starter_image_trial:v1:<owner>`.
  Leave business_id null until a workspace exists; no workspace is created as a
  side effect. The existing global generation-key uniqueness prevents duplication.
- Grant and auth creation commit/roll back together. A duplicate valid receipt is
  idempotent; a conflicting/malformed receipt fails rather than pretending the
  grant succeeded. Preflight the reserved key namespace and abort on unexpected
  pre-existing matches instead of treating old rows as eligible.
- The exact receipt becomes the durable new-account eligibility marker. Never
  trust client fields or auth user metadata for eligibility, grant size or plan.
  Grant execution is trigger-only with fixed search path and restricted privileges;
  there is no public claim/regrant endpoint.

### 2. Record which reservations spend the starter gift

- Add `starter_credits_used integer NOT NULL DEFAULT 0` to the existing ledger.
  It records starter-funded amounts on debit rows; the grant receipt still has
  credits=15 and starter_credits_used=0. Old rows retain zero funding allocation,
  so their current accounting remains unchanged.
- Constrain a nonzero allocation to an explicit user image reservation of exactly
  five credits, fully starter-funded. It is never a video or Autopilot allocation.
- Available starter funds = the single validated receipt's 15 minus its owner's
  all-time starter-funded reserved/settled amounts. Refunded rows do not consume
  the gift. Lock the owner with the existing credit advisory lock before computing
  balance and inserting the reservation. Multiple concurrent clicks cannot each
  spend the same five credits.
- Extend the existing service-only reservation transaction to read the actual
  saved plan and cohort. On Free, allow only eligible owner + explicit image +
  exact five-credit price + enough starter funds. Other grants, purchases and
  monthly allowances cannot fund this Free exception.
- Paid-plan explicit images may use remaining starter image funds first. Otherwise
  they use existing monthly accounting. Video/automatic jobs use only their
  existing paid-plan funds/permissions. No partial splitting of an image charge
  is needed because the gift and image reservations are multiples of five.
- Exclude the identified starter grant and starter-funded debit portions from
  ordinary monthly grant/usage sums, avoiding double credit/double debit. Present
  the starter image balance separately from the monthly allowance.
- Proposed gift policy: **unspent starter image credits do not expire/reset at
  month end**. This is part of the proposal, not an implemented product assumption.
  It makes the one-time three-picture gift usable after confirmation, resume or
  an upgrade. Ordinary monthly allowances/purchases retain their current rules.
- Keep existing owner/generation identity, settlement and refund guards. Preserve
  allocation on the audit row; an idempotent refund restores only that reservation's
  allocation and never raises the gift above 15. Reject mismatched/cross-owner
  idempotency keys and reuse of a refunded reservation for a fresh paid job.
  Repeated successful reservations must never masquerade as a fresh authorization.

### 3. Scoped Assisted default, without changing existing Free accounts

- Recognize the validated cohort receipt independently of remaining trial funds:
  eligible new accounts remain Assisted-capable after the three images are used.
- Initialize Assisted only on the first eligible workspace insert, as a default.
  Preserve an explicit Manual choice and all existing rows/preferences. Old auth
  users creating their first workspace after rollout do not join the cohort.
- Three-screen setup updates/resumption and its duplicate-insert recovery must not
  send/reapply a default mode to an existing row. In particular, a second tab's
  insert-conflict retry must not overwrite a Manual preference just saved elsewhere.
- Extend account-aware mode checks and the database 0071 guard in a NEW migration
  to admit only this cohort's Free Assisted mode. Do not change the global Free
  plan definition to allow Assisted for everyone. Autopilot and automatic paid
  media remain forbidden on Free.
- Feed trusted account entitlements into setup, workflow/coordinator reads, the
  automation-mode API and affected image gates/Plan DTOs. Missing/unreadable cohort
  state fails closed. A client-provided eligibility boolean cannot authorize spend.
- Preserve existing final approval, content-version, cancellation, consent and
  publishing checks. No picture request grants approval or schedules/publishes.

## Intended implementation surface after approval

- One additive migration (0087 is next locally, not reserved): new-account grant
  trigger/receipt, one ledger allocation column/constraint, narrow credit-reservation
  accounting extension and cohort-aware new-workspace/mode protection. Leave old
  migration files and historical credit records unchanged.
- `lib/billing/ledger.ts`, `entitlement-guard.ts`, and a small account-entitlement
  reader for starter availability and actual image eligibility. Keep image cost
  centralized in `credits.ts` at five, and existing paid plan prices/allowances.
- `lib/voom/mutations.ts`, `setup-actions.ts`, `automation-safety.ts`, and the
  existing mode API/workflow/coordinator/image entry points that currently use
  plan-only checks. Update only necessary account-context calls and trial display.
  Do not flip `PLAN_CONFIGS.free.allowsExplicitMedia` globally.
- No YouTube hiding, email behavior, editor unification, Creative Director,
  publishing implementation, Stripe/payment, Production or staging work.

## Focused acceptance to implement with the correction

- Account insert commits exactly one 15-credit receipt; transaction failure leaves
  neither account nor receipt; duplicate/concurrent creation and signup retries
  cannot issue a second gift. Test pre-rollout, boundary-crossing, backdated/imported
  users, confirmation/login updates and old users with no workspace.
- First workspace defaults Assisted only for new cohort; explicit Manual, existing
  Manual/Assisted/Autopilot preferences, concurrent setup fallback, resume and
  account switching remain correct. No preference reset on later logins.
- Three distinct five-credit explicit images consume the gift; the fourth is denied.
  Concurrent attempts cannot reserve over 15. Grants/purchases outside the starter
  pool cannot extend Free access. Free videos/automatic jobs/Autopilot stay denied.
- Reserve/settle/refund/idempotent retries, refunded-ID reuse, owner isolation and
  month rollover work without increasing/reissuing the gift. Upgrades/downgrades
  do not reset cohort or funds or alter existing users' monthly balances.
- Browser-role writes cannot forge eligibility, receipt or funding allocation.
  Missing receipt/read failure fails closed before any provider request.
- Snapshot unchanged old credit history and approval/media/queue data. Retain
  migrations 0085/0086 and all approval/cancellation guards.
- Focused embedded SQL/service tests plus independent PostgreSQL sessions where
  feasible, actual PostgREST request/permissions checks, TypeScript and targeted
  lint. Mock every AI/payment/publishing boundary. No broad suite rerun.

## Completed evidence in this design-only commit

`tests/wave-2-1-starter-design-audit.test.mjs`: **3/3 PASS**, targeted lint PASS.
It runs the real baseline SQL in isolated PostgreSQL/PGlite and the actual plan,
mode, credit-summary and provider-guard modules:

1. Free with 15 credits still rejects Assisted and image authorization; no provider
   or reservation port is reached through the guard. Image price remains five.
2. Raw service-only reservation SQL treats a starter-looking and ordinary grant
   identically and records no funding attribution. This is NOT a claim that Free
   can currently reach paid providers: the application guard remains closed.
3. A previous-month starter-looking ordinary grant still exists in history but
   contributes zero usable credits, establishing the month-end gap.

These diagnose the existing system, not correctness of an implemented trial.
No new migration or application file is changed. No new grant/entitlement/default
was partially shipped. No native, HTTP or browser acceptance of a trial is claimed.
No hosted writes, payment, AI generation, publishing, deployment or push occurred.

Review requested: approve the tagged starter-funding design, including the proposed
nonexpiring image-only gift, before implementing the clarified Free exception.
