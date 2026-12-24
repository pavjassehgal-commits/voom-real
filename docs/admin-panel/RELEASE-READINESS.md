# Voom admin console — release readiness

Every check in part A is **read-only**: it inspects production without
changing settings or data. Part S is the staging trial, which must pass
before part B. Record every result.

## A. Read-only environment checklist

### A1. Supabase MFA configuration (Dashboard → Authentication)

- [ ] **Multi-Factor → TOTP (App Authenticator)**: enrollment **and**
      verification enabled. The console supports TOTP only.
- [ ] **Auth Hooks → Custom Access Token hook**: none, or one that leaves the
      `amr` claim untouched. The console needs `amr` entries in object form
      (`{ "method": "totp", "timestamp": … }`) to prove MFA freshness; without
      them every admin is refused with "MFA can't be confirmed" (fail closed).
- [ ] **JWT expiry / sessions**: note the values. Admins must re-verify their
      authenticator every 12 hours regardless.
- [ ] Do **not** enroll test authenticators on production for this check.
      The timestamped `amr` claim is proven in staging (part S, step 5): if an
      admin can open the console there, the claim is present. Production
      settings only need to match staging's (TOTP on, same hook configuration).

### A2. Database: versions, history and required objects (SQL editor, read-only)

```sql
show server_version;                                      -- must be >= 13 (Supabase: 15+)

-- Migrations may have been applied by hand in the SQL editor, so the CLI
-- history table can be missing. Check it only if it exists:
select to_regclass('supabase_migrations.schema_migrations') as cli_history;
select version, name from supabase_migrations.schema_migrations
 order by version desc limit 10;                          -- (only if cli_history is not NULL)

-- Always: 0051 present…
select to_regclass('public.voom_rate_limits') is not null as has_0051_table,
       exists (select 1 from pg_proc where proname = 'consume_rate_limit') as has_0051_function;
-- …and no admin objects yet (all four must be NULL before applying 0119–0121):
select to_regclass('public.admin_memberships')           as m,
       to_regclass('public.admin_audit_events')          as a,
       to_regclass('public.admin_invitations')           as i,
       to_regclass('public.admin_audit_denial_counters') as c;

select has_table_privilege('postgres', 'auth.mfa_factors', 'select') as can_read_factors;  -- must be true
select column_name, data_type from information_schema.columns
 where table_schema = 'auth' and table_name = 'mfa_factors'
   and column_name in ('id', 'user_id', 'factor_type', 'status', 'created_at');            -- all five present

select proname from pg_proc where proname in ('sha256', 'gen_random_uuid', 'consume_rate_limit');  -- all three
```

Tables the dashboard reads (each should exist; a missing one is shown as
"Not deployed here", never as zero):

```sql
select t, to_regclass('public.' || t) is not null as present
  from unnest(array[
    'businesses', 'voom_credit_ledger', 'mara_media_generations', 'mara_tool_runs',
    'voom_coordinator_runs', 'instagram_connections', 'instagram_publish_queue',
    'instagram_publish_jobs', 'voom_email_flows', 'voom_email_flow_step_runs',
    'campaign_sends', 'voom_rate_limits',
    'tiktok_connections', 'tiktok_publish_queue',      -- migration 0049
    'youtube_connections', 'youtube_publish_queue'     -- migration 0047
  ]) as t;
```

Known: 0046–0051 may not all be applied to production yet. The admin
migrations depend on `0051` (`consume_rate_limit`, used to rate-limit MFA and
invitation attempts) and must be applied after it.

### A5. Audit-log volume protection (after deploy, read-only)

Denied attempts by signed-in non-admins are throttled (migration 0121): at
most 5 full records plus 1 `admin.audit.denials_suppressed` marker per user,
reason and hour; the exact totals live in `admin_audit_denial_counters`.

```sql
select actor_user_id, reason, window_start, denied_count, recorded_count, last_at
  from public.admin_audit_denial_counters
 order by window_start desc, denied_count desc limit 50;
```

## S. Staging trial (must pass before part B)

A separate Supabase project and the app pointed at it. Nothing here touches
production.

**Setup**
- [ ] Create a separate Supabase project (e.g. `voom-staging`). Apply migrations
      `0001` → `0121` in order. Do **not** run `supabase/ops/schedule-workers.sql`
      and do **not** add provider keys, so nothing can publish to real accounts.
- [ ] In staging Auth: TOTP enrollment and verification on; no custom
      access-token hook (or the same one production uses).
- [ ] Run the app against staging only — simplest is locally
      (`npm run build && npm start`) with a `.env.local` holding **only** the
      staging URL, publishable key and secret key. If a Vercel Preview is used
      instead, first confirm the **Preview** environment variables point at
      staging, not production.
