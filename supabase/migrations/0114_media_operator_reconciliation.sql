-- Service-only, audited operator decisions. No automatic provider replay.
begin;
alter table public.mara_media_generations add column workflow_atomic_attachment boolean not null default false;

create table public.media_reconciliation_audit (
  id bigint generated always as identity primary key,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  generation_id uuid not null,
  action text not null check(action in ('recover_video_handle','confirmed_video_rejected','cancel_video_preparation','refund_undelivered_image','refund_orphan_reservation')),
  operator_ref text not null check(length(operator_ref) between 3 and 120),
  evidence_ref text not null check(length(evidence_ref) between 12 and 240),
  provider text,
  created_at timestamptz not null default now(),
  unique(owner_user_id,generation_id)
);
alter table public.media_reconciliation_audit enable row level security;
revoke all on public.media_reconciliation_audit from public,anon,authenticated,service_role;
grant select on public.media_reconciliation_audit to service_role;

create function public.reconcile_media_attempt(
  p_owner uuid,p_generation uuid,p_expected_updated_at timestamptz,p_action text,
  p_operator_ref text,p_evidence_ref text,p_provider text default null,p_provider_job_id text default null
) returns boolean language plpgsql security definer set search_path='' as $$
declare g public.mara_media_generations; l public.voom_credit_ledger; d public.mara_drafts; result jsonb;
begin
  if p_owner is null or p_generation is null or p_action is null or p_action not in ('recover_video_handle','confirmed_video_rejected','cancel_video_preparation','refund_undelivered_image','refund_orphan_reservation')
    or p_operator_ref is null or length(btrim(p_operator_ref)) not between 3 and 120
    or p_evidence_ref is null or length(btrim(p_evidence_ref)) not between 12 and 240 then raise exception 'invalid_reconciliation_evidence'; end if;
  -- Match reserve_media_credits: advisory lock precedes the business row.
  -- Reversing this order deadlocks against a concurrent reservation.
  perform pg_advisory_xact_lock(hashtext(p_owner::text));
  -- Same owner lock as video preparation; orphan cancellation cannot race a
  -- new claim into dispatching after its reservation has been refunded.
  perform 1 from public.businesses where owner_user_id=p_owner for update;
  if not found then return false; end if;
  select * into g from public.mara_media_generations where owner_user_id=p_owner and id=p_generation;
  if found and g.draft_id is not null then
    select * into d from public.mara_drafts where owner_user_id=p_owner and id=g.draft_id for update;
    if not found then return false; end if;
  end if;
  select * into g from public.mara_media_generations where owner_user_id=p_owner and id=p_generation for update;
  select * into l from public.voom_credit_ledger where owner_user_id=p_owner and generation_id=p_generation::text for update;
  if l.id is null or l.status <> 'reserved' or coalesce(l.media_type,'') not in ('video','image')
    or coalesce(l.source,'') not in ('autopilot','user_request') then return false; end if;
  if p_action='refund_orphan_reservation' then
    -- New video workers recheck reserved status under this owner lock before
    -- paid work. Image workers do not, so an orphan image cannot use this path.
    if l.media_type <> 'video' or g.id is not null or p_expected_updated_at is not null then return false; end if;
  else
    if g.id is null or p_expected_updated_at is null or g.updated_at is distinct from p_expected_updated_at then return false; end if;
    if p_action='recover_video_handle' then
      if g.media_type<>'video' or g.status<>'queued' or g.provider_job_id is not null
        or coalesce(g.provider_status,'') not in ('submitting','submission_uncertain')
        or p_provider is null or p_provider not in ('openrouter','magic-hour','gemini','openai')
        or (g.provider is not null and g.provider <> p_provider)
        or p_provider_job_id is null or length(p_provider_job_id)>200
        or p_provider_job_id !~ '^[A-Za-z0-9_:.+-]+(/[A-Za-z0-9_:.+-]+)*$'
        or p_provider_job_id ~ '(^|/)\.\.?(/|$)'  then return false; end if;
      perform pg_advisory_xact_lock(hashtext(p_provider || ':' || p_provider_job_id));
      if exists(select 1 from public.mara_media_generations x where x.provider=p_provider
        and x.provider_job_id=p_provider_job_id and x.id<>p_generation) then return false; end if;
      update public.mara_media_generations set status='generating',provider=p_provider,provider_job_id=p_provider_job_id,
        provider_polling_url=null,provider_status='pending',error_code=null,started_at=now(),provider_retry_after_at=null
        where owner_user_id=p_owner and id=p_generation;
    elsif p_action='confirmed_video_rejected' then
      if g.media_type<>'video' or g.status<>'queued' or g.provider_job_id is not null
        or coalesce(g.provider_status,'') not in ('submitting','submission_uncertain') then return false; end if;
      update public.mara_media_generations set status='failed',provider_status='rejected',error_code='rejected'
        where owner_user_id=p_owner and id=p_generation;
    elsif p_action='cancel_video_preparation' then
      if g.media_type<>'video' or g.status<>'queued' or g.provider_job_id is not null or coalesce(g.provider_status,'')<>'preparing' then return false; end if;
      update public.mara_media_generations set status='failed',provider_status='preparation_failed',error_code='preparation_failed'
        where owner_user_id=p_owner and id=p_generation;
    elsif p_action='refund_undelivered_image' then
      if g.media_type<>'image' or g.status<>'processing' or not g.workflow_atomic_attachment
        or coalesce(g.provider_status,'') not in ('submitting','submission_uncertain') then return false; end if;
      update public.mara_media_generations set status='failed',provider_status='delivery_cancelled',error_code='delivery_cancelled'
        where owner_user_id=p_owner and id=p_generation;
    end if;
  end if;
  if p_action='recover_video_handle' then
    result := public.settle_media_credits(p_owner,p_generation::text);
    if coalesce((result->>'settled')::boolean,false) is not true then raise exception 'reconciliation_settlement_failed'; end if;
  else
    result := public.refund_media_credits(p_owner,p_generation::text);
    if coalesce((result->>'refunded')::boolean,false) is not true then raise exception 'reconciliation_refund_failed'; end if;
  end if;
  insert into public.media_reconciliation_audit(owner_user_id,generation_id,action,operator_ref,evidence_ref,provider)
    values(p_owner,p_generation,p_action,btrim(p_operator_ref),btrim(p_evidence_ref),p_provider);
  return true;
end $$;
revoke all on function public.reconcile_media_attempt(uuid,uuid,timestamptz,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.reconcile_media_attempt(uuid,uuid,timestamptz,text,text,text,text,text) to service_role;
commit;
