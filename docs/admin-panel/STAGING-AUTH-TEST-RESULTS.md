# Voom Admin staging authentication test results

- Date: 2026-10-10
- Environment: Supabase staging project `qcdpegwjofrqnfudyrqq` and the local Voom app at `http://localhost:3000`
- Production access: none

No passwords, invitation codes, confirmation tokens, service keys, TOTP secrets, or one-time codes are recorded in this report.

Results are either **Verified** (backed by recorded evidence), **Previously recorded** (observed during the interactive staging session and consistent with the current database state), or **Not yet verified** (outstanding — no pass is claimed).

## 1. Previously recorded passes

| Test | Result | Evidence |
| --- | --- | --- |
| Administrator signup and email confirmation | Pass | Staging Auth reports the administrator email confirmed; local login reached onboarding. |
| Confirmation-link replay behavior | Pass, with delivery caveat | A later click returned `otp_expired`, while the Auth record showed the email had already been confirmed 17 seconds after signup. This is consistent with a one-time link being consumed by an earlier open or link scanner. Login succeeded without bypassing confirmation. |
| Administrator membership grant | Pass | Owner-only SQL created one active read-only `viewer` membership. The application/service key could not grant membership. |
| Invitation wrong-code lockout | Pass | Five invalid submissions locked the invitation and displayed the expected owner-contact message. |
| Replacement invitation | Pass | A fresh owner-issued invitation allowed enrollment after the locked invitation. |
| TOTP enrollment and binding | Pass | Exactly one verified TOTP factor was bound to the active membership, and the factor ID matched. |
| Six admin sections | Pass | Overview, Users & Businesses, MARA Monitor, Publishing Monitor, Plans & Credits, and System Health rendered with the authenticated MFA session. |
| Ordinary-user signup and confirmation | Pass | The separate staging account was confirmed and reached normal Voom onboarding. |
| Ordinary-user admin denial | Pass | `/admin`, `/admin/users`, and `/admin/mfa` returned the normal not-found boundary; no admin data or authorization details were exposed. |
| Invitation replay | Pass | The previously redeemed invitation code was rejected during recovery enrollment. |
| Immediate revocation | Pass | Owner-only revocation caused an already-open admin session to receive not-found on its next request. |
| MFA recovery | Pass | After revocation, the single staging TOTP factor was removed, a new membership and invitation were issued, a new TOTP factor was enrolled, and access was restored. |
| Recovery state integrity | Pass | Final state contains two membership history rows: one revoked and one active; exactly one verified TOTP factor is bound to the active membership. |
| Ordinary Voom functionality | Pass (limited) | The ordinary account reached the real onboarding flow. No provider, publishing, generation, billing, or external-integration actions were exercised. |

## 2. Verified by read-only checks (2026-10-10, application key, no writes)

| Check | Result | Evidence |
| --- | --- | --- |
| Anonymous admin access | Verified pass | `GET /admin`, `/admin/mfa`, `/admin/users` on the running local app returned HTTP 404 with no session. |
| Membership and binding state | Verified pass | Administrator `16d0e9a1…` has one active `viewer` membership bound to factor `2f5c8b6a…` (bound 16:30:14 UTC) and one revoked membership kept as history (bound to the removed factor `45fb6264…`). Supabase Auth lists exactly one verified TOTP factor, `2f5c8b6a…`, for that account. |
| Invitation lifecycle state | Verified pass | Three invitations for the administrator: `74bbde4c…` 5 failed attempts, never claimed, revoked (lockout then superseded); `39357601…` claimed 16:06:49, redeemed 16:11:12; `deb0ed03…` 1 failed attempt (the replayed old code), claimed 16:29:00, redeemed 16:30:14. Redemption times equal the corresponding membership binding times. |
| Ordinary account has no admin access | Verified pass | Ordinary account `340998da…` has no membership rows, no invitations and no MFA factors. |
| App key cannot read protected admin data | Verified pass | With the application (service-role) key, `admin_audit_events`, `admin_audit_denial_counters` and `admin_invitations.code_hash` are refused with `42501` (permission denied), as designed. |

## 3. Outstanding security checks (run 2026-10-10 to 2026-10-11)

| # | Check | Result |
| --- | --- | --- |
| 1 | Repeated ordinary-user `/admin` denials and exact audit-throttle counters | **PASSED** |
| 2 | Membership without invitation | **PASSED** |
| 3 | Second browser/session needs its own invitation claim | **NOT COMPLETED** |
| 4 | Invitation issue / claim / redemption audit events | **NOT RUN** |
| 5 | Sign-out / sign-in reauthentication | **NOT RUN** |

### Test 1 — PASSED: repeated denials are fully counted but bounded in the audit log

- Signed-in account: the ordinary test account `340998da…` (assurance level `aal1`, session `67bb443a…`), verified from the session before testing.
- Baseline (owner query T1 in the staging SQL editor): **no rows** — no denial counters for this account.
- Action: `/admin` loaded exactly **20 times**. Every load returned the standard "404 — This page could not be found."; no admin content or authorization details were shown.
- After (owner query T1, project `qcdpegwjofrqnfudyrqq`, hour window 2026-10-10 17:00 UTC):

