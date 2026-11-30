# E1 — Campaign email approval safety (implementation)

Branch: `fix/e1-campaign-email-safety` (no upstream) from Production
`f588ec15164b08ce866f9fc662842602da3909fe`. Specification: E1 v4.
Lifecycle email flows, transactional email, Release B and non-email campaign
features are intentionally unchanged.

**Status: implemented and locally validated. NOT applied to any hosted
database, NOT pushed, NOT deployed.**

## What changed

Database (two migrations, applied only to local/CI PostgreSQL):

- `0081_e1_campaign_send_gate.sql` (A1, small): legacy `claim_campaign_send`
  refuses; legacy approve paths refuse (reject still works);
  `record_campaign_send_provider_result` is untouched so in-flight legacy
  sends can record; `email_e1_cutover.gate_at` is recorded once.
- `0082_e1_campaign_email_enforcement.sql` (A2): content versions, xid8-bound
  immutable approvals, final-state approval trigger, material-edit
  invalidation, render-dependency epoch, immutable per-recipient envelopes,
  attempts, envelope states with a write-once replay deadline, webhook
  dedupe, owner-scoped audit events, ordered v2 functions, ordered wrappers
  for every legacy-named entry point, conservative backfill and the complete
  privilege model (service role: SELECT only on campaigns/sends/recipients and
  all E1 tables; `UPDATE(status)` only on `voom_campaign_actions`; TRUNCATE /
  TRIGGER / REFERENCES / MAINTAIN revoked on every touched table).

Application:

- `lib/voom/campaign-email-e1.ts` — the only approve / claim / transport /
  resolve orchestration. Version, epoch and material hash come from the
  database (`campaign_email_review_state`).
- `lib/email/providers/resend-envelope.ts` — exact-UTF-8-byte transport with
  the envelope's idempotency key; conservative outcome classification; no
  retries; Resend tag parsing.
- `lib/email/branded/dispatch.ts` — `renderCampaignApprovalTemplate` reuses
  `prepareBrandedSend` (same compiler/renderer/sender/quality guard) with one
  unsubscribe placeholder and no personalization.
- Routes: delivery (envelope path + owner Resolve), campaign approve/reject
  (reviewed token required, no status-only fallback), preview (returns the
  approval token), action decisions (reviewed token for email), webhook
  (exact envelope first, legacy and flows unchanged after).
- `lib/mara/internal-data.ts` — campaign create/edit/reject through ordered
  RPCs; the direct approve was removed.
- `lib/campaign/server.ts` — Autopilot never approves email; email edits
  always need a fresh review; timeline email approval is version-bound.
- UI — "Review for approval" → "Approve this exact version" (editor and
  timeline); legacy-approval re-review notice; no "Retry" wording for sends.
- Removed: `sendEmailCampaign`, `createCampaignSendAttemptKey` (the legacy
  per-request render-and-send path with per-attempt random keys).

## Contracts verified on real PostgreSQL 17.6

`tests/e1-pg/` (26 database tests + 2 app↔database contract tests; run three
times consecutively, 0 deadlocks in a 1,200-operation randomized mix):
privileges, forgery (legacy RPCs, direct writes as table owner, reused
approvals, later-named BEFORE triggers), stale versions/material/epoch,
planned-time edits, edit↔claim and approve↔edit races with pg_locks
barriers, concurrent claims, every render dependency, live eligibility
(unsubscribe binding, suppression, opt-out, audience membership, sender),
envelope immutability and exact bytes, replay deadline immutability,
provider_refused/unknown preservation, webhook ordering and ranking,
conflicting provider ids, stale-dispatch sweep, tenant isolation, linked
actions, account-deletion cascade, and the cutover race with grandfathered
results and old-application failure.

## Cutover runbook (requires explicit owner authorization per step)

1. Read-only preflight: migration ledger at 0080; `campaign_sends` rows in
   `queued`/`sending`; function ACLs; counts of approved email campaigns
   (expected `legacy_unversioned` backfill) and failed sends.
2. Apply **0081** (gate). Every deployment immediately loses the ability to
   start a legacy claim or approve. A claim already holding a row finishes its
   provider call and records via the unchanged recorder.
3. Drain: wait ≥ 10 minutes (route `maxDuration` 300 s + margin). Re-check
   `queued`/`sending`; any remainder becomes `legacy_inflight` (outcome
   unknown, never resent).
4. Apply **0082** (enforcement) with its built-in `lock_timeout`. If it fails,
   the gate stays — safe.
5. Deploy the application within minutes. Between 4 and 5 old deployments
   cannot approve, claim or write campaigns (privilege denied → 503); reject
   and ordered timeline edits still work.
6. Verify: no `campaign_sends` row without an envelope after `gate_at`; a
   synthetic version-bound approval; no 5xx on campaign routes; flows and
   queues unchanged.
7. Legacy retirement (separate migration, ≥ 7 days later): drop the renamed
   `e1_*_body` legacy functions' callers and the raising v1 claim.

Re-applying 0081 alone after 0082 reverts the two reject wrappers to their
0081 bodies (approve still refuses); re-apply 0082 afterwards.

