-- 0137: a full-size Studio film fits into the post it was made for.
-- 0107 lets a video over the generic ceiling (4 MiB in Production) in when its file is named after its own draft. A Studio
-- film is named after the film (0131), and since 0134 it can go into a post that existed before, whose id is another one.
-- So every real film for a planned post was refused by the database (31 December 2026), after it was made and checked.
-- The rule that is installed stays word for word. One kind of file is added: an MP4 in the owner's own folder for videos
-- MARA makes, up to the 100 MiB that deliver_customer_film allows. Only the server can write this table or that folder.
-- A check can't look at other tables, so a trigger adds the rest: a file named after something other than its own draft must
-- be a finished film, approved by the same owner, made for exactly this post.
-- Needs 0107 and 0134. Undo: supabase/rollbacks/0137_studio_film_size.sql
begin;
do $voom_0137$
declare c record; v_inner text;
begin
  select conname, pg_get_constraintdef(oid) as def, convalidated into strict c from pg_constraint
    where conrelid = 'public.post_draft_assets'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%byte_size%';
  if c.def like '%[a-f0-9]{16}-[a-f0-9-]{36}[.]mp4%' then return; end if; -- Already there.
  if c.def not like 'CHECK (%' or c.def not like '%/mara-generated-videos/%' then raise exception 'voom_0137_unexpected_size_check'; end if;
  v_inner := regexp_replace(substr(c.def, 7), ' NOT VALID$', '');
  execute format('alter table public.post_draft_assets drop constraint %I', c.conname);
  execute format('alter table public.post_draft_assets add constraint %I check ((%s)
    or (mime_type = ''video/mp4'' and origin = ''uploaded_asset'' and byte_size between 1 and 104857600
      and storage_path ~ (''^'' || owner_user_id::text || ''/mara-generated-videos/[a-f0-9]{16}-[a-f0-9-]{36}[.]mp4$'')))%s',
    c.conname, v_inner, case when c.convalidated then '' else ' not valid' end);
end $voom_0137$;

create or replace function public.studio_film_only_in_its_post() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_film text := substring(new.storage_path from '/mara-generated-videos/[a-f0-9]{16}-([a-f0-9-]{36})[.]mp4$');
begin
  if v_film is null or v_film = new.draft_id::text then return new; end if;
  if not exists (select 1 from public.creative_studio_productions p where p.id::text = v_film and p.owner_user_id = new.owner_user_id
    and p.post_id = new.draft_id and p.stage = 'ready' and p.filming_approved_at is not null) then
    raise exception 'studio_film_wrong_post' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function public.studio_film_only_in_its_post() from public, anon, authenticated, service_role;
drop trigger if exists post_draft_assets_studio_film on public.post_draft_assets;
create trigger post_draft_assets_studio_film before insert or update of storage_path, draft_id, owner_user_id, mime_type, byte_size, origin on public.post_draft_assets
  for each row execute function public.studio_film_only_in_its_post();
commit;
