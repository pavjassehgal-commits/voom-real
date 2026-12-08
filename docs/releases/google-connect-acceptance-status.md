# Google Connect release acceptance — 8 December 2026

The implementation is accepted for release preparation, based on
`206f1e601fef66b6299b2e49bde01955a53f4418`. Production release is not authorized.

## Reused validation

- 52 focused proof, orchestration, database and request-security checks: PASS.
- 26 expiry, stale-session and configured-origin checks: PASS.
- Two browser timer receiver/cleanup regression checks: PASS.
- TypeScript and changed-file lint after the timer and required NextRequest type fixes: PASS.
- Real fresh password authentication plus independently verified Google ID-token proof: PASS.
- One audited UUID-specific ownership approval: PASS.
- Subsequent native Google PKCE login returned to the same pre-existing sandbox UUID: PASS.
- Account count remained 32; exactly one account matched the designated mailbox. One Google identity was added to that UUID; password identity and prior sessions remained.
- The authenticated direct Connect page rendered in the private browser after the callback. Temporary sandbox admission was closed and independently read back afterward.

These are reused results, not new test executions. Raw sandbox evidence, runtime
records, local HTTPS runner and certificate-removal instructions are preserved
outside this release worktree in the sibling directory
`google-connect-local-records-20261208`; no credentials or trust material are
included in the release commit. Source evidence checksums are listed below.

## Acceptance boundary

The Auth-only sandbox lacks business, profile, Brand Kit and YouTube tables.
Its onboarding business-read failure occurred after successful authentication;
the separate inline theme-script development warning does not establish an Auth
failure. Do not rebuild the sandbox or repeat authentication acceptance.
Before broad Connect availability, separately authorize one owner-controlled
Production account journey and verify its original UUID and workspace association.
The callback, session middleware, onboarding and workspace logic are unchanged.

## Production readiness readback

The focused read-only review found current deployment
`dpl_B8XuTzJP6wf2CSP7jwbiR9GEerbg` Ready and Current. Google was enabled,
`oauth_open=true`, the general hook enabled and byte-identical to accepted 0091,
all original 31 UUIDs had identities, the single existing ownership approval was
preserved, quarantine active, and controlled window disarmed. No Production writes.
Migration 0094 was absent. The dedicated Production Sign-In client had no
Authorized JavaScript Origins. The current server secret setting existed.
The older rollback `dpl_C4AjnFV6be7dJmLhyyGREJghkobh` was also Ready.
Vercel CLI API access returned 403; authenticated dashboard reads established
deployment availability. A new release artifact must independently verify exact
source metadata and environment configuration before promotion.

## Original evidence SHA-256

- `google-connect-focused-validation.json`: `c79c0247980bacbd2ca4a9b5be4edf8e5fabe78bd27c4cfc1e741ee14e7917c7`
- `google-connect-expiry-recovery.json`: `63ef88da51744c1dc7cd47f6ac3a9d00bcb51523093b0e361888eac70e714eed`
- `google-connect-localhost-preparation-20261207.json`: `23e1828ad1e3b05004a977223274a816e18cc6bff318be47803edd584023901f`
- `google-connect-real-google-proof-20261208.json`: `4e94392a852cf3276def5b71f7350780cc436eda9008d9772d7f4e299925aa70`
