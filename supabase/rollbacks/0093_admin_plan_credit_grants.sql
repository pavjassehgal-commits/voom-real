-- Revert the dependent application BEFORE database rollback. Never erase grants or audit.
-- If any admin operation exists, retain this schema and prepare a reviewed data-preserving reversal.
begin;
set local lock_timeout='5s';
lock table public.voom_admin_billing_changes in access exclusive mode;
lock table public.voom_credit_ledger in access exclusive mode;
do $$begin
 if exists(select 1 from public.voom_admin_billing_changes)
   or exists(select 1 from public.voom_credit_ledger where admin_credits_used<>0 or starts_with(generation_id,'admin_bonus:v1:')) then
   raise exception 'admin_billing_rollback_has_activity';
 end if;
end$$;
drop view public.voom_admin_user_accounts;
drop function public.admin_change_user_billing(text,text,text,text,public.voom_admin_plan,public.voom_admin_plan,integer);
drop table public.voom_admin_billing_changes;
drop function public.apply_admin_billing_change();
drop function public.finish_admin_billing_change();
drop function public.protect_admin_billing_receipt();
create or replace function public.media_credit_balance(p_owner_user_id uuid,p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare starter jsonb; used integer; additional integer; allowance integer; ordinary integer; plan text;
begin
  starter := public.starter_credit_state(p_owner_user_id);
  select coalesce(sum(case when status in ('reserved','settled') and source in ('user_request','autopilot')
    then credits-starter_credits_used else 0 end),0),
    coalesce(sum(case when status='granted' and source in ('grant','purchase')
      and generation_id<>'starter_image_trial:v1:'||p_owner_user_id::text then credits else 0 end),0)
  into used,additional from public.voom_credit_ledger where owner_user_id=p_owner_user_id
    and created_at>=date_trunc('month',p_now at time zone 'UTC') at time zone 'UTC';
  select coalesce(b.plan,'free') into plan from public.businesses b where owner_user_id=p_owner_user_id;
  plan := coalesce(plan,'free');
  allowance := public.voom_plan_allowance(p_owner_user_id);
  ordinary := greatest(0,allowance+additional-used);
  return jsonb_build_object('plan',plan,'allowance',allowance,'additional',additional,'used',used,
    'ordinaryRemaining',ordinary,'starterRemaining',(starter->>'remaining')::integer,
    'starterEligible',(starter->>'eligible')::boolean,'remaining',ordinary+(starter->>'remaining')::integer,
    'imageRemaining',case when plan='free' then (starter->>'remaining')::integer else ordinary+(starter->>'remaining')::integer end);
end$$;
revoke all on function public.media_credit_balance(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.media_credit_balance(uuid,timestamptz) to service_role;

create or replace function public.reserve_media_credits(
  p_owner_user_id uuid,p_generation_id text,p_media_type text,p_credits integer,p_source text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare b public.businesses; prior public.voom_credit_ledger; balance jsonb; starter integer:=0; available integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_owner_user_id::text));
  if p_owner_user_id is null or p_generation_id is null or p_generation_id='' or p_generation_id like 'starter_image_trial:v1:%' or p_credits is null or p_credits<=0
    or p_media_type is null or p_media_type not in ('image','video')
    or p_source is null or p_source not in ('user_request','autopilot') then
    return jsonb_build_object('ok',false,'reason','invalid');
  end if;
  select * into b from public.businesses where owner_user_id=p_owner_user_id for share;
  if not found then return jsonb_build_object('ok',false,'reason','plan_not_allowed'); end if;
  balance := public.media_credit_balance(p_owner_user_id);
  if b.plan='free' then
    if not (balance->>'starterEligible')::boolean or p_source<>'user_request' or p_media_type<>'image'
      or p_credits<>5 or b.automation_level not in ('manual','assisted') or b.automation_level is null then
      return jsonb_build_object('ok',false,'reason','plan_not_allowed');
    end if;
  elsif p_source='autopilot' and (b.plan<>'max' or b.automation_level is distinct from 'autopilot'
    or b.allow_automatic_paid_media is not true or b.automation_paused_at is not null) then
    return jsonb_build_object('ok',false,'reason','plan_not_allowed');
  end if;
  select * into prior from public.voom_credit_ledger where generation_id=p_generation_id;
  if found then
    if prior.owner_user_id<>p_owner_user_id or prior.media_type is distinct from p_media_type
      or prior.source<>p_source or prior.credits<>p_credits or prior.status not in ('reserved','settled') then
      return jsonb_build_object('ok',false,'reason','invalid');
    end if;
    return balance||jsonb_build_object('ok',true,'already',true,'starterFunded',prior.starter_credits_used>0);
  end if;
  if p_source='user_request' and p_media_type='image' and p_credits=5
    and (balance->>'starterRemaining')::integer>=5 then starter:=5; end if;
  available := case when b.plan='free' then (balance->>'starterRemaining')::integer
    when starter>0 then starter else (balance->>'ordinaryRemaining')::integer end;
  if available<p_credits then return balance||jsonb_build_object('ok',false,'reason','insufficient_credits','remaining',available); end if;
  insert into public.voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status,starter_credits_used)
  values(p_owner_user_id,p_generation_id,p_media_type,p_credits,p_source,'reserved',starter);
  return public.media_credit_balance(p_owner_user_id)||jsonb_build_object('ok',true,'starterFunded',starter>0);
exception when unique_violation then
  -- A global key collision across owners must not authorize an uncharged job.
  return jsonb_build_object('ok',false,'reason','invalid');
end$$;
revoke all on function public.reserve_media_credits(uuid,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.reserve_media_credits(uuid,text,text,integer,text) to service_role;


drop function public.admin_credit_state(uuid);
alter table public.voom_credit_ledger drop constraint voom_credit_funding_within_cost;
alter table public.voom_credit_ledger drop column admin_credits_used;
drop type public.voom_admin_plan;
commit;