Emergency stop: `revoke execute on function public.claim_campaign_send_v2(...)`
and `public.begin_campaign_send_transport(...)` from `service_role`; lift with
`grant`. No data change, no deploy. Database safeguards are never disabled
for an application rollback.

## Implementation discoveries vs E1 v4

1. Material edits are refused once any envelope exists (`campaign_content_locked`);
   an edit that races a claim waits and is then refused (stricter than "wait
   and invalidate"). A committed edit before a claim makes the claim stale.
2. Repeating an identical approval returns the existing approval row, so
   envelopes bound to it are not silently made stale.
3. Audience deletion already updates the campaign (`ON DELETE SET NULL`), so
   the version trigger invalidates approval; only audience `type`/`tag_filter`
   changes bump the epoch (avoids an RI-trigger ordering edge case).
4. `voom_campaign_actions` keeps service-role `UPDATE(status)` (social
   rejection paths); an email action can only become `approved` while its
   campaign holds a current owner-versioned approval.
5. Legacy-named functions are preserved as ordered wrappers (old bodies
   renamed to service-inaccessible `e1_*_body`) so old deployments get the
   new lock order and restrictions.
6. `campaign_email_review_state` exposes the database's version/epoch/material
   hash so the application never re-implements them.
7. Pre-transport `not_sent` results (hash mismatch, closed window, missing key)
   after the dispatching mark are recorded as `unknown` (conservative).

## Remediation of the independent audit (Codex review of 56785da)

| Finding | Fix | Regression (real PG unless noted) |
| --- | --- | --- |
| P1 atomic reviewed snapshot | `campaign_email_review_state` returns content, audience, version, epoch and material hash from ONE statement; the preview renders only that snapshot, re-reads it and refuses (409) if anything moved; the token carries `materialSha256`; approval re-verifies it under the campaign lock; the GET preview no longer mixes a second render; the review card shows the audience being approved. | Audience A → B race; A-review never approves B; v1 render as v2 refused in app and DB |
| P1 Send bound to the displayed approval | Every single/audience send must carry `expectedApprovalId` (schema in `lib/voom/campaign-delivery-payload.ts`); the route refuses a different current approval (`approval_changed`); the claim compares it atomically and refuses NULL. | Two tabs (X shown, Y re-approved → refused, nothing sent); claim waits for a concurrent re-approval then fails |
| P2 NULL / invalid expectations | `approve_campaign_email_v2` validates version, epoch, manifest shape, hashes, sender mode, unsubscribe base, renderer version before locking (`approval_expected_values_invalid`). | 15 malformed cases, including the NULL/NULL case the candidate approved |
| P2 planned-time / workflow states | Timeline email edits no longer force a review reset; the database invalidates only material changes. | Planned-time edit keeps approval; proposed and rejected stay as they were |
| P2 timeline sync after re-approval | `e1_sync_email_actions_approved` (incl. previously skipped, never executed) also runs on idempotent re-approval; a rejected email action can be explicitly re-approved after review. | Reject → re-approve → action approved; executed untouched |
| P2 unknown ≠ accepted | New statuses `already_accepted` / `in_progress`; unknown → HTTP 202 with error tone; audience results count `unknown` separately; delivery state `unknown`. | Repeat send of an unknown outcome reports unknown; offline result-count test |
| P2 controls follow eligibility | `campaign_email_delivery_state` + `applyE1DeliveryTruth`: Send only while currently eligible for the displayed approval; stale dependencies / legacy → "Review for approval"; fails closed. | Branding change pauses Send; legacy never sendable |
| P2 A1 idempotent after A2 | 0081 installs its approval bodies only while `enforced_at` is NULL. | A1 → A2 → A1 keeps A2 wrappers, gate time and audit path |
| P2 CI workflow | Node 24.19.0, `npm ci` (locked), `pg` outside the repo, `E1_PG_REQUIRED=1` (no silent skip), all real-PG suites plus the focused campaign/approval/email regressions. | Not run on GitHub (no push authorized) |

Each regression fails against 56785da; the defects were also reproduced on
an export of 56785da with the candidate's own API (scratch probe, not
committed).

Resolve UI: implemented (`components/voom/campaigns/E1SendStatus.tsx`) in the
editor and the timeline — lists unknown/refused recipients (masked) and offers
"Resolve (same message, no duplicate)" only while the immutable replay window
is open. Legacy timeline Send: no longer offered for a legacy (unversioned)
approval or while send eligibility is not current; the panel offers
"Review for approval" instead.

## Known limitations / follow-ups

- The GitHub Actions workflow has not run (no push authorized); all real-PG
  results are from a local PostgreSQL 17.6 (`embedded-postgres`).
- The approval manifest's HTML/text is produced by the trusted service-role
  application; the database binds it to the version, epoch and snapshot
  fingerprint but cannot re-render it.
- Stale `dispatching` sweeps run lazily on campaign delivery reads.
- The timeline shows the email body from the timeline view; Send there is
  bound to that view's approval id, and a newer approval elsewhere asks the
  owner to reload instead of sending.
