-- A week the customer asked for is finished by VOOM, whatever their plan.
--
-- Until now a date that met the AI provider's speed limit was saved for later,
-- but the recovery worker only acted for accounts whose plan includes automatic
-- planning, so everyone else's week stayed half empty.
--
-- `requested_at` marks a date the CUSTOMER asked for (Build / Replenish). Only
-- these dates are finished in the background, even while automation is paused
-- (the customer asked for them), and only as text drafts: the mark
-- never authorizes scheduled planning, pictures, videos, approval or publishing.
begin;

alter table public.plan_slot_generation_attempts drop constraint plan_slot_generation_attempts_state_check;
alter table public.plan_slot_generation_attempts add constraint plan_slot_generation_attempts_state_check
  check(state in ('queued','submitting','retry_wait','slot_wait','exhausted','ready','done','uncertain'));
alter table public.plan_slot_generation_attempts add column requested_at timestamptz;
alter table public.plan_slot_generation_attempts add constraint plan_slot_requested_text_only
  check(requested_at is null or resume_stage='planning_only');
create index plan_slot_attempts_requested_idx on public.plan_slot_generation_attempts(owner_user_id,plan_id)
  where requested_at is not null and state<>'done';

-- One AI account serves every customer, so its speed limit is shared too.
create table public.plan_provider_cooldown (
  id boolean primary key default true check(id),
  until timestamptz not null default '-infinity',
  strikes integer not null default 0 check(strikes>=0)
);
insert into public.plan_provider_cooldown default values;
alter table public.plan_provider_cooldown enable row level security;
revoke all on public.plan_provider_cooldown from public,anon,authenticated;
grant select on public.plan_provider_cooldown to service_role;

