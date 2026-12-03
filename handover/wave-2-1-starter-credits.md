# Wave 2.1 — Local starter-credit implementation

Branch: `feature/wave-2-1-starter-credits`.
Worktree: `/Users/pavjassingh/Documents/GitHub/voom-real/.worktrees/wave-2-1-starter-credits`.
Production baseline: `c1d17d41a475e3c5c95a9e21c4d5f00383b523fe`.
Approved proposal: `a22fa1a0be97692d45eaf32be21779be3e92c248`.
Candidate: the local commit containing this report; exact SHA reported at handoff.
No Production/staging migration, write, deployment or GitHub push occurred.
No payment, AI provider, email or publishing was invoked.

## Account eligibility and exactly-once funding

`0087_new_account_starter_images.sql` takes a transaction-scoped lock on
`auth.users` while installing an AFTER INSERT trigger with a durable rollout
cutoff in protected trigger metadata. Existing/in-flight accounts are excluded;
null/backdated creation timestamps are excluded conservatively. Updating an old
account's creation date, logging in, confirming email, opening another workspace,
resuming setup or switching accounts cannot issue a receipt. No backfill runs.

`initialize_auth_starter_images` inserts exactly one 15-credit grant using the
existing unique generation key `starter_image_trial:v1:<auth-user-id>`. The grant
and account INSERT commit/roll back together. A malformed key collision aborts
account creation; unexpected historical use of this namespace aborts the whole
migration. There is no client-callable grant/claim endpoint. New functions use
fixed search paths; receipt/default trigger functions are not executable by
anon, authenticated or service-role RPC clients.

`starter_credit_state` and `media_credit_balance` are service-only RPCs. The server
supplies the authenticated owner; no client eligibility or balance is accepted.
RLS still prevents browser writes to the ledger and foreign account access.

## Funding, reservations and entitlement

One additive ledger column, `starter_credits_used`, records either zero or an
entire five-credit explicit image allocation on a reserved/settled/refunded row.
Historical amounts/status/history remain unchanged. No partial funding is needed.

`reserve_media_credits` uses the existing owner advisory transaction lock shared
with settlement/refund, plus a shared lock on the actual business plan/mode. It
validates the actual saved account, source, media type, cost, receipt and balance.
A same-key retry debits once; a foreign, mismatched or refunded key cannot fund a
new job. A repeated starter reservation does not grant a second provider submission
at the application guard. The legacy regeneration path refuses to reset an already
starter-funded attempt; a new picture requires a new attempt and debit.

| Account/request | Funding and result |
| --- | --- |
| Eligible new Free, explicit image | Five starter credits only; three successful images maximum |
| Free after gift exhaustion | Denied even with ordinary grants/purchases; paid-plan entitlement is separate |
| Existing Free | No starter grant, no new Assisted/image entitlement |
| Paid explicit five-credit image | Starter allocation first when available, otherwise ordinary funds |
| Paid video or automatic media | Ordinary funds and all existing paid-plan/mode/toggle checks |
| Free video/automatic media/Autopilot | Denied |

Starter funds do not expire or reset. Ordinary monthly allowance/grant/purchase
rules remain unchanged. The identified starter receipt and starter-funded debits
are excluded from ordinary monthly sums, preventing duplicate credit/debit.
Upgrade/downgrade and month rollover cannot restore the gift.

Settlement remains the existing RPC. Refund preserves allocation on the audit
row, refunds a failed/cancelled reserved attempt once, and rejects reusing that
attempt afterward. A settled successful starter picture stays consumed, so
refund/retry cannot create a fourth picture. Ordinary settled-refund behavior is
unchanged. Missing/corrupt provenance or accounting failure fails closed.

## Assisted and safeguards

`default_starter_approval_mode` defaults only an eligible workspace INSERT with
no explicit mode to Assisted. Explicit Manual and every existing row remain
unchanged. Setup resume and duplicate-insert recovery never reapply a default.
The cohort keeps Assisted after spending its gift. The global Free plan definition
still disallows general paid media and Autopilot.

Scoped server mode checks allow social drafting/planning and request human
approval. The shared authorization helper requires explicit social-planning
opt-in for the starter exception; email/other paid work retains its original gate.
No approval, scheduling, publishing, TikTok consent or cancellation path was changed.
Migrations 0085/0086 and existing settlement/approval functions are unchanged.

