-- Manual complimentary billing administration. No accounts are changed by installation.
-- Dashboard: Table Editor -> voom_admin_user_accounts / voom_admin_billing_changes.
-- All operations are trusted-backend only; no Auth metadata is used as an entitlement.
begin;
do $$begin
  if exists(select 1 from public.voom_credit_ledger where starts_with(generation_id,'admin_bonus:v1:')) then
    raise exception 'admin_bonus_namespace_in_use';
  end if;
end$$;

create type public.voom_admin_plan as enum ('free','pro','max');
create table public.voom_admin_billing_changes (
  request_key text primary key check (request_key ~ '^[A-Za-z0-9][A-Za-z0-9:_-]{7,159}$'),
  target_email text not null check (length(target_email) between 3 and 320),
  expected_plan public.voom_admin_plan,
  new_plan public.voom_admin_plan,
  bonus_credits integer not null default 0 check (bonus_credits between 0 and 1000000),
  reason text not null check (length(btrim(reason)) between 4 and 500),
  operator_label text not null check (length(btrim(operator_label)) between 2 and 120),
  target_user_id uuid check (target_user_id is not null), -- populated by trigger; optional in Dashboard form
  plan_before public.voom_admin_plan,
  plan_after public.voom_admin_plan,
  applied_at timestamptz not null default clock_timestamp(),
  database_session_role name not null default session_user,
  database_request_role text not null default current_user,
  credit_balance_after jsonb not null default '{}'::jsonb,
  check (new_plan is not null or bonus_credits > 0),
  check (new_plan is null or expected_plan is not null)
);
create index voom_admin_billing_target_idx on public.voom_admin_billing_changes(target_user_id,applied_at desc);
alter table public.voom_admin_billing_changes enable row level security;
revoke all on public.voom_admin_billing_changes from public,anon,authenticated,service_role;
grant select on public.voom_admin_billing_changes to service_role;
grant insert(request_key,target_email,expected_plan,new_plan,bonus_credits,reason,operator_label)
  on public.voom_admin_billing_changes to service_role;
comment on table public.voom_admin_billing_changes is
 'ADMIN ONLY: Insert a row to change a plan and/or give nonexpiring bonus credits. Unique request_key + reason + operator label required. Plan changes require expected_plan. No payment is charged. Audit rows cannot be edited/deleted.';
comment on column public.voom_admin_billing_changes.request_key is
 'Your unique reference, e.g. courtesy-20261206-01. Keep and reuse the same key for retries; never create a fresh key for an uncertain response.';
comment on column public.voom_admin_billing_changes.new_plan is
 'Leave NULL for credits only. Free/Pro/Max changes do not start payments or enable automation.';
comment on column public.voom_admin_billing_changes.bonus_credits is
 'One-time nonexpiring credits. Free accounts may use them for explicitly requested images/videos, never automatic generation.';

alter table public.voom_credit_ledger add column admin_credits_used integer not null default 0
 check (admin_credits_used >= 0 and admin_credits_used <= credits
   and (admin_credits_used = 0 or (source='user_request' and media_type in ('image','video')
     and status in ('reserved','settled','refunded'))));
alter table public.voom_credit_ledger add constraint voom_credit_funding_within_cost
 check (admin_credits_used + starter_credits_used <= credits);

