# PostOnce TikTok — Production integration candidate (publishing OFF)

Branch `feature/postonce-prod-integration`, prepared locally from the staging
candidate `f51b237` (Production `6717c01` + the PostOnce commits). Nothing in
this document has been applied to any database or deployed anywhere.

## What the candidate contains

- The general PostOnce adapter, connect flow (hidden unless configured),
  routing, worker, reconciliation, webhook receiver (unregistered), post reader,
  in-flight locks and approval safeguards, plus migrations 0095–0098, the
  Production privilege fix 0099 (see P0), the privilege hardening 0100, and
  their rollbacks.
- **Removed** (staging-only): the single private test send route
  (`app/api/integrations/postonce/single-send`), its runner
  (`lib/postonce/single-send.ts`), its runbook, its `POSTONCE_SINGLE_SEND_*` /
  `POSTONCE_TIKTOK_SINGLE_SEND_ENABLED` configuration, and the worker's targeted
  `runPostOnceTikTokAuthorizedSend` entry point. A boundary test fails if any of
  them returns.
- **Kept**: migration 0098. Its database emergency stop is installed ENGAGED,
  and its claim returns nothing unless the stop is released AND one live send
  authorization exists. No application code in this candidate can release the
  stop or grant an authorization; both are service-role SQL functions only.

With no `POSTONCE_*` environment variable set (Production today), the connect,
callback and status routes report PostOnce as unavailable, the webhook route
answers 503 `webhook_unconfigured` before any database access, the single-send
route does not exist (404), the connect card is hidden, TikTok
approvals use the direct path exactly as before, and the always-on PostOnce
queue reads return "no locks" when the tables are absent (other read errors
fail closed).

## Production migration history (read-only findings, 2026-12-12)

Ledger (`supabase_migrations.schema_migrations`) on `spqkkbznzxxkdtexyqzh`:
0001–0051, 0055–0059, 0061, 0065, 0069, 0074, 0075, 0078, 0080, 0083–0087,
0091, **0092**, 0094. No PostOnce object exists.

### 0092 — recorded on Production, absent from the repository

- Ledger row: version `0092`, name `google_controlled_admission_disarmed`,
  one stored statement (md5 of the statement text `30913c8acac3f7751ffa9ee0c65e5763`).
- Content: a Google OAuth *controlled-test* admission hook
  (`public.voom_google_controlled_admission_hook`) and a private
  `controlled_test` table, installed DISARMED. It is unrelated to PostOnce and
  touches none of the objects 0095–0098 depend on.
- No file `supabase/migrations/0092_*.sql` exists on any git ref.
- This candidate does **not** create a 0092 file, edit the ledger, or alter the
  hook. Recommended (separate owner decision): check in the exact stored
  statement as `0092_google_controlled_admission_disarmed.sql` so the repository
  matches Production history.
- Numbering: 0095–0098 follow 0094 with no collision. 0088–0090 and 0093 are
  unused on Production and absent from this branch.

### Checked-in migrations without a Production ledger row

0062, 0063, 0064, 0066, 0067, 0068, 0070, 0071, 0072 have no ledger rows, but a
read-only presence probe shows their objects ARE on Production, except 0066's
`enforce_post_draft_asset_size` trigger function (Production instead keeps the
older `post_draft_assets_byte_size_check` constraint: the known 50 MiB upload
limit). None of these objects is created or replaced by 0095–0098.

## Staging versus Production: objects 0095–0098 depend on

`scripts/postonce/schema-compare-prod-staging.mjs` (read-only catalog query,
fingerprints only) compares 8 pre-existing tables (`mara_drafts`, `businesses`,
`post_draft_assets`, `tiktok_publish_queue`, `content_calendar_items`,
`tiktok_connections`, `mara_conversations`, `auth.users`) and every trigger
function on them plus `set_updated_at` and `sync_approved_tiktok_draft`.

Identical on both: every function body used by 0095–0098 (including
`sync_approved_tiktok_draft`, `tiktok_publish_queue_guard`,
`guard_draft_approval_integrity`, `bump_draft_version_for_media`,
`withdraw_unapproved_draft_jobs`), every RLS policy, and every column 0095–0098
read or reference.