create or replace function public.begin_plan_slot_attempt(p_owner uuid, p_plan uuid, p_slot text, p_lease uuid, p_fence bigint, p_stage text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.plan_slot_generation_attempts%rowtype; v_retry_at timestamptz;
begin
  if p_stage not in ('planning_only','full') or p_stage is null then raise exception 'invalid_plan_slot_attempt'; end if;
  if not public.plan_slot_lease_held(p_owner,p_plan,p_slot,p_lease,p_fence) then raise exception 'slot_lease_lost'; end if;
  -- Serialize cooldown publication and new submissions for this owner.
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found then raise exception 'plan_slot_owner_not_found'; end if;
  -- An answer already paid for needs no provider, so no cooldown applies to it.
  select * into a from public.plan_slot_generation_attempts
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot for update;
  if a.state='ready' then return jsonb_build_object('state','ready','content',a.content); end if;
  select max(t.at) into v_retry_at from (
    select retry_at as at from public.plan_slot_generation_attempts
      where owner_user_id=p_owner and state='retry_wait' and retry_at > clock_timestamp()
    union all select until from public.plan_provider_cooldown where until > clock_timestamp()) t;
  if v_retry_at is not null then
    insert into public.plan_slot_generation_attempts(owner_user_id,plan_id,slot_key,state,resume_stage,retry_at)
      values(p_owner,p_plan,p_slot,'retry_wait',p_stage,v_retry_at)
      on conflict (owner_user_id,plan_id,slot_key) do update set state='retry_wait',retry_at=excluded.retry_at,updated_at=clock_timestamp()
      where public.plan_slot_generation_attempts.state='queued';
    return jsonb_build_object('state','retry_wait','retryAt',v_retry_at);
  end if;
  insert into public.plan_slot_generation_attempts(owner_user_id,plan_id,slot_key,state,resume_stage,lease_id,fence,attempt_count)
    values(p_owner,p_plan,p_slot,'submitting',p_stage,p_lease,p_fence,1) on conflict do nothing;
  select * into a from public.plan_slot_generation_attempts
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot for update;
  if a.state='exhausted' then return jsonb_build_object('state','exhausted'); end if;
  if a.state='slot_wait' then
    if a.retry_at > clock_timestamp() then return jsonb_build_object('state','slot_wait','retryAt',a.retry_at); end if;
    if a.attempt_count >= 3 then
      update public.plan_slot_generation_attempts set state='exhausted',retry_at=null,updated_at=clock_timestamp() where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot;
      return jsonb_build_object('state','exhausted');
    end if;
    update public.plan_slot_generation_attempts set state='submitting',lease_id=p_lease,fence=p_fence,retry_at=null,attempt_count=attempt_count+1,updated_at=clock_timestamp() where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot;
    return jsonb_build_object('state','generate');
  end if;
  if a.state='done' then return jsonb_build_object('state','uncertain'); end if;
  if a.state='uncertain' or (a.state='submitting' and (a.lease_id is distinct from p_lease or a.fence is distinct from p_fence)) then
    -- Unchanged rule: a request that may have been paid for is never sent again.
    update public.plan_slot_generation_attempts set state='uncertain',updated_at=clock_timestamp()
      where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting';
    return jsonb_build_object('state','uncertain');
  end if;
  if a.state in ('retry_wait','queued') then
    if a.state='retry_wait' and a.retry_at > clock_timestamp() then return jsonb_build_object('state','retry_wait','retryAt',a.retry_at); end if;
    update public.plan_slot_generation_attempts set state='submitting',lease_id=p_lease,fence=p_fence,retry_at=null,attempt_count=attempt_count+1,updated_at=clock_timestamp()
      where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot;
  end if;
  return jsonb_build_object('state','generate');
end $$;

create or replace function public.finish_plan_slot_attempt(p_owner uuid,p_plan uuid,p_slot text,p_lease uuid,p_fence bigint,p_state text,p_content jsonb default null,p_retry_seconds integer default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_found boolean; v_seconds integer := p_retry_seconds;
begin
  if p_state not in ('ready','retry_wait','slot_wait','not_started','uncertain')
    or (p_state='ready' and (p_content is null or jsonb_typeof(p_content) <> 'object'))
    or (p_state <> 'ready' and p_content is not null)
    or (p_state in ('retry_wait','slot_wait') and (p_retry_seconds is null or p_retry_seconds < 1 or p_retry_seconds > 604800)) then
    raise exception 'invalid_plan_slot_attempt';
  end if;
  if not public.plan_slot_lease_held(p_owner,p_plan,p_slot,p_lease,p_fence) then raise exception 'slot_lease_lost'; end if;
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found then raise exception 'plan_slot_owner_not_found'; end if;
  if p_state='not_started' then
    delete from public.plan_slot_generation_attempts where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting' and lease_id=p_lease and fence=p_fence and attempt_count=1 and requested_at is null;
    if found then return true; end if;
    update public.plan_slot_generation_attempts set state='slot_wait',attempt_count=greatest(attempt_count-1,0),
      retry_at=clock_timestamp()+case when requested_at is null then interval '0' else interval '60 seconds' end,updated_at=clock_timestamp()
      where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting' and lease_id=p_lease and fence=p_fence;
    return found;
  end if;
  if p_state='retry_wait' then
    -- Never shorter than the provider asked for; longer each time in a row.
    perform 1 from public.plan_provider_cooldown where id for update;
    select greatest(p_retry_seconds, least(900, 15 * power(2, least(strikes,6))::integer)) into v_seconds from public.plan_provider_cooldown where id;
    v_seconds := coalesce(v_seconds,p_retry_seconds);
  end if;
  update public.plan_slot_generation_attempts set state=case when p_state='slot_wait' and attempt_count>=3 then 'exhausted' else p_state end,content=p_content,
    attempt_count=case when p_state='retry_wait' then greatest(attempt_count-1,0) else attempt_count end,
    retry_at=case when p_state='retry_wait' or (p_state='slot_wait' and attempt_count<3) then clock_timestamp()+make_interval(secs=>v_seconds) else null end,
    updated_at=clock_timestamp()
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting' and lease_id=p_lease and fence=p_fence;
  v_found := found;
  if v_found and p_state='retry_wait' then
    -- Refusals that arrive together count once. An odd hint cannot hold every customer for more than an hour.
    update public.plan_provider_cooldown set strikes=case when until > clock_timestamp() then strikes else least(strikes+1,6) end,
      until=greatest(until,clock_timestamp()+make_interval(secs=>least(v_seconds,3600))) where id;
  elsif v_found and p_state='ready' then
    update public.plan_provider_cooldown set strikes=0 where id and strikes>0 and until <= clock_timestamp();
  elsif v_found and p_state='uncertain' then
    -- A lost answer may mean the provider is down. It is never asked for twice,
    -- so wait (1, 4, then 15 minutes) before risking another date.
    update public.plan_provider_cooldown set strikes=case when until > clock_timestamp() then strikes else least(strikes+1,6) end,
      until=greatest(until,clock_timestamp()+make_interval(secs=>least(900, 60 * power(4, least(strikes,2))::integer))) where id;
  end if;
  return v_found;
end $$;

create or replace function public.defer_plan_slot_after_rate_limit(p_owner uuid,p_plan uuid,p_slot text,p_stage text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_retry_at timestamptz;
begin
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found or not exists(select 1 from public.marketing_plans where id=p_plan and owner_user_id=p_owner and status='active')
    or p_slot is null or char_length(p_slot) not between 1 and 80 or p_stage is null or p_stage not in ('planning_only','full') then raise exception 'invalid_plan_slot_attempt'; end if;
  select max(t.at) into v_retry_at from (
    select retry_at as at from public.plan_slot_generation_attempts
      where owner_user_id=p_owner and state='retry_wait' and retry_at > clock_timestamp()
    union all select until from public.plan_provider_cooldown where until > clock_timestamp()) t;
  if v_retry_at is null then return false; end if;
  insert into public.plan_slot_generation_attempts(owner_user_id,plan_id,slot_key,state,resume_stage,retry_at)
    values(p_owner,p_plan,p_slot,'retry_wait',p_stage,v_retry_at)
    on conflict (owner_user_id,plan_id,slot_key) do update set state='retry_wait',retry_at=excluded.retry_at,updated_at=clock_timestamp()
    where public.plan_slot_generation_attempts.state='queued';
  return true;
end $$;

-- The customer pressed Build / Replenish: remember every date before the first
-- AI request, so a crash cannot lose the rest of the week. A newer request
-- replaces dates that were still waiting and are no longer wanted.
create function public.save_requested_plan_slots(p_owner uuid,p_plan uuid,p_slots text[])
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found or p_slots is null or cardinality(p_slots)>31
    or not exists(select 1 from public.marketing_plans where id=p_plan and owner_user_id=p_owner and status='active')
    or exists(select 1 from unnest(p_slots) s where s is null or s !~ '^\d{4}-\d{2}-\d{2}(\|[a-z_]{1,60})?$') then raise exception 'invalid_plan_request'; end if;
  delete from public.plan_slot_generation_attempts a where a.owner_user_id=p_owner and a.requested_at is not null
    and a.state in ('queued','retry_wait','slot_wait') and (a.plan_id<>p_plan or not a.slot_key=any(p_slots));
  insert into public.plan_slot_generation_attempts as a (owner_user_id,plan_id,slot_key,state,resume_stage,requested_at)
    select p_owner,p_plan,s,'queued','planning_only',clock_timestamp() from (select distinct unnest(p_slots) s) x
    where not exists(select 1 from public.mara_drafts d where d.owner_user_id=p_owner and d.source_plan_id=p_plan and d.source_plan_item_key=x.s)
    on conflict (owner_user_id,plan_id,slot_key) do update set requested_at=excluded.requested_at
    where a.state<>'done' and a.resume_stage='planning_only';
  get diagnostics n=row_count;
  return n;
end $$;

-- Requested dates that still have no post, with the moment each may be tried.
create function public.requested_plan_slot_state()
returns table(owner_user_id uuid,plan_id uuid,slot_key text,due_at timestamptz,needs text)
language sql stable security definer set search_path='' as $$
  select a.owner_user_id,a.plan_id,a.slot_key,
    greatest(
      case a.state when 'queued' then coalesce(a.retry_at,a.updated_at+interval '2 minutes')
        when 'ready' then a.updated_at+interval '30 seconds'
        else coalesce(a.retry_at,a.updated_at) end,
      (select l.leased_until from public.plan_slot_generation_leases l where l.owner_user_id=a.owner_user_id and l.plan_id=a.plan_id and l.slot_key=a.slot_key),
      case when a.state<>'ready' then (select max(w.retry_at) from public.plan_slot_generation_attempts w where w.owner_user_id=a.owner_user_id and w.state='retry_wait') end,
      case when a.state<>'ready' then (select c.until from public.plan_provider_cooldown c) end),
    -- 'retry': the customer may ask again. 'unconfirmed': the answer was lost and may have been paid for.
    case when a.state='exhausted' then 'retry'
      when a.state='uncertain' or (a.state='submitting' and not exists(select 1 from public.plan_slot_generation_leases l
        where l.owner_user_id=a.owner_user_id and l.plan_id=a.plan_id and l.slot_key=a.slot_key and l.leased_until>clock_timestamp())) then 'unconfirmed' end
  from public.plan_slot_generation_attempts a
  join public.marketing_plans p on p.id=a.plan_id and p.owner_user_id=a.owner_user_id and p.status='active'
  join public.businesses b on b.owner_user_id=a.owner_user_id
  where a.requested_at is not null and a.state<>'done'
    and not exists(select 1 from public.mara_drafts d where d.owner_user_id=a.owner_user_id and d.source_plan_id=a.plan_id and d.source_plan_item_key=a.slot_key)
    and left(a.slot_key,10) >= to_char(now() at time zone case
      when exists(select 1 from pg_catalog.pg_timezone_names z where z.name=b.timezone) then b.timezone else 'UTC' end,'YYYY-MM-DD');
$$;

-- The next date of each customer, so one long week never holds up the others.
create function public.next_requested_plan_slots(p_limit integer default 50)
returns table(owner_user_id uuid,plan_id uuid,slot_key text,wait_ms bigint)
language sql stable security definer set search_path='' as $$
  select x.owner_user_id,x.plan_id,x.slot_key,greatest(0,ceil(extract(epoch from x.due_at-clock_timestamp())*1000))::bigint
  from (select s.*,row_number() over(partition by s.owner_user_id order by s.due_at,s.slot_key) n
    from public.requested_plan_slot_state() s where s.needs is null) x
  where x.n=1 order by x.due_at,x.owner_user_id limit least(greatest(coalesce(p_limit,50),1),100);
$$;

create function public.plan_request_progress(p_owner uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('remaining',count(*) filter(where s.needs is null),'retry',count(*) filter(where s.needs='retry'),
    'unconfirmed',count(*) filter(where s.needs='unconfirmed'))
  from public.requested_plan_slot_state() s where s.owner_user_id=p_owner;
$$;

-- A date that could not be tried (for example, AI not set up) waits its turn again.
create function public.postpone_requested_plan_slot(p_owner uuid,p_plan uuid,p_slot text,p_seconds integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update public.plan_slot_generation_attempts set updated_at=clock_timestamp(),
    retry_at=case when state='ready' then retry_at else clock_timestamp()+make_interval(secs=>least(greatest(p_seconds,30),3600)) end
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and requested_at is not null
      and (state in ('queued','ready') or (state in ('retry_wait','slot_wait') and retry_at<=clock_timestamp()));
  return found;
end $$;

-- Dates this plan still owes the customer: they keep the channel they were given.
create function public.waiting_requested_plan_slots(p_owner uuid,p_plan uuid)
returns setof text language sql stable security definer set search_path='' as $$
  select a.slot_key from public.plan_slot_generation_attempts a
  where a.owner_user_id=p_owner and a.plan_id=p_plan and a.requested_at is not null and a.state<>'done' order by 1;
$$;

-- The date no longer needs a post (another post took it, or its channel was removed).
create function public.drop_requested_plan_slot(p_owner uuid,p_plan uuid,p_slot text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  delete from public.plan_slot_generation_attempts a where a.owner_user_id=p_owner and a.plan_id=p_plan and a.slot_key=p_slot
    and a.requested_at is not null and a.state<>'done'
    and not exists(select 1 from public.plan_slot_generation_leases l where l.owner_user_id=p_owner and l.plan_id=p_plan and l.slot_key=p_slot and l.leased_until>clock_timestamp());
  return found;
end $$;

-- Standing automation keeps its own recovery, for its own dates only.
create or replace function public.due_plan_slot_attempts(p_limit integer default 100)
returns table(owner_user_id uuid, plan_id uuid, slot_key text, resume_stage text)
language sql stable security definer set search_path = '' as $$
  select a.owner_user_id,a.plan_id,a.slot_key,a.resume_stage
  from public.plan_slot_generation_attempts a
  join public.marketing_plans p on p.id=a.plan_id and p.owner_user_id=a.owner_user_id and p.status='active'
  join public.businesses b on b.owner_user_id=a.owner_user_id
  where a.requested_at is null
    and ((a.state in ('retry_wait','slot_wait') and a.retry_at <= now())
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

revoke all on function public.save_requested_plan_slots(uuid,uuid,text[]) from public,anon,authenticated;
revoke all on function public.requested_plan_slot_state() from public,anon,authenticated;
revoke all on function public.waiting_requested_plan_slots(uuid,uuid) from public,anon,authenticated;
grant execute on function public.waiting_requested_plan_slots(uuid,uuid) to service_role;
revoke all on function public.next_requested_plan_slots(integer) from public,anon,authenticated;
revoke all on function public.plan_request_progress(uuid) from public,anon,authenticated;
revoke all on function public.postpone_requested_plan_slot(uuid,uuid,text,integer) from public,anon,authenticated;
revoke all on function public.drop_requested_plan_slot(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.save_requested_plan_slots(uuid,uuid,text[]) to service_role;
grant execute on function public.requested_plan_slot_state() to service_role;
grant execute on function public.next_requested_plan_slots(integer) to service_role;
grant execute on function public.plan_request_progress(uuid) to service_role;
grant execute on function public.postpone_requested_plan_slot(uuid,uuid,text,integer) to service_role;
grant execute on function public.drop_requested_plan_slot(uuid,uuid,text) to service_role;
commit;
