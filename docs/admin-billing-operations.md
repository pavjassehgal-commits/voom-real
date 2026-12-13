# Admin plan changes and gifted credits

## Current release status — 6 December 2026

Native PostgreSQL 17.6 acceptance **10/10 PASS**, provided by the operator's normal Mac Terminal.
The migration checksum matches the original candidate exactly. The combined release merges
exact deployed Google source `206f1e601fef66b6299b2e49bde01955a53f4418` into the admin candidate;
all three Google runtime files remain byte-identical. Its Git archive checksum exactly matches
the accepted deployment record for `dpl_B8XuTzJP6wf2CSP7jwbiR9GEerbg`. Focused combined checks
**51/51 PASS**; typecheck PASS. The test-only Supabase scaffold now includes the Auth role needed
by existing migration 0091. Production Google code/configuration has not been changed.

Release remains pending isolated hosted API/Table Editor acceptance and a successful deployment
build. Local default build cannot follow the shared dependency symlink; webpack fallback reaches
Google Font fetching and fails because this execution session cannot resolve the network. No
production build PASS is claimed. The normal Mac Terminal can reach both API hosts (308/404),
while this execution session still fails DNS.

The next executable step, from this worktree with clean committed source, is:

```sh
python3 scripts/admin-billing/hosted-acceptance.py
```

This script uses existing authenticated Supabase/Vercel access, never asks for or prints keys,
and **refuses every Production write**. It checks matching billing prerequisites, disabled staging
cron jobs, safe staging configuration, and live Google preservation. It applies only 0093 in
`qcdpegwjofrqnfudyrqq`, creates four brand-new `example.invalid` fixtures, tests service-role HTTP
plan/gift/retry/reservation/permission behavior, and leaves one fixture for the real Table Editor
form check. No real account is upgraded or gifted, no provider is called, and no app is deployed.
The fixtures and append-only test receipts remain in isolated staging for review; they are not
deleted by the script. It records progress before hosted writes and refuses blind reruns. If it
stops, inspect its saved record before continuing. Successful output ends with
`STAGING_POSTGREST_ACCEPTANCE_PASS_UI_PENDING`; real Table Editor and build/deployment remain.

The sections below record the original implementation and verification history. Historical
"not authorized" statements are superseded by the user's explicit release authorization; the
prohibition on real account upgrades or credit gifts remains.

## Original implementation status

Implemented locally on `codex/admin-plan-credit-grants`, from accepted local Wave 2.4 application
source `0d3a54ca605843fd77791e276fa390ff5ad0f105`. This task did not re-verify the serving
Production deployment, apply hosted SQL, change any account or use payment/generation providers.
The new controls will exist in Supabase **only after migration 0093 is separately reviewed and
applied and the dependent application is released**. No actual grant is authorized by the examples.

Supabase's hosted **Authentication → Users** page is Supabase's interface; this repository cannot
add custom plan/credit buttons to that screen. Use Authentication → Users to identify a user, then
use the dedicated admin view/form under **Table Editor**. This requires existing trusted project
administration access. No ordinary VOOM account is made an administrator.

## How the operator uses it after release

1. Open **Table Editor → `voom_admin_user_accounts`**. Find the exact email or UUID. Check the
   business name, onboarding status, `current_plan`, and credit balances. A missing business means
   the person must complete onboarding before a plan change; a credit gift can wait for onboarding.
2. Open **Table Editor → `voom_admin_billing_changes` → Insert row**.
3. Fill the seven input fields below. Leave server-filled receipt fields alone.
4. Save once. The plan/credit change and audit receipt commit together. Refresh the user lookup
   and have the user refresh VOOM/Billing to see the authoritative state.
5. If the response is lost, look up the **same request key** in the audit table. Do not create a
   fresh key to retry an uncertain grant. A duplicate Table Editor insert is refused safely; the
   backend RPC returns the original receipt for an identical retry.

| Input field | What to enter |
|---|---|
| `request_key` | Unique reference, 8–160 letters/digits/colon/underscore/hyphen, e.g. `courtesy-20261206-001`. Reuse it for retries. |
| `target_email` | Exact VOOM signup email. Trim/case normalization is applied; missing or ambiguous matches are refused. |
| `new_plan` | `free`, `pro`, or `max`; leave NULL for credits only. |
| `expected_plan` | The current plan you just reviewed; required when setting `new_plan`. A stale value rejects the whole request. |
| `bonus_credits` | Whole number 0–1,000,000. Use 0 for plan only. This is a credit amount, not a currency/payment. |
| `reason` | Meaningful explanation, 4–500 characters. |
| `operator_label` | Your name/operator reference, 2–120 characters. This is a human-supplied label; the database role is also captured. |

