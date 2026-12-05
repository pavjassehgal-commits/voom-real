# One-identity Google controlled callback — hosted acceptance PASS, 5 December 2026

Production remains untouched by this slice. General gate closed, Google OFF per
accepted owner-run Production evidence. The new hook is NOT installed in Production. Its isolated sandbox fixtures have
passed all 17 scoped checks and the original sandbox hook is restored live.

## Implemented boundary

`supabase/proposed/google-controlled-admission.sql` adds one disarmed private test
control and a separate invoker hook, `public.voom_google_controlled_admission_hook`.
Migration 0091, its function source/ACL, frozen UUID census and approvals remain
unchanged. No numbered migration is assigned to this new candidate; coordinate the
next free number outside reserved 0088–0090 before any Production installation.

The separate test hook delegates all ordinary password/recovery/refresh behavior
to the original tested gate. Its OAuth exception requires ALL of:

- The original general gate still has `oauth_open=false` (opening it while the test
  hook is selected denies every OAuth attempt).
- An explicitly armed, not-future, unexpired owner-only control, at most 15 minutes.
- Exactly one configured normalized email SHA-256, matching Auth's top-level email.
- A post-census UUID; every historical UUID is denied, even an approved one.
- Auth-issued pure Google app metadata (`provider=google`, providers exactly Google),
  method OAuth or OAuth-origin refresh, exactly OAuth AMR, valid subject/session.

User metadata never authorizes access. Other addresses, providers, linked/mixed
provenance, alternate OAuth code methods, missing controls and expired/disarmed
windows fail closed. Auth's signed event establishes provenance, not a browser/UI
email assertion. This is admission of one new controlled identity, not ownership
approval or recovery of any historical account. No additional Auth internals or
Auth identity table writes are used. The normal Google provider must retain nonce
checks and the designated Google address is a controlled Gmail identity.

Owner explicitly designated the test identity in this conversation. Only its hash
is persisted here:
`c5a186c0a65ac497cf363b8e8b22c832776e24da75cdb16123793db70d1fed76`.
Successful owner-run read-only Production preflight shows zero matching Auth users
AND identities, general gate closed and approvals empty. Recheck target absence
at the later arming transaction, without re-running the sandbox suite.
Never substitute an existing customer's UUID or approve one to make the test pass.

## Focused validation

- 25 new PostgreSQL policy/permission/window/rollback checks PASS.
- 6 new real callback-handler execution checks PASS using doubled Auth: one PKCE
  exchange, allowed destination, admission-error handling and no welcome on failure.
- 1 SQL compilation/actual-role fixture routing/original preservation check PASS.
- 9 scoped runner/read-only deployment inspection tests PASS.
- Total: **41 new local checks PASS, 0 FAIL**. Earlier 35/24 acceptance reused.
- Earlier hosted attempt stopped at DNS before credentials, requests or fixture writes:
  0 fixtures; 0 hosted assertions passed/failed; all 17 planned checks NOT TESTED.
  Evidence: `docs/evidence/google-controlled-hosted-preflight-20261205T164741Z.json`.
- Local hashes: `docs/evidence/google-controlled-local-20261205.json`.
- Successful hosted report: `docs/evidence/google-controlled-hosted-20261205T165900Z.json`: **17 PASS, 0 FAIL**, original hook restored live, test window disarmed and all pre-existing state preserved. Exact candidate and fixture source hashes match. The earlier DNS-only record remains historical. Do not rerun the successful test.

The browser connection also timed out. No current Production deployment SHA is
verified. Last historical observed deployment ID is not accepted as a current pin.
No MFA requirement was observed; a timeout is not evidence that MFA was requested.

## Completed scoped hosted command — DO NOT REPLAY

```sh
cd /Users/pavjassingh/Documents/GitHub/voom-real/.worktrees/legacy-auth-access-gate-slice1
python3 scripts/auth/validate-google-controlled-admission.py --run --inspect-production-release
```

