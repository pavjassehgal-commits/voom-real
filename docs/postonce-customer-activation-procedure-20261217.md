# PostOnce TikTok — customer activation: release and activation procedure (prepared 2026-12-17)

Status: **prepared locally, nothing applied, pushed or deployed.** Production stays as it is: live `dpl_BCyyDVLztJDP5iUdedkp1ntGs71i`, database stop ENGAGED, app stop not released, 0 live grants, no PostOnce cron job. Every phase below needs its own owner authorization.

## What changes (one batch on `postonce-s6-customer-release`, base `e9a1472`)

| Area | Change |
|---|---|
| Duet/Stitch discrepancy | Resolved without any send: TikTok's own records show both flags were honored (`docs/evidence/postonce-duet-stitch-resolution-20261217.md`). The app's "reuse of content" switch is broader than the API's per-post flags. The consent sheet now says so. The pilot's both-OFF restriction is removed from the sender and the sheet route. |
| Routine publishing | `0105_postonce_customer_release.sql` adds a service-only `postonce_tiktok_business_releases` table and an operator release/revoke function pair. `claim_due` claims due rows of **released** businesses. `begin_send` accepts a matching one-shot grant (the 0098/0103 path, unchanged) **or** an active release, and applies the 0103 settings checks plus a daily limit under a per-business lock. |
| Multi-customer connection | Connect, callback, status and the post sheet show PostOnce only to businesses with an active release (database), replacing the 1–5 UUID env allowlist. Unreadable, absent or revoked = hidden (fail closed). |
| Consent enforcement | Unchanged and still layered: the creator's explicit choices → consent fingerprint → 0097 gate (approval, fingerprint, Pause all, cancellation, media binding, connection) → creator-info re-check at send time (privacy and interactions offered) → explicit options to PostOnce. |
| Plan limits | Sends per business per rolling 24 h: **Free 1, Pro 3, Max 10** (`POSTONCE_TIKTOK_DAILY_SENDS_BY_PLAN`). These are product-entitlement values for the owner to confirm. The release row's ceiling (1–10) caps the plan limit, and the database enforces that ceiling again. |
| Scheduled worker | `supabase/ops/postonce-tiktok-worker-schedule.sql` adds one pg_cron job, `voom-postonce-tiktok-publish-5m`, that calls `https://voom.today/api/cron/postonce-tiktok-publish` with the existing Vault reference to the Production `CRON_SECRET` (not rotated, not printed). It processes up to 3 claims per run. The rollback is `postonce-tiktok-worker-unschedule.sql`. |
| Queue display | Already fixed on this branch (`9ac9795`): scheduled PostOnce rows no longer show "queue sync not confirmed". |

Environment: `POSTONCE_TIKTOK_PILOT_BUSINESS_IDS` and `POSTONCE_TIKTOK_PILOT_DAILY_SEND_LIMIT` are now ignored; remove them after activation. `POSTONCE_TIKTOK_PILOT_PRIVACY` still gates public sends (`public_allowed`). `POSTONCE_TIKTOK_APP_STOP` remains the application stop.

## Verification done locally

- Focused PostOnce + post-sheet suite: **384/390 pass**. The 6 failures are the same 6 that fail on clean `e9a1472`: 0097 corrections, 0103 PGlite rollback, two boundary tests, restricted-era grants and the PR auto-deploy check. They predate this batch.
- The new `tests/postonce-tiktok-0105-customer-release.test.mjs` covers:
  - file integrity, guards pinned to the live Production bodies (621fefce / dae6dd65) and a verbatim rollback;
  - PGlite forward and rollback;
  - privileges, including that `service_role` cannot write or truncate the release table under Production default privileges;
  - routine sends with no grant;
  - the engaged stop, revoked releases and the daily limit at both claim and gate;
  - precedence of a live one-shot grant.
- Typecheck is clean, eslint on the changed files is clean, and `git diff --check` is clean.
- **Not done:** a real-PostgreSQL concurrency proof for 0105. PGlite is single-connection. Two concurrent first sends for one business are reasoned safe (the gate locks the release row `FOR UPDATE`) but not yet proven. This is Gate R0 below.