The server fills target UUID, plan before/after, applied time, database roles and the resulting
credit summary. Receipts are append-only under normal operation. Privileged SQL owners can
always change database definitions; this is an auditable admin workflow, not protection against
an administrator disabling its safeguards.

Examples, with a **synthetic nonexistent address**, not an instruction to apply to a real account:

| Intent | `new_plan` | `expected_plan` | `bonus_credits` |
|---|---|---|---:|
| Free → Max | max | free | 0 |
| Give a Free user 50 credits without upgrading | NULL | NULL | 50 |
| Free → Pro plus 100 extra credits | pro | free | 100 |

Trusted backend clients can use the service-only RPC instead of the Table Editor:

```sql
select public.admin_change_user_billing(
  p_request_key => 'courtesy-20261206-001',
  p_target_email => 'recipient@example.invalid',
  p_reason => 'Approved complimentary access',
  p_operator_label => 'Project operator',
  p_new_plan => 'max',
  p_expected_plan => 'free',
  p_bonus_credits => 0
);
```

No public application route or browser-held service key is introduced. Never expose the service
key to customers or put entitlements in editable Auth user metadata. Customers cannot read the
admin user list, insert requests, call this RPC, or rewrite receipts.

## Plan and credit rules

- Plan changes are complimentary manual assignments, effective until another authorized change.
  They do not create a subscription, invoice or charge. Free/Pro/Max retain their existing monthly
  allowances (0/150/500). Spent/reserved credits are not reset by switching plans repeatedly.
- A plan change never turns on Autopilot or automatic paid media. Actual tier changes turn the
  automatic-paid-media toggle off, preserve valid Manual/Assisted modes and move an invalid
  mode to Manual. It does not cancel previously approved schedules or alter platform consent.
- Gifted credits are a separate **nonexpiring** pool. Existing monthly grants/purchases keep
  their existing month-based behavior. Historical grants are not reclassified.
- Existing onboarding and mode-confirmation requirements still apply; a gift does not confirm
  an incomplete setup/automation choice on the owner’s behalf.
- Gifts allow a Free account to explicitly request images/videos; they do not grant Assisted to
  a legacy Free account, automatic generation, Autopilot, approval or publishing consent.
  Existing starter eligibility still controls that separate Assisted exception.
- For explicit images, available starter credits are used first. Otherwise paid monthly credits
  are used before gifted credits. A video can split monthly/gift funding. Gifts never fund
  automatic generation, even on Max.
- A database reservation locks the owner and records the exact bonus-funded amount. Both used
  and reserved amounts stay allocated across month boundaries. Refunds restore that same pool
  once, following the existing refund rules; settled starter pictures remain consumed.
- A new admin gift never recreates starter eligibility or restores the one-time three-image gift.
- To undo a wrong plan, make a new audited request using the current expected plan. Negative
  credit gifts/clawbacks are intentionally unsupported; do not delete grant/ledger/audit rows.
  A credit correction/revocation workflow would need separate review of already-spent funding.

## Integrity and safety

Migration 0093 adds an admin request/receipt table, private lookup view, an admin-funded debit
column and protected functions. The existing credit ledger, balance and reservation boundaries
remain authoritative. Grant provenance is the exact immutable admin receipt plus its ledger row,
not a client flag, email prefix or Auth metadata. Corrupt/missing receipts fail closed.

Request-key locks serialize retries; owner locks match the existing reservation/refund/settlement
lock. Plan changes lock the business and compare `expected_plan`. The Auth target row is read-locked
while resolving the account; it is never updated, confirmed, reset, linked or assigned a role.
No profile/business is fabricated for an unonboarded user. Combined requests fail atomically.

Namespace preflight refuses preexisting `admin_bonus:v1:` ledger IDs. Trigger-only functions are
not callable by anon/authenticated/service clients. A service client can insert only input columns;
all receipt values are populated by the database. Reasons and operator labels are mandatory.
The admin lookup exposes email/UUID only to trusted server/project roles, never customer roles.

## Release and rollback

1. Independently review SQL/application changes and reconcile against the actual serving source.
   This branch intentionally does not integrate the parallel Google/Auth or MARA Memory work.
2. Check migration numbering/ledger; 0093 is new and has not been applied to any hosted database.
3. Apply 0093 before the dependent application. Do not issue any admin grant until the new app is
   active: old clients do not understand the new funding pool and may fail closed on balances.
   With no admin activity, existing monthly/starter balances remain unchanged during this window.
