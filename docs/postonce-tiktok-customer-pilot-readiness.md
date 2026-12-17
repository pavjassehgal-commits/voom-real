# PostOnce TikTok customer pilot: implementation and release checklist

Prepared 2026-12-15 (Dubai). **LOCAL ONLY; no pilot activation is authorized by this document.**

Implementation base: `c58c2d8ec04d269613872c653b2f06b53bccac30`.
S6 reference inspected read-only: `f7b91b57f5211c30ed95b64280fb41b71f61a0a6`.
This branch does not contain or alter S6's application or 0103 migration.
The main checkout's Git metadata denied writes, so implementation uses an independent
local clone at `.worktrees/postonce-customer-readiness`, branch
`codex/postonce-customer-readiness`, rather than a linked worktree. No push/merge.

## Implemented locally

- PostOnce display reads now include current-version scheduled, failed, cancelled,
  waiting-for-media, declaration and reconnect states, in Studio, Calendar, Plan
  and campaign reads. Provider-owned states retain precedence even across versions.
  The editing-lock reader is unchanged. Direct Post and YouTube labels are retained.
- Absence of a queue row still says approval has no confirmed queue; a confirmed
  `scheduled` row says Scheduled. Processing is not Published. Uncertain sends
  remain uncertain. Missing tables retain the old Direct Post path; other read
  errors fail closed.
- TikTok's editor uses signed resumable direct Storage upload for **all new file
  selections**, up to **50,000,000 bytes**. JSON control requests are at most 4 KiB.
  No video body is sent through the new Vercel route. YouTube and other-platform
  upload implementations are unchanged. The existing 4 MiB multipart endpoint/RPC
  remains compatible with older clients; the new TikTok editor never calls it.
- New private sessions bind authenticated owner, workspace, draft, content version,
  server-generated immutable object path, expected size and resume fingerprint.
  Workspace ownership is checked again at authorization and attachment. VOOM's
  current schema allows one business per owner; there is no client-selected business.
- Actual stored size/MIME and bounded MP4 container/track inspection are required
  before atomic attachment. Browser metadata/fingerprint alone cannot attach a file.
  Pending uploads never become assets or approvals. Inspection validates the MP4
  structure and metadata, not every decoded frame or codec compatibility.
- Attachment preserves copy/time, withdraws approval and TikTok consent, cancels old
  unsent queue work, and refuses provider-owned media. Content edits during upload
  refuse stale attachment. Completion retries recover the same object without a new
  attachment/version. Starting an upload does not stop an existing approved post.
- Storage objects remain in private `mara-media`, so Direct Post range streaming,
  PostOnce media binding, signed previews and consent fingerprints keep the same
  bucket contract. No provider code, send options or routing configuration changes.

## Upload protocol and limits

Supabase's documented TUS protocol supports `createSignedUploadUrl` capabilities
in `x-signature`; chunks are 6 MiB. The signed route is
`/storage/v1/upload/resumable/sign`, already used by VOOM's YouTube uploader.
The public project key accompanies the token; service credentials never reach the
browser. Tokens authorize one exact path, with upsert disabled, for at most two
hours. The application session lasts 24 hours. Cancellation prevents attachment
and further grants; an already-issued Storage capability cannot be individually
revoked and may still accept bytes until expiry. No overwrite or media read grant
is issued. Do not rotate shared signing keys as a routine cancellation mechanism.

Paths are `<owner>/tiktok-uploads/<business>/<draft>/<session>.mp4`. A restrictive
Storage policy blocks browser-role reads/writes in that namespace even beside broad
permissive policies. Signed service-created capabilities provide the upload access;
private previews are owner-authorized server-created download URLs.

The API checks that `mara-media` is private, allows `video/mp4`, and has a finite
bucket cap of at least 50,000,000. No bucket/global setting is changed. The global
Storage cap is not exposed by that bucket API: **confirm the target project's
actual global cap before acceptance**. Previous repository evidence describes a
52,428,800-byte global limit; that is historical evidence, not a live verification.
A lower global cap must be resolved before offering this uploader to customers.

50 MB here means decimal bytes. YouTube's current default and the historical
staging-only 0060 constraint use **50 MiB = 52,428,800 bytes**, sometimes labelled
“50 MB”. They remain unchanged. TikTok's new native path rejects 50,000,001 bytes.
No requirement here justifies increasing the proposed decimal limit.

References checked 2026-12-15:
- https://supabase.com/docs/guides/storage/uploads/resumable-uploads
- https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl
- https://supabase.com/docs/guides/storage/uploads/file-limits

## Database preparation: 0104

