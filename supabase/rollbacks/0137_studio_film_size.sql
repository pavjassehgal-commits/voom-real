-- Undo 0137. Films already in posts stay; the old rule then applies to new files only.
begin;
drop trigger if exists post_draft_assets_studio_film on public.post_draft_assets;
drop function if exists public.studio_film_only_in_its_post();
do $voom_0137_undo$
declare c record; v_old text; v_bad boolean;
begin
  select conname, pg_get_constraintdef(oid) as def into strict c from pg_constraint
    where conrelid = 'public.post_draft_assets'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%byte_size%';
  if c.def not like '%[a-f0-9]{16}-[a-f0-9-]{36}[.]mp4%' then return; end if;
  -- The part 0137 added is the last one.
  v_old := regexp_replace(c.def, ' OR \(\(mime_type = ''video/mp4''::text\) AND \(origin = ''uploaded_asset''::text\) AND \(\(byte_size >= 1\) AND \(byte_size <= 104857600\)\) AND \(storage_path ~ [^~]*\[a-f0-9-\]\{36\}\[[.]\]mp4\$''::text\)\)\)', '');
  if v_old = c.def or v_old like '%104857600%' then raise exception 'voom_0137_undo_unexpected'; end if;
  v_old := regexp_replace(v_old, ' NOT VALID$', '');
  execute format('alter table public.post_draft_assets drop constraint %I', c.conname);
  execute format('select exists(select 1 from public.post_draft_assets where not %s)', substr(v_old, 7)) into v_bad;
  execute format('alter table public.post_draft_assets add constraint %I %s%s', c.conname, v_old, case when v_bad then ' not valid' else '' end);
end $voom_0137_undo$;
commit;
