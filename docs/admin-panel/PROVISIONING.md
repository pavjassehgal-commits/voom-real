# Voom admin console — provisioning, revocation and recovery

This is the owner's runbook for giving a person access to the read-only
admin console at `/admin`, taking it away, and recovering from a lost
authenticator. It assumes migrations `0119_admin_control_plane.sql`,
`0120_admin_invitations.sql` and `0121_admin_audit_denial_throttle.sql` are
applied.

All SQL below is run by the **project owner** in the Supabase SQL editor
(database owner role). The application can never grant, extend or bind
admin access: its database role can only read memberships and call the
claim/bind functions during an invitation the owner issued.

## How access is proven

A person reaches the console only when **all** of these hold:

1. They sign in to Voom normally (existing Supabase Auth — no separate login).
2. The owner granted an **active membership** to their exact Auth user ID.
3. They redeemed a **one-time invitation** the owner issued and delivered to
   them out of band, and enrolled an authenticator app in the same session.
4. That authenticator is **bound** to the membership, and it is the **only**
   verified second factor on their account.
5. Their current session passed that authenticator within the last 12 hours.

Membership alone never lets anyone enroll. Enrollment timing alone is never
treated as proof of identity: the invitation code, delivered by the owner to a
person whose identity the owner confirmed, is the identity step.

## 1. Before you start

- Confirm the person's identity through a channel you already trust (in person
  or a video call you initiated to a known contact). Do not act on an email or
  chat request alone.
- The person must already have a normal Voom account and be able to sign in.
- Plan to finish steps 2–4 within one sitting. The membership's enrollment
  window is 72 hours; invitations last at most 72 hours (default 24).

## 2. Find the user ID

```sql
-- Read-only. Confirm with the person that this is their sign-in email.
select id, email, created_at, last_sign_in_at
  from auth.users
 where email = lower('person@example.com');
```

Check that the account has **no** existing MFA factors. If it does, ask the
person to remove them (or remove them in Authentication → Users) before
continuing — a pre-existing factor will block binding.

```sql
select id, factor_type, status, created_at
  from auth.mfa_factors
 where user_id = '<user-id>';
```

## 3. Grant the membership

```sql
insert into public.admin_memberships (user_id, role, granted_by, grant_reason)
values ('<user-id>', 'viewer', '<your name>', '<why this person needs access>');
```

`viewer` is the only role in Phase 1 (read-only).

## 4. Issue the invitation

```sql
select * from public.admin_issue_invitation(
  '<user-id>',          -- the person
  '<your name>',        -- issued by
  'initial admin access',
  24                    -- hours valid (1–72; capped at the 72h enrollment window)
);
```

The result contains `invitation_code` — a 64-character code shown **once**.
Only its SHA-256 hash is stored. Issuing again supersedes (revokes) any earlier
pending invitation for the same membership.

Deliver the code **directly** to the verified person: read it out on the call,
or send it through a channel only they control. Never email it, never post it
in shared chat, and never paste it into a ticket.

## 5. The person enrolls

1. They sign in to Voom and open `/admin`. They are sent to `/admin/mfa`.
2. They enter the invitation code. This claims the invitation for **that
   browser session only**, for 15 minutes. Five wrong codes lock it.
3. They scan the QR code with an authenticator app and enter a 6-digit code.
4. The database checks the new factor in Supabase Auth's factor table and
   binds it to the membership. From now on that authenticator — and only that
   one — opens the console.

Ask them to confirm they can see the Overview page. Then check the audit log:

```sql
select occurred_at, action, result, reason
  from public.admin_audit_events
 where actor_user_id = '<user-id>' or target_id in (
   select id::text from public.admin_memberships where user_id = '<user-id>')
 order by occurred_at desc
 limit 20;
```

You should see `admin.invitation.issue`, `admin.invitation.claim_outcome`
(granted) and `admin.invitation.redeem`.

## Revoking access

Immediate and complete — the next request is refused:

```sql
select public.admin_revoke_membership('<user-id>', '<your name>', '<reason>');
```

This also revokes any pending invitation for that person. To cancel a single
invitation without revoking the membership (e.g. it was sent to the wrong
channel):

```sql
select id, created_at, expires_at from public.admin_invitations
 where user_id = '<user-id>' and redeemed_at is null and revoked_at is null;

select public.admin_revoke_invitation('<invitation-id>', '<your name>', '<reason>');
```

## Recovery: lost, replaced or compromised authenticator

There is no self-service recovery and no backup code. Recovery is always:

1. **Revoke** the membership (above).
2. **Remove** the person's MFA factors in Supabase. If the dashboard offers it
   (Authentication → Users → the user), use that; otherwise use the Auth admin
   API (`auth.admin.mfa.deleteFactor`) from a trusted shell. Confirm which one
   works during the staging trial.
3. **Verify identity again** out of band, exactly as in step 1.
4. **Grant** a new membership and **issue** a new invitation (steps 3–4).

If a person ever sees "Access paused" (an extra authenticator appeared on
their account), treat it as a possible account compromise: revoke first,
investigate the sign-in history, then follow the recovery steps.

## Keep at least two administrators

So that one lost phone never locks the owner out of the console, provision a
second administrator. The database owner can always recover access through
the SQL editor, which is outside the console's control.

## Periodic review

Monthly, review who has access and recent denials:

```sql
select user_id, role, granted_at, granted_by, mfa_bound_at
  from public.admin_memberships where active order by granted_at;

select occurred_at, actor_user_id, action, reason
  from public.admin_audit_events
 where result <> 'granted' and occurred_at > now() - interval '30 days'
 order by occurred_at desc limit 100;

-- Full denial totals (the audit log keeps only the first 5 per user, reason
-- and hour, plus an `admin.audit.denials_suppressed` marker when more occurred):
select actor_user_id, reason, sum(denied_count) as attempts, max(last_at) as last_attempt
  from public.admin_audit_denial_counters
 where window_start > now() - interval '30 days'
 group by actor_user_id, reason
 order by attempts desc limit 50;
```

A signed-in account with many `not_admin` or `mfa_required` attempts is
probing the console. A real administrator with repeated `mfa_factor_untrusted`
or `session_mismatch` denials may be under attack — follow the recovery steps.