-- Provenance is a durable admin receipt plus its exact ledger entry, not a client flag.
create function public.admin_credit_state(p_owner_user_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog,public as $$
declare gifted bigint; used bigint;
begin
  if exists(select 1 from public.voom_credit_ledger l
    where l.owner_user_id=p_owner_user_id and starts_with(l.generation_id,'admin_bonus:v1:')
    and not exists(select 1 from public.voom_admin_billing_changes a
      where a.target_user_id=l.owner_user_id and l.generation_id='admin_bonus:v1:'||a.request_key
        and a.bonus_credits=l.credits and a.bonus_credits>0 and l.status='granted'
        and l.source='grant' and l.media_type is null and l.admin_credits_used=0)) then
    raise exception 'admin_credit_receipt_invalid';
  end if;
  select coalesce(sum(bonus_credits),0) into gifted from public.voom_admin_billing_changes
    where target_user_id=p_owner_user_id;
  -- A receipt cannot silently survive a missing or corrupted grant row.
  if exists(select 1 from public.voom_admin_billing_changes a
    where a.target_user_id=p_owner_user_id and a.bonus_credits>0 and not exists(
      select 1 from public.voom_credit_ledger l where l.owner_user_id=p_owner_user_id
        and l.generation_id='admin_bonus:v1:'||a.request_key and l.credits=a.bonus_credits
        and l.source='grant' and l.status='granted' and l.media_type is null)) then
    raise exception 'admin_credit_receipt_missing';
  end if;
  select coalesce(sum(admin_credits_used),0) into used from public.voom_credit_ledger
    where owner_user_id=p_owner_user_id and status in ('reserved','settled');
  if used>gifted then raise exception 'admin_credit_funding_invalid'; end if;
  return jsonb_build_object('eligible',gifted>0,'granted',gifted,'used',used,'remaining',gifted-used);
end$$;
revoke all on function public.admin_credit_state(uuid) from public,anon,authenticated;
grant execute on function public.admin_credit_state(uuid) to service_role;

create or replace function public.media_credit_balance(p_owner_user_id uuid,p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = pg_catalog,public as $$
declare starter jsonb; bonus jsonb; used bigint; additional bigint; allowance integer; ordinary bigint; plan text;
begin
  starter := public.starter_credit_state(p_owner_user_id);
  bonus := public.admin_credit_state(p_owner_user_id);
  select coalesce(sum(case when status in ('reserved','settled') and source in ('user_request','autopilot')
    then credits-starter_credits_used-admin_credits_used else 0 end),0),
    coalesce(sum(case when status='granted' and source in ('grant','purchase')
      and generation_id<>'starter_image_trial:v1:'||p_owner_user_id::text
      and not starts_with(generation_id,'admin_bonus:v1:') then credits else 0 end),0)
  into used,additional from public.voom_credit_ledger where owner_user_id=p_owner_user_id
    and created_at>=date_trunc('month',p_now at time zone 'UTC') at time zone 'UTC';
  select coalesce(b.plan,'free') into plan from public.businesses b where owner_user_id=p_owner_user_id;
  plan := coalesce(plan,'free');
  allowance := public.voom_plan_allowance(p_owner_user_id);
  ordinary := greatest(0,allowance+additional-used);
  return jsonb_build_object('plan',plan,'allowance',allowance,'additional',additional,'used',used,
    'ordinaryRemaining',ordinary,'starterRemaining',(starter->>'remaining')::integer,
    'starterEligible',(starter->>'eligible')::boolean,
    'adminCreditEligible',(bonus->>'eligible')::boolean,'bonusGranted',(bonus->>'granted')::bigint,
    'bonusUsed',(bonus->>'used')::bigint,'bonusRemaining',(bonus->>'remaining')::bigint,
    'remaining',ordinary+(starter->>'remaining')::integer+(bonus->>'remaining')::bigint,
    'imageRemaining',case when plan='free' then (starter->>'remaining')::integer+(bonus->>'remaining')::bigint
      else ordinary+(starter->>'remaining')::integer+(bonus->>'remaining')::bigint end);
end$$;

-- Same lock as reservation/refund/settlement. Bonus credits never fund Autopilot.
create or replace function public.reserve_media_credits(
  p_owner_user_id uuid,p_generation_id text,p_media_type text,p_credits integer,p_source text
) returns jsonb language plpgsql security definer set search_path = pg_catalog,public as $$
declare b public.businesses; prior public.voom_credit_ledger; balance jsonb;
  starter integer:=0; bonus integer:=0; ordinary integer; available bigint; need integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_owner_user_id::text));
  if p_owner_user_id is null or p_generation_id is null or p_generation_id=''
    or p_generation_id like 'starter_image_trial:v1:%' or starts_with(p_generation_id,'admin_bonus:v1:')
    or p_credits is null or p_credits<=0 or p_media_type is null or p_media_type not in ('image','video')
    or p_source is null or p_source not in ('user_request','autopilot') then
    return jsonb_build_object('ok',false,'reason','invalid');
  end if;
  select * into b from public.businesses where owner_user_id=p_owner_user_id for share;
  if not found then return jsonb_build_object('ok',false,'reason','plan_not_allowed'); end if;
  balance := public.media_credit_balance(p_owner_user_id);
  if b.plan='free' then
    if p_source<>'user_request' or b.automation_level not in ('manual','assisted') or b.automation_level is null
      or (not (balance->>'adminCreditEligible')::boolean and
        (not (balance->>'starterEligible')::boolean or p_media_type<>'image' or p_credits<>5)) then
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
    return balance||jsonb_build_object('ok',true,'already',true,'starterFunded',prior.starter_credits_used>0,'bonusFunded',prior.admin_credits_used>0);
  end if;
  if p_source='user_request' and p_media_type='image' and p_credits=5
    and (balance->>'starterRemaining')::integer>=5 then starter:=5; end if;
  ordinary := case when b.plan='free' then 0 else least(p_credits,(balance->>'ordinaryRemaining')::bigint)::integer end;
  if starter>0 then ordinary:=0; end if;
  need := p_credits-starter-ordinary;
  if p_source='user_request' then bonus:=least(need,(balance->>'bonusRemaining')::bigint)::integer; end if;
  available:=starter+ordinary+bonus;
  if available<p_credits then return balance||jsonb_build_object('ok',false,'reason','insufficient_credits','remaining',available); end if;
  insert into public.voom_credit_ledger(owner_user_id,generation_id,media_type,credits,source,status,starter_credits_used,admin_credits_used)
  values(p_owner_user_id,p_generation_id,p_media_type,p_credits,p_source,'reserved',starter,bonus);
  return public.media_credit_balance(p_owner_user_id)||jsonb_build_object('ok',true,'starterFunded',starter>0,'bonusFunded',bonus>0);
