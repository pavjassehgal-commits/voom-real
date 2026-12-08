# Google self-service ownership enrollment

Status: implementation on `feature/google-self-service-connect`, based on accepted Wave 2.4 source `206f1e601fef66b6299b2e49bde01955a53f4418`. Production is unchanged. This document is not release authorization.

Authentication acceptance PASSED on 8 December 2026: real independent Google proof and subsequent native PKCE sign-in returned to the original sandbox UUID, with one audited approval, no duplicate account, password identity/prior sessions preserved and the sandbox gate closed afterward. Full workspace UI is not validated by the Auth-only sandbox. See `docs/releases/google-connect-acceptance-status.md` for the permanent acceptance summary and preserved evidence checksums.

## Customer flow

A signed-in customer opens Settings → Account details → Connect Google. The server reserves a one-use ten-minute request, rate limited to five starts per UUID per 15 minutes, before checking the current password with a separate nonpersistent Supabase client. This does not replace or sign out the customer's current session. The private database checks the new Auth session belongs to that UUID and has fresh password-only authentication evidence.

Next the Google Identity Services popup issues a nonce-bound OpenID Connect ID token. The server verifies the signature using Google's remote signing keys, RS256, exact dedicated client audience/authorized party, issuer, expiry, issue time, nonce, stable Google subject and verified email. It never uses the browser's decoded claims, matching email alone or an existing automatic link as proof. The password-proven VOOM account and independently authenticated Google account must have the same verified email; different addresses require support, not account merging.

A service-only narrow database function rechecks the session, account confirmation, ban, pending email changes, unchanged password fingerprint, Google identity conflicts, request expiry, browser binding and fresh password proof. It creates a single UUID approval through the existing ownership_approvals table. The private request record retains password session evidence, timestamps, Google subject, signing-key ID, client ID and a token fingerprint; no passwords, authorization codes, access/refresh tokens or raw Google ID tokens are stored in the audit. Existing independent approvals are retained, revoked approvals cannot self-reinstate. No endpoint inserts, unlinks or deletes Auth identities.

After verification, the customer can use the existing Google login. Supabase performs its supported automatic linking to the confirmed matching-email account if needed; the existing token hook enforces the UUID approval. Workspace and password identity stay on the original UUID. An already automatically linked Google subject is supported only after the same fresh independent proofs. A subject on another UUID, a conflicting subject on this UUID, MFA, SSO, quarantine, unconfirmed email and pending email changes fail closed with an explanation. Recovery remains available, followed by a fresh password verification.

## Narrow policy extension

Migration 0094 installs private request/audit and future password-first enrollment tables, the service-only RPC, a future-registration trigger and one extra membership condition in the existing general hook. Future password-first registrations require independent approval just like the frozen original cohort. Existing Google-first and individually approved accounts retain their behavior. The original frozen census, controlled hook and flags are untouched. The migration does not backfill or reclassify already-eligible post-census customers, and does not automatically approve anyone. This preserves the current release behavior; it is not a retrospective audit of post-census users.

## Platform constraints

Supabase automatic matching-email identity/metadata mutations can still happen before the admission hook. This work does not claim to prevent those mutations, or use them as ownership proof. It controls approval and session admission. No manual-linking flag needs enabling. Supabase's manual link API alone cannot handle this problem: an identity may already be linked, and the access-token hook must remain fail-closed until independent ownership approval exists.

Google Identity Services requires an exact Authorized JavaScript Origin on a dedicated Sign-In OAuth client. Do not reuse or edit the YouTube client. Protected staging uses the separate Auth sandbox and its separate Google project/client. A real Google popup consent cannot be replaced by synthetic JWT tests or the older successful login callback.

## Configuration and release

Feature is off by default. Required runtime settings:

- `VOOM_GOOGLE_CONNECT_ENABLED=true`
- `VOOM_GOOGLE_CONNECT_CLIENT_ID=<dedicated Google Sign-In web client ID>` (public identifier, not a secret)
- `VOOM_GOOGLE_CONNECT_ORIGIN=https://voom.today` in Production.

Protected preview uses the existing `VOOM_GOOGLE_AUTH_DEPLOYMENT_CALLBACK=true` switch and a validated Vercel deployment origin. Production keeps that switch false/unset. No new Google client secret is needed. The existing public login callback stays `https://voom.today/auth/callback`.

Reuse the completed focused checks and real isolated sandbox dual-proof/native-login acceptance. Separately authorize migration 0094 on Production, add `https://voom.today` to the dedicated Sign-In client's Authorized JavaScript Origins if missing, prepare a pinned protected unpromoted Production candidate with these three settings, verify it and the current rollback, and authorize promotion. Keep the general hook selected, current public Google login/provider/admission flags unchanged, legacy approvals individually scoped, controlled window disarmed and quarantine active.

Rollback: turn `VOOM_GOOGLE_CONNECT_ENABLED=false` and restore the prior app deployment. Keep audit and completed approvals, which represent verified ownership; do not undo identity links or sessions. Keep the future password-first registry and hook condition to avoid granting unverified Google access. Manual service approval remains available for independently verified support cases. Do not remove migration 0094 or relax the hook as an application rollback.

The authenticated `/auth/connect-google` page exposes the same flow without requiring a completed workspace or onboarding. This enables isolated Auth-sandbox validation without copying business data and gives customers a direct recovery path. It does not accept a UUID or email from the URL.
