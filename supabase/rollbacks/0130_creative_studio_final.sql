-- Undo 0130. Films waiting for their last look are marked failed; everything made is kept.
begin;
update public.creative_studio_productions set stage = 'failed', error_code = 'review_removed' where stage = 'review';
create or replace function public.creative_studio_edit_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.edit is null or new.edit is not distinct from old.edit then return new; end if;
  if new.filming_approved_at is null then raise exception 'creative_studio_edit_before_filming'; end if;
  if jsonb_typeof(new.edit -> 'best') = 'object'
    and (new.edit #> '{best,production,shots}') is distinct from (new.direction #> '{best,production,shots}') then
    raise exception 'creative_studio_edit_changes_shots';
  end if;
  return new;
end $$;

create or replace function public.creative_studio_reserve_spend(p_production uuid, p_usd numeric)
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


alter table public.creative_studio_productions
  drop constraint creative_studio_productions_stage_check,
  add constraint creative_studio_productions_stage_check check (stage in ('direct', 'plan', 'film', 'ready', 'failed', 'uncertain')),
  drop column final;
commit;