`supabase/migrations/0104_tiktok_resumable_uploads.sql` is prepared, NOT hosted.
Dependencies: 0066/0067, 0083, and PostOnce 0095–0100. It does not depend on 0103.
Confirm the 0104 allocation against S6's final tree before integration.

The generic asset constraint is 20 MiB on main, historically 4 MiB in Production,
and 50 MiB in the staging-only 0060 history. The YouTube migration adds a separate
256 MiB native-path allowance. 0104 preserves the exact installed constraint and
name and adds only the registered TikTok namespace at 50,000,000 bytes. A trigger
also refuses forged paths, wrong draft/type/workspace and unvalidated sessions,
even for sizes below the original generic limit. Other-platform limits remain.
No existing asset, account, credit or queue backfill runs.

Apply only after separate release approval: capture schema/function/privilege and
Storage-policy evidence, rehearse on an isolated database with the target history,
then apply 0104 transactionally before the dependent uploader application.
Verify server-only session/RPC permissions and the restrictive namespace policy.
The rollback restores the exact saved constraint and prior attachment function.
It refuses if ANY session or native object/asset exists. Do not delete sessions,
objects or customer data to force rollback; revert callers and use a forward fix.

Temporary upload cleanup is implemented as bounded, service-only maintenance
(`cleanupTikTokUploads`); **no cron or worker invocation was added**. Cleanup waits
51 hours, beyond the upload/TUS window, and refuses attached/referenced media,
including PostOnce references. A failed validation releases its lease or cancels
invalid files; a failed/ambiguous final DB call never deletes an asset.
Assign an operator and approved maintenance cadence before a customer pilot.

## Production go/no-go checklist

Each unchecked item needs evidence tied to the final combined release. Hosted
state was not inspected or changed in this implementation task.

### Release and migration order

- [ ] Obtain S6's final accepted SHA and public-post evidence; reconcile it with
  this branch locally. Resolve conflicts and repeat only affected focused checks.
  `f7b91b57...` is a supplied reference, not proof of final S6 acceptance.
- [ ] Pin final application SHA, explicit deployment ID, current Production
  rollback ID, migration checksums and target Supabase project. Preview must not
  inherit Production Supabase/service/partner secrets.
- [ ] Verify hosted 0095–0100 definitions, service-only privileges, 0102 status,
  and 0066/0067/0083 against the approved release history. Back up definitions.
- [ ] Keep both application and database emergency stops engaged; no live send
  grants or active sending leases during migration/cutover.
- [ ] Apply S6's exact **0103_postonce_public_send_authorization.sql** in ONE
  transaction (`psql --single-transaction -v ON_ERROR_STOP=1 -f <reviewed-file>`).
  It requires the exact 0098 grant/send-gate bodies and an engaged stop. Verify
  function hashes and privileges after application; drift means STOP, not bypass.
- [ ] Apply reviewed 0104 before enabling the new uploader UI. Normal numerical
  order is 0103 then 0104, although their database functions are independent.
- [ ] Deploy/promote only through a separately authorized release; leave sending
  stopped throughout upload, authentication, connection and consent acceptance.

### Configuration, isolation and pilot scope

- [ ] Verify Production-only partner key, `POSTONCE_EXTERNAL_ID_SECRET`, callback
  URL `/api/integrations/postonce/callback`, Supabase URL/service key and
  `CRON_SECRET` without exposing their values. Do not rotate the external-ID
  secret casually: it binds tenants/idempotency. Use distinct staging identities.
- [ ] Confirm PostOnce's written public Direct Post/option contract and account
  eligibility against S6 evidence, including every privacy, interaction,
  commercial disclosure and AI flag; do not rely on provider defaults.
- [ ] Record one named business UUID/account/owner for the initial customer pilot.
  `POSTONCE_TIKTOK_PILOT_BUSINESS_IDS` accepts 1–5 UUIDs, but start with ONE;
  malformed/empty allowlists must refuse. Do not use user IDs in that allowlist.
- [ ] Set proposed rolling 24-hour limit to **1**, via
  `POSTONCE_TIKTOK_PILOT_DAILY_SEND_LIMIT` (supported range 1–3). S6 counts
  `first_sent_at` attempts, excluding the same idempotency key on retry.
  Serialize pilot operation and preserve 0098's single unrevoked authorization
  across the database. Do not infer safe parallel multi-customer sending.
- [ ] Verify intended states for `POSTONCE_TIKTOK_ADAPTER_ENABLED`,
  `POSTONCE_TIKTOK_ROUTING_ENABLED`, `POSTONCE_TIKTOK_REAL_SENDING_ENABLED`,
  `POSTONCE_TIKTOK_APP_STOP`, and `POSTONCE_TIKTOK_PILOT_PRIVACY` in the pinned
  deployment. Unset app stop is engaged; unset privacy is `private_only`.
  `public_allowed` requires separate release approval, never a default here.
