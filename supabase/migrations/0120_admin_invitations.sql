-- 0120: Admin invitations and authenticator binding.
--
-- Builds on 0119 (admin_memberships, admin_audit_events). An active admin
-- membership on its own no longer lets anyone enroll MFA for the admin
-- console. Enrollment requires a one-time invitation, and the authenticator
-- enrolled with it is BOUND to the membership:
--
--   1. The owner grants a membership by hand (unchanged — nothing here ever
--      creates a membership).
--   2. The owner calls admin_issue_invitation(), which returns a high-entropy
--      code ONCE and stores only its SHA-256 hash. The owner delivers the code
--      out of band to the verified person.
--   3. Signed in as themselves, the person enters the code at /admin/mfa. The
--      app calls admin_claim_invitation(), which ties the invitation to that
--      Auth session for 15 minutes. Five wrong codes lock the invitation.
--   4. Only a claimed session may enroll a TOTP authenticator. After Supabase
--      verifies it, admin_bind_invitation() re-checks the factor in
--      auth.mfa_factors and binds its id to the membership — once, forever.
--
-- The app then authorizes only sessions whose user has exactly one verified
-- factor and it is the bound one. Recovery is owner-only: revoke the
-- membership (admin_revoke_membership), verify identity again, grant a new
-- membership, issue a new invitation.
--
-- Security model:
--   * admin_invitations has RLS with no policies; browser roles have nothing.
--     service_role may SELECT only non-secret columns (never code_hash).
--   * service_role may EXECUTE only claim/bind. Issue/revoke are owner-only.
--   * Every function is SECURITY DEFINER with a fixed search_path, or owner-
--     only SECURITY INVOKER, and validates its caller.
--
-- Additive. Requires PostgreSQL >= 13 (gen_random_uuid, sha256 are core) and
-- the Supabase Auth schema (auth.users, auth.mfa_factors).

begin;

-- 0119 follow-up: Supabase's default privileges grant browser roles access to
-- NEW sequences. The audit log's identity sequence is internal; revoke it.
-- (Inserting into a GENERATED ALWAYS identity column needs no sequence grant.)
revoke all on sequence public.admin_audit_events_id_seq from public, anon, authenticated;

-- ──────────────────────────────────────────────────────────────
-- Bound authenticator on the membership
-- ──────────────────────────────────────────────────────────────

alter table public.admin_memberships
  add column if not exists mfa_factor_id uuid,
  add column if not exists mfa_bound_at timestamptz;

alter table public.admin_memberships drop constraint if exists admin_memberships_binding_consistent;
alter table public.admin_memberships
  add constraint admin_memberships_binding_consistent check ((mfa_factor_id is null) = (mfa_bound_at is null));

-- Replaces the 0119 guard: identical rules, plus a one-time, invitation-only
-- binding transition. A bound factor can never be changed or cleared; the only
-- way to a new authenticator is revocation and a new membership.
create or replace function public.admin_memberships_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if not new.active or new.revoked_at is not null or new.revoked_by is not null then
      raise exception 'admin_membership_must_start_active';
    end if;
    if new.mfa_factor_id is not null or new.mfa_bound_at is not null then
      raise exception 'admin_membership_must_start_unbound';
    end if;
    new.updated_at := now();
    return new;
  end if;

  if new.id is distinct from old.id
     or new.user_id is distinct from old.user_id
     or new.role is distinct from old.role
     or new.granted_at is distinct from old.granted_at
     or new.granted_by is distinct from old.granted_by
     or new.grant_reason is distinct from old.grant_reason then
    raise exception 'admin_membership_immutable';
  end if;

  if old.mfa_factor_id is not null
     and (new.mfa_factor_id is distinct from old.mfa_factor_id or new.mfa_bound_at is distinct from old.mfa_bound_at) then
    raise exception 'admin_membership_binding_immutable';
  end if;

  -- One-time binding, only from inside admin_bind_invitation().
  if old.mfa_factor_id is null and new.mfa_factor_id is not null then
    if not old.active or not new.active or new.revoked_at is not null or new.revoked_by is not null then
      raise exception 'admin_membership_binding_requires_active';
    end if;
    if coalesce(current_setting('voom.admin_binding', true), '') <> 'invitation' then
      raise exception 'admin_membership_binding_requires_invitation';
    end if;
    new.updated_at := now();
    return new;
  end if;

  if not old.active then
    raise exception 'admin_membership_already_revoked';
  end if;
  if new.active then
    raise exception 'admin_membership_update_must_revoke';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.admin_memberships_guard() from public, anon, authenticated, service_role;

