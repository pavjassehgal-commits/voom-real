-- Stop new uploader callers first. No destructive media cleanup on rollback.
begin;
do $$ declare n bigint;
begin
  if exists(select 1 from public.tiktok_upload_sessions)
    or exists(select 1 from public.post_draft_assets where storage_path ~ '/tiktok-uploads/') then
    raise exception 'tiktok_upload_rollback_data_present';end if;
  if to_regclass('storage.objects') is not null then
    execute $q$select count(*) from storage.objects where bucket_id='mara-media' and name ~ '/tiktok-uploads/'$q$ into n;
    if n>0 then raise exception 'tiktok_upload_rollback_objects_present';end if;
  end if;
  if (select count(*) from public.tiktok_upload_schema_restore)<>1 then raise exception 'tiktok_upload_rollback_unexpected_schema';end if;
end $$;
drop trigger tiktok_upload_asset_guard on public.post_draft_assets;
drop function public.tiktok_upload_asset_guard();
drop function public.finish_tiktok_upload(uuid,uuid,uuid,uuid);
drop function public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint);
alter function public.attach_tiktok_uploaded_video_pre_direct(uuid,uuid,bigint,text,text,bigint) rename to attach_tiktok_uploaded_video;
revoke all on function public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint) from public,anon,authenticated;
grant execute on function public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint) to service_role;
drop function public.begin_tiktok_upload(uuid,uuid,uuid,text,bigint,text);
drop function public.authorize_tiktok_upload(uuid,uuid,uuid);
drop function public.claim_tiktok_upload_validation(uuid,uuid,uuid);
drop function public.release_tiktok_upload(uuid,uuid,uuid,uuid,boolean);
drop function public.claim_tiktok_upload_cleanup(integer);
drop function public.finish_tiktok_upload_cleanup(uuid,uuid,boolean);
drop table public.tiktok_upload_sessions;
do $$ declare c record;
begin
  select * into strict c from public.tiktok_upload_schema_restore;
  execute format('alter table public.post_draft_assets drop constraint %I',c.name);
  execute format('alter table public.post_draft_assets add constraint %I %s',c.name,c.definition);
  if to_regclass('storage.objects') is not null then
    execute 'drop policy tiktok_upload_private_namespace on storage.objects';end if;
end $$;
drop table public.tiktok_upload_schema_restore;
notify pgrst,'reload schema';
commit;