- [ ] Confirm the pilot route is not automatically scheduled. Use one authorized
  invocation/window only when the owner separately approves actual publishing.

### Approval, creator info and customer experience

- [ ] Sign in to the existing customer account; confirm workspace ownership,
  same-account return from connection and correct creator nickname/account.
  Reject wrong-user callbacks, stale state, reconnect failure and denied consent.
- [ ] Exercise private upload, preview, pause/resume, reopen, expired grant,
  wrong-file resume, cancellation and exact 50,000,000-byte boundary on isolated
  hosted Storage. Confirm no video POST to VOOM/Vercel and no raw private URLs,
  upload capabilities or credentials in logs/analytics.
- [ ] Confirm the new Storage restrictive policy and signed TUS route coexist on
  the target Storage version; browser roles cannot read, overwrite or list media.
- [ ] Review the exact saved caption/video/settings/account before explicit
  consent. Creator-info must be available and current, and offer the selected
  privacy/interaction options. No implied consent or default-public fallback.
- [ ] Verify unchanged content version, consent fingerprint, media path/size,
  creator account and connected business at queue sync and send gate. A changed
  video/caption/settings/account requires fresh review. Branded content may not
  be private. AI/commercial disclosures remain explicit.
- [ ] Confirm a valid PostOnce scheduled row says Scheduled in Studio, Plan,
  campaign and Calendar. Explain pilot activation timing to the customer; queued
  does not promise the worker is enabled. Processing/uncertain is not Published.
- [ ] Confirm rejection, cancellation, Pause all and expired one-shot authorization
  refuse sending. Never treat an unknown send outcome as a safe new attempt.

### Monitoring, emergency action and rollback

- [ ] Assign a named operator and alert destination; prove alert delivery in the
  isolated environment. S6 emits `postonce_tiktok_pilot` count summaries, but a
  log statement alone is not an installed alert policy.
- [ ] Alert/stop on any `send_uncertain`, `unresolved`, `failed`,
  `accepted_unrecorded`, reconciliation failure, unexpected blocked reason,
  unreadable queue health or HTTP 503. For the one-post pilot, reconcile within
  five minutes and escalate processing without progress for 15 minutes. These
  are proposed operating thresholds, not timers installed by this branch.
- [ ] Preserve one idempotency key and the stored media URL/body on retries.
  Verify account-specific provider evidence before reporting Published. Run
  read-only reconciliation for in-flight rows even when sending is stopped.
- [ ] Emergency procedure, under release authority: engage database stop and read
  it back; revoke the single outstanding grant; engage app stop in a new
  deployment/remove any schedule. Already-accepted posts cannot be recalled by
  VOOM; coordinate creator-side removal if needed. Never reset uncertain rows.
- [ ] 0103 rollback: revert the dependent public-posting application first, keep
  the DB stop engaged, revoke grants and wait out/resolve active leases. Use S6's
  exact rollback in a transaction. It refuses drift/live authorizations/leases,
  restores 0098's private-only gates and parks possibly-delivered incompatible
  rows as unresolved; it does not recall posts or assume failure.
- [ ] 0104 rollback: stop uploader callers. The prepared rollback is for unused
  installs only; retained customer uploads require a forward fix. Preserve media,
  approvals, queue history and rollback deployment IDs.

## Remaining pilot blockers

1. Final S6 acceptance and a reviewed combined candidate are outstanding here;
   this implementation deliberately leaves S6's branch and queued public draft alone.
2. 0103/0104 hosted schema, configuration, allowlist and rollback provenance are
   unverified. No migration, deployment, authorization or activation was performed.
3. Five real-browser upload transport tests are prepared but blocked here by the
   sandbox's `listen EPERM` restriction. Execute them in a permitted local test
   environment, then perform isolated hosted Storage acceptance (including limits,
   signed-route/policy compatibility and real MP4 playback).
4. Assign/verify monitoring alerts, one-post operator procedure, reconciliation
   coverage and temporary-upload cleanup cadence before onboarding a customer.
5. Broader existing test fixtures have failures also reproducible at the pinned
   main baseline (credits seeded by later migrations, weekly-note fixtures and
   legacy migration snapshots). See local validation evidence; the whole repository
   is not claimed green. Resolve or formally scope those failures in release review.
6. Only after all evidence is accepted may the owner authorize the tightly
   controlled customer send, its exact grant and activation window. No approval
   is requested by this preparation document.
