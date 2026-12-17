# PostOnce TikTok — single-account pilot runbook

Status: the publishing-disabled `b906f5ac` application and 0103/0104 schema are
live in Production with both stops engaged and no PostOnce environment or cron.
The subsequent Duet/Stitch OFF pilot guard is local only; see
`docs/postonce-restricted-production-pilot-20261216.md` before any activation.

Code: `lib/postonce/pilot.ts` (gates + runner) and
`app/api/cron/postonce-tiktok-publish/route.ts` (CRON_SECRET, **not** in
`vercel.json` crons). Tests: `tests/postonce-tiktok-pilot.test.mjs`.

## Layers that must ALL be open before one post is sent

| # | Layer | Where | Default | Fails closed when |
|---|-------|-------|---------|-------------------|
| 1 | Application stop | `POSTONCE_TIKTOK_APP_STOP` | unset = **engaged** | anything except the exact value `released` |
| 2 | Database stop | `postonce_tiktok_emergency_stop` (0098) | **engaged** at install | engaged, unreadable, or any answer but `false` |
| 3 | Real sending + adapter + routing | `POSTONCE_TIKTOK_REAL_SENDING_ENABLED`, `POSTONCE_TIKTOK_ADAPTER_ENABLED`, `POSTONCE_API_KEY`, `POSTONCE_EXTERNAL_ID_SECRET`, `POSTONCE_TIKTOK_ROUTING_ENABLED` | unset | any missing/invalid |
| 4 | Business allowlist | `POSTONCE_TIKTOK_PILOT_BUSINESS_IDS` (1–5 `businesses.id` UUIDs, comma-separated) | empty = nobody | empty, malformed, duplicate, > 5 |
| 5 | Per-business 24 h limit | `POSTONCE_TIKTOK_PILOT_DAILY_SEND_LIMIT` (1–3) | 1 | invalid value, or the count can't be read |
| 6 | TikTok option contract | `POSTONCE_TIKTOK_OPTIONS_PROVIDER_CONFIRMED` (code) | `true` (PostOnce confirmed in writing, 2026-12-14) | set back to `false` in a reviewed change |
| 7 | Privacy release | `POSTONCE_TIKTOK_PILOT_PRIVACY` | unset = **`private_only`** | any value except `private_only` / `public_allowed` blocks the pilot; under `private_only` a non-`SELF_ONLY` row is handed back unsent (`public_posting_not_released`) |
| 8 | Settings on every send | sender + creator-info | — | privacy or any interaction/disclosure/AI flag missing; privacy not offered by creator-info now; an interaction on that creator-info disables or does not report; branded content + private; creator-info unavailable. Every option is sent explicitly (PostOnce defaults to **public** and interactions **on**) with `publish_mode: "direct"` |
| 9 | One-shot authorization | `grant_postonce_tiktok_send_authorization` (0098 + **0103**) | none | no live, unexpired grant naming this exact draft, version, consent and account; any setting missing/invalid; branded content + private |
| 10 | Per-row gate | `begin_postonce_tiktok_send` (0095–0098 + **0103**) | — | lease, approval version, consent fingerprint, account, connection, Pause all, cancellation, media binding, 20 h cutoff, settings as in 9 |

Public sends therefore need ALL of: 0103 applied, `POSTONCE_TIKTOK_PILOT_PRIVACY=public_allowed`
(a separate, explicitly authorized release), and the creator's explicit public choice in the post sheet.

One run claims at most one row. Idempotency: one key per approved version,
reused on every retry; uncertain sends are retried with the same key and body
and become `unresolved` (never `failed`) once the window ends.

## Disable / rollback (fastest first)

1. **Instant, no deploy:** engage the database stop (service role, SQL editor):
   `select public.set_postonce_tiktok_emergency_stop(true, 'pilot_stop');`
   The next claim returns nothing and the send gate refuses. Read it back:
   `select public.postonce_tiktok_emergency_stopped();` → `true`.
2. Revoke any live authorization:
   `select public.revoke_postonce_tiktok_send_authorization('<id>', 'pilot_stop');`
3. Engage the application stop: remove `POSTONCE_TIKTOK_APP_STOP` (or set it to
   `engaged`) **and redeploy** — env changes apply only to new deployments.
4. Remove the cron entry if one was added; remove `POSTONCE_TIKTOK_REAL_SENDING_ENABLED`.
5. Back to private-only without a database change: unset `POSTONCE_TIKTOK_PILOT_PRIVACY`
   (or set `private_only`) and redeploy.
6. App rollback: promote the previous deployment **by explicit ID**.
7. Database (only after the app is reverted): with the stop engaged and every
   authorization revoked, run `supabase/rollbacks/0103_postonce_public_send_authorization.sql`
   — it restores 0098's private-only gate verbatim, refuses on drift, a live
   authorization or a live lease, and parks possibly-delivered non-private rows as `unresolved`.

Rows already accepted by PostOnce cannot be recalled by VOOM; they are finished by
reconciliation (read-only) and, if needed, removed by the creator in TikTok.

## Monitoring

The route returns, and logs once per run as `postonce_tiktok_pilot`, counts only:
`stops` (app / database), `publish` (blocked reason, claimed, outcomes),
`reconcile` (checked, errors), `queue` (counts per watched status) and
`attention` = `send_uncertain + unresolved`.

Alert / stop the pilot when: `attention > 0`; any `failed`; `reconcile.failed`;
an `accepted_unrecorded` outcome; `publish.blocked` other than the expected
stop reason; or the route returns 503.

## Enable sequence for one pilot account (each step needs owner approval)

1. Isolated staging first (staging Supabase, separate Vercel project): set layers 1, 3–6,
   release the staging database stop, grant one authorization, call the route
   once with CRON_SECRET, verify one private post, re-engage both stops.
2. Production requires: PostOnce's written confirmation of the option names
   (flip layer 6 in code, reviewed), confirmation PostOnce's TikTok app is
   authorized for the pilot account's posting mode, Production env for layers 1, 3–5, a
   Production grant per send, and a re-engaged stop after the pilot window.
