-- Durable, slot-local definite failures. Never releases uncertain submissions automatically.
begin;
alter table public.plan_slot_generation_attempts drop constraint plan_slot_generation_attempts_state_check;
alter table public.plan_slot_generation_attempts add constraint plan_slot_generation_attempts_state_check check(state in ('submitting','retry_wait','slot_wait','exhausted','ready','done','uncertain'));
alter table public.plan_slot_generation_attempts add column attempt_count integer not null default 0 check(attempt_count between 0 and 3);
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
  if a.state='ready' then return jsonb_build_object('state','ready','content',a.content); end if;
  if a.state in ('done','uncertain') then return jsonb_build_object('state','uncertain'); end if;
  if a.state='submitting' and (a.lease_id is distinct from p_lease or a.fence is distinct from p_fence) then
    update public.plan_slot_generation_attempts set state='uncertain',updated_at=clock_timestamp()
      where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot;
    return jsonb_build_object('state','uncertain');
  end if;
  if a.state='retry_wait' then
    if a.retry_at > clock_timestamp() then return jsonb_build_object('state','retry_wait','retryAt',a.retry_at); end if;
    update public.plan_slot_generation_attempts set state='submitting',lease_id=p_lease,fence=p_fence,retry_at=null,attempt_count=attempt_count+1,updated_at=clock_timestamp()
      where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot;
  end if;
  return jsonb_build_object('state','generate');
end $$;

create or replace function public.finish_plan_slot_attempt(p_owner uuid,p_plan uuid,p_slot text,p_lease uuid,p_fence bigint,p_state text,p_content jsonb default null,p_retry_seconds integer default null)
returns boolean language plpgsql security definer set search_path = '' as $$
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
    delete from public.plan_slot_generation_attempts where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting' and lease_id=p_lease and fence=p_fence and attempt_count=1;
    if found then return true; end if;
    update public.plan_slot_generation_attempts set state='slot_wait',attempt_count=greatest(attempt_count-1,0),retry_at=clock_timestamp(),updated_at=clock_timestamp() where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting' and lease_id=p_lease and fence=p_fence;
    return found;
  end if;
  update public.plan_slot_generation_attempts set state=case when p_state='slot_wait' and attempt_count>=3 then 'exhausted' else p_state end,content=p_content,
    attempt_count=case when p_state='retry_wait' then greatest(attempt_count-1,0) else attempt_count end,
    retry_at=case when p_state='retry_wait' or (p_state='slot_wait' and attempt_count<3) then clock_timestamp()+make_interval(secs=>p_retry_seconds) else null end,
    updated_at=clock_timestamp()
    where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='submitting' and lease_id=p_lease and fence=p_fence;
  return found;
end $$;

create or replace function public.due_plan_slot_attempts(p_limit integer default 100)
returns table(owner_user_id uuid, plan_id uuid, slot_key text, resume_stage text)
language sql stable security definer set search_path = '' as $$
  select a.owner_user_id,a.plan_id,a.slot_key,a.resume_stage
  from public.plan_slot_generation_attempts a
  join public.marketing_plans p on p.id=a.plan_id and p.owner_user_id=a.owner_user_id and p.status='active'
  join public.businesses b on b.owner_user_id=a.owner_user_id
  where ((a.state in ('retry_wait','slot_wait') and a.retry_at <= now())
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


create table public.plan_slot_release_audit (
 id bigint generated always as identity primary key, owner_user_id uuid not null, plan_id uuid not null, slot_key text not null,
 operator_ref text not null, evidence_ref text not null, prior_updated_at timestamptz not null, created_at timestamptz not null default clock_timestamp()
);
alter table public.plan_slot_release_audit enable row level security;
-- Append-only for every operational role: default privileges may grant more.
revoke all on public.plan_slot_release_audit from public,anon,authenticated,service_role;
grant select,insert on public.plan_slot_release_audit to service_role;
create function public.release_uncertain_plan_slot(p_owner uuid,p_plan uuid,p_slot text,p_expected_updated_at timestamptz,p_operator_ref text,p_evidence_ref text,p_evidence_kind text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_evidence_kind is distinct from 'provider_confirmed_no_acceptance_or_charge' or length(btrim(coalesce(p_operator_ref,''))) not between 3 and 120 or length(btrim(coalesce(p_evidence_ref,''))) not between 12 and 240 then raise exception 'invalid_reconciliation_evidence'; end if;
 perform 1 from public.businesses where owner_user_id=p_owner for update;
 if not found or not exists(select 1 from public.marketing_plans where id=p_plan and owner_user_id=p_owner) then return false; end if;
 -- Serialize with lease claims, and refuse to release under a live worker.
 perform 1 from public.plan_slot_generation_leases where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot for update;
 if exists(select 1 from public.plan_slot_generation_leases where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and leased_until>clock_timestamp()) then return false; end if;
 update public.plan_slot_generation_attempts set state='slot_wait',attempt_count=0,retry_at=clock_timestamp(),updated_at=clock_timestamp()
 where owner_user_id=p_owner and plan_id=p_plan and slot_key=p_slot and state='uncertain' and updated_at=p_expected_updated_at;
 if not found then return false; end if;
 insert into public.plan_slot_release_audit(owner_user_id,plan_id,slot_key,operator_ref,evidence_ref,prior_updated_at) values(p_owner,p_plan,p_slot,btrim(p_operator_ref),btrim(p_evidence_ref),p_expected_updated_at);
 return true;
end $$;
revoke all on function public.release_uncertain_plan_slot(uuid,uuid,text,timestamptz,text,text,text) from public,anon,authenticated;
grant execute on function public.release_uncertain_plan_slot(uuid,uuid,text,timestamptz,text,text,text) to service_role;
-- Explicit owner-triggered retry through the authenticated API only; uncertain
-- receipts cannot be reset by this operation.
create function public.retry_exhausted_plan_slots(p_owner uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 perform 1 from public.businesses where owner_user_id=p_owner for update;
 if not found then return 0; end if;
 update public.plan_slot_generation_attempts a set state='slot_wait',attempt_count=0,retry_at=clock_timestamp(),updated_at=clock_timestamp()
 from public.marketing_plans p where a.owner_user_id=p_owner and a.plan_id=p.id and p.owner_user_id=p_owner and p.status='active' and a.state='exhausted';
 get diagnostics n=row_count;
 return n;
end $$;
revoke all on function public.retry_exhausted_plan_slots(uuid) from public,anon,authenticated;
grant execute on function public.retry_exhausted_plan_slots(uuid) to service_role;
commit;