Different (none referenced by 0095–0098):

| Area | Staging only | Production only |
|---|---|---|
| Projects work | `businesses.active_project_id`, `mara_drafts.project_id` / `project_context_captured`, their FKs/indexes, `pin_artifact_project` trigger | — |
| TikTok direct pull | `tiktok_hold_downloading_asset` (post_draft_assets), `tiktok_release_direct_pull` (tiktok_publish_queue) | — |
| Asset size (0066) | `enforce_post_draft_asset_size`, `post_draft_assets_byte_size_limit`, `origin` default | `post_draft_assets_byte_size_check` |
| Auth triggers | — | `enroll_password_google_user`; `initialize_new_auth_starter_images` body differs |
| Grants | `service_role` EXECUTE on several trigger functions; broader `service_role` table grants on `businesses`, `mara_conversations`, `tiktok_connections` | narrower grants |

Consequences:

1. Staging is not a schema replica of Production. The staging acceptance of
   0095–0098 ran next to extra triggers Production does not have; the PGlite
   suites (which apply the repository's migrations, closer to Production's
   lineage) are the primary evidence, plus a pre-flight on Production itself.
2. 0095–0098 use only `security definer` functions for writes, so the narrower
   Production `service_role` table grants do not affect them. Application code
   reading `postonce_*` tables relies on grants created by 0095–0098 themselves.

## P0 (fixed locally by 0099) — 0095–0098 alone cannot run on Production

Production's default privileges for tables that `postgres` creates in `public`
give `service_role` only `Dxtm` (TRUNCATE, REFERENCES, TRIGGER, MAINTAIN — no
SELECT/INSERT/UPDATE/DELETE), and give no role but `postgres` EXECUTE on new
functions; staging's give `service_role` everything. Verified read-only
(`pg_default_acl`, 2026-12-12; evidence in
`voom-backups/postonce-prod-integration-20261212/prodpriv2.*`).

0095–0098 grant EXECUTE on every RPC the application calls, but the server
also reads three tables directly with the service-role client and makes one
direct write:

| Access | Code | Needs |
| --- | --- | --- |
| read `postonce_tiktok_publish_queue` | `in-flight.ts` (locks, queued ids, media holds), `post-sheet.ts`, `tiktok-routing.ts` (cancel), `webhook.ts`, `tiktok-reconcile.ts` | SELECT |
| read `postonce_tiktok_connections` | `connect.ts` (status, notice), `post-sheet.ts`, `webhook.ts` | SELECT |
| read `draft_tiktok_provider_claims` | `tiktok-routing.ts` (provider holder) | SELECT |
| worker `sending` → `unresolved` | `tiktok-publish-worker.ts` (`markUnresolved`) | UPDATE on 4 columns, plus EXECUTE on the two CHECK-constraint validators it evaluates |

Without them the reads fail with 42501 and the in-flight checks fail closed by
design, so TikTok draft screens, campaigns, plan reconciliation and post
deletion would error for customers with TikTok drafts. The validator EXECUTE
gap was found only by the real-PostgreSQL test: PostgreSQL checks EXECUTE on
functions in CHECK constraints for the updating role. Staging acceptance
(permissive defaults) and the PGlite suites (superuser) could not see either.

**Fix: `supabase/migrations/0099_postonce_service_role_grants.sql`** (additive,
idempotent, self-verifying), service_role only:

- `SELECT` on `postonce_tiktok_publish_queue`, `postonce_tiktok_connections`,
  `draft_tiktok_provider_claims`;
- `UPDATE (status, claimed_at, claim_token, failure_code)` on the queue (the
  guard triggers still decide which transitions are legal);
- `EXECUTE` on `postonce_valid_platform_post_id(text)` and
  `postonce_valid_platform_post_url(text)` (IMMUTABLE SQL regex predicates
  that read no table; 0097 already grants the third validator).