## Focused evidence

- **76/76 PASS**: actual embedded PostgreSQL/PGlite SQL, actual service/guard
  modules with mock provider submissions, setup/API/SSR controls, Plan image
  quotes and existing final-approval SQL regressions. Includes signup retries,
  boundary/backdated accounts, grant rollback, three/four images, competing
  submissions, refund/settlement ordering, mixed funds, plan/month transitions,
  owner isolation, RLS/privileges, unavailable/corrupt evidence and protected-table
  snapshots. Only the three intended existing function definitions change.
- **6/6 PASS**: selected migration compatibility/order tests, including applying
  the entire schema through 0087; only newest-migration assertions were updated.
- **PASS**: `npm run typecheck`, changed-file ESLint with zero warnings,
  `git diff --check`, native-runner JavaScript and shell syntax checks.
- Actual Supabase SDK request serialization routes through the real SQL functions:
  bounded POST RPC, no JSON URL filter, no client funding/eligibility inputs.
  This intercepts transport; **real PostgREST HTTP was not tested**.
- **BLOCKED**: fresh native PostgreSQL initialization failed at `shmget` with
  `Operation not permitted`. Embedded PGlite serializes queries, so its competing
  requests/order tests do not prove independent-session concurrency. The checked-in
  runner has seven lock-barrier cases; these have not passed natively here.
- **BLOCKED**: mock-only real-component browser test (1440px/375px) parsed its
  bundle, then failed opening `127.0.0.1` with `listen EPERM`. It did not execute
  browser interactions. SSR control locks/copy pass; browser acceptance is open.

Commands (from this worktree):

```sh
node --test tests/wave-2-1-starter-design-audit.test.mjs tests/wave-1-setup.test.mjs tests/wave-1-plan-words.test.mjs tests/wave-1-final-approval-sql.test.mjs
node --test --test-name-pattern='^migrations 0001|^migrations 0047|^migration 0046 backfills|^migration 0075 applies|^0061 applies|^0045 backfills' tests/ai-usage-cost-tracking.test.mjs tests/brand-kit-context.test.mjs tests/campaigns-v3-pglite.test.mjs tests/multi-social-core.test.mjs tests/youtube-provider.test.mjs tests/campaigns-v3-unified-channels.test.mjs
npm run typecheck
VOOM_STARTER_BROWSER=1 node --test tests/wave-2-1-starter-browser.test.mjs
```

Native runner: start with `env -i PATH=/usr/bin:/bin /bin/bash
scripts/wave21/run-starter-native.sh <absolute-node> <absolute-pg-bin>
<absolute-pg-driver>`. It creates a private, fresh Unix-socket cluster under `/tmp`,
checks its identity, creates its own database and refuses existing/hosted targets.
No dotenv, existing credentials or TCP connection is used. It retains disposable
logs and stops the server on exit. Never aim it at a shared database.

Local logs: `/tmp/voom-wave21-{focused,migrations,ts,lint,native,browser}.log`.
Native init failure: `/tmp/voom-starter-pg.36JxNa/init.log`.

## Remaining isolated staging gates

No confirmed functional P0/P1/P2 issue remains from runnable focused checks.
The candidate is prepared for separately authorized isolated acceptance, not
Production-ready evidence. Before release:

1. Run the seven native independent-session lock/race checks.
2. Exercise real GoTrue signup/account confirmation and real PostgREST service-only
   RPCs/RLS: save defaults, reserve/settle/refund, stale retries and switched users.
   A receipt failure intentionally rolls back signup; verify this against the
   hosted auth role rather than assuming the embedded auth fixture is equivalent.
3. Run the mock-only desktop/mobile browser check and actual isolated account UI.
4. Apply 0087 once before deploying its application wiring, refresh the PostgREST
   schema cache and verify the exact migration number/namespace on the target.
   The migration briefly blocks auth INSERTs; assess on the isolated target.
   Missing RPCs fail closed. Do not remove 0087 or return to funding-unaware
   application handlers after gifts are issued: keep funding attribution,
   starter replay guards and receipt ownership intact during any rollback.

No further product decision is required. YouTube hiding, unified editor and
Creative Director remain future work; this slice does not implement them.
