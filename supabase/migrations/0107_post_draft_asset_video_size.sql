-- 0107 — MARA video delivery: lift the post_draft_assets video byte ceiling.
--
-- Incident: a valid, provider-generated MP4 larger than 4 MiB passed app
-- validation (GENERATED_VIDEO_MAX_BYTES = 524288000) and the mara-media bucket
-- limit (0008: 524288000), uploaded successfully, and was then rejected by the
-- `post_draft_assets` byte_size check on attach. Voom deleted the uploaded
-- object, marked the generation `storage_failure`, and left the settled
-- 40-credit charge in place.
--
-- Production's applied constraint differs from the historical repository
-- migrations: 0021 defined `byte_size between 1 and 20971520`, 0066 extended
-- it with the native-YouTube path exception (<= 268435456), and 0104 wrapped
-- in the TikTok resumable-upload path exception (<= 50000000), while the
-- Production incident shows a base ceiling of 4194304. This migration does
-- NOT guess which variant is installed: it captures whatever single byte_size
-- check exists, preserves it VERBATIM as the first disjunct (so image limits,
-- generic-upload restrictions, and YouTube/TikTok path exceptions survive
-- byte-for-byte), and adds only two owner/draft-bound branches:
--   * MARA-generated MP4s at the server-only `mara-generated-videos` path, up
--     to 524288000 (GENERATED_VIDEO_MAX_BYTES / the 0008 bucket limit);
--   * native MARA MP4s at the server-only `native-video` path, up to their
--     existing 20 MiB application cap.
-- Ordinary `post-assets` uploads retain the pre-existing generic byte ceiling.
-- The constraint name is unchanged.
--
-- Safe verification: the whole file is one transaction; the DO block re-reads
-- the installed constraint and raises `voom_0107_verification_failed` (aborting
-- everything) unless the new definition is in place. Run after applying:
--   select conname, pg_get_constraintdef(oid)
--     from pg_constraint
--    where conrelid = 'public.post_draft_assets'::regclass
--      and pg_get_constraintdef(oid) like '%byte_size%';
-- and confirm an owner/draft-bound `mara-generated-videos` MP4 between
-- 4194305 and 524288000 bytes inserts while 524288001 still fails. Also
-- confirm an ordinary `post-assets` upload above the captured generic ceiling
-- still fails with `post_draft_assets_byte_size_check`.
--
-- Rollback (restores the pre-0107 definition captured at apply time):
--   begin;
--   do $voom_0107_undo$
--   declare v record; v_inner text; v_bad boolean; v_was_not_valid boolean := false;
--   begin
--     select conname, constraint_def into v
--       from public.post_draft_asset_size_restore;
--     if v.conname is null then
--       raise exception 'voom_0107_restore_missing';
--     end if;
--     execute format('alter table public.post_draft_assets drop constraint %I', v.conname);
--     v_inner := substr(v.constraint_def, 7);
--     if right(v_inner, 10) = ' NOT VALID' then
--       v_inner := left(v_inner, length(v_inner) - 10);
--       v_was_not_valid := true;
--     end if;
--     execute format(
--       'select exists(select 1 from public.post_draft_assets where not (%s))',
--       v_inner) into v_bad;
--     if v_bad or v_was_not_valid then
--       -- Rows written under 0107 exceed the old ceiling, or the captured
--       -- original was already NOT VALID. Existing rows are never destroyed;
--       -- new writes still enforce the restored check immediately.
--       execute format('alter table public.post_draft_assets add constraint %I CHECK %s NOT VALID',
--         v.conname, v_inner);
--     else
--       execute format('alter table public.post_draft_assets add constraint %I CHECK %s',
--         v.conname, v_inner);
--     end if;
--     delete from public.post_draft_asset_size_restore where conname = v.conname;
--   end $voom_0107_undo$;
--   commit;
-- With no rows above the old ceiling and a validated original, the restore is
-- byte-identical; with violating rows it is the old expression plus NOT VALID
-- (grandfathered). An original already marked NOT VALID keeps that state. Either
-- way the procedure is one transaction: a failure aborts cleanly.

begin;

-- Restore table (same pattern as 0104's tiktok_upload_schema_restore): the
-- only rollback source for Production's actual, possibly non-repository
-- definition. Private: no role but the migrating owner can read it.
create table if not exists public.post_draft_asset_size_restore (
  conname text primary key,
  constraint_def text not null,
  captured_at timestamptz not null default now()
);
revoke all on table public.post_draft_asset_size_restore from public, anon, authenticated, service_role;
alter table public.post_draft_asset_size_restore enable row level security;

do $voom_0107$
declare
  c record;
  n integer := 0;
  v_name text;
  v_def text;
  v_inner text;
begin
  for c in
    select conname, pg_get_constraintdef(oid) as def
      from pg_constraint
     where conrelid = 'public.post_draft_assets'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) like '%byte_size%'
  loop
    n := n + 1;
    if c.def not like 'CHECK%' or c.def not like '%byte_size%' then
      raise exception 'voom_0107_unexpected_size_check: %', c.conname;
    end if;
    v_name := c.conname;
    v_def := c.def;
  end loop;
  if n <> 1 then
    raise exception 'voom_0107_size_check_count: %', n;
  end if;

  -- Already the post-0107 definition (idempotent re-run): keep the captured
  -- original restore row and change nothing.
  if v_def like '%524288000%' then
    raise notice 'voom_0107 already applied';
    return;
  end if;

  -- Capture the pre-0107 definition verbatim for rollback before touching it.
  insert into public.post_draft_asset_size_restore(conname, constraint_def)
  values (v_name, v_def)
  on conflict (conname) do update
    set constraint_def = excluded.constraint_def, captured_at = now();

  -- Preserve the entire previous definition (image limits, generic-upload
  -- restrictions, YouTube/TikTok path exceptions, Production's own video
  -- ceiling). Add only the server-controlled MARA output paths: standard
  -- generated MP4s (500 MiB) and native generated MP4s (20 MiB). A previous
  -- rollback may have restored the definition as NOT VALID; that suffix
  -- belongs to the constraint, not to the expression being wrapped.
  v_inner := substr(v_def, 7); -- strip leading 'CHECK '
  if right(v_inner, 10) = ' NOT VALID' then
    v_inner := left(v_inner, length(v_inner) - 10);
  end if;
  execute format('alter table public.post_draft_assets drop constraint %I', v_name);
  execute format(
    'alter table public.post_draft_assets add constraint %I check ((%s)
      or (mime_type = ''video/mp4'' and origin = ''uploaded_asset''
        and byte_size between 1 and 524288000
        and storage_path ~ (''^'' || owner_user_id::text || ''/mara-generated-videos/[a-f0-9]{16}-'' || draft_id::text || ''[.]mp4$''))
      or (mime_type = ''video/mp4'' and origin = ''uploaded_existing''
        and byte_size between 1 and 20971520
        and storage_path ~ (''^'' || owner_user_id::text || ''/native-video/'' || draft_id::text || ''/[a-f0-9-]{36}[.]mp4$'')))',
    v_name, v_inner);

  -- In-transaction verification: anything unexpected aborts the whole file.
  select pg_get_constraintdef(oid) into v_def
    from pg_constraint
   where conrelid = 'public.post_draft_assets'::regclass
     and conname = v_name;
  if v_def is null
     or v_def not like '%524288000%'
     or v_def not like '%byte_size%'
     or v_def not like '%video/mp4%' then
    raise exception 'voom_0107_verification_failed';
  end if;
end $voom_0107$;

commit;
