# PostOnce TikTok adapter — foundation (inactive)

Status: **foundation only, disabled, not wired in.** No customer can reach it, and VOOM's direct TikTok integration is unchanged.

## What exists

| File | Purpose |
|---|---|
| `lib/postonce/config.ts` | Server-only config. Returns `null` unless `POSTONCE_TIKTOK_ADAPTER_ENABLED=true`, a `po_live_` key and a ≥32-char `POSTONCE_EXTERNAL_ID_SECRET` are all present. API base is a constant. |
| `lib/postonce/tenant.ts` | Opaque per-business `external_user_id` (HMAC of the business id) and draft idempotency keys derived from business id + immutable `mara_drafts.id` + exact `approved_content_version`. |
| `lib/postonce/client.ts` | Typed client for exactly three calls: list accounts, TikTok creator-info, create internal draft. Sanitized error taxonomy (provider codes kept only if `^[a-z][a-z0-9_]{0,63}$`); 15 s timeout; no redirects. |
| `lib/postonce/tiktok-adapter.ts` | Ownership verification before every account call; creator capabilities; internal drafts with replay checks. `createPostOnceTikTokAdapterFromEnv()` is the only env entry point and is called by nothing. |
| `tests/postonce-tiktok-adapter.test.mjs` | Mocked contract tests (no network). |

None of these variables is set in any VOOM environment. Nothing in `app/`, `components/`, `lib/social/publisher.ts`, `lib/tiktok/`, cron or `vercel.json` references PostOnce; a test enforces this.

## Integration boundary

- **Not** a `SocialPublisher` adapter yet. Publishing through PostOnce must later go through the existing approval, reviewed-version, credit, pause/cancel and durable-queue controls — never around them.
- No connect/disconnect, media upload, post, schedule or publish call exists in the HTTP client.
- Internal drafts are PostOnce-side records only. They never reach TikTok and are not billed per PostOnce's per-successful-post pricing (inferred; not stated explicitly).

## Draft identity and retries

- Key = HMAC(secret, business id, `mara_drafts.id`, `approved_content_version`). Missing or invalid fields are refused before any request. The version must be a bigint ≥ 1 (safe integer, `bigint`, or canonical decimal string).
- Two different drafts never share a key, even at the same version and with identical content.
- A new approval (new `approved_content_version`) is a new key, so it creates a new PostOnce draft instead of a 409.
- Retryable: `timeout`, `network`, `rate_limited`, `provider_unavailable`, and `response_interrupted`. The last one covers a success whose body was cut off, empty or truncated: PostOnce may have acted, so the outcome is uncertain. Retries **must reuse the same identity**, so they can only replay.
- Not retryable: `idempotency_conflict` (409 `idempotency_key_reused`), any other 409, auth/forbidden/not-found/validation, and `invalid_response` (a complete body with the wrong shape).

## Secret rotation

`POSTONCE_EXTERNAL_ID_SECRET` keys every business's PostOnce `external_user_id` and every draft key. Changing it changes every identity, orphaning connected accounts and breaking replay of in-flight drafts. It must **never** be rotated in place. Any change requires a controlled account-identity migration: stored mapping of old→new external ids, PostOnce-side re-tagging or reconnection, and a cut-over plan approved by the owner. A suspected leak of the secret is handled the same way (it is not a credential to PostOnce, but it makes external ids guessable).

## Provider semantics (verified live in the isolated POC, 2026-12-09)

- OAuth return parameters are unsigned → ownership is proven only by `GET /v1/accounts?external_user_id=…`.
- Identical draft retry under the same `Idempotency-Key` → **HTTP 201 with the same id** (status cannot signal a replay; compare ids).
- Changed content under the same key → **409 `idempotency_key_reused`** → non-retryable `idempotency_conflict`.
- Creator-info for a **private** creator returns no `PUBLIC_TO_EVERYONE`; duet/stitch may be creator-disabled; max duration was 3,600 s.

## Compliance decisions required before any TikTok upload or customer OAuth

