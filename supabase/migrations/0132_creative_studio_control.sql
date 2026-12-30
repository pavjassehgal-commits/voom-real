-- 0132: Creative Studio control: who has films, one switch that stops them, and spending that settles itself.
--
-- STAGING ONLY until a Production release is separately approved.
--
--   * A customer has films only if they were switched on for that customer. No row means no.
--   * One switch stops everything at once, and it starts in the stopped position. Both are
--     checked in the database as well: no new film, approval, delivery or paid request gets
--     past them, not even from a worker that was already running. A film on its way waits.
--   * Every paid request sets its highest price aside first, as before. Now each has its own
--     row, and the unused part goes back in the same step that records what the provider
--     charged. Without a stated price the full amount stays counted, because it may have been
--     charged. The rows outlive the film and the account, so what was spent stays known.
--
-- Additive. Needs 0131. Undo: supabase/rollbacks/0132_creative_studio_control.sql
begin;

create table public.creative_studio_switch (
  only_one boolean primary key default true check (only_one),
  stopped boolean not null default true,
  reason text not null default 'Not switched on yet.' check (char_length(btrim(reason)) between 3 and 300),
  changed_by uuid references auth.users (id) on delete set null,
  changed_at timestamptz not null default now()
);
insert into public.creative_studio_switch default values;

create table public.creative_studio_access (
  owner_user_id uuid primary key references auth.users (id) on delete cascade,
  active boolean not null,
  reason text not null check (char_length(btrim(reason)) between 3 and 300),
  changed_by uuid references auth.users (id) on delete set null,
  first_on_at timestamptz not null default now(),
  changed_at timestamptz not null default now()
);

