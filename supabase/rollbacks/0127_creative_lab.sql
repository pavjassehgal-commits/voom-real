-- Undo 0127. Lab results are lost. The private `creative-lab` bucket stays:
-- empty and remove it through the Storage dashboard, not with SQL.
begin;
drop table if exists public.creative_lab_reviews, public.creative_lab_outputs, public.creative_lab_runs, public.creative_lab_budgets;
drop function if exists public.creative_lab_reserve_spend(uuid, uuid, numeric);
drop function if exists public.creative_lab_review_guard();
drop function if exists public.creative_lab_run_guard();
commit;
