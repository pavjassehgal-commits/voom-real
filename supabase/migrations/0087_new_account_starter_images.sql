-- New auth accounts only: one nonexpiring 15-credit image gift. No backfill.
-- Existing credit amounts/history, paid prices and 0085/0086 are unchanged.
begin;
lock table auth.users in share row exclusive mode;

-- Fail rather than mistakenly recognizing a historical/custom grant as a cohort receipt.
do $$begin
  if exists(select 1 from public.voom_credit_ledger where generation_id like 'starter_image_trial:v1:%') then
    raise exception 'starter_receipt_namespace_in_use';
  end if;
end$$;

alter table public.voom_credit_ledger add column starter_credits_used integer not null default 0
  check (starter_credits_used = 0 or
    (starter_credits_used = 5 and credits = 5 and media_type = 'image'
      and source = 'user_request' and status in ('reserved','settled','refunded')));

create function public.initialize_auth_starter_images() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.created_at is null or new.created_at < tg_argv[0]::timestamptz then return new; end if;
  insert into public.voom_credit_ledger(owner_user_id,generation_id,credits,source,status)
  values(new.id,'starter_image_trial:v1:'||new.id::text,15,'grant','granted')
  on conflict (generation_id) do nothing;
  if not exists(select 1 from public.voom_credit_ledger where owner_user_id=new.id
    and generation_id='starter_image_trial:v1:'||new.id::text and credits=15
    and source='grant' and status='granted' and media_type is null and starter_credits_used=0) then
    raise exception 'starter_receipt_invalid';
  end if;
  return new;
end$$;
revoke all on function public.initialize_auth_starter_images() from public,anon,authenticated,service_role;
-- Durable cutoff in protected trigger metadata; no claim endpoint or wall-clock backfill.
do $$begin
  execute format('create trigger initialize_new_auth_starter_images after insert on auth.users for each row execute function public.initialize_auth_starter_images(%L)',clock_timestamp()::text);
end$$;

create function public.starter_credit_state(p_owner_user_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public as $$
declare r public.voom_credit_ledger; used integer; eligible boolean;
begin
  select * into r from public.voom_credit_ledger
  where generation_id='starter_image_trial:v1:'||p_owner_user_id::text;
  eligible := found;
  if eligible and (r.owner_user_id<>p_owner_user_id or r.source<>'grant' or r.status<>'granted'
    or r.credits<>15 or r.media_type is not null or r.starter_credits_used<>0) then
    raise exception 'starter_receipt_invalid';
  end if;
  select coalesce(sum(starter_credits_used),0) into used from public.voom_credit_ledger
  where owner_user_id=p_owner_user_id and status in ('reserved','settled');
  if used>15 or (used>0 and not eligible) then raise exception 'starter_funding_invalid'; end if;
  return jsonb_build_object('eligible',eligible,'remaining',case when eligible then 15-used else 0 end,'used',used);
end$$;
revoke all on function public.starter_credit_state(uuid) from public,anon,authenticated;
grant execute on function public.starter_credit_state(uuid) to service_role;

create function public.media_credit_balance(p_owner_user_id uuid,p_now timestamptz default now()) returns jsonb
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

-- A successful starter picture stays consumed. Ordinary historical refund rules are unchanged.
create or replace function public.refund_media_credits(
  p_owner_user_id uuid,
  p_generation_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row uuid;
begin
  perform pg_advisory_xact_lock(hashtext(p_owner_user_id::text));

  update public.voom_credit_ledger
    set status = 'refunded'
    where owner_user_id = p_owner_user_id
      and generation_id = p_generation_id
      and status in ('reserved','settled')
      and (starter_credits_used=0 or status='reserved')
    returning id into v_row;

  if v_row is null then
    return jsonb_build_object('ok', true, 'refunded', false);
  end if;

  return jsonb_build_object('ok', true, 'refunded', true);
end;
$$;

create function public.default_starter_approval_mode() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if new.automation_level is null and (public.starter_credit_state(new.owner_user_id)->>'eligible')::boolean then
    new.automation_level:='assisted';
  end if;
  return new;
end$$;
revoke all on function public.default_starter_approval_mode() from public,anon,authenticated,service_role;
create trigger default_starter_approval_mode before insert on public.businesses
for each row execute function public.default_starter_approval_mode();

-- Same browser-write protection as 0071, with a receipt-scoped Assisted exception.
create or replace function public.protect_business_automation_mode()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_plan text := coalesce(new.plan, 'free');
  v_allowed text[];
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if (tg_op = 'INSERT' or new.automation_level is distinct from old.automation_level)
    and new.automation_level is not null then
    v_allowed := case v_plan
      when 'max' then array['manual', 'assisted', 'autopilot']
      when 'pro' then array['manual', 'assisted']
      else case when exists(select 1 from public.voom_credit_ledger l where l.owner_user_id=new.owner_user_id
        and l.generation_id='starter_image_trial:v1:'||new.owner_user_id::text and l.source='grant'
        and l.status='granted' and l.credits=15 and l.starter_credits_used=0 and l.media_type is null)
        then array['manual','assisted'] else array['manual'] end
    end || array['I decide everything', 'MARA drafts, I approve', 'MARA drafts and schedules', 'MARA runs it end-to-end'];
    if not (new.automation_level = any (v_allowed)) then
      raise exception 'automation_mode_not_entitled';
    end if;
  end if;

  if (tg_op = 'INSERT' or new.allow_automatic_paid_media is distinct from old.allow_automatic_paid_media)
    and new.allow_automatic_paid_media is true and v_plan <> 'max' then
    raise exception 'automatic_paid_media_not_entitled';
  end if;

  return new;
end;
$$;


revoke all on function public.protect_business_automation_mode() from public,anon,authenticated;
commit;