1. **Public posting audit** — CONFIRMED in writing by PostOnce (2026-12-14): its TikTok app is audited for public Direct Post. Public sends still need migration 0103 and the separate `POSTONCE_TIKTOK_PILOT_PRIVACY=public_allowed` release.
2. **Consent scope** — PostOnce requests `video.list` (read-only: public handle, published video links, post statistics) in addition to `user.info.basic`, `video.publish`, `video.upload`. Disclosed in the privacy policy and the connect card (2026-12-14).
3. **Consent branding** — the TikTok consent screen shows "PostOnce", not VOOM. Decide the customer-facing explanation and whether that is acceptable.
4. **Posting screen** (TikTok Content Sharing Guidelines), to be built from live creator-info:
   - creator nickname shown; privacy dropdown with **no default**, only returned options;
   - comment/duet/stitch toggles off by default, disabled ones greyed out;
   - commercial-content disclosure ("Your brand" / "Branded content"; branded content cannot be private) — confirm PostOnce request field names;
   - AI-generated content label — confirm field name;
   - music-usage confirmation, preview, explicit consent, and a processing notice.
5. **Can-post check** — PostOnce exposes no pre-post "creator can post now" flag; confirm whether `spam_risk_too_many_posts` only appears as a failure.
6. **Length limit** — creator-info said 3,600 s; PostOnce's Partner page says 10 minutes. Confirm which applies.
7. **Inbox-draft billing and meaning** — whether `publish_mode: "draft"` counts as a billed successful post, and what "published" means for it.
8. **Data processing** — DPA, subprocessors, data region, token encryption at rest, retention of media/captions, and deletion on disconnect.
9. **Shared draft namespace** — internal drafts belong to the partner API-key profile, not to an `external_user_id`. Never list PostOnce drafts to customers; key every draft by business + draft id + approved version.
10. **Idempotency-key retention** — how long PostOnce remembers keys (bounds the safe retry window).
11. **Persistence** — storing PostOnce account and draft ids needs a reviewed migration (none added).
12. **Webhooks** — HMAC verification, replay window and secret rotation before any webhook route exists.

## Activation (not authorized)

Activation would require, in order: owner approval, answers to the items above, a reviewed migration, a staging-only secret set, and a separate staging acceptance. Production provisioning is a separate decision.

## Migration 0095 (local only, not applied anywhere)

`supabase/migrations/0095_postonce_tiktok_provider.sql` adds the PostOnce
storage and cross-provider exclusivity. It redefines no existing function.
Rollback: `supabase/rollbacks/0095_postonce_tiktok_provider.sql`.

- **Exclusivity.** `draft_tiktok_provider_claims` holds one provider per draft
  (primary key owner+draft, `INSERT … ON CONFLICT`). An additive trigger on
  `tiktok_publish_queue` claims `direct` when a direct row becomes live; if
  PostOnce holds the draft, the direct worker skips the row and other writes
  fail closed. Existing live/attempted direct rows are backfilled `direct`
  under a table lock, after the trigger exists.
- **Exact approved version and consent.** Each queue row pins
  `approved_content_version`, a unique per-version idempotency key, the
  consented PostOnce account id and the consent fingerprint.
  `begin_postonce_tiktok_send` re-checks all of them, the live connection for
  that same account and the Autopilot pause, then records `first_sent_at` and
  returns the key and account the worker must use.
- **Account changes.** Re-verifying a different account parks unsent rows
  (`reconnect_required`) until the owner re-consents and re-syncs; uncertain
  sends for the old account become `unresolved`. Reconnecting the same account
  restores parked rows to their previous status.
- **Pause all.** An additive trigger on `businesses` cancels unsent Autopilot
  PostOnce rows when `automation_paused_at` is set (as 0059/0080 do for direct
  queues), including `failed` rows that never reached PostOnce, so resume plus
  an automatic sync cannot re-arm them. Rows that may have reached PostOnce
  (`first_sent_at` or a post id) are not touched; their retries are held.
- **Approval changes.** Revocation cancels unsent rows (including claimed ones)
  and turns `send_uncertain` into `unresolved`. An owner-authorised reschedule
  retires older unsent rows as `failed`/`superseded`.
- **Worker lease.** Every claim gets a `claim_token`. Only the current token may
  send, return a claim, record an uncertain outcome or record a definitive
  failure. Accepted evidence (a PostOnce post id) is recorded from any worker
  and is never lost, even after a failure was recorded.
- **Uncertain sends.** Retries reuse the same key. When retrying is no longer
  allowed (approval/version/account changed, or retry budget spent) the row
  becomes `unresolved`: never retried, never assumed failed. It closes only on
  provider evidence (`record_postonce_tiktok_accepted`) or an operator check
  (`confirm_postonce_tiktok_not_delivered … 'operator_verified_absent'`).