4. Deploy separately with authorization. Verify native Supabase Table Editor and real service-role
   PostgREST behavior, exact account isolation, a complimentary plan and an explicit gift on safe
   isolated fixtures. Do not submit real paid media as part of acceptance.
5. Test two simultaneous PostgreSQL sessions: duplicate keys, plan/grant versus reservation,
   stale competing upgrades, and grant/refund races. Local PGlite interleavings are not a claim
   of native PostgreSQL contention testing.

Rollback: revert the dependent application and fence/drain admin/media mutations first. The
rollback script uses bounded lock waits and **refuses if any admin request or bonus-funded work
exists**. It must never erase applied grants or audit records. After real activity, prefer a
forward fix or a separately reviewed data-preserving migration; do not force this rollback.
An older application may not display/redeem the pool, so application rollback is not a complete
recovery for customers with gifts. Keep the new database provenance intact.

Future payment-gateway integration must explicitly reconcile complimentary plan assignments
with subscription/webhook authority; it must not silently overwrite manual grants. This feature
neither implements nor modifies payment processing.

## Local verification

| Check | Result |
|---|---|
| Admin grants + starter funding + Billing render + plan rules | **61 tests: 57 pass / 0 fail / 4 existing intentional skips** |
| New admin SQL/guard tests (included above) | **20 pass**: installation without account grants, plan-only, gifts on Free, retries, corrupt provenance, tenant isolation, roles, stale plans, refunds, month rollover, starter separation, mixed funding, plan cycling and rollback |
| Updated migration-order checks | **6 pass / 0 fail** |
| `npm run typecheck` | **PASS**, exit 0 |
| `npm run lint` | **PASS**, zero errors / 14 existing warnings |
| Full suite, final bounded run | **3225 total: 2964 pass / 214 fail / 47 skipped** |
| Clean unchanged source comparison | **1071 tests in the 66 failing files: 857 pass / 214 fail**; final named failure set matches exactly |
| Whitespace / patch check | **PASS** |

The full suite is **not green**. The comparison was against clean separate source at
`0d3a54ca605843fd77791e276fa390ff5ad0f105`, with the same installed dependencies, not against
Production services. It reran the failed files, not a second complete baseline suite. There are
no final candidate-only failing test names. Existing failures include stale source/fixture
expectations after earlier migrations/releases and environment/browser constraints.

Initial broad checks identified six expected-newest-migration assertions, updated to include
0093 without weakening the other checks. The original starter rollout fixture ignores the new
zero-valued funding column in its old-row comparison and supports the additional protected
eligibility RPC. The original 1ms website timeout test varied between runs; its source was left
unchanged, and it passed in the final full run. No unrelated runtime fixes were made.

The unrestricted initial `npm test` attempt exited 7 before totals. The final run used four worker
processes and a disposable task-specific temporary directory. Disk pressure also affected one
shell inspection; no user files or hosted objects were removed to recover space. Focused checks
were rerun successfully. No real multi-session PostgreSQL, hosted PostgREST/Table Editor journey,
production build, provider generation or publishing test was performed; those remain release gates.
PGlite serialized interleavings are not native PostgreSQL contention evidence.

The new SQL provides real transaction/permission/locking behavior in embedded PostgreSQL. No
customer was used as a fixture. The four existing skips are the repository's intentional old credit
integration placeholders, covered by newer SQL checks; full-suite browser/environment skips remain.


No production/staging customer records, hosted configuration, Google hook, credentials, approval
rules, queues, social accounts or publishing were changed. No paid generation was invoked.

## Exact changed files

- `ARCHITECTURE.md`
- `DECISIONS.md`
- `app/app/(shell)/mara/page.tsx`
- `app/app/(shell)/settings/page.tsx`
- `components/voom/settings/BillingModes.tsx`
- `handover/next-session.md`
- `lib/billing/entitlement-guard.ts`
- `lib/billing/ledger.ts`
- `lib/billing/plans.ts`
- `lib/billing/starter.ts`
- `lib/coordinator/state.ts`
- `lib/voom/workflow/read.ts`
- `lib/voom/workflow/words-service.ts`
- `tests/ai-usage-cost-tracking.test.mjs`
- `tests/brand-kit-context.test.mjs`
- `tests/campaigns-v3-pglite.test.mjs`
- `tests/campaigns-v3-unified-channels.test.mjs`
- `tests/multi-social-core.test.mjs`
- `tests/wave-2-1-starter-design-audit.test.mjs`
- `tests/wave-2-billing-display.test.mjs`
- `tests/youtube-provider.test.mjs`
- `docs/admin-billing-operations.md`
- `supabase/migrations/0093_admin_plan_credit_grants.sql`
- `supabase/rollbacks/0093_admin_plan_credit_grants.sql`
- `tests/admin-plan-credit-grants.test.mjs`

