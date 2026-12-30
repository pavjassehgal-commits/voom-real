-- Undo 0129. New cuts are lost; approved plans and clips are kept.
begin;
drop trigger if exists creative_studio_edit_guard on public.creative_studio_productions;
drop function if exists public.creative_studio_edit_guard();
alter table public.creative_studio_productions drop column if exists edit;
commit;
