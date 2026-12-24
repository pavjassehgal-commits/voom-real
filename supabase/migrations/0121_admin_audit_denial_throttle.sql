-- 0121: Bounded audit records for denied admin access.
--
-- Problem: every denied /admin request from a signed-in (but unauthorized)
-- user appended one row to the append-only admin_audit_events. A single
-- account could therefore grow the audit log without limit, and the log
-- cannot be trimmed for 400 days.
--
-- Fix: denials are recorded through admin_record_denial(), which in ONE
-- atomic statement sequence:
--   1. counts every denial in admin_audit_denial_counters, keyed by
--      (actor, reason, hour) — the complete tally is never lost;
--   2. writes a full audit event for the first SAMPLE_LIMIT (5) denials of
--      that key in that hour;
--   3. writes exactly ONE `admin.audit.denials_suppressed` marker when the
--      limit is first exceeded, so the log itself shows throttling began;
--   4. writes nothing more for that key until the next hour.
-- The action (which page) is deliberately NOT part of the key, so cycling
-- through admin pages cannot multiply the records.
--
-- Unchanged: authorization decisions, grant records, invitation and MFA
-- outcome records, and anonymous requests (never audited — no actor).
--
-- Security model: the counter table has RLS with no policies and no grants
-- to any app role; only the owner can read it. service_role may EXECUTE the
-- function and nothing else here. Additive; depends on 0119.

begin;

create table if not exists public.admin_audit_denial_counters (
  actor_user_id uuid not null,
  reason text not null check (char_length(reason) <= 64 and reason ~ '^[a-z][a-z0-9_]*$'),
  window_start timestamptz not null,
  denied_count integer not null default 0 check (denied_count >= 0),
  recorded_count integer not null default 0 check (recorded_count >= 0),
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  primary key (actor_user_id, reason, window_start)
);

create index if not exists admin_audit_denial_counters_window_idx
  on public.admin_audit_denial_counters (window_start desc);

alter table public.admin_audit_denial_counters enable row level security;
revoke all on table public.admin_audit_denial_counters from public, anon, authenticated, service_role;

-- Returns: recorded | suppression_started | suppressed | invalid
create or replace function public.admin_record_denial(
  p_actor_user_id uuid,
  p_action text,
  p_result text,
  p_reason text,
  p_target_type text,
  p_target_id text,
  p_request_id text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  c_sample_limit constant integer := 5;
  v_window timestamptz := date_trunc('hour', now());
  v_count integer;
begin
  if p_actor_user_id is null
     or p_reason is null or char_length(p_reason) > 64 or p_reason !~ '^[a-z][a-z0-9_]*$'
     or p_action is null or char_length(p_action) > 64 or p_action !~ '^[a-z][a-z0-9_.]*$'
     or p_result not in ('denied', 'error') then
    return 'invalid';
  end if;

  insert into public.admin_audit_denial_counters as c (actor_user_id, reason, window_start, denied_count)
  values (p_actor_user_id, p_reason, v_window, 1)
  on conflict (actor_user_id, reason, window_start)
  do update set denied_count = c.denied_count + 1, last_at = now()
  returning c.denied_count into v_count;

  if v_count <= c_sample_limit then
    insert into public.admin_audit_events (actor_user_id, action, target_type, target_id, result, reason, request_id)
    values (p_actor_user_id, p_action, p_target_type, p_target_id, p_result, p_reason, p_request_id);
    update public.admin_audit_denial_counters
       set recorded_count = recorded_count + 1
     where actor_user_id = p_actor_user_id and reason = p_reason and window_start = v_window;
    return 'recorded';
  end if;

  if v_count = c_sample_limit + 1 then
    insert into public.admin_audit_events (actor_user_id, action, result, reason, request_id, metadata)
    values (p_actor_user_id, 'admin.audit.denials_suppressed', p_result, p_reason, p_request_id,
            jsonb_build_object('window_start', v_window, 'sample_limit', c_sample_limit));
    return 'suppression_started';
  end if;

  return 'suppressed';
end;
$$;

revoke all on function public.admin_record_denial(uuid, text, text, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.admin_record_denial(uuid, text, text, text, text, text, text) to service_role;

-- Owner-only retention for the counters (they are tallies, not the audit
-- log). Keeps at least 400 days, matching the audit log's retention floor.
create or replace function public.admin_audit_denial_counters_purge_before(p_cutoff timestamptz)
returns bigint
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_deleted bigint;
begin
  if current_user in ('anon', 'authenticated', 'service_role') then
    raise exception 'admin_denial_counters_purge_forbidden';
  end if;
  if p_cutoff is null or p_cutoff > now() - interval '400 days' then
    raise exception 'admin_denial_counters_retention_floor';
  end if;
  delete from public.admin_audit_denial_counters where window_start < p_cutoff;
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.admin_audit_denial_counters_purge_before(timestamptz) from public, anon, authenticated, service_role;

commit;
