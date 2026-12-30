-- Undo 0128. Studio productions are lost. Files stay in the private `creative-lab` bucket.
begin;
drop table if exists public.creative_studio_productions;
drop function if exists public.creative_studio_reserve_spend(uuid, numeric);
drop function if exists public.creative_studio_guard();
commit;
