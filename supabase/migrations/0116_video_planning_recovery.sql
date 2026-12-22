-- Only failures explicitly marked after this release and a confirmed refund
-- can be considered for delayed Autopilot planning recovery. No historical replay.
begin;
alter table public.mara_media_generations add column autopilot_plan_retry_eligible boolean not null default false, add column autopilot_plan_retry_after timestamptz;
-- Atomically retire a still-unsubmitted video preparation and refund its video
-- credit. Unknown AI planning acceptance is held against all future submissions.
create function public.abort_video_plan_preparation(p_owner uuid,p_generation uuid,p_definite boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare g public.mara_media_generations; l public.voom_credit_ledger;
begin
 if p_definite is null then raise exception 'invalid_plan_outcome'; end if;
 perform pg_advisory_xact_lock(hashtext(p_owner::text));
 perform 1 from public.businesses where owner_user_id=p_owner for update;
 if not found then return false; end if;
 select * into g from public.mara_media_generations where owner_user_id=p_owner and id=p_generation;
 if not found or g.draft_id is null then return false; end if;
 perform 1 from public.mara_drafts where owner_user_id=p_owner and id=g.draft_id for update;
 if not found then return false; end if;
 select * into g from public.mara_media_generations where owner_user_id=p_owner and id=p_generation for update;
 select * into l from public.voom_credit_ledger where owner_user_id=p_owner and generation_id=p_generation::text for update;
 if g.id is null or l.id is null or g.status is distinct from 'queued' or g.provider_status is distinct from 'preparing' or g.provider_job_id is not null or g.provider_polling_url is not null or l.status is distinct from 'reserved' or l.media_type is distinct from 'video' then return false; end if;
 update public.mara_media_generations set status='failed',
   error_code=case when p_definite then 'preparation_failed' else 'planning_submission_uncertain' end,
   provider_status=case when p_definite then 'preparation_failed' else 'planning_submission_uncertain' end
   where owner_user_id=p_owner and id=p_generation;
 perform public.refund_media_credits(p_owner,p_generation::text);
 return true;
end $$;

create table public.video_plan_reconciliation_audit(
 id bigint generated always as identity primary key, owner_user_id uuid not null, generation_id uuid not null,
 operator_ref text not null, evidence_ref text not null, prior_updated_at timestamptz not null, created_at timestamptz not null default clock_timestamp(),
 unique(owner_user_id,generation_id)
);
alter table public.video_plan_reconciliation_audit enable row level security;
-- Append-only for every operational role: default privileges may grant more.
revoke all on public.video_plan_reconciliation_audit from public,anon,authenticated,service_role;
grant select,insert on public.video_plan_reconciliation_audit to service_role;
create function public.release_uncertain_video_plan(p_owner uuid,p_generation uuid,p_expected_updated_at timestamptz,p_operator_ref text,p_evidence_ref text,p_evidence_kind text)
returns boolean language plpgsql security definer set search_path='' as $$
declare g public.mara_media_generations;
begin
 if p_evidence_kind is distinct from 'provider_confirmed_no_acceptance_or_charge' or length(btrim(coalesce(p_operator_ref,''))) not between 3 and 120 or length(btrim(coalesce(p_evidence_ref,''))) not between 12 and 240 then raise exception 'invalid_reconciliation_evidence'; end if;
 perform pg_advisory_xact_lock(hashtext(p_owner::text));
 perform 1 from public.businesses where owner_user_id=p_owner for update;
 if not found then return false; end if;
 select * into g from public.mara_media_generations where owner_user_id=p_owner and id=p_generation;
 if not found or g.draft_id is null then return false; end if;
 perform 1 from public.mara_drafts where owner_user_id=p_owner and id=g.draft_id for update;
 select * into g from public.mara_media_generations where owner_user_id=p_owner and id=p_generation for update;
 if not found then return false; end if;
 if g.status is distinct from 'failed' or g.error_code is distinct from 'planning_submission_uncertain' or g.provider_status is distinct from 'planning_submission_uncertain'
   or g.provider_job_id is not null or g.provider_polling_url is not null or g.updated_at is distinct from p_expected_updated_at
   or not exists(select 1 from public.voom_credit_ledger l where l.owner_user_id=p_owner and l.generation_id=p_generation::text and l.status='refunded') then return false; end if;
 update public.mara_media_generations set error_code='planning_reconciled',provider_status='planning_reconciled' where owner_user_id=p_owner and id=p_generation;
 insert into public.video_plan_reconciliation_audit(owner_user_id,generation_id,operator_ref,evidence_ref,prior_updated_at) values(p_owner,p_generation,btrim(p_operator_ref),btrim(p_evidence_ref),p_expected_updated_at);
 return true;
end $$;
revoke all on function public.abort_video_plan_preparation(uuid,uuid,boolean) from public,anon,authenticated;
revoke all on function public.release_uncertain_video_plan(uuid,uuid,timestamptz,text,text,text) from public,anon,authenticated;
grant execute on function public.abort_video_plan_preparation(uuid,uuid,boolean) to service_role;
grant execute on function public.release_uncertain_video_plan(uuid,uuid,timestamptz,text,text,text) to service_role;

create function public.mark_refunded_video_plan_failure(p_owner uuid,p_generation uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 update public.mara_media_generations g set autopilot_plan_retry_eligible=true, autopilot_plan_retry_after=clock_timestamp()+interval '60 seconds'
 where g.owner_user_id=p_owner and g.id=p_generation and g.media_type='video'
   and g.spend_source='autopilot' and g.status='failed' and g.error_code='preparation_failed'
   and g.provider_status='preparation_failed' and g.provider_job_id is null and g.provider_polling_url is null
   and exists(select 1 from public.voom_credit_ledger l where l.owner_user_id=p_owner and l.generation_id=p_generation::text and l.media_type='video' and l.status='refunded');
 return found;
end $$;
create function public.can_retry_refunded_video_plan(p_owner uuid,p_draft uuid,p_generation uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.mara_media_generations g where g.owner_user_id=p_owner and g.draft_id=p_draft and g.id=p_generation
  and g.autopilot_plan_retry_eligible and g.status='failed' and g.error_code='preparation_failed' and g.provider_status='preparation_failed'
  and g.provider_job_id is null and g.provider_polling_url is null and g.autopilot_plan_retry_after <= now()
  and exists(select 1 from public.voom_credit_ledger l where l.owner_user_id=p_owner and l.generation_id=g.id::text and l.media_type='video' and l.status='refunded')
  and not exists(select 1 from public.mara_media_generations a where a.owner_user_id=p_owner and a.draft_id=p_draft and a.status in ('queued','generating','processing'))
  and not exists(select 1 from public.post_draft_assets a where a.owner_user_id=p_owner and a.draft_id=p_draft and a.status='uploaded')
  and (select count(*) from public.mara_media_generations f where f.owner_user_id=p_owner and f.draft_id=p_draft and f.autopilot_plan_retry_eligible) < 3);
$$;
create or replace function public.claim_video_preparation(
  p_owner uuid,p_draft uuid,p_generation uuid,p_key text,p_conversation uuid,
  p_source text,p_estimate numeric,p_monthly_limit numeric,p_native boolean,p_provider text
) returns text language plpgsql security definer set search_path = '' as $$
declare v_total numeric; v_draft public.mara_drafts; v_claimed boolean; v_estimate numeric;
begin
  if p_owner is null or p_draft is null or p_generation is null or p_conversation is null
    or p_key is null or length(p_key) not between 16 and 200 or p_native is null
    or p_provider is null or length(p_provider) not between 1 and 80
    or p_source is null or p_source not in ('autopilot','user_request','assisted') or p_estimate is null or p_estimate<0 or p_estimate>999999
    or (p_monthly_limit is not null and (p_monthly_limit<=0 or p_monthly_limit>999999)) then
    raise exception 'invalid_video_preparation';
  end if;
  v_estimate := ceil(p_estimate * 10000) / 10000;
  if p_monthly_limit is not null and v_estimate <= 0 then raise exception 'video_estimate_required'; end if;
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found then raise exception 'video_owner_missing'; end if;
  if exists(select 1 from public.mara_media_generations g where g.owner_user_id=p_owner and g.draft_id=p_draft and g.error_code='planning_submission_uncertain') then return 'planning_uncertain'; end if;
  -- Business row serializes retry-budget enforcement with the active claim.
  if p_source='autopilot' and (select count(*) from public.mara_media_generations f where f.owner_user_id=p_owner and f.draft_id=p_draft and f.autopilot_plan_retry_eligible) >= 3 then return 'retry_exhausted'; end if;
  if not exists(select 1 from public.voom_credit_ledger where owner_user_id=p_owner
    and generation_id=p_generation::text and media_type='video' and status='reserved') then
    raise exception 'video_reservation_required';
  end if;
  if exists(select 1 from public.mara_media_generations where owner_user_id=p_owner and (id=p_generation or idempotency_key=p_key)) then
    return 'existing';
  end if;
  if exists(select 1 from public.mara_media_generations where owner_user_id=p_owner and draft_id=p_draft and status in ('queued','generating','processing')) then
    return 'active';
  end if;
  select coalesce(sum(cost),0) into v_total from (
    select c.estimated_cost_usd as cost from public.video_provider_spend_claims c
      where c.owner_user_id=p_owner and c.created_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'
    union all
    select g.estimated_cost_usd from public.mara_media_generations g
      where g.owner_user_id=p_owner and g.media_type='video' and g.created_at>=date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'
        and g.status in ('queued','generating','processing','completed') and g.estimated_cost_usd is not null
        and not exists(select 1 from public.video_provider_spend_claims c where c.generation_id=g.id)
  ) costs;
  if p_monthly_limit is not null and v_total+v_estimate>p_monthly_limit then return 'spend_limit'; end if;
  if p_native then
    v_claimed := public.begin_native_video_generation(p_owner,p_draft,p_generation,p_key);
    if not v_claimed then return 'active'; end if;
    update public.mara_media_generations set provider_status='preparing',estimated_cost_usd=v_estimate,provider=p_provider
      where owner_user_id=p_owner and id=p_generation and conversation_id=p_conversation;
    if not found then raise exception 'video_preparation_mismatch'; end if;
  else
    select * into v_draft from public.mara_drafts where owner_user_id=p_owner and id=p_draft and conversation_id=p_conversation for update;
    if not found or v_draft.status='rejected' or v_draft.kind not in ('reel','story') then raise exception 'video_draft_unavailable'; end if;
    insert into public.mara_media_generations(id,owner_user_id,draft_id,conversation_id,media_type,prompt,aspect_ratio,status,idempotency_key,spend_source,provider_status,estimated_cost_usd,provider)
      values(p_generation,p_owner,p_draft,p_conversation,'video','Preparing video','9:16','queued',p_key,p_source,'preparing',v_estimate,p_provider);
  end if;
  insert into public.video_provider_spend_claims(owner_user_id,generation_id,estimated_cost_usd) values(p_owner,p_generation,v_estimate);
  return 'claimed';
exception when unique_violation then return 'active';
end $$;

revoke all on function public.mark_refunded_video_plan_failure(uuid,uuid) from public,anon,authenticated;
revoke all on function public.can_retry_refunded_video_plan(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.mark_refunded_video_plan_failure(uuid,uuid) to service_role;
grant execute on function public.can_retry_refunded_video_plan(uuid,uuid,uuid) to service_role;
commit;
