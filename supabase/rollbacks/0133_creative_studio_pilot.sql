-- Undo 0133. The stop switch, who has films and every budget stay as they are.
-- An open budget that runs for more than two weeks is closed first, because 0132 doesn't know such budgets.
begin;
update public.creative_lab_budgets set closed_at = now() where closed_at is null and expires_at > created_at + interval '14 days';
drop trigger creative_studio_week_guard on public.creative_studio_productions;
drop function public.creative_studio_week_guard(), public.creative_studio_week(uuid), public.creative_studio_set_budget(uuid, numeric, integer, text);
create or replace function public.creative_studio_set_access(p_actor uuid, p_owner uuid, p_active boolean, p_reason text) returns void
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
alter table public.creative_studio_access drop column films_a_week;
alter table public.creative_studio_switch drop column most_customers;
-- Kept for new rows only: a closed budget from the pilot may have run longer, and its figures are not rewritten.
alter table public.creative_lab_budgets drop constraint creative_lab_budgets_short,
  add constraint creative_lab_budgets_short check (expires_at > created_at and expires_at <= created_at + interval '14 days') not valid;
commit;
