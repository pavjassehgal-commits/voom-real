-- 0129: Creative Studio. A new cut when the footage can't carry the approved one.
--
-- STAGING ONLY until a Production release is separately approved.
--
-- The approved plan stays as it was approved (0128 refuses to change it). A new
-- cut is kept beside it, and may not contain a shot that wasn't approved, so
-- re-editing can never become a way to film more.
--
-- Additive. Needs 0128. Undo: supabase/rollbacks/0129_creative_studio_edit.sql
begin;

alter table public.creative_studio_productions
  add column edit jsonb check (edit is null or jsonb_typeof(edit) = 'object');

create function public.creative_studio_edit_guard() returns trigger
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
create trigger creative_studio_edit_guard before update on public.creative_studio_productions
  for each row execute function public.creative_studio_edit_guard();
revoke all on function public.creative_studio_edit_guard() from public, anon, authenticated, service_role;

commit;
