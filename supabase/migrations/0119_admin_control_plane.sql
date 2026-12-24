-- 0119: Admin control plane — administrator membership + append-only audit log.
--
-- Supports the read-only Phase 1 internal admin dashboard. The server-only
-- `requireAdminSession()` boundary (lib/admin/authorization.ts) authorizes a
-- human operator from THIS table, never from a profile field, billing plan,
-- email address, JWT app_metadata or anything else a browser could influence.
--
-- Security model:
--   * Both tables have RLS enabled with NO policies, and every privilege is
--     revoked from public / anon / authenticated. Browsers cannot read or
--     write either table, even with a valid session.
--   * service_role may only SELECT admin_memberships. The application cannot
--     grant, extend, reactivate or revoke admin access; memberships are
--     managed by the project owner with the database owner role (SQL editor).
--   * service_role may only INSERT admin_audit_events. A trigger rejects
--     UPDATE and TRUNCATE for every role, and DELETE except through the
--     owner-only, retention-floored `admin_audit_events_purge_before()`
--     maintenance function, which logs its own use.
--   * A membership row's identity (user, role, grant metadata) is immutable.
--     The only permitted change is a one-way revocation. Re-granting access
--     inserts a NEW row, so the full grant/revoke history is preserved.
--
-- Additive and idempotent. No existing table, policy or function is changed.

begin;

-- ──────────────────────────────────────────────────────────────
-- admin_memberships
-- ──────────────────────────────────────────────────────────────

create table if not exists public.admin_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Phase 1 is read-only, so there is exactly one narrow role. Widening it
  -- requires a new, separately reviewed migration.
  role text not null check (role in ('viewer')),
  active boolean not null default true,
  granted_at timestamptz not null default now(),
  granted_by text not null check (char_length(btrim(granted_by)) between 1 and 200),
  grant_reason text check (grant_reason is null or char_length(grant_reason) <= 500),
  revoked_at timestamptz,
  revoked_by text check (revoked_by is null or char_length(btrim(revoked_by)) between 1 and 200),
  revoke_reason text check (revoke_reason is null or char_length(revoke_reason) <= 500),
  updated_at timestamptz not null default now(),
  constraint admin_memberships_revocation_consistent check (
    (active and revoked_at is null and revoked_by is null)
    or (not active and revoked_at is not null and revoked_by is not null)
  )
);

-- At most one ACTIVE membership per user; revoked rows remain as history.
create unique index if not exists admin_memberships_one_active_per_user
  on public.admin_memberships (user_id)
  where active;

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
    new.updated_at := now();
    return new;
  end if;

  -- UPDATE: identity and grant metadata are immutable.
  if new.id is distinct from old.id
     or new.user_id is distinct from old.user_id
     or new.role is distinct from old.role
     or new.granted_at is distinct from old.granted_at
     or new.granted_by is distinct from old.granted_by
     or new.grant_reason is distinct from old.grant_reason then
    raise exception 'admin_membership_immutable';
  end if;

  -- The only legal transition is active -> revoked, exactly once.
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

drop trigger if exists admin_memberships_guard on public.admin_memberships;
create trigger admin_memberships_guard
  before insert or update on public.admin_memberships
  for each row execute function public.admin_memberships_guard();

alter table public.admin_memberships enable row level security;
revoke all on table public.admin_memberships from public, anon, authenticated, service_role;
grant select on table public.admin_memberships to service_role;

revoke all on function public.admin_memberships_guard() from public, anon, authenticated, service_role;

-- ──────────────────────────────────────────────────────────────
-- admin_audit_events
-- ──────────────────────────────────────────────────────────────

create table if not exists public.admin_audit_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  -- Deliberately not a foreign key: the audit trail must outlive the account.
  actor_user_id uuid,
  action text not null check (char_length(action) <= 64 and action ~ '^[a-z][a-z0-9_.]*$'),
  target_type text check (target_type is null or (char_length(target_type) <= 64 and target_type ~ '^[a-z][a-z0-9_]*$')),
  target_id text check (target_id is null or char_length(target_id) between 1 and 128),
  result text not null check (result in ('granted', 'denied', 'error')),
  reason text check (reason is null or (char_length(reason) <= 64 and reason ~ '^[a-z][a-z0-9_]*$')),
  request_id text check (request_id is null or char_length(request_id) between 1 and 128),
  metadata jsonb not null default '{}'::jsonb check (
    jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 4096
  )
);