exception when unique_violation then
  return jsonb_build_object('ok',false,'reason','invalid');
end$$;

-- Insert triggers populate the immutable receipt; an AFTER trigger computes the
-- balance only after the receipt and grant can verify each other's provenance.
create function public.apply_admin_billing_change() returns trigger
language plpgsql security definer set search_path = pg_catalog,public as $$
declare matches integer; owner uuid; b public.businesses; next_mode text;
begin
  new.target_email:=lower(btrim(new.target_email));
  new.reason:=btrim(new.reason); new.operator_label:=btrim(new.operator_label);
  perform pg_advisory_xact_lock(hashtextextended('voom_admin_request:'||new.request_key,0));
  if exists(select 1 from public.voom_admin_billing_changes where request_key=new.request_key) then
    raise exception 'admin_request_already_applied_use_same_receipt';
  end if;
  select count(*),(array_agg(id))[1] into matches,owner from auth.users where lower(email)=new.target_email;
  if matches<>1 then raise exception 'admin_target_not_unique_or_missing'; end if;
  perform 1 from auth.users where id=owner and lower(email)=new.target_email for share;
  if not found then raise exception 'admin_target_changed_refresh_before_retry'; end if;
  perform pg_advisory_xact_lock(hashtext(owner::text));
  select * into b from public.businesses where owner_user_id=owner for update;
  new.target_user_id:=owner; new.plan_before:=b.plan::public.voom_admin_plan;
  if new.new_plan is not null then
    if b.id is null then raise exception 'admin_target_must_complete_onboarding'; end if;
    if new.expected_plan is null or b.plan<>new.expected_plan::text then raise exception 'admin_plan_changed_refresh_before_retry'; end if;
    if b.plan<>new.new_plan::text then
      next_mode := case when b.automation_level='manual' then 'manual'
        when b.automation_level='assisted' and (new.new_plan in ('pro','max')
          or (public.starter_credit_state(owner)->>'eligible')::boolean) then 'assisted'
        else 'manual' end;
      update public.businesses set plan=new.new_plan::text,automation_level=next_mode,
        allow_automatic_paid_media=false where owner_user_id=owner;
    end if;
  end if;
  new.plan_after:=coalesce(new.new_plan,b.plan::public.voom_admin_plan);
  new.applied_at:=clock_timestamp(); new.database_session_role:=session_user;
  new.database_request_role:=coalesce(nullif(current_setting('role',true),'none'),session_user::text);
  new.credit_balance_after:='{}'::jsonb;
  if new.bonus_credits>0 then
    insert into public.voom_credit_ledger(owner_user_id,business_id,generation_id,credits,source,status)
      values(owner,b.id,'admin_bonus:v1:'||new.request_key,new.bonus_credits,'grant','granted');
  end if;
  return new;
