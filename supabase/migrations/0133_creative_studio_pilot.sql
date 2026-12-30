-- 0133: Creative Studio pilot: a weekly limit, how many customers may have films, and budgets an operator opens.
--
--   * Each customer has a weekly number of films, 2 unless changed. It is checked when a plan is
--     asked for, so nobody pays for a plan that couldn't be made, and again when it is approved.
--     A film that failed gives its place back, but only as often as the limit itself: tries cost money.
--   * Films can be on for one customer at a time until the number here is raised on purpose.
--   * A spending limit is opened by an operator with a second factor, never by the app. Opening one
--     closes the one before. It may run for five weeks, so that a pilot fits in one.
--
-- Nothing is switched on: the stop switch keeps its position (stopped, on a new database), nobody is
-- given films and no budget is opened.
--
-- Additive. Needs 0132. Undo: supabase/rollbacks/0133_creative_studio_pilot.sql
begin;

alter table public.creative_studio_access add column films_a_week smallint not null default 2 check (films_a_week between 1 and 7);
alter table public.creative_studio_switch add column most_customers smallint not null default 1 check (most_customers between 1 and 50);
alter table public.creative_lab_budgets drop constraint creative_lab_budgets_short,
  add constraint creative_lab_budgets_short check (expires_at > created_at and expires_at <= created_at + interval '35 days');

-- How many films this customer had made in the last seven days, and whether another fits. Test films don't count.
create function public.creative_studio_week(p_owner uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('limit', w.most, 'made', w.made, 'tries', w.tries, 'full', w.made >= w.most or w.tries >= 2 * w.most)
  from (
    select coalesce((select a.films_a_week from public.creative_studio_access a where a.owner_user_id = p_owner), 0)::int as most,
      (count(*) filter (where p.stage not in ('failed', 'uncertain')))::int as made, count(*)::int as tries
    from public.creative_studio_productions p
    where p.owner_user_id = p_owner and p.mode = 'paid' and p.filming_approved_at > now() - interval '7 days'
  ) w;
$$;

create function public.creative_studio_week_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.owner_user_id is null or new.mode <> 'paid' then return new; end if;
  if (tg_op = 'INSERT' or (old.stage = 'plan' and new.stage in ('film', 'review')))
    and (public.creative_studio_week(new.owner_user_id) ->> 'full')::boolean then
    raise exception 'creative_studio_week_full';
  end if;
  return new;
end $$;
-- Named so that it runs after creative_studio_only_when_on: "stopped" is the answer that matters most.
create trigger creative_studio_week_guard before insert or update of stage on public.creative_studio_productions
  for each row execute function public.creative_studio_week_guard();

create or replace function public.creative_studio_set_access(p_actor uuid, p_owner uuid, p_active boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.creative_studio_operator_only(p_actor);
  if p_active is null or not exists (select 1 from public.businesses b where b.owner_user_id = p_owner) then raise exception 'creative_studio_invalid'; end if;
  -- One change at a time, so two operators can't both add the last customer.
  perform pg_advisory_xact_lock(132, 1);
  if p_active then
    if (select count(*) from public.creative_studio_access a where a.active and a.owner_user_id <> p_owner) >= (select s.most_customers from public.creative_studio_switch s) then
      raise exception 'creative_studio_customers_full';
    end if;
    insert into public.creative_studio_access (owner_user_id, active, reason, changed_by) values (p_owner, true, btrim(p_reason), p_actor)
      on conflict (owner_user_id) do update set active = true, reason = excluded.reason, changed_by = excluded.changed_by, changed_at = now();
  else
    update public.creative_studio_access set active = false, reason = btrim(p_reason), changed_by = p_actor, changed_at = now() where owner_user_id = p_owner;
    if not found then raise exception 'creative_studio_invalid'; end if;
  end if;
end $$;

-- Opens a spending limit for customers' films, or closes the open one when no amount is given.
create function public.creative_studio_set_budget(p_actor uuid, p_cap_usd numeric, p_days integer, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.creative_studio_operator_only(p_actor);
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 140
    or (p_cap_usd is not null and (p_cap_usd < 1 or p_cap_usd > 50 or p_days is null or p_days not between 1 and 35)) then
    raise exception 'creative_studio_invalid';
  end if;
  perform pg_advisory_xact_lock(132, 2);
  update public.creative_lab_budgets set closed_at = now() where closed_at is null;
  if p_cap_usd is not null then
    insert into public.creative_lab_budgets (cap_usd, brief_keys, approved_by, expires_at)
      values (p_cap_usd, array['customer'], 'operator ' || p_actor::text || ': ' || btrim(p_reason), now() + make_interval(days => p_days));
  end if;
end $$;

revoke all on function public.creative_studio_week(uuid), public.creative_studio_week_guard(), public.creative_studio_set_budget(uuid, numeric, integer, text) from public, anon, authenticated, service_role;
grant execute on function public.creative_studio_week(uuid), public.creative_studio_set_budget(uuid, numeric, integer, text) to service_role;

commit;