## Authorized release resumption — 6 December 2026

Release is **blocked before any Production change**. Candidate `bee566313e7269605d8233f2ce13be4d4161ec74`
is clean at the start of this resumption. Browser inspection confirms current deployment
`dpl_B8XuTzJP6wf2CSP7jwbiR9GEerbg`; matching Google release evidence reports source
`206f1e601fef66b6299b2e49bde01955a53f4418`. The CLI-uploaded deployment does not expose a Git
source SHA in its visible detail page. That source must still be reconciled before deployment;
**do not deploy the original admin candidate unchanged**, as it predates the live Google work.
The parallel Google worktree contains uncommitted work and must not be reset or copied blindly.

A read-only Production SQL query confirmed ledger entries 0087, 0091 and 0092, with no 0093,
and confirmed `voom_admin_billing_changes` is absent. Number 0093 is therefore available at this
preflight, subject to an immediate recheck before application. No hosted migration was applied.
No Google provider, hook, admission policy, account, identity, session or deployment was changed.

Both API hostnames (`api.vercel.com`, `api.supabase.com`) still fail DNS resolution from this
execution session. Vercel CLI 66.6.0 `whoami` reports `network_error`, not an authentication
rejection. Browser Vercel access is authenticated as `pavjassehgal-commits`.

Prepared a disposable Unix-socket-only native runner with ten independent-session checks:
zero-activity installation; concurrent RPC and Table Editor duplicate keys; grant/reservation;
plan/reservation; stale competing upgrades; grant/refund in both orders; overspend prevention;
and service-role/customer-role isolation. It uses only synthetic `example.invalid` fixtures in
a fresh temporary cluster, never dotenv or hosted credentials. Syntax checks pass. Execution
**did not reach any check**: PostgreSQL initialization failed with `shmget: Operation not permitted`.
There is no native contention PASS, hosted PostgREST PASS or Table Editor acceptance PASS.

Run from this worktree in a normal local execution session that permits PostgreSQL shared memory:

```sh
bash scripts/admin-billing/run-native.sh /usr/local/bin/node /Users/pavjassingh/Documents/voom-e1-pg/node_modules/@embedded-postgres/darwin-arm64/native/bin /Users/pavjassingh/Documents/voom-e1-pg/node_modules/pg/lib/index.js
```

The runner always stops its own disposable server on exit and retains logs. It refuses hosted
or existing database targets. After native acceptance, isolated hosted service-role PostgREST
and native Supabase Table Editor checks remain required before Production migration/application
release. No real account upgrade or credit grant is authorized. See the sanitized preflight
record in `docs/evidence/admin-billing-release-preflight-20261206.json`.

## Hosted preflight diagnostic — 6 December 2026

The first operator-run hosted script stopped with Supabase Management API HTTP 400 before
creating its progress record. The progress record is absent and precedes all hosted mutations,
so this attempt made no migration, fixture, plan or credit writes. The original error handling
hid the failing check and SQL error message. The runner now labels each check, surfaces only
SQL error messages from the database-query endpoint, and supports a read-only diagnostic:

```sh
python3 scripts/admin-billing/hosted-acceptance.py --check-only
```

This option returns before the progress record and every hosted mutation. It does not bypass
any release check or change the SQL migration. Inspect its output before choosing a correction;
do not blindly rerun the mutating mode. Python syntax and the CLI help path are verified.

## Missing staging history correction — 13 December 2026

The operator's read-only diagnostic identified the actual failure: staging has no
`supabase_migrations.schema_migrations`. The runner now discovers catalog history before
querying it. It inspects recognized existing history when present and refuses unknown alternative
history shapes. An environment without CLI history is verified through nine required billing
function definitions and role privileges, ledger column/constraint fingerprints, and the two
active starter triggers compared against Production. It also refuses any existing 0093 object,
column or recorded version and requires paused staging jobs. Empty matching function lists fail.

No history schema is created and no older version is fabricated. When a recognized history table
already exists, only 0093 is recorded in the same transaction as installation. Otherwise the
operation report preserves the exact reviewed SQL checksum without changing history storage.
The transaction refuses if CLI history appears after an absent-history preflight.

