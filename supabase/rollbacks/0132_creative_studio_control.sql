-- Undo 0132. Budgets keep the figures they have, so nothing already spent is forgotten there.
-- The list of single requests and who had films is lost: export creative_studio_spend first if it matters.
-- WARNING: without this, films are on for every customer again wherever VOOM_STUDIO_CUSTOMERS_ENABLED is true.
begin;
drop trigger creative_studio_settle_spend on public.creative_studio_productions;
drop trigger creative_studio_only_when_on on public.creative_studio_productions;
drop function public.creative_studio_set_access(uuid, uuid, boolean, text), public.creative_studio_set_switch(uuid, boolean, text), public.creative_studio_operator_only(uuid),
  public.creative_studio_settle_spend(), public.creative_studio_hold_spend(uuid, text, numeric), public.creative_studio_only_when_on(),
  public.creative_studio_require_on(uuid), public.creative_studio_access_of(uuid);
drop table public.creative_studio_spend, public.creative_studio_access, public.creative_studio_switch;
drop function public.creative_studio_change_alone();
grant execute on function public.creative_studio_reserve_spend(uuid, numeric) to service_role;
commit;