end$$;
revoke all on function public.apply_admin_billing_change() from public,anon,authenticated,service_role;
create trigger apply_admin_billing_change before insert on public.voom_admin_billing_changes
 for each row execute function public.apply_admin_billing_change();

create function public.finish_admin_billing_change() returns trigger
language plpgsql security definer set search_path = pg_catalog,public as $$
begin
  -- A narrowly scoped internal UPDATE is permitted only while this AFTER INSERT trigger runs.
  update public.voom_admin_billing_changes set credit_balance_after=public.media_credit_balance(new.target_user_id)
    where request_key=new.request_key;
  return null;
end$$;
revoke all on function public.finish_admin_billing_change() from public,anon,authenticated,service_role;
create function public.protect_admin_billing_receipt() returns trigger
language plpgsql set search_path = pg_catalog,public as $$
begin
  if tg_op='UPDATE' and pg_trigger_depth()=2 and new.request_key=old.request_key
    and (to_jsonb(new)-'credit_balance_after')=(to_jsonb(old)-'credit_balance_after') then return new; end if;
  raise exception 'admin_billing_receipts_are_immutable';
end$$;
revoke all on function public.protect_admin_billing_receipt() from public,anon,authenticated,service_role;
create trigger protect_admin_billing_receipt before update or delete on public.voom_admin_billing_changes
 for each row execute function public.protect_admin_billing_receipt();
create trigger finish_admin_billing_change after insert on public.voom_admin_billing_changes
 for each row execute function public.finish_admin_billing_change();

create function public.admin_change_user_billing(
 p_request_key text,p_target_email text,p_reason text,p_operator_label text,
 p_new_plan public.voom_admin_plan default null,p_expected_plan public.voom_admin_plan default null,p_bonus_credits integer default 0
) returns public.voom_admin_billing_changes language plpgsql security invoker set search_path = pg_catalog,public as $$
declare prior public.voom_admin_billing_changes; result public.voom_admin_billing_changes;
begin
  perform pg_advisory_xact_lock(hashtextextended('voom_admin_request:'||p_request_key,0));
  select * into prior from public.voom_admin_billing_changes where request_key=p_request_key;
  if found then
    if prior.target_email is distinct from lower(btrim(p_target_email)) or prior.reason is distinct from btrim(p_reason)
      or prior.operator_label is distinct from btrim(p_operator_label) or prior.new_plan is distinct from p_new_plan
      or prior.expected_plan is distinct from p_expected_plan or prior.bonus_credits is distinct from p_bonus_credits then
      raise exception 'admin_request_key_payload_mismatch';
    end if;
    return prior;
  end if;
  insert into public.voom_admin_billing_changes(request_key,target_email,reason,operator_label,new_plan,expected_plan,bonus_credits)
    values(p_request_key,p_target_email,p_reason,p_operator_label,p_new_plan,p_expected_plan,p_bonus_credits)
    returning * into result;
  -- RETURNING does not see the AFTER-trigger balance update; load the final receipt.
  select * into result from public.voom_admin_billing_changes where request_key=p_request_key;
  return result;
end$$;
revoke all on function public.admin_change_user_billing(text,text,text,text,public.voom_admin_plan,public.voom_admin_plan,integer)
 from public,anon,authenticated;
grant execute on function public.admin_change_user_billing(text,text,text,text,public.voom_admin_plan,public.voom_admin_plan,integer) to service_role;

create view public.voom_admin_user_accounts with (security_barrier=true) as
 select u.id as user_id,u.email,p.display_name,b.brand_name,b.onboarding_completed,
   b.plan as current_plan,b.automation_level,b.allow_automatic_paid_media,
   public.media_credit_balance(u.id) as credits,
   (select max(a.applied_at) from public.voom_admin_billing_changes a where a.target_user_id=u.id) as last_admin_change
 from auth.users u left join public.profiles p on p.user_id=u.id
 left join public.businesses b on b.owner_user_id=u.id;
revoke all on public.voom_admin_user_accounts from public,anon,authenticated;
grant select on public.voom_admin_user_accounts to service_role;
comment on view public.voom_admin_user_accounts is
 'ADMIN ONLY user lookup by email/UUID, current authoritative plan and monthly/starter/nonexpiring bonus balances. Use voom_admin_billing_changes to apply a change; Auth Users is not customizable.';
commit;