-- ──────────────────────────────────────────────────────────────
-- admin_invitations
-- ──────────────────────────────────────────────────────────────

create table if not exists public.admin_invitations (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null references public.admin_memberships (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- SHA-256 (hex) of the invitation code. The code itself is never stored.
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  issued_by text not null check (char_length(btrim(issued_by)) between 1 and 200),
  issue_reason text check (issue_reason is null or char_length(issue_reason) <= 500),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  failed_attempts integer not null default 0 check (failed_attempts between 0 and 5),
  claimed_at timestamptz,
  claimed_session_id text check (claimed_session_id is null or char_length(claimed_session_id) between 1 and 128),
  redeemed_at timestamptz,
  redeemed_factor_id uuid,
  revoked_at timestamptz,
  revoked_by text check (revoked_by is null or char_length(btrim(revoked_by)) between 1 and 200),
  revoke_reason text check (revoke_reason is null or char_length(revoke_reason) <= 500),
  constraint admin_invitations_ttl check (expires_at > created_at and expires_at <= created_at + interval '72 hours'),
  constraint admin_invitations_claim_consistent check ((claimed_at is null) = (claimed_session_id is null)),
  constraint admin_invitations_redeem_consistent check ((redeemed_at is null) = (redeemed_factor_id is null)),
  constraint admin_invitations_redeem_requires_claim check (redeemed_at is null or claimed_at is not null),
  constraint admin_invitations_terminal check (redeemed_at is null or revoked_at is null),
  constraint admin_invitations_revoke_consistent check ((revoked_at is null) = (revoked_by is null))
);

create unique index if not exists admin_invitations_code_hash_uq on public.admin_invitations (code_hash);
create unique index if not exists admin_invitations_one_pending_per_membership
  on public.admin_invitations (membership_id)
  where redeemed_at is null and revoked_at is null;
create index if not exists admin_invitations_user_idx on public.admin_invitations (user_id, created_at desc);

-- Identity, secret and lifetime are immutable; redeemed and revoked are terminal.
create or replace function public.admin_invitations_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.id is distinct from old.id
     or new.membership_id is distinct from old.membership_id
     or new.user_id is distinct from old.user_id
     or new.code_hash is distinct from old.code_hash
     or new.issued_by is distinct from old.issued_by
     or new.issue_reason is distinct from old.issue_reason
     or new.created_at is distinct from old.created_at
     or new.expires_at is distinct from old.expires_at then
    raise exception 'admin_invitation_immutable';
  end if;
  if old.redeemed_at is not null or old.revoked_at is not null then
    raise exception 'admin_invitation_closed';
  end if;
  if new.failed_attempts < old.failed_attempts then
    raise exception 'admin_invitation_attempts_monotonic';
  end if;
  return new;
end;
$$;

drop trigger if exists admin_invitations_guard on public.admin_invitations;
create trigger admin_invitations_guard
  before update on public.admin_invitations
  for each row execute function public.admin_invitations_guard();

alter table public.admin_invitations enable row level security;
revoke all on table public.admin_invitations from public, anon, authenticated, service_role;
-- Column-level read for the app's /admin/mfa state. code_hash is NOT readable.
grant select (id, membership_id, user_id, created_at, expires_at, failed_attempts, claimed_at, claimed_session_id, redeemed_at, revoked_at)
  on table public.admin_invitations to service_role;

revoke all on function public.admin_invitations_guard() from public, anon, authenticated, service_role;

-- ──────────────────────────────────────────────────────────────
-- Owner-only: issue an invitation (never grants a membership)
-- ──────────────────────────────────────────────────────────────

create or replace function public.admin_issue_invitation(
  p_user_id uuid,
  p_issued_by text,
  p_reason text,
  p_ttl_hours integer default 24
)
returns table (invitation_id uuid, invitation_code text, expires_at timestamptz)
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_membership public.admin_memberships%rowtype;
  v_code text;
  v_expires timestamptz;
  v_id uuid;
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'admin_invitation_issue_forbidden';
  end if;
  if p_ttl_hours is null or p_ttl_hours < 1 or p_ttl_hours > 72 then
    raise exception 'admin_invitation_ttl_out_of_range';
  end if;
  if p_issued_by is null or char_length(btrim(p_issued_by)) not between 1 and 200 then
    raise exception 'admin_invitation_requires_issuer';
  end if;

  select * into v_membership
    from public.admin_memberships m
   where m.user_id = p_user_id and m.active
   for update;
  if not found then
    raise exception 'admin_invitation_requires_active_membership';
  end if;
  if v_membership.mfa_factor_id is not null then
    raise exception 'admin_invitation_membership_already_bound';
  end if;
  -- The app only trusts authenticators enrolled within 72 hours of the grant.
  if now() >= v_membership.granted_at + interval '72 hours' then
    raise exception 'admin_invitation_enrollment_window_closed';
  end if;

  update public.admin_invitations i
     set revoked_at = now(), revoked_by = btrim(p_issued_by), revoke_reason = 'superseded'
   where i.membership_id = v_membership.id and i.redeemed_at is null and i.revoked_at is null;

  -- 2 x UUIDv4 = 244 random bits from the server's CSPRNG.
  v_code := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_expires := least(now() + make_interval(hours => p_ttl_hours), v_membership.granted_at + interval '72 hours');

  insert into public.admin_invitations (membership_id, user_id, code_hash, issued_by, issue_reason, expires_at)
  values (v_membership.id, p_user_id, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'), btrim(p_issued_by), p_reason, v_expires)
  returning id into v_id;

  insert into public.admin_audit_events (actor_user_id, action, target_type, target_id, result, reason, metadata)
  values (null, 'admin.invitation.issue', 'admin_membership', v_membership.id::text, 'granted', null,
          jsonb_build_object('invitation', v_id::text, 'issued_by', left(btrim(p_issued_by), 64)));

  invitation_id := v_id;
  invitation_code := v_code;
  expires_at := v_expires;
  return next;
end;
$$;

revoke all on function public.admin_issue_invitation(uuid, text, text, integer) from public, anon, authenticated, service_role;

-- ──────────────────────────────────────────────────────────────
-- service_role: claim an invitation for one Auth session
-- ──────────────────────────────────────────────────────────────
-- Returns one of: claimed | invalid_code | expired | locked | no_invitation | not_eligible

create or replace function public.admin_claim_invitation(p_user_id uuid, p_code_hash text, p_session_id text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inv public.admin_invitations%rowtype;
  v_bound uuid;
begin
  if p_user_id is null or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_session_id is null or char_length(p_session_id) not between 1 and 128 then
    return 'not_eligible';
  end if;

  select m.mfa_factor_id into v_bound
    from public.admin_memberships m
   where m.user_id = p_user_id and m.active;
  if not found or v_bound is not null then
    return 'not_eligible';
  end if;

  select * into v_inv
    from public.admin_invitations i
   where i.user_id = p_user_id and i.redeemed_at is null and i.revoked_at is null
   order by i.created_at desc
   limit 1
   for update;
  if not found then
    return 'no_invitation';
  end if;
  if v_inv.failed_attempts >= 5 then
    return 'locked';
  end if;
  if now() >= v_inv.expires_at then
    return 'expired';
  end if;
  if v_inv.code_hash <> p_code_hash then
    update public.admin_invitations set failed_attempts = failed_attempts + 1 where id = v_inv.id;
    return case when v_inv.failed_attempts + 1 >= 5 then 'locked' else 'invalid_code' end;
  end if;

  update public.admin_invitations
     set claimed_at = now(), claimed_session_id = p_session_id
   where id = v_inv.id;
  return 'claimed';
end;
$$;

revoke all on function public.admin_claim_invitation(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_claim_invitation(uuid, text, text) to service_role;

-- ──────────────────────────────────────────────────────────────
-- service_role: bind the verified authenticator (once)
-- ──────────────────────────────────────────────────────────────
-- Returns one of: bound | no_claim | claim_expired | factor_not_eligible | other_factor_present | not_eligible

create or replace function public.admin_bind_invitation(p_user_id uuid, p_session_id text, p_factor_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inv public.admin_invitations%rowtype;
  v_membership public.admin_memberships%rowtype;
  v_factor_created timestamptz;
  v_other integer;
begin
  if p_user_id is null or p_session_id is null or p_factor_id is null then
    return 'not_eligible';
  end if;

  select * into v_membership
    from public.admin_memberships m
   where m.user_id = p_user_id and m.active
   for update;
  if not found or v_membership.mfa_factor_id is not null then
    return 'not_eligible';
  end if;

  select * into v_inv
    from public.admin_invitations i
   where i.membership_id = v_membership.id and i.redeemed_at is null and i.revoked_at is null
   for update;
  if not found or v_inv.claimed_session_id is distinct from p_session_id then
    return 'no_claim';
  end if;
  if now() >= v_inv.claimed_at + interval '15 minutes' or now() >= v_inv.expires_at + interval '15 minutes' then
    return 'claim_expired';
  end if;

  -- Authoritative check against Supabase Auth's own factor table: the factor
  -- belongs to this user, is a VERIFIED TOTP factor, and was created after
  -- the invitation was claimed by this session.
  select f.created_at into v_factor_created
    from auth.mfa_factors f
   where f.id = p_factor_id
     and f.user_id = p_user_id
     and f.status::text = 'verified'
     and f.factor_type::text = 'totp';
  if not found or v_factor_created < v_inv.claimed_at - interval '5 seconds' then
    return 'factor_not_eligible';
  end if;

  select count(*) into v_other
    from auth.mfa_factors f
   where f.user_id = p_user_id and f.status::text = 'verified' and f.id <> p_factor_id;
  if v_other > 0 then
    return 'other_factor_present';
  end if;

  update public.admin_invitations
     set redeemed_at = now(), redeemed_factor_id = p_factor_id
   where id = v_inv.id;

  perform set_config('voom.admin_binding', 'invitation', true);
  update public.admin_memberships
     set mfa_factor_id = p_factor_id, mfa_bound_at = now()
   where id = v_membership.id;
  perform set_config('voom.admin_binding', '', true);

  insert into public.admin_audit_events (actor_user_id, action, target_type, target_id, result, reason, metadata)
  values (p_user_id, 'admin.invitation.redeem', 'admin_membership', v_membership.id::text, 'granted', 'factor_bound',
          jsonb_build_object('invitation', v_inv.id::text));
  return 'bound';
end;
$$;

revoke all on function public.admin_bind_invitation(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_bind_invitation(uuid, text, uuid) to service_role;

-- ──────────────────────────────────────────────────────────────
-- Owner-only: revocation and recovery
-- ──────────────────────────────────────────────────────────────

create or replace function public.admin_revoke_invitation(p_invitation_id uuid, p_revoked_by text, p_reason text)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'admin_invitation_revoke_forbidden';
  end if;
  if p_revoked_by is null or char_length(btrim(p_revoked_by)) not between 1 and 200 then
    raise exception 'admin_invitation_requires_revoker';
  end if;
  update public.admin_invitations
     set revoked_at = now(), revoked_by = btrim(p_revoked_by), revoke_reason = p_reason
   where id = p_invitation_id and redeemed_at is null and revoked_at is null;
  if not found then
    return false;
  end if;
  insert into public.admin_audit_events (action, target_type, target_id, result, reason, metadata)
  values ('admin.invitation.revoke', 'admin_invitation', p_invitation_id::text, 'granted', null,
          jsonb_build_object('revoked_by', left(btrim(p_revoked_by), 64)));
  return true;
end;
$$;

revoke all on function public.admin_revoke_invitation(uuid, text, text) from public, anon, authenticated, service_role;

-- Revokes the active membership and every pending invitation for a user.
-- Recovery from a lost or replaced authenticator always goes through this.
create or replace function public.admin_revoke_membership(p_user_id uuid, p_revoked_by text, p_reason text)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'admin_membership_revoke_forbidden';
  end if;
  if p_revoked_by is null or char_length(btrim(p_revoked_by)) not between 1 and 200 then
    raise exception 'admin_membership_requires_revoker';
  end if;

  update public.admin_invitations
     set revoked_at = now(), revoked_by = btrim(p_revoked_by), revoke_reason = coalesce(p_reason, 'membership revoked')
   where user_id = p_user_id and redeemed_at is null and revoked_at is null;

  update public.admin_memberships
     set active = false, revoked_at = now(), revoked_by = btrim(p_revoked_by), revoke_reason = p_reason
   where user_id = p_user_id and active
  returning id into v_id;
  if v_id is null then
    return false;
  end if;

  insert into public.admin_audit_events (action, target_type, target_id, result, reason, metadata)
  values ('admin.membership.revoke', 'admin_membership', v_id::text, 'granted', null,
          jsonb_build_object('revoked_by', left(btrim(p_revoked_by), 64)));
  return true;
end;
$$;

revoke all on function public.admin_revoke_membership(uuid, text, text) from public, anon, authenticated, service_role;

commit;
