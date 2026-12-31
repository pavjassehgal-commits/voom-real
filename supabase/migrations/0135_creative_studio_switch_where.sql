-- 0135: the Studio's switch works from the app.
-- Requests that come through the API refuse any UPDATE without a WHERE, also inside functions (Supabase's safeupdate).
-- 0132 changed the only row without one, so Start and Stop both failed in the admin panel. Nothing else changes.
-- Needs 0132. Undo: supabase/rollbacks/0135_creative_studio_switch_where.sql
begin;
create or replace function public.creative_studio_set_switch(p_actor uuid, p_stopped boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.creative_studio_operator_only(p_actor);
  if p_stopped is null then raise exception 'creative_studio_invalid'; end if;
  update public.creative_studio_switch set stopped = p_stopped, reason = btrim(p_reason), changed_by = p_actor, changed_at = now() where only_one;
  if not found then raise exception 'creative_studio_invalid'; end if;
end $$;
commit;