| reason | denied_count | recorded_count | samples | markers | invariant_holds |
| --- | --- | --- | --- | --- | --- |
| `mfa_required` | 40 | 5 | 5 | 1 | true |
| `not_admin` | 40 | 5 | 5 | 1 | true |

- Interpretation: 40 = 20 requests × 2 (the console layout and the page each re-authorize, and each records one `mfa_required` and one `not_admin` denial). Every attempt was counted, but only 5 full audit records plus one `admin.audit.denials_suppressed` marker were written per reason, as designed in migration 0121.
- Before the test, a non-writing probe confirmed the recorder function was reachable with the application key (a deliberately malformed call returned `invalid` and wrote nothing).

### Test 2 — PASSED: a membership without an invitation cannot enroll

- Change (approved, owner SQL step S1): a temporary `viewer` membership `06a7b08b…` was created for the ordinary test account only, at 2026-10-10 19:21:59 UTC. Verified read-only afterwards: active, no bound authenticator, no invitation, no MFA factors; the administrator account unchanged.
- The application key was confirmed unable to perform S1, S2 or S3 itself (all refused with `42501`), so membership and invitation changes require the database owner.
- Result, signed in as the ordinary account: both `/admin` and `/admin/users` redirected to `/admin/mfa`, which showed only **"Invitation needed — There is no active admin invitation for your account, or it has expired. Ask the project owner to issue a new one."** No "Set up authenticator" control, no invitation-code field and no console data were present.

### Test 3 — NOT COMPLETED

- An invitation `d7182c4a…` was issued for the ordinary test account (owner step S2, 1-hour validity, expiring 2026-10-10 20:23:46 UTC), and the page correctly changed to "Enter your invitation" with an invitation-code field.
- The invitation was never claimed and no second browser session was tested, so the per-session claim behaviour was **not** verified in staging. No pass is claimed. (It remains covered by automated tests against the real migration SQL.)

### Tests 4 and 5 — NOT RUN

- Test 4 (owner queries T4a/T4b on `admin_audit_events`) and test 5 (administrator sign-out, sign-in and authenticator re-verification) were not performed. No pass is claimed.

## 4. Staging cleanup — COMPLETED

- Owner step S3 (2026-10-11): `admin_revoke_membership` for the ordinary test account returned `true`.
- Verified read-only at 2026-10-11 05:19:31 UTC:
  - temporary membership `06a7b08b…`: revoked at 05:18:52 UTC, `active = false`; no active membership remains;
  - invitation `d7182c4a…`: revoked at 05:18:52 UTC; never claimed or redeemed (it had also expired);
  - MFA factors on the ordinary account: none.
- Verified in the browser as the ordinary account (still signed in, `aal1`): `/admin`, `/admin/mfa` and `/admin/users` all return the standard 404 (before cleanup `/admin/mfa` showed "Invitation needed").
- The administrator account was not touched: one active membership bound to its single verified TOTP factor `2f5c8b6a…`, one revoked membership kept as history.

## Security observations

- Server-side membership, invitation, MFA binding, and recent-assurance checks behaved as designed in the recorded tests.
- Admin membership remains `viewer`/read-only.
- Revocation is effective on the next request, including for an existing browser session.
- Invitation lockout and replay protections both worked against the live staging database; the stored invitation state matches.
- The regular account has zero admin memberships and receives indistinguishable not-found responses on admin routes.
- The service role is intentionally unable to grant or revoke admin membership, or to read audit records, counters or invitation hashes; those operations require the database owner in the staging SQL editor.
- No production project, customer data, provider credential, cron job, webhook, or external integration was accessed or changed.

## Delivery caveat

Supabase's one-time email-confirmation URL was consumed before a later manual click, which then correctly returned `otp_expired`. Because the account was already confirmed and login succeeded, this was not an expired-account failure. For local testing, confirmation links must be opened on the Mac running `localhost`; an iPhone resolves `localhost` to the phone and cannot reach the Mac server.

## Not exercised

- Long-duration invitation expiry (covered by automated tests against the real migration SQL, not by staging).
- Twelve-hour MFA recency expiry.
- Concurrent-session attack behavior beyond invitation replay and the outstanding check 3.
- Provider integrations, publishing, cron, email campaigns, media generation, billing, and production deployment.

## Current staging state (verified 2026-10-11, read-only)

- Administrator `16d0e9a1…`: confirmed; one active read-only membership; exactly one verified TOTP factor, correctly bound.
- Previous administrator membership: revoked and retained as history.
- Ordinary account `340998da…`: confirmed; no active admin membership, no pending invitation and no MFA factor (one revoked test membership and one revoked test invitation retained as history); onboarding not completed (no business record).
- Audit-throttle counters for the ordinary account from test 1 remain as staging history.
- Staging-only test data remains isolated from production.
