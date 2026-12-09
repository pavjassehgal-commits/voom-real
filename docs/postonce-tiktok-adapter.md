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
- No connect/disconnect, media upload, post, schedule or publish call exists in code.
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

1. **Public posting audit** — confirm in writing whether PostOnce's TikTok app is audited for public Direct Post. Until then treat it as private-only.
2. **Consent scope** — PostOnce requests `video.list` (read public videos) in addition to `user.info.basic`, `video.publish`, `video.upload`. Either PostOnce drops it for partners, or VOOM's privacy policy and connect copy must disclose it.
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