Nothing to anon, authenticated or PUBLIC; nothing revoked; no policy,
function body, trigger, stop or authorization change. Guarded rollback:
`supabase/rollbacks/0099_postonce_service_role_grants.sql` (refuses unless the
ACLs are exactly what 0099 produced on Production defaults).

Proof:

- `scripts/postonce/real-postgres-privileges.mjs` — real PostgreSQL 17,
  a NON-superuser migration owner like Production, Production's default ACLs
  asserted byte-for-byte; reproduces the P0 before 0099, runs the real
  `lib/postonce` modules as service_role after it, checks the exact ACL diff,
  denials, stop and rollback (36/36).
- `tests/postonce-service-role-privileges.test.mjs` — the same under PGlite in
  the normal suite, plus a static guard: every table created from 0095 on must
  revoke client roles, and every direct server access to one must have an
  explicit service_role grant.

**Hardening: `supabase/migrations/0100_postonce_service_role_hardening.sql`.**
Under Production defaults service_role also inherited TRUNCATE, REFERENCES,
TRIGGER and MAINTAIN on five 0095 tables (provider claims, connect states,
status semantics, connections, queue) and REFERENCES, TRIGGER and MAINTAIN on
webhook events. None is used: the app never truncates, locks or maintains
these tables; all 40 SECURITY DEFINER functions and every trigger run as
`postgres`; foreign-key checks run as the owner. TRUNCATE also skips the row
guards, so it could erase queue, consent and send history unguarded (the
real-PostgreSQL control proved service_role could truncate connect states
and take an exclusive lock on the queue before 0100). 0100 revokes exactly
those four privileges from service_role on all nine PostOnce tables and
grants nothing. After it, service_role holds only: SELECT on the queue,
connections, provider claims, emergency stop and send authorizations;
UPDATE on four queue columns; EXECUTE on the RPCs and two validators.
Guarded rollback: `supabase/rollbacks/0100_postonce_service_role_hardening.sql`
(restores the post-0099 ACLs byte-for-byte; refuses on any other state).
While 0100 is applied the 0099 rollback refuses, enforcing reverse order.

Residual: the column-level UPDATE has been tested through the PostgREST-shaped
test bridge, not real PostgREST; verify it on a Production-default database
before enabling sending (the publishing-off release never issues it).

## Release order (publishing OFF), each step separately authorized

1. Backup / snapshot evidence of Production (ledger, PostOnce object count = 0,
   cron job 8 paused, TikTok queue empty).
2. Apply 0095 → 0096 → 0097 → 0098 → 0099 → 0100 to Production in order, in
   ONE release window (never 0095–0098 without 0099), each in one transaction,
   each followed by its ledger row. Verify: emergency stop ENGAGED, zero
   PostOnce rows, zero authorizations, provider-guard trigger present,
   service_role SELECT true and anon/authenticated SELECT false on the three
   tables, service_role holds no TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on any
   PostOnce table, direct TikTok draft sync still succeeds.
3. Deploy this candidate with **no** `POSTONCE_*` variables (Production scope
   only; never on `voom-real` Preview, which uses the Production database).
4. Acceptance: Google Login, approvals, TikTok/YouTube/Instagram drafts,
   deletion, Brand Kits, billing administration, campaigns; PostOnce connect
   card hidden; PostOnce routes unavailable.

Rollback: redeploy `dpl_39CqDEmPyFTgjTnRoHc18TPFebfL` (`6717c01`); the inert
migrations can stay (with no PostOnce rows the provider guard always yields to
the direct path). Database rollbacks exist in `supabase/rollbacks/` and must run
in reverse order (0100 → 0095). Never roll back 0095–0098 while keeping
the application that reads them, and never roll back 0098 alone: that removes the
database stop and restores the general 0096 claim.

## Not in this candidate (required before customer publishing)

A scheduled worker and reconcile entry point, a general claim replacing 0098's
single-authorization claim (keeping the stop) with per-business enablement and
send limits, webhook registration and secret, an application-level stop
re-checked after the gate (the staging-only guarded sender had one), creator
option validation for public posts, customer recovery flows, and monitoring.
