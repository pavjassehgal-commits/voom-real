# Admin console migrations — review, compatibility and rollback

Covers `0119_admin_control_plane.sql`, `0120_admin_invitations.sql` and
`0121_admin_audit_denial_throttle.sql`. None has been applied to any live
database.

## Numbering

Checked against every remote branch on `origin` (fetched read-only) and every
local worktree: the highest migration anywhere is `0051_ai_request_rate_limits.sql`
(on `main`). No other branch or worktree uses `0119`, `0120` or `0121`.

Before applying in production, also confirm the **live** state (read-only).
Voom's runbook allows migrations to be applied with `supabase db push` *or* by
hand in the SQL editor, so the CLI history table may be missing or
incomplete. Check it if it exists, and always check the objects themselves:

```sql
select to_regclass('supabase_migrations.schema_migrations') as cli_history;   -- NULL = never used the CLI
-- Only if cli_history is not NULL:
select version, name from supabase_migrations.schema_migrations order by version desc limit 10;

-- Object checks (work either way): 0051 must be applied, 0119–0121 must not be.
select to_regclass('public.voom_rate_limits') is not null                         as has_0051_table,
       exists (select 1 from pg_proc where proname = 'consume_rate_limit')       as has_0051_function,
       to_regclass('public.admin_memberships')                                  as has_0119,
       to_regclass('public.admin_invitations')                                  as has_0120,
       to_regclass('public.admin_audit_denial_counters')                        as has_0121;
```

Every migration up to `0051` must be applied first, in order. If a newer
migration from another branch has been applied since, renumber before
applying.

## 0119 — admin control plane

| Area | Finding |
|---|---|
| Browser access | RLS enabled, **no policies**, all privileges revoked from `public`, `anon`, `authenticated`. Supabase's default table privileges are explicitly undone. |
| App access | `service_role`: `SELECT` on `admin_memberships`; `INSERT` on `admin_audit_events`. Nothing else. |
| Integrity | Membership identity immutable; revocation one-way; one active membership per user. Audit log append-only for every role; deletion only through the owner-only, ≥400-day `admin_audit_events_purge_before()`, which logs itself. |
| Functions | Trigger functions and the purge function have `EXECUTE` revoked from all app roles; fixed `search_path`. |
| Follow-up (fixed in 0120) | Supabase default privileges also grant browser roles usage on new sequences; 0120 revokes them on `admin_audit_events_id_seq`. Harmless before (no insert privilege), now tidy. |
| Compatibility | PostgreSQL ≥ 13 (`gen_random_uuid`), `auth.users`. No existing object is altered. |

## 0120 — invitations and authenticator binding

| Area | Finding |
|---|---|
| Secret handling | Invitation code: 64 hex chars from two `gen_random_uuid()` (≈244 random bits, server CSPRNG). Only `sha256` is stored; `code_hash` is not readable by `service_role` (column-level grant). |
| App access | `service_role`: column-restricted `SELECT` on `admin_invitations`; `EXECUTE` on `admin_claim_invitation` and `admin_bind_invitation` only. No table writes. |
| Owner-only | `admin_issue_invitation`, `admin_revoke_invitation`, `admin_revoke_membership` — `EXECUTE` revoked from all app roles, and each rejects app roles at runtime. Issuing never creates a membership. |
| Abuse resistance | Single-use; ≤72 h; superseded on re-issue; 5 wrong codes lock; claim bound to one Auth session for 15 min; bind re-checks the factor in `auth.mfa_factors` (owner, verified, TOTP, created after the claim) and refuses if any other verified factor exists; binding is one-time and immutable (trigger), allowed only from inside the bind function. |
| SECURITY DEFINER | Claim and bind run as the owner with `search_path = public, pg_temp` and validate every argument. They are reachable through PostgREST only by `service_role`. |
| Compatibility | Requires `auth.mfa_factors` and that the function owner (`postgres`) can `SELECT` it — standard on Supabase, but verify (readiness checklist). If not, binding fails closed (no admin can enroll; nothing is exposed). `sha256()` is core in PostgreSQL ≥ 11. |
| Customer impact | Only `admin_*` objects are created or altered. No customer table, policy or function changes. Tested: a signed-in customer still sees only their own business and none of the admin tables. |

## 0121 — bounded audit records for denied access