This performs read-only Vercel alias/deployment/source inspection with existing CLI
credentials and read-only Production target-absence/closed-gate inspection. It never
fetches/decrypts Vercel environment variables, never changes Production and never
prints source contents/credentials. Only explicitly allowlisted application files
can be read; their hashes are compared to local wiring. A missing/conflicting source
SHA or unavailable original source remains NOT VERIFIED, never a guessed pin.

If Vercel returns 401/403: open Vercel > voom-real > current Production deployment >
Source, complete the site's requested login/MFA, and provide only deployment ID and
source SHA. Do not reveal env secrets. For a CLI deployment without source metadata,
a verified original release artifact/source hash is required, not the root worktree
HEAD or a supplied filename. If current app lacks wiring, integrate only the Google
action/button/flag/callback requirements onto that exact approved source; never
ship the full security branch or unrelated root/Track A/Creative Director changes.

The mutating portion targets ONLY fixed sandbox quhjhggmggvfuurcjgxe with independently
checked organization and original hook/source. Four newly generated synthetic
fixtures, one new test namespace, fixture-only Auth-role proxy. No pre-existing
sandbox account/registry is changed. No Google login, provider/client/YouTube change,
email, password reset, account hold or old test replay. Passwords/tokens stay in memory.
The new 17 assertions cover the exception, denials, actual refresh endpoint, expiry,
accidental general opening, rollback and original-hook live restoration/preservation.
The test window is explicitly disarmed on normal finish and supported restoration.

OAuth cases inject fields THROUGH real Auth/its database role, as earlier accepted
sandbox methodology did. They are not a real Google callback or proof of stored
OAuth session provenance; that exact provider-path check is the later controlled
Production callback. Return its sanitized evidence path; do not replay after success.
A namespace collision refuses a second run. If interrupted, use ONLY:

```sh
python3 scripts/auth/validate-google-controlled-admission.py --restore-report <exact-saved-report-path>
```

This verifies exact sandbox/project/original source and all three test-function
hashes before restoring the original URI and disarming only the new test control.
Emergency restoration cannot prove live Auth without saved credentials; it says so.

## Exact later Production procedure — NOT executed or authorized by this document

Prerequisites: scoped hosted PASS and restored sandbox, verified live Production
source/deployment ID, tested Google wiring integrated on that pinned source, correct
Production site/backend URLs and callback allowlist, designated identity absent,
0091 body MD5 `eaa3d08a4c32ab7d2a51e5093d9590a5` unchanged, original hook active,
Google disabled, general flag false, empty approvals. Stop if any differs.

1. Under separate installation authorization, snapshot provider/hook config and
   apply only the newly coordinated migration for this candidate DISARMED. Check
   source/ACL/RLS, original 0091 unchanged, `enabled=false`, `oauth_open=false`.
2. Select only `pg-functions://postgres/public/voom_google_controlled_admission_hook`
   as the enabled Custom Access Token hook. Read back the URI/function hash. Keep
   provider OFF and general gate false. No temporary operator allowlist is needed.
3. After the separate controlled-test authorization, atomically check absence and
   arm exactly the designated target for ten minutes as trusted database owner:

   ```sql
   begin;
   set local lock_timeout='3s';
   set local statement_timeout='15s';
   lock table auth.users in share mode;
   do $$ begin
     if (select count(*) from voom_google_private.admission_control where singleton and not oauth_open)<>1
       or exists(select 1 from voom_google_private.ownership_approvals)
       or exists(select 1 from auth.users where encode(sha256(convert_to(lower(btrim(email)),'UTF8')),'hex')='c5a186c0a65ac497cf363b8e8b22c832776e24da75cdb16123793db70d1fed76')
       or exists(select 1 from auth.identities where encode(sha256(convert_to(lower(btrim(identity_data->>'email')),'UTF8')),'hex')='c5a186c0a65ac497cf363b8e8b22c832776e24da75cdb16123793db70d1fed76')
       or (select count(*) from voom_google_private.controlled_test where singleton)<>1
       then raise exception 'Controlled Google precondition failed'; end if;
   end $$;
   update voom_google_private.controlled_test
   set enabled=true,
       target_email_sha256='c5a186c0a65ac497cf363b8e8b22c832776e24da75cdb16123793db70d1fed76',
       armed_at=statement_timestamp(),expires_at=statement_timestamp()+interval '10 minutes'
   where singleton;
   commit;
   ```

   Read back exactly one armed target/deadline and base `oauth_open=false`.
