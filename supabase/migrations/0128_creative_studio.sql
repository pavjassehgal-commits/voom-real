-- 0128: Creative Studio. Staff-only productions for invented businesses.
--
-- STAGING ONLY until a Production release is separately approved.
--
--   * no reference to a customer, draft, credit or publishing record;
--   * customers can't read or write it (no policy, no grant);
--   * spending uses the Lab's budget and its rules: a person approves a limit,
--     the app can't create one, and each request reserves its full cost first;
--   * filming can't start until an operator has approved that plan.
--
-- Additive. Needs 0127. Undo: supabase/rollbacks/0128_creative_studio.sql
begin;

create table public.creative_studio_productions (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null,
  brief_key text not null check (brief_key ~ '^[a-z_]{2,40}$'),
  mode text not null check (mode in ('simulated', 'paid')),
  wish jsonb not null check (jsonb_typeof(wish) = 'object'),
  stage text not null default 'direct' check (stage in ('direct', 'plan', 'film', 'ready', 'failed', 'uncertain')),
  claimed_at timestamptz,
  -- The pitches, the choice and the finished plan.
  direction jsonb check (direction is null or jsonb_typeof(direction) = 'object'),
  signature jsonb,
  video_choice text not null default 'lite' check (video_choice in ('lite', 'fast')),
  shots jsonb not null default '[]'::jsonb check (jsonb_typeof(shots) = 'array'),
  files jsonb not null default '{}'::jsonb check (jsonb_typeof(files) = 'object'),
  requests jsonb not null default '[]'::jsonb check (jsonb_typeof(requests) = 'array'),
  filming_approved_by uuid,
  filming_approved_at timestamptz,
  reserved_usd numeric(8,4) not null default 0 check (reserved_usd >= 0),
  reported_usd numeric(8,4) check (reported_usd is null or reported_usd >= 0),
  error_code text check (error_code is null or error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint creative_studio_filming_approved check (stage <> 'film' or (filming_approved_by is not null and filming_approved_at is not null))
);
create index creative_studio_productions_recent on public.creative_studio_productions (created_at desc);

create function public.creative_studio_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.mode = 'paid' and not exists (select 1 from public.creative_lab_budgets b where b.closed_at is null and b.expires_at > now() and new.brief_key = any (b.brief_keys)) then
      raise exception 'creative_studio_no_budget';
    end if;
    if new.stage <> 'direct' or new.reserved_usd <> 0 or new.filming_approved_by is not null then raise exception 'creative_studio_invalid_start'; end if;
    return new;
  end if;
  if (new.created_by, new.brief_key, new.mode, new.wish, new.created_at) is distinct from (old.created_by, old.brief_key, old.mode, old.wish, old.created_at) then
    raise exception 'creative_studio_is_fixed';
  end if;
  if old.stage in ('ready', 'failed', 'uncertain') then raise exception 'creative_studio_is_finished'; end if;
  -- What was approved is what gets filmed.
  if old.filming_approved_at is not null and (new.filming_approved_by, new.filming_approved_at, new.video_choice, new.direction) is distinct from (old.filming_approved_by, old.filming_approved_at, old.video_choice, old.direction) then
    raise exception 'creative_studio_plan_is_approved';
  end if;
  return new;
end $$;
create trigger creative_studio_guard before insert or update on public.creative_studio_productions
  for each row execute function public.creative_studio_guard();

-- Reserve the full expected cost before a paid request. False: do not send it.
create function public.creative_studio_reserve_spend(p_production uuid, p_usd numeric)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_key text; v_budget uuid;
begin
  if p_usd is null or p_usd <= 0 or p_usd > 1 then raise exception 'creative_studio_invalid_amount'; end if;
  select p.brief_key into v_key from public.creative_studio_productions p where p.id = p_production and p.mode = 'paid' and p.stage in ('direct', 'film') for update;
  if v_key is null then return false; end if;
  update public.creative_lab_budgets b set reserved_usd = b.reserved_usd + p_usd
    where b.closed_at is null and b.expires_at > now() and v_key = any (b.brief_keys) and b.reserved_usd + p_usd <= b.cap_usd
    returning b.id into v_budget;
  if v_budget is null then return false; end if;
  update public.creative_studio_productions p set reserved_usd = p.reserved_usd + p_usd where p.id = p_production;
  return true;
end $$;

alter table public.creative_studio_productions enable row level security;
revoke all on table public.creative_studio_productions from public, anon, authenticated, service_role;
grant select on table public.creative_studio_productions to service_role;
grant insert, update on table public.creative_studio_productions to service_role;
revoke all on function public.creative_studio_guard() from public, anon, authenticated, service_role;
revoke all on function public.creative_studio_reserve_spend(uuid, numeric) from public, anon, authenticated, service_role;
grant execute on function public.creative_studio_reserve_spend(uuid, numeric) to service_role;

commit;