- [ ] People/devices: test admin A (with a phone authenticator app), ordinary
      test user B, two browsers (or one plus a private window), owner access to
      the staging SQL editor.

**Script** (expected result after each ✅)
1. As B, open `/admin`, `/admin/users`, `/admin/mfa`. ✅ Ordinary 404 each time.
2. As B, reload `/admin` about 20 times. ✅ In SQL, B has at most 12 rows in
   `admin_audit_events`, and `admin_audit_denial_counters` shows the full count.
3. Grant A a membership (PROVISIONING.md step 3) — no invitation yet. A opens
   `/admin`. ✅ Sent to `/admin/mfa`, sees "Invitation needed", cannot enroll.
4. Issue an invitation. Enter one wrong code. ✅ Rejected. (Optionally issue a
   fresh one and enter 5 wrong codes. ✅ Locked.)
5. Enter the right code in browser 1. ✅ Authenticator setup appears. In browser
   2 (also A): ✅ still asks for the invitation. Scan, enter the 6-digit code.
   ✅ Console opens — this also proves the timestamped `amr` claim is present.
   ✅ Audit log shows issue → claim → redeem; `admin_memberships.mfa_factor_id`
   matches A's row in `auth.mfa_factors`.
6. Reuse the same invitation code in a new session. ✅ Refused.
7. A signs out and in again. ✅ Asked for a 6-digit code before the console.
8. Open all six sections. ✅ They load; empty data shows honest states.
9. `admin_revoke_membership` for A. ✅ A's next page load is a 404.
10. Recovery: remove A's authenticator. Confirm whether the dashboard offers
    this (Authentication → Users → user); if not, use the Auth admin API
    (`auth.admin.mfa.deleteFactor`) from a trusted shell. Re-grant, issue a new
    invitation, enroll again. ✅ Works.
11. B uses the customer app normally (`/login`, `/app`). ✅ Unchanged.
12. Optional: sign A out of all sessions from the dashboard. ✅ `/admin` refused
    on the next request.

### A3. Environment variables (Vercel → Project → Settings → Environment Variables, view only)

The admin console adds **no new variables**. It uses the existing:

| Variable | Scope | Check |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | browser + server | present in Production |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | browser + server | present; this is the publishable key, not the secret |
| `SUPABASE_SECRET_KEY` | **server only** | present; **must not** have a `NEXT_PUBLIC_` twin anywhere |

- [ ] No variable named `NEXT_PUBLIC_*SECRET*` or `NEXT_PUBLIC_*SERVICE*` exists.

### A4. Existing authentication compatibility

- [ ] `/login`, `/signup`, `/auth/callback` and the customer workspace are
      unchanged by this release (see the changed-file list) — no regression
      testing of customer auth is required beyond a smoke test.
- [ ] The console uses the same Supabase cookie session as the customer app.
      Completing MFA upgrades that session to AAL2; customer pages do not check
      AAL and are unaffected.
- [ ] Customers with their own MFA factors are unaffected: the console only
      considers factors of users with an admin membership.

## B. Safe deployment checklist

1. [ ] Parts A and S complete and recorded.
2. [ ] Release branch contains **only** the admin changed-file list (no
       redesign files, no unrelated changes). Re-run `git diff --stat origin/main`.
3. [ ] Rebased/merged onto the current `origin/main`; migration numbers still
       free (no other `0119`/`0120`/`0121`).
4. [ ] Full test suite, typecheck, lint and production build pass on the
       release branch; client bundle scan finds no service-role key or admin
       server module.
5. [ ] Dedicated security review of the release diff approved.
6. [ ] Backup / point-in-time-recovery confirmed available.
7. [ ] Apply `0119`, then `0120`, then `0121` (maintenance window). Re-run the
       A2 object queries: the four admin tables now exist; RLS on; no policies:
       ```sql
       select relname, relrowsecurity from pg_class where relname like 'admin_%' and relkind = 'r';
       select count(*) from pg_policies where tablename like 'admin_%';   -- 0
       ```
8. [ ] Deploy the app (Vercel) — only after step 7.
9. [ ] Smoke test as a **non-admin**: `/admin`, `/admin/users`, `/admin/mfa`
       all return the ordinary 404.
10. [ ] Provision the first administrator (PROVISIONING.md), live with the
        person. Confirm the console loads and the audit log shows issue →
        claim → redeem → views.
11. [ ] Provision a second administrator.
12. [ ] Rollback plan ready (MIGRATION-REVIEW.md): revoke memberships, roll the
        app back, then undo 0121 / 0120 / 0119 if required.
