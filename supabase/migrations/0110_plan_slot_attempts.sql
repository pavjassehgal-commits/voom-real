-- Durable state for one plan slot, in addition to 0070's expiring lease.
-- A lease prevents overlapping workers, but it cannot tell whether a worker
-- died after a provider accepted a request. An abandoned submission therefore
-- becomes uncertain and is never automatically submitted again.
begin;

create table public.plan_slot_generation_attempts (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  plan_id uuid not null references public.marketing_plans(id) on delete cascade,
  slot_key text not null check (char_length(slot_key) between 1 and 80),
  state text not null check (state in ('submitting','retry_wait','ready','done','uncertain')),
  resume_stage text not null check (resume_stage in ('planning_only','full')),
  lease_id uuid,
  fence bigint,
  retry_at timestamptz,
  content jsonb,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (owner_user_id, plan_id, slot_key),
  check ((state = 'ready') = (content is not null))
);
alter table public.plan_slot_generation_attempts enable row level security;
revoke all on public.plan_slot_generation_attempts from public, anon, authenticated;
grant all on public.plan_slot_generation_attempts to service_role;
create index plan_slot_attempts_cooldown_idx on public.plan_slot_generation_attempts(owner_user_id, retry_at) where state='retry_wait';

create or replace function public.begin_plan_slot_attempt(p_owner uuid, p_plan uuid, p_slot text, p_lease uuid, p_fence bigint, p_stage text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.plan_slot_generation_attempts%rowtype; v_retry_at timestamptz;
begin
  if p_stage not in ('planning_only','full') or p_stage is null then raise exception 'invalid_plan_slot_attempt'; end if;
  if not public.plan_slot_lease_held(p_owner,p_plan,p_slot,p_lease,p_fence) then raise exception 'slot_lease_lost'; end if;
  -- Serialize cooldown publication and new submissions for this owner.
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found then raise exception 'plan_slot_owner_not_found'; end if;
  select max(retry_at) into v_retry_at from public.plan_slot_generation_attempts
    where owner_user_id=p_owner and state='retry_wait' and retry_at > clock_timestamp();
  if v_retry_at is not null then
    insert into public.plan_slot_generation_attempts(owner_user_id,plan_id,slot_key,state,resume_stage,retry_at)
      values(p_owner,p_plan,p_slot,'retry_wait',p_stage,v_retry_at) on conflict do nothing;
    return jsonb_build_object('state','retry_wait','retryAt',v_retry_at);
  end if;
  insert into public.plan_slot_generation_attempts(owner_user_id,plan_id,slot_key,state,resume_stage,lease_id,fence)
    values(p_owner,p_plan,p_slot,'submitting',p_stage,p_lease,p_fence) on conflict do nothing;
  select * into a from public.plan_slot_generation_attempts
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot for update;
  if a.state='ready' then return jsonb_build_object('state','ready','content',a.content); end if;
  if a.state in ('done','uncertain') then return jsonb_build_object('state','uncertain'); end if;
  if a.state='submitting' and (a.lease_id is distinct from p_lease or a.fence is distinct from p_fence) then
    update public.plan_slot_generation_attempts set state='uncertain',updated_at=clock_timestamp()
      where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot;
    return jsonb_build_object('state','uncertain');
  end if;
  if a.state='retry_wait' then
    if a.retry_at > clock_timestamp() then return jsonb_build_object('state','retry_wait','retryAt',a.retry_at); end if;
    update public.plan_slot_generation_attempts set state='submitting',lease_id=p_lease,fence=p_fence,retry_at=null,updated_at=clock_timestamp()
      where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot;
  end if;
  return jsonb_build_object('state','generate');
end $$;

create or replace function public.finish_plan_slot_attempt(p_owner uuid,p_plan uuid,p_slot text,p_lease uuid,p_fence bigint,p_state text,p_content jsonb default null,p_retry_seconds integer default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_state not in ('ready','retry_wait','uncertain')
    or (p_state='ready' and (p_content is null or jsonb_typeof(p_content) <> 'object'))
    or (p_state <> 'ready' and p_content is not null)
    or (p_state='retry_wait' and (p_retry_seconds is null or p_retry_seconds < 1 or p_retry_seconds > 604800)) then
    raise exception 'invalid_plan_slot_attempt';
  end if;
  if not public.plan_slot_lease_held(p_owner,p_plan,p_slot,p_lease,p_fence) then raise exception 'slot_lease_lost'; end if;
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found then raise exception 'plan_slot_owner_not_found'; end if;
  update public.plan_slot_generation_attempts set state=p_state,content=p_content,
    retry_at=case when p_state='retry_wait' then clock_timestamp()+make_interval(secs=>p_retry_seconds) else null end,
    updated_at=clock_timestamp()
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting' and lease_id=p_lease and fence=p_fence;
  return found;
end $$;

-- Once the draft exists, close the receipt so later deliberate deletion or
-- detachment cannot resurrect it. A crash before this update remains safe:
-- the worker sees the existing draft and does not submit again.
create or replace function public.mark_plan_slot_persisted(p_owner uuid,p_plan uuid,p_slot text,p_lease uuid,p_fence bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.plan_slot_lease_held(p_owner,p_plan,p_slot,p_lease,p_fence) then raise exception 'slot_lease_lost'; end if;
  if not exists(select 1 from public.mara_drafts where owner_user_id=p_owner and source_plan_id=p_plan and source_plan_item_key=p_slot) then
    raise exception 'slot_draft_not_found';
  end if;
  update public.plan_slot_generation_attempts set state='done',content=null,updated_at=clock_timestamp()
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='ready';
  return found;
end $$;
revoke all on function public.mark_plan_slot_persisted(uuid,uuid,text,uuid,bigint) from public,anon,authenticated;
grant execute on function public.mark_plan_slot_persisted(uuid,uuid,text,uuid,bigint) to service_role;

-- Persist the unstarted remainder of a rate-limited run without submitting
-- anything. Only an existing, future cooldown can authorize a deferred row.
create or replace function public.defer_plan_slot_after_rate_limit(p_owner uuid,p_plan uuid,p_slot text,p_stage text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_retry_at timestamptz;
begin
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found or not exists(select 1 from public.marketing_plans where id=p_plan and owner_user_id=p_owner and status='active')
    or p_slot is null or char_length(p_slot) not between 1 and 80 or p_stage is null or p_stage not in ('planning_only','full') then raise exception 'invalid_plan_slot_attempt'; end if;
  select max(retry_at) into v_retry_at from public.plan_slot_generation_attempts
    where owner_user_id=p_owner and state='retry_wait' and retry_at > clock_timestamp();
  if v_retry_at is null then return false; end if;
  insert into public.plan_slot_generation_attempts(owner_user_id,plan_id,slot_key,state,resume_stage,retry_at)
    values(p_owner,p_plan,p_slot,'retry_wait',p_stage,v_retry_at) on conflict do nothing;
  return true;
end $$;
revoke all on function public.defer_plan_slot_after_rate_limit(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.defer_plan_slot_after_rate_limit(uuid,uuid,text,text) to service_role;

-- Reconcile a crash after draft insertion but before the receipt was closed.
-- This changes only receipt state and never calls a provider or publishes.
create or replace function public.reconcile_plan_slot_receipts()
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.plan_slot_generation_attempts a set state='done',content=null,updated_at=clock_timestamp()
    where a.state='ready' and exists(select 1 from public.mara_drafts d
      where d.owner_user_id=a.owner_user_id and d.source_plan_id=a.plan_id and d.source_plan_item_key=a.slot_key);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.reconcile_plan_slot_receipts() from public,anon,authenticated;
grant execute on function public.reconcile_plan_slot_receipts() to service_role;

-- The dedicated worker sees only attempts created by this release, never
-- historical failed customer jobs. Reject stale plans and past local dates.
create or replace function public.due_plan_slot_attempts(p_limit integer default 100)
returns table(owner_user_id uuid, plan_id uuid, slot_key text, resume_stage text)
language sql stable security definer set search_path = '' as $$
  select a.owner_user_id,a.plan_id,a.slot_key,a.resume_stage
  from public.plan_slot_generation_attempts a
  join public.marketing_plans p on p.id=a.plan_id and p.owner_user_id=a.owner_user_id and p.status='active'
  join public.businesses b on b.owner_user_id=a.owner_user_id
  where ((a.state='retry_wait' and a.retry_at <= now())
      or (a.state='ready' and a.updated_at < now()-interval '30 seconds'
        and not exists(select 1 from public.mara_drafts d where d.owner_user_id=a.owner_user_id and d.source_plan_id=a.plan_id and d.source_plan_item_key=a.slot_key)))
    and b.automation_paused_at is null
    and b.automation_level in ('assisted','autopilot')
    and left(a.slot_key,10) ~ '^\d{4}-\d{2}-\d{2}$'
    and left(a.slot_key,10) >= to_char(now() at time zone case
      when exists(select 1 from pg_catalog.pg_timezone_names z where z.name=b.timezone) then b.timezone else 'UTC' end,'YYYY-MM-DD')
  order by coalesce(a.retry_at,a.updated_at),a.owner_user_id,a.plan_id,a.slot_key
  limit least(greatest(coalesce(p_limit,100),1),100);
$$;
revoke all on function public.due_plan_slot_attempts(integer) from public,anon,authenticated;
grant execute on function public.due_plan_slot_attempts(integer) to service_role;

-- An owner's explicit rejection authorizes a different idea for that slot.
-- Detach and retire its old receipt atomically, exactly once; never clear an
-- unknown attempt merely because a worker restarted.
create or replace function public.detach_rejected_plan_draft(p_owner uuid,p_plan uuid,p_draft uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_slot text;
begin
  select source_plan_item_key into v_slot from public.mara_drafts
    where id=p_draft and owner_user_id=p_owner and source_plan_id=p_plan and status='rejected' for update;
  if not found then return false; end if;
  delete from public.plan_slot_generation_attempts where owner_user_id=p_owner and plan_id=p_plan and slot_key=v_slot and state in ('ready','done');
  update public.mara_drafts set source_plan_id=null,source_plan_item_key=null
    where id=p_draft and owner_user_id=p_owner and source_plan_id=p_plan and status='rejected';
  return true;
end $$;
revoke all on function public.detach_rejected_plan_draft(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.detach_rejected_plan_draft(uuid,uuid,uuid) to service_role;

revoke all on function public.begin_plan_slot_attempt(uuid,uuid,text,uuid,bigint,text) from public,anon,authenticated;
revoke all on function public.finish_plan_slot_attempt(uuid,uuid,text,uuid,bigint,text,jsonb,integer) from public,anon,authenticated;
grant execute on function public.begin_plan_slot_attempt(uuid,uuid,text,uuid,bigint,text) to service_role;
grant execute on function public.finish_plan_slot_attempt(uuid,uuid,text,uuid,bigint,text,jsonb,integer) to service_role;
commit;