create table public.creative_studio_spend (
  id uuid primary key default gen_random_uuid(),
  budget_id uuid not null references public.creative_lab_budgets (id),
  -- Not linked on purpose: deleting a film or an account must not erase what was spent.
  production_id uuid not null,
  step text not null check (char_length(step) between 1 and 80),
  reserved_usd numeric(8,4) not null check (reserved_usd > 0),
  actual_usd numeric(8,4) check (actual_usd >= 0),
  state text not null default 'held' check (state in ('held', 'settled')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  constraint creative_studio_spend_whole check ((state = 'settled') = (actual_usd is not null) and (state = 'settled') = (settled_at is not null))
);
create index creative_studio_spend_film on public.creative_studio_spend (production_id);
create index creative_studio_spend_held on public.creative_studio_spend (budget_id) where state = 'held';

alter table public.creative_studio_switch enable row level security;
alter table public.creative_studio_access enable row level security;
alter table public.creative_studio_spend enable row level security;
revoke all on table public.creative_studio_switch from public, anon, authenticated, service_role;
grant select on table public.creative_studio_switch to service_role;
revoke all on table public.creative_studio_access from public, anon, authenticated, service_role;
grant select on table public.creative_studio_access to service_role;
revoke all on table public.creative_studio_spend from public, anon, authenticated, service_role;
grant select on table public.creative_studio_spend to service_role;

-- on, paused (stopped for everyone, or switched off for this customer) or off (never switched on).
create function public.creative_studio_access_of(p_owner uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when a.owner_user_id is null then 'off'
    when a.active and exists (select 1 from public.creative_studio_switch s where not s.stopped) then 'on' else 'paused' end
  from (select 1) one left join public.creative_studio_access a on a.owner_user_id = p_owner;
$$;

-- Refuses when stopped. Whoever presses stop takes this lock alone and is next in line, so a stream of requests can't keep it waiting,
-- and once it is through, everything that comes after sees it. The lock is kept until the caller is done.
create function public.creative_studio_require_on(p_owner uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock_shared(132, 1);
  if not exists (select 1 from public.creative_studio_switch s where not s.stopped)
    or (p_owner is not null and not exists (select 1 from public.creative_studio_access a where a.owner_user_id = p_owner and a.active)) then
    raise exception 'creative_studio_stopped';
  end if;
end $$;
create function public.creative_studio_change_alone() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(132, 1);
  return null;
end $$;
create trigger creative_studio_change_alone before update on public.creative_studio_switch
  for each statement execute function public.creative_studio_change_alone();
create trigger creative_studio_change_alone before update or delete on public.creative_studio_access
  for each statement execute function public.creative_studio_change_alone();

-- Ending a film and giving credits back always stay possible.
create function public.creative_studio_only_when_on() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.owner_user_id is null then return new; end if;
  if tg_op = 'INSERT' then perform public.creative_studio_require_on(new.owner_user_id);
  elsif (old.stage = 'plan' and new.stage in ('film', 'review')) or (old.delivered_at is null and new.delivered_at is not null) then
    perform public.creative_studio_require_on(new.owner_user_id);
  end if;
  return new;
end $$;
create trigger creative_studio_only_when_on before insert or update on public.creative_studio_productions
  for each row execute function public.creative_studio_only_when_on();

-- Sets the highest price of one request aside. Null when the budget can't cover it; then nothing may be sent.
create function public.creative_studio_hold_spend(p_production uuid, p_step text, p_usd numeric) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_key text; v_owner uuid; v_budget uuid; v_hold uuid;
begin
  if p_usd is null or p_usd <= 0 or p_usd > 1 then raise exception 'creative_studio_invalid_amount'; end if;
  select p.brief_key, p.owner_user_id into v_key, v_owner from public.creative_studio_productions p
    where p.id = p_production and p.mode = 'paid' and p.stage in ('direct', 'film', 'review') for update;
  if v_key is null then return null; end if;
  perform public.creative_studio_require_on(v_owner);
  update public.creative_lab_budgets b set reserved_usd = b.reserved_usd + p_usd
    where b.closed_at is null and b.expires_at > now() and v_key = any (b.brief_keys) and b.reserved_usd + p_usd <= b.cap_usd
    returning b.id into v_budget;
  if v_budget is null then return null; end if;
  insert into public.creative_studio_spend (budget_id, production_id, step, reserved_usd) values (v_budget, p_production, p_step, p_usd) returning id into v_hold;
  update public.creative_studio_productions p set reserved_usd = p.reserved_usd + p_usd where p.id = p_production;
  return v_hold;
end $$;

-- When a film's requests are saved, each amount set aside for them becomes what was really charged. Each only once.
-- Only the provider's own figure counts, or a refusal that is certainly free. Anything else stays set aside in full.
create function public.creative_studio_settle_spend() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record; s public.creative_studio_spend; v_actual numeric;
begin
  for r in
    select item ->> 'hold' as hold,
      bool_and(coalesce(jsonb_typeof(item -> 'usd') = 'number' and item ->> 'costBasis' in ('stated_by_provider', 'not_charged'), false)) as known,
      sum(case when jsonb_typeof(item -> 'usd') = 'number' then (item ->> 'usd')::numeric end) as usd,
      min(case when jsonb_typeof(item -> 'usd') = 'number' then (item ->> 'usd')::numeric end) as lowest
    from jsonb_array_elements(new.requests) item where item ? 'hold' group by 1
  loop
    continue when not r.known or r.lowest < 0;
    select * into s from public.creative_studio_spend x where x.id::text = r.hold and x.production_id = new.id and x.state = 'held' for update;
    continue when not found;
    -- Rounded up, so many small amounts can't add up to more than was counted.
    v_actual := ceil(r.usd * 10000) / 10000;
    update public.creative_studio_spend set state = 'settled', actual_usd = v_actual, settled_at = now() where id = s.id;
    -- A request that cost more than its limit fills the budget. It never makes room.
    update public.creative_lab_budgets b set reserved_usd = least(b.cap_usd, greatest(0, b.reserved_usd - s.reserved_usd + v_actual)) where b.id = s.budget_id;
    new.reserved_usd := greatest(0, new.reserved_usd - s.reserved_usd + v_actual);
  end loop;
  return new;
end $$;
create trigger creative_studio_settle_spend before update of requests on public.creative_studio_productions
  for each row when (new.mode = 'paid' and new.requests is distinct from old.requests) execute function public.creative_studio_settle_spend();

create function public.creative_studio_operator_only(p_actor uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.admin_memberships m where m.user_id = p_actor and m.active and m.role = 'operator' and m.mfa_factor_id is not null) then
    raise exception using errcode = '42501', message = 'creative_studio_forbidden';
  end if;
end $$;
create function public.creative_studio_set_switch(p_actor uuid, p_stopped boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.creative_studio_operator_only(p_actor);
  if p_stopped is null then raise exception 'creative_studio_invalid'; end if;
  update public.creative_studio_switch set stopped = p_stopped, reason = btrim(p_reason), changed_by = p_actor, changed_at = now();
end $$;
create function public.creative_studio_set_access(p_actor uuid, p_owner uuid, p_active boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.creative_studio_operator_only(p_actor);
  if p_active is null or not exists (select 1 from public.businesses b where b.owner_user_id = p_owner) then raise exception 'creative_studio_invalid'; end if;
  if p_active then
    insert into public.creative_studio_access (owner_user_id, active, reason, changed_by) values (p_owner, true, btrim(p_reason), p_actor)
      on conflict (owner_user_id) do update set active = true, reason = excluded.reason, changed_by = excluded.changed_by, changed_at = now();
  else
    update public.creative_studio_access set active = false, reason = btrim(p_reason), changed_by = p_actor, changed_at = now() where owner_user_id = p_owner;
    if not found then raise exception 'creative_studio_invalid'; end if;
  end if;
end $$;

revoke all on function public.creative_studio_access_of(uuid), public.creative_studio_require_on(uuid), public.creative_studio_change_alone(), public.creative_studio_only_when_on(),
  public.creative_studio_hold_spend(uuid, text, numeric), public.creative_studio_settle_spend(), public.creative_studio_operator_only(uuid),
  public.creative_studio_set_switch(uuid, boolean, text), public.creative_studio_set_access(uuid, uuid, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.creative_studio_access_of(uuid), public.creative_studio_hold_spend(uuid, text, numeric),
  public.creative_studio_set_switch(uuid, boolean, text), public.creative_studio_set_access(uuid, uuid, boolean, text) to service_role;
-- The old way of setting money aside knows nothing of the switch, so the app can't use it any more.
revoke execute on function public.creative_studio_reserve_spend(uuid, numeric) from service_role;

commit;