| Area | Finding |
|---|---|
| Problem fixed | Every denied `/admin` request by a signed-in non-admin appended one row to the append-only audit log, so one account could grow it without limit (and it cannot be trimmed for 400 days). |
| Mechanism | `admin_record_denial()` counts **every** denial in `admin_audit_denial_counters` per (user, reason, hour) and writes a full audit row only for the first **5** of each key per hour, plus **one** `admin.audit.denials_suppressed` marker when the limit is first exceeded. Changing page does not bypass it (the action is not part of the key). |
| Bound | At most 6 audit rows per user per denial reason per hour, regardless of request rate. A non-admin hitting the console produces two reasons per request (console gate + MFA prompt), so at most 12 rows per hour. |
| Not throttled | Authorization decisions (unchanged); every **grant**; invitation issue/claim/redeem/revoke records; MFA outcome records (already admin-only and rate limited). Anonymous requests were never audited. |
| Complete visibility | The counter table keeps the exact number of denials, first and last time, per user and reason. The owner can read it; no app role can. |
| App access | `service_role`: `EXECUTE` on `admin_record_denial` only. No access to the counter table. Owner-only `admin_audit_denial_counters_purge_before()` with the same 400-day floor as the audit log. |
| Failure mode | If the function is missing or fails, the request is still denied (recording is best-effort for denials). There is deliberately **no fallback** to direct inserts, which would reintroduce flooding. |
| Compatibility | Depends only on 0119's `admin_audit_events`. No customer object is touched. |

## Order of operations

1. Apply `0119`, then `0120`, then `0121`, in one maintenance window, after
   confirming `0051` is applied.
2. Deploy the admin app build **after** all three migrations. The admin code
   reads `mfa_factor_id`; against a database without 0120 it fails closed
   (nobody can enter the console), never open. Without 0121, denials are not
   recorded at all (still denied).
3. Provision administrators only after the deploy (PROVISIONING.md).

Never deploy an admin build older than this release (Steps 1–3) against a
database with live memberships: those builds predate authenticator binding.

## Rollback

Export the audit log first if you need it (`copy (select * from public.admin_audit_events) to stdout with csv header` from a trusted shell).
Undo in reverse order: 0121, then 0120, then 0119.

### Undo 0121

```sql
begin;
drop function if exists public.admin_record_denial(uuid, text, text, text, text, text, text);
drop function if exists public.admin_audit_denial_counters_purge_before(timestamptz);
drop table if exists public.admin_audit_denial_counters;
commit;
```

Afterwards the deployed app still denies correctly but records no denials.

### Undo 0120 (keeps 0119)

```sql
begin;
-- 1. Revoke every active membership while the 0120 functions still exist, so
--    nobody keeps access under the older (pre-binding) rules.
select public.admin_revoke_membership(user_id, 'rollback', '0120 rollback')
  from public.admin_memberships where active;

-- 2. Remove 0120 objects.
drop function if exists public.admin_revoke_membership(uuid, text, text);
drop function if exists public.admin_revoke_invitation(uuid, text, text);
drop function if exists public.admin_bind_invitation(uuid, text, uuid);
drop function if exists public.admin_claim_invitation(uuid, text, text);
drop function if exists public.admin_issue_invitation(uuid, text, text, integer);
drop table if exists public.admin_invitations;
drop function if exists public.admin_invitations_guard();
alter table public.admin_memberships drop constraint if exists admin_memberships_binding_consistent;
alter table public.admin_memberships drop column if exists mfa_bound_at;
alter table public.admin_memberships drop column if exists mfa_factor_id;

-- 3. Re-run the CREATE OR REPLACE FUNCTION public.admin_memberships_guard()
--    block from 0119 here to restore its original trigger body.
commit;
```

After rolling 0120 back, the deployed admin app (which requires binding)
refuses everyone — the intended fail-closed state.

### Undo 0119 (only after undoing 0121 and 0120)

```sql
begin;
drop function if exists public.admin_audit_events_purge_before(timestamptz, text, text);
drop table if exists public.admin_audit_events;   -- triggers block DELETE/TRUNCATE, not DROP
drop function if exists public.admin_audit_events_append_only();
drop table if exists public.admin_memberships;
drop function if exists public.admin_memberships_guard();
commit;
```

Remove the corresponding rows from `supabase_migrations.schema_migrations` only
if you intend to re-apply the migrations later.
