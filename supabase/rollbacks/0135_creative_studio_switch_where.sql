-- Undo 0135. WARNING: Start and Stop in the admin panel fail again. Switch films off per customer or close the budget instead.
begin;
create or replace function public.creative_studio_set_switch(p_actor uuid, p_stopped boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.creative_studio_operator_only(p_actor);
  if p_stopped is null then raise exception 'creative_studio_invalid'; end if;
  update public.creative_studio_switch set stopped = p_stopped, reason = btrim(p_reason), changed_by = p_actor, changed_at = now();
end $$;
commit;