Validation: 9 offline regression tests PASS; catalog SQL executed against the actual embedded
PostgreSQL migration baseline PASS (9 functions, 2 starter triggers); real 0087 schema acceptance
and disabled-trigger rejection PASS; patch whitespace PASS. Existing native PostgreSQL 17.6
10/10 acceptance is preserved and was not repeated. No live check PASS is claimed. The hosted
record remains absent, confirming the earlier attempt stopped before its write boundary.

Next operator command from this worktree:

```sh
python3 scripts/admin-billing/hosted-acceptance.py --check-only
```

This remains read-only. The execution session's Supabase connection still times out at the
proxy. Because the main project has advanced since the original December 6 source, do not
release the old combined candidate unchanged: reconcile the latest serving source, Google
Connect/configuration, migration numbering and security changes before any Production rollout.

## Reviewed trigger-only ACL difference — 13 December 2026

Read-only native Supabase dashboard queries identified the exact mismatch: all nine required
billing/starter function bodies are identical between Production and staging. The only inspected
function privilege difference is `protect_business_automation_mode()`: service_role EXECUTE is
false in Production and true in staging. anon/authenticated EXECUTE is false in both. Both
catalogs confirm its return type is `trigger`. This matches the stricter Production boundary;
no role grant, revoke or security definition was changed in either hosted environment.

The preflight recognizes only that exact source hash (`7acd0ea7ca4589cc81ed795f66a0a834`),
zero-argument trigger return type, identical signature/all other metadata, and exact permission
direction. Every other source or ACL difference still fails. The reviewed difference is recorded
in acceptance evidence instead of being hidden. The current staging site alias
`https://voom-postonce-staging.vercel.app` is accepted alongside the existing protected staging
URLs; the database reference, project identity and secret-key safeguards remain mandatory.

14 preflight regression tests PASS, including rejection of changed source, ordinary callable
functions, customer privileges and the opposite permission direction. An embedded PostgreSQL
probe confirmed that even with service EXECUTE granted this trigger function cannot be called
as an RPC, while its installed INSERT trigger still runs with service EXECUTE denied. The probe
needed the missing harness-only INSERT permission on its disposable businesses table; no
hosted permission was changed. This is not a rerun or replacement of the existing native 10/10.

Browser checks also confirmed identical ledger-column and constraint fingerprints and active
starter trigger shapes; staging has no admin table, no CLI history table and zero active jobs.
Production's existing ledger reaches 0101 and has no 0093. These are read-only observations,
not Production release acceptance. Latest serving source/security must still be reconciled
before any application rollout. No customer plans, credits, Auth configuration or jobs changed.

Next isolated acceptance command (includes its own fresh preflight and refuses Production writes):

```sh
python3 scripts/admin-billing/hosted-acceptance.py
```

It applies/tests only isolated staging with new synthetic fixtures. Do not repeat this mutating
mode blindly after a saved progress record exists. Inspect that record first.

## Resume after staged installation and API 401 — 13 December 2026

The first mutating staging run installed exact 0093 and verified preservation of pre-existing
accounts/balances. Its progress record contains the four exact synthetic UUIDs and the installation
PASS. The script then received HTTP 401 while probing the staging Data API, before any plan,
gift or reservation RPC. The installer must not be rerun or its progress record deleted.

The test runner incorrectly sent a modern secret key as a Bearer JWT. Headers now send modern
secret/publishable keys only via `apikey`, preserving the legacy JWT header path when applicable.
No key rotation, new credentials, provider settings or application environment edits were made.
Guidance: https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys . A live API
PASS is still required; the observed 401 alone did not establish the complete server error cause.

Prepared `scripts/admin-billing/resume-hosted-acceptance.py`. It accepts only the original pre-API
checkpoint, verifies all seven installed function bodies/security settings against the reviewed
SQL, verifies unchanged prerequisite functions and protected admin boundary, checks the original
four test accounts have no plan/gift/reservation activity, and compares preservation/Google state.
It never reinstalls SQL or creates replacement accounts. Every API request key is saved before
the first mutating RPC; a later uncertain response blocks automatic resume pending reconciliation.
It verifies anonymous API authentication before treating permission denials as a security PASS.

24 offline preflight/header/resume regressions PASS. All seven recovery source fingerprints and
search paths match an actual embedded PostgreSQL installation. Existing native 10/10 acceptance
was not rerun. The original checkpoint is preserved byte-for-byte in the pre-API evidence file.
The execution session can now reach Supabase; attempt the guarded resume before asking the
operator for further manual Terminal work. Production release/source reconciliation remains
outstanding and no real customer upgrade or credit gift is authorized.