4. Enable only the dedicated Supabase Google provider under that separate test
   approval. Never set the base gate true. Activate the pinned VOOM application
   Google wiring/flag for the controlled window. The button can be visible during
   this brief window, but server admission remains test-only; a hidden button is
   not the restriction. If public UI exposure is unwanted, prepare a same-origin
   protected operator entry first rather than assuming a cross-origin Preview can
   share PKCE cookies. Do not add such a route as an unreviewed activation shortcut.
5. The owner signs into ONLY the designated Google identity and completes one PKCE
   callback on the pinned same-origin VOOM deployment. Verify code exchange success,
   exact Google email/new UUID outside frozen cohort, Google provenance and expected
   onboarding destination. Preserve account/workspace/identity state; no existing
   customer identity is used. The normal new-user welcome may go to this controlled
   identity through the existing callback. Record booleans/UUID/provenance only,
   never tokens, authorization codes, passwords or secrets.
6. Close the test window immediately after the observation, even on PASS. General
   launch is a separate owner decision; the successful test does not open the base
   gate, approve historical owners or automatically transition to general release.

## Immediate rollback / end-of-test

Trigger: unexpected admission/UUID, callback failure, mixed provenance, uncertain
hook routing, any password/recovery regression or expired test window.

```sql
update voom_google_private.controlled_test set enabled=false where singleton;
update voom_google_private.admission_control set oauth_open=false where singleton;
```

Disable the Google provider; set VOOM_GOOGLE_AUTH_ENABLED=false and deploy/restore
the pinned known-good app version. With the base flag verified closed and original
0091 source unchanged, restore the enabled hook URI to
`pg-functions://postgres/public/voom_google_admission_hook`. Keep both hook functions,
private controls, census and approvals; no account/identity deletion, unlink, ban,
unban or automatic sign-out. Verify config/closed flags and password/recovery settings.
Already-issued test JWTs are NOT revoked by this rollback; they can remain usable
until their expiry. No historical-token/request-drain certification is claimed.

The expiry check uses the database statement timestamp. A request authorized before
disarm/expiry can finish afterward; no certified in-flight request-drain bound or
instant rollback is claimed. Such a request remains limited to the same designated
new identity. This slice does not resolve the earlier historical credential race.

## Accepted evidence and current next action

Owner-requested report path had hour 155900Z; actual file with the same unique run
ID is 165900Z. Archived original bytes; SHA256
52111b2a6ec5548a7e07de6bc8a147875a7b2dca0064603a032251749c6965b5.
All 17 planned checks PASS; no original hook reinstall or successful-suite replay.
Vercel inspection in that report was blocked by an authorization error; no deployment
ID or SHA is present. A fresh attempt here could not resolve api.vercel.com.

Refresh Vercel CLI login in normal Mac Terminal (`vercel login`), then use only this
read-only deployment inspection (does NOT invoke sandbox tests):

```sh
python3 -c 'import json,runpy; print(json.dumps(runpy.run_path("scripts/auth/inspect-google-production-release.py")["vercel"](),indent=2))'
```

If the current CLI deployment has no source SHA, use verifiable source-artifact
provenance or prepare a newly pinned release from the approved Production source;
never label local HEAD as the existing deployed SHA. The explicit safe sequence is
source pin/integration, separately approved disarmed test-wrapper installation, then
separately approved bounded callback and immediate end-of-test rollback. General
Google activation remains a later owner decision.