create index if not exists admin_audit_events_occurred_idx
  on public.admin_audit_events (occurred_at desc);
create index if not exists admin_audit_events_actor_idx
  on public.admin_audit_events (actor_user_id, occurred_at desc);

-- Append-only enforcement.
--
--   * UPDATE and TRUNCATE are always rejected. Corrections are new events.
--   * DELETE is rejected unless it runs inside the owner-only retention
--     function below (which sets a transaction-local flag), the caller is not
--     an application role, AND the row is older than the retention floor.
--
-- Application roles cannot reach the DELETE path at all: they hold no DELETE
-- privilege, and the role check here is defense in depth should one ever be
-- granted by mistake. The database owner can still, as a documented
-- break-glass step, `alter table ... disable trigger` — an explicit DDL action
-- that application roles (non-owners) can never perform.
create or replace function public.admin_audit_events_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE'
     and current_setting('voom.admin_audit_maintenance', true) = 'retention_purge'
     and current_user not in ('anon', 'authenticated', 'service_role')
     and old.occurred_at < now() - interval '400 days' then
    return old;
  end if;
  raise exception 'admin_audit_events_append_only';
end;
$$;

drop trigger if exists admin_audit_events_no_update_delete on public.admin_audit_events;
create trigger admin_audit_events_no_update_delete
  before update or delete on public.admin_audit_events
  for each row execute function public.admin_audit_events_append_only();

drop trigger if exists admin_audit_events_no_truncate on public.admin_audit_events;
create trigger admin_audit_events_no_truncate
  before truncate on public.admin_audit_events
  for each statement execute function public.admin_audit_events_append_only();

alter table public.admin_audit_events enable row level security;
revoke all on table public.admin_audit_events from public, anon, authenticated, service_role;
grant insert on table public.admin_audit_events to service_role;

revoke all on function public.admin_audit_events_append_only() from public, anon, authenticated, service_role;

-- Owner-only retention maintenance. Deletes events older than `p_cutoff`,
-- which must itself be at least 400 days in the past, then appends a
-- `admin.audit.purge` event recording who purged what. Not executable by any
-- application role; run from the SQL editor as the database owner:
--
--   select public.admin_audit_events_purge_before(now() - interval '2 years', 'owner-name', 'annual retention');
--
-- Backup/restore and point-in-time recovery need nothing extra: restores
-- insert rows (never blocked) and PITR is physical.
create or replace function public.admin_audit_events_purge_before(
  p_cutoff timestamptz,
  p_operator text,
  p_reason text
)
returns bigint
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_deleted bigint;
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'admin_audit_purge_forbidden';
  end if;
  if p_cutoff is null or p_cutoff > now() - interval '400 days' then
    raise exception 'admin_audit_retention_floor';
  end if;
  if p_operator is null or char_length(btrim(p_operator)) not between 1 and 64
     or p_reason is null or char_length(btrim(p_reason)) not between 1 and 200 then
    raise exception 'admin_audit_purge_requires_operator_and_reason';
  end if;

  perform set_config('voom.admin_audit_maintenance', 'retention_purge', true);
  delete from public.admin_audit_events where occurred_at < p_cutoff;
  get diagnostics v_deleted = row_count;
  perform set_config('voom.admin_audit_maintenance', '', true);

  insert into public.admin_audit_events (actor_user_id, action, result, reason, metadata)
  values (
    null,
    'admin.audit.purge',
    'granted',
    'retention',
    jsonb_build_object('count', v_deleted, 'cutoff', p_cutoff, 'operator', btrim(p_operator), 'purge_reason', left(btrim(p_reason), 200))
  );
  return v_deleted;
end;
$$;

revoke all on function public.admin_audit_events_purge_before(timestamptz, text, text) from public, anon, authenticated, service_role;

commit;