- **Provider status.** Raw statuses are stored bounded and verbatim.
  `postonce_status_semantics` ships empty, so nothing is treated as
  `published` or `failed` until a reviewed migration maps PostOnce's values.
  `published` also requires a platform reference and post id.
- **Deletion.** Deleting a connection row nulls `connection_id` (history and
  post ids kept; nothing is claimable). Deleting a user or draft with a
  published PostOnce row is blocked, as for the direct queue.
- **Connect states.** Owner-bound, single-use, ≤15 min; creation is serialised
  per owner (limit 5) and long-expired states are swept.

### Rollback

Stage 1 (always safe, deletes no queue row or post evidence) revokes the
PostOnce send functions, detaches the `mara_drafts` and `businesses` triggers,
cancels PostOnce rows that never reached PostOnce and releases their drafts'
claims. Cross-provider exclusivity is kept for every draft that may have
reached PostOnce (a send was attempted or a post id exists): the direct-queue
guard and those claims stay, so re-consenting such a draft through direct
TikTok is refused (`tiktok_draft_claimed_by_postonce`). Only when no such draft
exists is the guard dropped, restoring the exact pre-0095 direct path.
Reconciliation functions stay callable. Stage 2 drops all PostOnce objects only
if no row was ever sent or carries a post id; otherwise it aborts and keeps
everything. Revert the application first.

### Unresolved provider requirements (publishing stays disabled)

1. PostOnce post/target status vocabulary and meaning (populates
   `postonce_status_semantics`).
2. Success evidence for private / `SELF_ONLY` posts (what fills
   `platform_post_ref`).
3. Webhook signing format.
4. Idempotency-key retention window and lookup-by-key, which decide whether an
   `unresolved` send can be reconciled automatically.

## Mocked application integration (local only, inactive)

Three independent switches, all off by default and set in no environment:

| Switch | Effect |
|---|---|
| `POSTONCE_TIKTOK_ROUTING_ENABLED=true` (+ `POSTONCE_EXTERNAL_ID_SECRET`) | Approved TikTok drafts whose consent names `postonce:<account>` are queued in `postonce_tiktok_publish_queue`. Queueing only; requires migration 0095. |
| `POSTONCE_TIKTOK_ADAPTER_ENABLED=true` (+ key, secret) | The verified adapter foundation (ownership, creator-info, internal drafts). |
| `POSTONCE_TIKTOK_REAL_SENDING_ENABLED=true` | Requires both of the above. Even then `createPostOnceTikTokSenderFromEnv` **refuses**: the real sender exists (one authorized private staging post, 2026-12-11), but general multi-customer sending is not authorized. |

- **Routing** (`lib/postonce/tiktok-routing.ts`), called only from
  `syncSocialDraftToTikTokQueue` / the TikTok cancel helper in
  `lib/social/server-drafts.ts`. With routing off the direct path is
  unchanged and no PostOnce table or function is touched. With it on, the
  consent decides the provider; switching providers on re-consent is allowed
  only while the previous provider never received the draft.
- **Worker** (`lib/postonce/tiktok-publish-worker.ts`): pre-send checks can
  only hand a never-sent row back; `begin_postonce_tiktok_send` is the last
  gate and supplies the one account and key; unclear outcomes are uncertain
  (same-key retry or `unresolved`), definitive rejections fail only a first
  attempt, and an accepted post id is `provider_processing`, never published.
  Each send first re-verifies the account belongs to the business at PostOnce.
- **Reconciliation** (`lib/postonce/tiktok-reconcile.ts`): stores raw statuses
  through `record_postonce_tiktok_outcome`; with the semantics table empty,
  nothing becomes published or failed. `unresolved` rows are left for
  evidence or an operator check.
- **Not scheduled anywhere.** No route, cron or UI calls the worker or
  reconciler; the existing TikTok cron stays paused and no PostOnce cron exists.
- **Not built yet:** the real sender (post, media, status), a webhook route,
  disconnect, and any schedule for the worker or reconciler.
- Tests: `tests/postonce-tiktok-integration.test.mjs` (mocked PostOnce on
  embedded PostgreSQL with 0095).

## Connection flow and posting screen (local only, inactive)

Available only when routing, the adapter and `POSTONCE_CONNECT_REDIRECT_URL`
(https, exactly `/api/integrations/postonce/callback`, no query) are all set.
Otherwise every route answers "not available" and the UI shows nothing new.