## Release (stops stay engaged throughout)

- **R0 Proof (local):** run a real-PostgreSQL 17 concurrency check of 0105, using the pattern of `scripts/postonce/0098-real-postgres-concurrency.mjs`. It must show two parallel gates for one business at ceiling 1 producing exactly one first send.
- **R1 Commit + PR:** commit the batch on a `--no-track` branch, push, open a PR and wait for CI green. Do not merge to `main` yet, because `main` auto-deploys.
- **R2 Staging:** apply 0105 to staging (`qcdpegwjofrqnfudyrqq`). Its guard requires the stop to be engaged. Deploy the branch to the staging host. Then:
  - release the staging business;
  - check that the sheet shows the new consent note and that connect/status are visible only when released;
  - check that a revoked business is hidden;
  - send nothing.
  This reuses S3–S6C and the Cat send for the send path itself, so no staging send or upload is needed.
- **R3 Production database:** read the live hashes back (621fefce / dae6dd65; ledger 0103/0104), confirm the stop is engaged and there are 0 live grants, then apply 0105 and add the ledger row. Read back: the table exists, there are 0 releases, the stop is engaged, and the new hashes are recorded in the evidence. With no releases and no grants, nothing can claim.
- **R4 Production app:** merge the PR. `main` auto-deploys with `POSTONCE_TIKTOK_APP_STOP` still not `released`. Record the new deployment ID; the rollback target is `dpl_BCyyDVLztJDP5iUdedkp1ntGs71i`. Read back: voom.today is on the new deployment, and PostOnce is hidden for every business because none is released.

## Activation (each step separately authorized)

- **A1 Release the first business** (Cat; ID in the local evidence receipt):
  `select public.release_postonce_tiktok_business('<cat-business-id>', 1, 'owner_cat_activation');`
  Read back one active release. Further businesses are released the same way after they connect, each with an explicit ceiling.
- **A2 Worker schedule:** run `postonce-tiktok-worker-schedule.sql`. With the database stop engaged, each run only reconciles. Watch `cron.job_run_details` and `net._http_response` (status only) for two runs: HTTP 200 and `blocked: app_stop_engaged`.
- **A3 Application stop:** set `POSTONCE_TIKTOK_APP_STOP=released` for Production and redeploy by explicit ID. The next worker runs must report `blocked: database_stop_engaged`.
- **A4 Database stop (go-live):** `select public.set_postonce_tiktok_emergency_stop(false, 'owner_customer_activation');`
  From the next 5-minute run, approved and consented rows of released businesses send within their limits. Verify:
  - the first routine send reconciles to `published`;
  - the TikTok link loads logged out;
  - privacy, comments, Duet and Stitch match the consent (read the post's `itemStruct` flags, as in the resolution evidence).
- **A5 Cleanup:** remove the two ignored pilot env variables, and record the receipt and memory.

## Rollback (fastest first; each step is independent)

1. **Stop all sends now:** `select public.set_postonce_tiktok_emergency_stop(true, 'owner_rollback');`. Takes seconds, needs no deploy, and blocks claims and in-progress gates.
2. **One business:** `select public.revoke_postonce_tiktok_business_release('<business>', 'owner_rollback');`. That business's PostOnce entry points and claims close.
3. **Worker:** run `supabase/ops/postonce-tiktok-worker-unschedule.sql`.
4. **App:** set `POSTONCE_TIKTOK_APP_STOP` to anything other than `released` and redeploy, or promote `dpl_BCyyDVLztJDP5iUdedkp1ntGs71i` by explicit ID. Never use the dashboard Instant Rollback.
5. **Schema:** with the stop engaged, run `supabase/rollbacks/0105_postonce_customer_release.sql`. It restores the 0103/0098 function bodies verbatim and drops the release objects. Do this only after step 4, so no deployed app reads the dropped table. Even if one did, it fails closed and hides PostOnce.

Uncertain outcomes are never retried with a new key. `send_uncertain` and `unresolved` rows stay visible for investigation (the existing 0096/0097 rules).