- **Connect** (`POST /api/integrations/postonce/connect`): signed-in owner,
  same-origin. A 256-bit nonce goes only into an httpOnly, SameSite=Lax cookie
  scoped to the callback path (10 min); the database stores its SHA-256, bound
  to the owner, single-use (`create_postonce_connect_state`, ≤5 live per
  owner). PostOnce is called with the business's opaque external id and the
  exact redirect URL; the browser receives only an https `tiktok.com` link.
- **Callback** (`GET /api/integrations/postonce/callback`): reads **no**
  return parameter (PostOnce's are unsigned). Requires the signed-in owner's
  nonce cookie, consumed atomically for that owner; then lists the accounts
  PostOnce tags with this business's external id, refuses any foreign one,
  and records the single active TikTok account. Zero, several, or an account
  already used by another business are refused with a clear message.
- **Status** (`GET /api/integrations/postonce/status`): availability and
  connection state; never an account id or token.
- **Posting screen**: the TikTok post sheet loads the direct flow exactly as
  before. When PostOnce is available and connected it also shows an explicit
  "Post this video through" choice. Choosing PostOnce reads live creator-info
  through the adapter (re-verifying ownership), uses TikTok's audited mode
  (`POSTONCE_PUBLIC_POSTING_CONFIRMED = true`: offered privacy levels,
  interactions only where creator-info allows, commercial disclosures), pre-selects nothing, and
  records a consent for `postonce:<account id>` with the usual fingerprint and
  approved version. Refusals (`postonce_tiktok_sync_refused`,
  `tiktok_provider_switch_blocked`, …) get plain-language messages.
- Tests: `tests/postonce-tiktok-connect.test.mjs` (real routes, fake PostOnce
  HTTP, embedded PostgreSQL) and `tests/postonce-tiktok-sheet-ui.test.mjs`.

## Migration 0096 — PostOnce Partner API contract (local only, not applied anywhere)

Implements PostOnce's confirmed contract (2026-12-10) on top of 0095, which is
installed on staging and is not edited. Still inactive: no sender, no network,
no webhook route or registration.

- **Proof of publication** is OUR TikTok target's status `published`, reported
  for the exact consented account (`record_postonce_tiktok_target_outcome`;
  enforced again by the table constraint `postonce_tiktok_queue_published_is_target_proven`).
  Private (SELF_ONLY) posts are published with no TikTok id or URL. Overall post
  statuses (`published`, `partial`, …) are stored for diagnostics and prove
  nothing; `postonce_status_semantics` stays empty and the 0095 overall-status
  outcome function is withdrawn from `service_role` (the guard refuses it anyway).
- **Target vocabulary**: `pending`/`scheduled`/`processing`/`submitted` → still
  processing (`submitted` is not published); `published` → published;
  `failed`/`skipped`/`cancelled` → failed (`provider_failed`/`provider_skipped`/
  `provider_cancelled`). Anything else is stored verbatim (bounded) and concludes nothing.
- **Late public references**: `attach_postonce_tiktok_platform_ref` adds a TikTok
  post id/URL to a published row once (validated `https://…tiktok.com/…`); the
  same value is a no-op, a different one is a conflict.
- **Retry window**: a possibly-delivered send is retried with its key only within
  20 hours of `first_sent_at` (PostOnce keeps keys ≥ 24 h), on the database clock.
  The claim, the send gate and the uncertain-outcome recorder all enforce it;
  afterwards the row is `unresolved` (`retry_window_expired`): never retried,
  never assumed failed; late provider evidence or an operator check still closes it.
- **Webhook de-duplication**: `postonce_webhook_events` (service-only, RLS, ids and
  outcomes only — no payloads; direct writes revoked even from `service_role`).
  `claim_postonce_webhook_event` returns `(result, lease_token)`: `new`/`retry`
  carry a fresh random lease token (2-minute lease, so a failed attempt is
  re-claimed by a redelivery under a NEW token); `duplicate`/`in_progress` carry
  none. `finish_postonce_webhook_event` requires the CURRENT token, so a slow
  worker whose lease was taken over is refused and an event records exactly one
  outcome. Tenant binding is strict: a post id and account id given together must
  be the same queue row, and an owner is bound only if every identifier given is
  theirs. `prune_postonce_webhook_events` never prunes inside 2 days (PostOnce
  retries ~21 h). Handler side effects must stay idempotent (the target-outcome
  and attach functions are).

**Application reconciliation (local, inactive, mocked)**: `lib/postonce/tiktok-reconcile.ts`
calls only `record_postonce_tiktok_target_outcome`. From PostOnce's target list it
takes the single target whose account id equals the row's consented
`postonce_account_id`; no matching target (`target_missing`) or more than one
(`target_ambiguous`) leaves the row untouched, and the overall post status is
passed for diagnostics only. A second bounded pass re-reads recently published
(26 h), non-`SELF_ONLY` rows with no TikTok reference yet so a late id/URL is
attached once. Not scheduled anywhere; needs a sender, which does not exist.
Tests: `tests/postonce-tiktok-integration.test.mjs` (RECONCILE …).

**Worker safety (local, inactive, mocked)**: the send gate
(`begin_postonce_tiktok_send`) now runs inside `authorize()`, which the sender
must call once, immediately before the create-post request; the sender gets the
account, key and body only from it. A worker that stalled is refused there: a
superseded claim token (`postonce_tiktok_not_claimed`), the 20-hour cutoff,
approval/consent changes, cancellation and Pause all are re-checked at that
moment, and the worker also refuses if it held the claim longer than half the
stale-lease window or the gate round-trip exceeded 10 s (after a passed gate:
`send_uncertain` / `send_stalled`, retried later with the same key and body).
409 `idempotency_request_in_progress` is uncertain (retried with the same
request); 409 `idempotency_key_reused` moves the row to `unresolved`
(`postonce_idempotency_key_reused`) with one claim-token-fenced UPDATE, since
0095/0096 have no RPC for that transition. `Idempotency-Replayed` is reported
in the worker result for diagnostics only. Real-connection races:
`VOOM_PG_MODULES=… node scripts/postonce/worker-real-postgres-concurrency.mjs`.

**Signed webhook receiver (local, inactive, NOT registered)**:
`app/api/integrations/postonce/webhook/route.ts` → `lib/postonce/webhook.ts`.
Inert unless `POSTONCE_WEBHOOK_SECRET` (≥ 24 chars, never equal to the partner
key or external-id secret) is provisioned; it is set nowhere.

*Contract source* (read 2026-12-11): docs.postonce.to/guides/webhooks.md,
docs.postonce.to/getting-started/data-structures.md, postonce.to/api/openapi.json.
Body `{ id, type, created_at, data }`; `id`/`type` equal the `PostOnce-Event-Id`
/ `PostOnce-Event-Type` headers; `data` is the Post (post events) or Account
(account events) object, its id at `data.id`; account statuses `active` |
`auth_required` | `disconnected`; any non-2xx is retried (~1 m, 5 m, 30 m, 2 h,
6 h, 12 h; 7 attempts, ~21 h); a 2xx is expected within 10 s; `ping` is sent
once and never retried. Not documented (fail-safe until confirmed): several
`v1` values during rotation, whether `whsec_` is part of the HMAC key (the
documented example uses the whole string, as we do), the `ping` body, endpoint
disabling after repeated failures, and how `external_id` relates to our sends.

*Checks before any database client exists*: `PostOnce-Signature:
t=<unix>,v1=<hex>`, HMAC-SHA256 over `<t>.<raw body bytes>`, constant-time,
±5 minutes (401); both event headers (400); the signed body's `id` and `type`
must be present and exactly equal to the headers — disagreement is 400 and is
never processed; a signed body VOOM does not recognise (not an object, no
`id`/`type`, or no parsable `data.id` for a supported event) is a retriable 503,
never acknowledged or rejected for good.

*De-duplication*: `claim_postonce_webhook_event` with a 45-second lease (shorter
than PostOnce's first retry): `duplicate` → 200, `in_progress` → 503
(`Retry-After`), `new`/`retry` → process; a stale lease cannot finish.

*Post events* (`post.published` / `post.partially_published` / `post.failed`,
all final): the post is re-read from PostOnce and reconciled through the queue
row's consented account target (`reconcilePostOnceTikTokRow`; payload never
proof). The event is finished only when that row is durably `published` or
`failed`. No row yet (webhook before the create response was recorded), a
refused read (target missing/ambiguous/mismatched), a pending target or a
provider error leave it unfinished with 503 for PostOnce's next scheduled
retry. **Required before activation: schedule the existing reconciler
(`reconcilePostOnceTikTokPosts`) as the backstop** for posts whose final
status arrives after PostOnce's last attempt; it is not scheduled anywhere yet.

*`account.reconnect_required`*: acts only for the account's one current VOOM
connection, only if PostOnce lists the account for THAT business with status
`auth_required` or `disconnected` (an undocumented status is a retriable 503),
and only if the same connection (id, owner, account, `verified_at`, status
`connected`) is re-read immediately before `set_postonce_tiktok_connection_status`.
Residual: that function is owner-scoped, so a reconnect committing in the
milliseconds between the re-read and the update can still be overtaken (the
owner's sends pause until they reconnect again; no other tenant is affected).
Closing it fully needs a future account- and `verified_at`-fenced database
function; no schema change was made.

`ping` is answered 200 without touching the database; other event types are
recorded as ignored. Post events need the read-only post reader below; without
it they answer 503 and change nothing. Tests: `tests/postonce-tiktok-webhook.test.mjs`.

**Read-only post reader (local, inert)**: `createPostOnceTikTokPostReaderFromEnv`
(lib/postonce/tiktok-sender.ts) over the client's single read operation
`GET /v1/posts/{id}` (OpenAPI, read 2026-12-11). Null unless the adapter (enable
flag, `po_live_` key, external-id secret) AND TikTok routing are configured —
none is set anywhere; it neither needs nor enables real sending. Exposes only
`getPost`; the client still has no create-post, media, schedule or publish call.
- Request: `Authorization: Bearer <key>`, no body, no idempotency key,
  `redirect: error`, 5-second timeout (inside PostOnce's 10-second webhook
  budget); the id must be a UUID (documented path format) or no request is made.
- Response must be `{ data: Post }` with `data.id` equal to the requested id and
  `data.targets` an array of objects whose `account_id`, `platform`, `status`,
  `platform_post_id`, `platform_post_url`, `target_post_id` are each absent,
  null or a string; anything else is `invalid_response`; an unreadable 2xx body
  is `response_interrupted`.
- Mapping is field-for-field. A null `account_id` stays null and never matches;
  null ids/URLs stay null (private posts); unknown statuses pass through raw and
  the database concludes nothing from them; the overall `status` (enum queued,
  scheduled, processing, partial, published, failed, cancelled) is diagnostics
  only. A target for the requested account naming a platform other than
  `tiktok` is `invalid_response`.
- Errors (401 auth, 403, 404, 429, 5xx, timeout, network) are sanitized
  `PostOnceApiError`s; the reconciler and webhook treat every one as "no answer".
- Not established by the published schema: why `platform_post_id`/`platform_post_url`
  are null (assumed: private post, or not yet available), when a public URL
  appears, whether `account_id` is ever null for a delivered target, 403/404/429
  bodies and `Retry-After` for this path, and `action_required` (webhook guide
  only, not in the OpenAPI PostTarget; ignored).
Tests: `tests/postonce-tiktok-post-reader.test.mjs`, plus the real-reader case
in `tests/postonce-tiktok-webhook.test.mjs`.

**Sender** (`createPostOnceTikTokSender`, lib/postonce/tiktok-sender.ts, + the
client's single `POST /v1/posts` call). It is real: on isolated staging it sent
exactly one owner-authorized private post (2026-12-11) through the staging-only
single-send path, which is NOT part of the Production candidate. No environment
can build it for general sending: `createPostOnceTikTokSenderFromEnv` still throws
when enabled, the constructor demands an explicit acknowledgement that the
TikTok option names are unconfirmed, and nothing is sent without a media binding
(migration 0097, below).
- Worker: the hold clock starts before the claim RPC; a passed `authorize()` fixes an
  absolute `dispatchBy` (earlier of gate budget and hold budget) that the client
  checks synchronously immediately before `fetch`; past it, nothing is sent and the
  row is kept uncertain (`dispatch_deadline_missed`).
- Before the gate (no post-creating request) the sender refuses, handing the row back:
  draft/approved version mismatch; consent missing, for another account, or whose
  fingerprint no longer matches the row and the ACTUAL asset (path, byte size);
  captions over 2,200 code points or with more than 5 hashtags (PostOnce silently
  truncates/removes); privacy that cannot be mapped or is no longer in the creator's
  current options (re-read; never a fallback); any brand disclosure (no API field);
  any allowed comment/Duet/Stitch (only `false` is documented); non-MP4/MOV/WebM; a
  missing or mismatched media binding. Only a send that passed every local check asks
  the worker for its media binding.
- Body: built once before the gate from stable inputs only, fixed field order —
  `content`, `external_id` (row key), `external_user_id` (tenant HMAC), `media`
  (one video, the bound URL), `targets[{account_id, platform_options}]`; no `publish_at`.
  `platform_options` uses the MCP-documented names (`privacy` private/friends/followers/
  public, `comments`/`duet`/`stitch` false, `ai_generated`) — UNCONFIRMED for the Partner
  API, whose OpenAPI says unknown keys are stored but not forwarded.
- After the gate: the gate's answer must equal the planned request field-for-field and
  carry exactly the bound URL the body was built with;
  the identical bytes are POSTed with the row key. 201 → accepted (`provider_processing`);
  a 2xx without `data.id` is uncertain; outcome mapping is the existing worker's
  (401/403/404/400 fail a first attempt only; timeout/429/5xx/in-progress/unknown 409
  uncertain; `idempotency_key_reused` unresolved).
- Limitations: the video duration in the fingerprint comes from the consent record
  (path, size and the version trigger bind the file; bytes are not re-inspected);
  whether PostOnce re-fetches `media[].url` on a replay, and whether it accepts a
  Supabase signed URL, are unconfirmed.
Tests: `tests/postonce-tiktok-sender.test.mjs`.

**Durable media reference — migration 0097 (LOCAL ONLY; not applied anywhere)**:
- Queue columns `media_storage_path`, `media_byte_size`, `media_url_expires_at`,
  `media_bound_at`, `media_bound_claim_token`: all set or all null, the path under the
  owner's prefix. No URL is ever on the queue row.
- The signed URL (a bearer credential) lives ONLY in `postonce_tiktok_media_urls`:
  one row per queue row (cascade-deleted with it), carrying the owner, path and claim
  it was bound under; RLS on, no policies, no grants to anyone (`service_role`
  included). It is written by `bind_postonce_tiktok_media` and read back by
  `read_postonce_tiktok_media_binding` (current claim holder only), both security
  definer and service-role only. So the frequently updated queue row, its constraint
  errors (`Failing row contains …`), `select *` reads and the claimed row a worker
  receives never contain the URL. After a possible send the URL row cannot be updated
  or deleted (cascade from an allowed queue delete still works). The URL is never
  logged, put in an error, or returned to a browser (worker/binding modules only).
- `bind_postonce_tiktok_media` (service role): only the current claim holder, only
  before the first possible send, only the owner's current uploaded asset (path and
  byte size) of the approved version with matching consent, only a URL valid 48–73 h.
  The first binding under a claim wins; after a possible send it returns the stored
  binding and never replaces it.
- Worker (`lib/postonce/media-binding.ts`): a never-sent attempt signs ONE 72-hour
  URL (`createSignedUrl` on the server-only client), checks it is on the configured
  Supabase project's own https origin (`NEXT_PUBLIC_SUPABASE_URL`: the staging project
  on staging, Production on Production; unset or non-https → `media_origin_unconfigured`,
  nothing signed or sent), that the token names exactly that object, reads its expiry,
  and binds it; only the stored URL is sent. A retry never signs: it reads the stored
  URL back, so media reference and request body stay byte-identical.
- Send gate (same signature; every 0095/0096 check kept): the binding (including its
  URL row) must match the current asset; a first send also needs a binding made under
  THIS claim with ≥ 24 h left (20 h retry window + margin); a retry needs an unexpired
  stored URL (`media_expired` keeps the row uncertain; it is never re-signed).
- Locks: bind and gate take the asset row (FOR SHARE) before the queue row, the same
  order as an asset replacement (asset → draft version bump → queue withdrawal), so a
  send and a replacement serialize instead of deadlocking (found and fixed with the
  real-PostgreSQL script).
- Freeze and deletion: after a possible send, title, settings and the binding are
  immutable; a row that is sending (after the gate) / uncertain / unresolved /
  processing cannot be deleted (a draft or account delete cascading into it is refused
  too), and its asset row cannot be deleted or swapped (`postonce_tiktok_media_in_use`).
- Application (`lib/postonce/in-flight.ts`, read on the server client; a database
  without the PostOnce table reports "none"; any other read error fails closed):
  - `removePostAssetObject` keeps a mara-media object any such row still holds (other
    providers' cleanup is unchanged).
  - One rule, `isTikTokProviderOwnedQueueStatus`, locks editing everywhere a TikTok
    queue status is checked: draft editor, plan cards (`PlanItemCard`), campaign
    actions (view and every edit/regenerate/decide entry point), the asset and
    TikTok-post routes. Plan reconcile treats a live PostOnce row like any other
    queue row.
  - Distinct customer wording: `sending` → "Uploading to TikTok";
    `send_uncertain` → "Confirming with TikTok"; `unresolved` → "Not confirmed by
    TikTok — Voom is checking"; never "failed" or "published". The lifecycle state
    stays `submitting`.
  - Deleting a post checks PostOnce BEFORE the calendar entry or anything else is
    removed (409: in flight / published to TikTok); an uncertain read removes nothing.
- Rollback: `supabase/rollbacks/0097_postonce_durable_media.sql` (generated by
  `scripts/postonce/build-0097-rollback.mjs`; restores the exact 0096 functions).
  1. Revert the application first (the 0096 worker never binds media).
  2. Stop every PostOnce worker. The rollback REFUSES
     (`postonce_rollback_refused_active_lease`, nothing changed, one transaction)
     while any `sending` lease is newer than 1 hour; wait out the lease or stop the
     worker, then re-run. Run it with `psql -v ON_ERROR_STOP=1` (a refused run leaves
     the session's transaction aborted).
  3. It then moves every possibly-delivered retryable row (send_uncertain, or sending
     after the gate) to `unresolved` / `rollback_retry_disabled`, so no retry can ever
     carry a different body; such rows also keep blocking a re-queue of the same
     draft. Never-sent rows stay sendable. It drops the URL table, the read function
     and the binding columns. NOT run anywhere.
- Deployment order: apply 0097 to the target database BEFORE deploying application
  code that calls `bind_postonce_tiktok_media` / `read_postonce_tiktok_media_binding`.
  Code against a pre-0097 database fails closed (missing function / column → the
  worker refuses to send; asset cleanup keeps files). Revert in the reverse order.
- Operator runbook — resolving an `unresolved` send (required before the customer's
  draft or account can be deleted; deletion is refused while it exists):
  1. Never resend it and never mark it failed on a guess.
  2. Look up the post in PostOnce/TikTok by the row's idempotency key and PostOnce
     account (no tokens or URLs in tickets).
  3. Evidence of acceptance → record it through the provider-evidence path
     (`record_postonce_tiktok_accepted` with the PostOnce post id; the row becomes
     `provider_processing`, and later `published` only with a platform reference).
  4. Verified absent (no post for that key, retry window passed) →
     `confirm_postonce_tiktok_not_delivered(id, owner, 'operator_verified_absent')`
     (row becomes `failed` / `not_delivered_operator_verified`).
  5. Only then delete the draft or account. These are service-role SQL calls run by
     an operator with explicit owner approval; there is no admin UI for them.
- Limitations: orphaned objects of replaced unsent media are left to the existing
  storage-GC follow-up; the signed URL's lifetime is read from an unverified token
  payload (consistency check, not authentication: the signer is the server's own
  Supabase client); the rollback refusal uses a fixed 1-hour lease window (workers use
  15 minutes).
Tests: `tests/postonce-tiktok-0097-pglite.test.mjs`, the WORKER MEDIA cases in
`tests/postonce-tiktok-sender.test.mjs`, and (opt-in, local)
`scripts/postonce/0097-real-postgres-concurrency.mjs`.

Tests: `tests/postonce-tiktok-0096-pglite.test.mjs` (21) plus the 0095 suite on the
0095+0096 stack (32); real parallel connections and the rollback:
`VOOM_PG_MODULES=… node scripts/postonce/0096-real-postgres-concurrency.mjs`.

Rollback: `supabase/rollbacks/0096_postonce_partner_contract.sql` restores the
exact 0095 catalog (definitions, grants, columns, constraints); it is generated
by `scripts/postonce/build-0096-rollback.mjs`, which copies the 0095 bodies
verbatim. Before restoring 0095's worker (which retries with no age limit), it
moves every possibly-delivered send (`send_uncertain`, or `sending` with a
first-send time) to `unresolved` / `rollback_retry_disabled`, so a rollback can
never re-send anything, however old. It refuses,
changing nothing, if any row carries evidence only 0096 can represent (a
target-proven publication, target status/account, TikTok URL). Run it before the
0095 rollback.
