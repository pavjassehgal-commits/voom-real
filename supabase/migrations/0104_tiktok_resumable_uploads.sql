-- TikTok immutable signed TUS uploads, exactly 50,000,000 bytes. Depends on
-- 0066/0067, 0083 and 0095-0100; independent of Claude's 0103. LOCAL ONLY.
-- Does not change storage buckets, provider routing, approval or send gates.
begin;
create table public.tiktok_upload_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid references auth.users(id) on delete set null,
  business_id uuid references public.businesses(id) on delete set null,
  draft_id uuid references public.mara_drafts(id) on delete set null,
  request_key uuid not null,
  content_version bigint not null,
  storage_path text not null unique,
  display_name text not null check(length(display_name) between 1 and 180),
  byte_size bigint not null check(byte_size between 1 and 50000000),
  fingerprint text not null check(length(fingerprint)=64),
  status text not null default 'pending' check(status in ('pending','validating','attached','cancelled','deleting','deleted')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '24 hours',
  -- Signed upload grants last 2h; TUS URLs last 24h. Reauthorization is
  -- permitted only inside expires_at. Never delete while a late upload can land.
  cleanup_after timestamptz not null default now()+interval '51 hours',
  claim uuid,
  claimed_until timestamptz,
  attached_at timestamptz,
  deleted_at timestamptz,
  unique(owner_user_id,request_key)
);
create index tiktok_upload_cleanup_due on public.tiktok_upload_sessions(cleanup_after) where status<>'deleted';
create index tiktok_upload_owner_draft on public.tiktok_upload_sessions(owner_user_id,draft_id,created_at desc);
alter table public.tiktok_upload_sessions enable row level security;
revoke all on public.tiktok_upload_sessions from public,anon,authenticated,service_role;
grant select on public.tiktok_upload_sessions to service_role;

-- Retain the exact original size check for a guarded, lossless rollback.
create table public.tiktok_upload_schema_restore (name text primary key, definition text not null);
revoke all on public.tiktok_upload_schema_restore from public,anon,authenticated,service_role;
alter table public.tiktok_upload_schema_restore enable row level security;
do $m$
declare c record; n integer:=0;
begin
  for c in select conname,pg_get_constraintdef(oid) def from pg_constraint
    where conrelid='public.post_draft_assets'::regclass and contype='c' and pg_get_constraintdef(oid) ~ '\mbyte_size\M' loop
    n:=n+1;
    if c.def !~ '^CHECK [(]+byte_size >= 1[)]' or c.def not like '%youtube-uploads%'
      or c.def like '%tiktok-uploads%' then raise exception 'tiktok_upload_unexpected_size_check';end if;
    insert into public.tiktok_upload_schema_restore values(c.conname,c.def);
    execute format('alter table public.post_draft_assets drop constraint %I',c.conname);
    execute format($f$alter table public.post_draft_assets add constraint %I check ((%s)
      or (mime_type='video/mp4' and byte_size between 1 and 50000000
        and storage_path ~ '^[a-f0-9-]{36}/tiktok-uploads/[a-f0-9-]{36}/[a-f0-9-]{36}/[a-f0-9-]{36}[.]mp4$'))$f$,
      c.conname,substring(c.def from 7));
  end loop;
  if n<>1 then raise exception 'tiktok_upload_unexpected_size_check_count';end if;
end $m$;

-- No browser Storage access to the new namespace, even if a broad permissive
-- policy exists. Signed upload capabilities are minted by service_role only.
do $m$ begin
  if to_regclass('storage.objects') is not null then
    execute $p$create policy tiktok_upload_private_namespace on storage.objects as restrictive
      for all to anon,authenticated
      using (bucket_id <> 'mara-media' or name !~ '^[a-f0-9-]{36}/tiktok-uploads/')
      with check (bucket_id <> 'mara-media' or name !~ '^[a-f0-9-]{36}/tiktok-uploads/')$p$;
  end if;
end $m$;

-- Every path is registered to one workspace/draft and can only be attached
-- after server validation. Applies even to old/generic asset writers.
create function public.tiktok_upload_asset_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.storage_path ~ '/tiktok-uploads/' and not exists (
    select 1 from public.tiktok_upload_sessions u
      join public.businesses b on b.id=u.business_id and b.owner_user_id=u.owner_user_id
      join public.mara_drafts d on d.id=u.draft_id and d.owner_user_id=u.owner_user_id
    where u.storage_path=new.storage_path and u.owner_user_id=new.owner_user_id and u.draft_id=new.draft_id
      and d.kind='tiktok_video' and d.social_channel='tiktok' and d.social_format='video'
      and u.byte_size=new.byte_size and new.mime_type='video/mp4' and new.status='uploaded'
      and (u.status='attached' or (u.status='validating' and u.claimed_until>now() and u.expires_at>now()))) then
    raise exception 'tiktok_upload_invalid_asset';end if;
  return new;
end $$;
revoke all on function public.tiktok_upload_asset_guard() from public,anon,authenticated,service_role;
create trigger tiktok_upload_asset_guard before insert or update on public.post_draft_assets
  for each row execute function public.tiktok_upload_asset_guard();

create function public.begin_tiktok_upload(p_owner uuid,p_draft uuid,p_key uuid,p_name text,p_bytes bigint,p_fingerprint text)
returns public.tiktok_upload_sessions language plpgsql security definer set search_path='' as $$
declare d public.mara_drafts; u public.tiktok_upload_sessions; uid uuid:=gen_random_uuid(); bid uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('tiktok-upload:'||p_owner::text,0));
  select * into d from public.mara_drafts where id=p_draft and owner_user_id=p_owner for update;
  if d.id is null or d.kind <> 'tiktok_video' or d.social_channel is distinct from 'tiktok'
    or d.social_format is distinct from 'video' then raise exception 'upload_owner_required';end if;
  select id into bid from public.businesses where owner_user_id=p_owner;
  if bid is null then raise exception 'upload_owner_required';end if;
  if p_bytes is null or p_bytes<1 or p_bytes>50000000 or p_name is null or length(p_name)>180 or p_name !~* '[.]mp4$'
    or p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$' or p_key is null then raise exception 'upload_invalid_file';end if;
  select * into u from public.tiktok_upload_sessions where owner_user_id=p_owner and request_key=p_key;
  if found then
    if u.draft_id is distinct from p_draft or u.byte_size<>p_bytes or u.fingerprint<>p_fingerprint then raise exception 'upload_request_conflict';end if;
    return u;
  end if;
  if exists(select 1 from public.tiktok_publish_queue where owner_user_id=p_owner and draft_id=p_draft
    and (status in ('posting','provider_processing','published') or tiktok_publish_id is not null)) then raise exception 'upload_provider_owned';end if;
  if exists(select 1 from public.postonce_tiktok_publish_queue where owner_user_id=p_owner and draft_id=p_draft
    and status in ('sending','send_uncertain','unresolved','provider_processing','published')) then raise exception 'upload_provider_owned';end if;
  if exists(select 1 from public.mara_media_generations where owner_user_id=p_owner and draft_id=p_draft
    and (status in ('queued','generating','processing') or provider_status in ('submitting','submission_uncertain'))) then raise exception 'upload_generation_active';end if;
  if exists(select 1 from public.tiktok_upload_sessions where owner_user_id=p_owner and draft_id=p_draft and status in ('pending','validating') and expires_at>now()) then raise exception 'upload_already_pending';end if;
  if (select count(*) from public.tiktok_upload_sessions where owner_user_id=p_owner and status in ('pending','validating') and expires_at>now())>=3
    or (select count(*) from public.tiktok_upload_sessions where owner_user_id=p_owner and created_at>now()-interval '24 hours')>=10 then raise exception 'upload_limit_reached';end if;
  insert into public.tiktok_upload_sessions(id,owner_user_id,business_id,draft_id,request_key,content_version,storage_path,display_name,byte_size,fingerprint)
    values(uid,p_owner,bid,p_draft,p_key,d.content_version,p_owner::text||'/tiktok-uploads/'||bid::text||'/'||p_draft::text||'/'||uid::text||'.mp4',p_name,p_bytes,p_fingerprint) returning * into u;
  return u;
end $$;

create function public.authorize_tiktok_upload(p_owner uuid,p_draft uuid,p_id uuid)
returns public.tiktok_upload_sessions language plpgsql security definer set search_path='' as $$
declare u public.tiktok_upload_sessions;
begin
  select * into u from public.tiktok_upload_sessions where id=p_id and owner_user_id=p_owner and draft_id=p_draft for update;
  if u.id is null or not exists(select 1 from public.businesses where id=u.business_id and owner_user_id=p_owner) or u.status not in ('pending','validating') or u.expires_at<=now() then raise exception 'upload_unavailable';end if;
  if not public.consume_rate_limit(p_owner,'tiktok_upload_authorize',30,3600) then raise exception 'upload_limit_reached';end if;
  return u;
end $$;

create function public.claim_tiktok_upload_validation(p_owner uuid,p_draft uuid,p_id uuid)
returns public.tiktok_upload_sessions language plpgsql security definer set search_path='' as $$
declare u public.tiktok_upload_sessions;
begin
  select * into u from public.tiktok_upload_sessions where id=p_id and owner_user_id=p_owner and draft_id=p_draft for update;
  if u.id is null or not exists(select 1 from public.businesses where id=u.business_id and owner_user_id=p_owner) or u.status not in ('pending','validating','attached') then raise exception 'upload_unavailable';end if;
  if u.status='attached' then return u;end if;
  if u.expires_at<=now() then raise exception 'upload_expired';end if;
  if u.status='validating' and u.claimed_until>now() then raise exception 'upload_validation_busy';end if;
  update public.tiktok_upload_sessions set status='validating',claim=gen_random_uuid(),claimed_until=now()+interval '5 minutes' where id=p_id returning * into u;
  return u;
end $$;

alter function public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint) rename to attach_tiktok_uploaded_video_pre_direct;
revoke all on function public.attach_tiktok_uploaded_video_pre_direct(uuid,uuid,bigint,text,text,bigint) from public,anon,authenticated,service_role;
create or replace function public.attach_tiktok_uploaded_video(
  p_owner uuid, p_draft uuid, p_version bigint, p_path text, p_name text, p_bytes bigint
) returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.mara_drafts;
begin
  -- Match existing draft-edit/native-generation lock order: draft, queue.
  -- The queue lock then excludes claims while media/approval are changed.
  select * into d from public.mara_drafts where id=p_draft and owner_user_id=p_owner for update;
  if d.id is null or d.kind <> 'tiktok_video'
    or d.social_channel is distinct from 'tiktok'
    or d.social_format is distinct from 'video' then
    raise exception 'tiktok_upload_owner_required';
  end if;
  perform 1 from public.tiktok_publish_queue
    where owner_user_id=p_owner and draft_id=p_draft for update;
  if exists(select 1 from public.tiktok_publish_queue where owner_user_id=p_owner and draft_id=p_draft
    and (status in ('posting','provider_processing','published') or tiktok_publish_id is not null)) then
    raise exception 'tiktok_upload_provider_owned';
  end if;
  perform 1 from public.postonce_tiktok_publish_queue where owner_user_id=p_owner and draft_id=p_draft for update;
  if exists(select 1 from public.postonce_tiktok_publish_queue where owner_user_id=p_owner and draft_id=p_draft
    and status in ('sending','send_uncertain','unresolved','provider_processing','published')) then
    raise exception 'upload_provider_owned';end if;
  if exists(select 1 from public.mara_media_generations where owner_user_id=p_owner and draft_id=p_draft
    and (status in ('queued','generating','processing') or provider_status in ('submitting','submission_uncertain'))) then
    raise exception 'tiktok_upload_generation_active';
  end if;
  if p_path ~ ('^' || p_owner::text || '/post-assets/[a-f0-9]{16}-' || p_draft::text || '[.]mp4$') then
    return public.attach_tiktok_uploaded_video_pre_direct(p_owner,p_draft,p_version,p_path,p_name,p_bytes);
  end if;
  if not exists(select 1 from public.tiktok_upload_sessions u join public.businesses b on b.id=u.business_id and b.owner_user_id=p_owner
    where u.owner_user_id=p_owner and u.draft_id=p_draft and u.storage_path=p_path and u.byte_size=p_bytes
    and u.display_name=p_name and u.content_version=p_version and u.status='validating' and u.claimed_until>now() and u.expires_at>now()) then
    raise exception 'tiktok_upload_invalid_asset';
  end if;
  -- Retrying the same bytes is a no-op, not a new attachment or approval.
  if exists(select 1 from public.post_draft_assets where owner_user_id=p_owner and draft_id=p_draft
    and storage_path=p_path and mime_type='video/mp4' and byte_size=p_bytes and status='uploaded') then return true; end if;
  if p_version is null or d.content_version<>p_version then return false; end if;

  -- Preserve copy, script and proposed time. Withdraw the old per-video
  -- consent; a new upload always needs a fresh explicit TikTok review.
  update public.mara_drafts set status='draft',
    content_meta=coalesce(content_meta,'{}'::jsonb)-'tiktokPost'-'maraGeneratedVideo'
    where id=p_draft and owner_user_id=p_owner;
  update public.tiktok_publish_queue set status='cancelled',claimed_at=null
    where owner_user_id=p_owner and draft_id=p_draft and tiktok_publish_id is null
      and status in ('scheduled','waiting_for_media','needs_declaration','permission_required','failed');
  delete from public.content_calendar_items where owner_user_id=p_owner and source_draft_id=p_draft;
  insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
    values(p_owner,p_draft,p_path,p_name,'video/mp4',p_bytes,'uploaded_existing','uploaded')
    on conflict(owner_user_id,draft_id) do update set storage_path=excluded.storage_path,
      display_name=excluded.display_name,mime_type=excluded.mime_type,byte_size=excluded.byte_size,
      origin=excluded.origin,status=excluded.status;
  return true;
end $$;

create function public.finish_tiktok_upload(p_owner uuid,p_draft uuid,p_id uuid,p_claim uuid)
returns boolean language plpgsql security definer set search_path='' as $$
declare u public.tiktok_upload_sessions;
begin
  -- draft -> queue -> session, same order as attachment and cleanup.
  perform 1 from public.mara_drafts where id=p_draft and owner_user_id=p_owner for update;
  perform 1 from public.tiktok_publish_queue where owner_user_id=p_owner and draft_id=p_draft for update;
  select * into u from public.tiktok_upload_sessions where id=p_id and owner_user_id=p_owner and draft_id=p_draft for update;
  if u.id is null or not exists(select 1 from public.businesses where id=u.business_id and owner_user_id=p_owner) then raise exception 'upload_unavailable';end if;
  if u.status='attached' then return exists(select 1 from public.post_draft_assets where draft_id=p_draft and owner_user_id=p_owner and storage_path=u.storage_path);end if;
  if u.status<>'validating' or u.claim is distinct from p_claim or u.claimed_until<=now() or u.expires_at<=now() then raise exception 'upload_unavailable';end if;
  if not public.attach_tiktok_uploaded_video(p_owner,p_draft,u.content_version,u.storage_path,u.display_name,u.byte_size) then raise exception 'upload_draft_changed';end if;
  update public.tiktok_upload_sessions set status='attached',attached_at=now(),claim=null,claimed_until=null where id=p_id;
  return true;
end $$;

create function public.release_tiktok_upload(p_owner uuid,p_draft uuid,p_id uuid,p_claim uuid,p_cancel boolean default false)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  -- Cancel and final attachment contend on the same session row. Never detach
  -- an already-attached upload; uncertain completion must first be reread.
  update public.tiktok_upload_sessions set status=case when p_cancel then 'cancelled' else 'pending' end,claim=null,claimed_until=null
    where id=p_id and owner_user_id=p_owner and draft_id=p_draft and status in ('pending','validating')
      and (p_cancel or claim is not distinct from p_claim);
  return found;
end $$;

create function public.claim_tiktok_upload_cleanup(p_limit integer default 10)
returns setof public.tiktok_upload_sessions language plpgsql security definer set search_path='' as $$
declare u public.tiktok_upload_sessions; claimed integer:=0; claim_limit integer:=greatest(1,least(p_limit,25));
begin
  delete from public.tiktok_upload_sessions where id in (
    select id from public.tiktok_upload_sessions where status='deleted' and deleted_at<now()-interval '7 days' limit 100
  );
  -- Exclude protected references BEFORE selecting candidates. Bound actual
  -- claims, not inspected rows: a skipped/locked candidate must not consume
  -- the batch or indefinitely hide later eligible abandoned uploads.
  for u in select s.* from public.tiktok_upload_sessions s
    where s.cleanup_after<now() and s.status<>'deleted'
      and (s.claimed_until is null or s.claimed_until<now())
      and (s.status<>'deleting' or s.claimed_until<now())
      and not exists(select 1 from public.post_draft_assets a where a.storage_path=s.storage_path)
      and not exists(select 1 from public.mara_media_generations g where g.storage_path=s.storage_path)
      and not exists(select 1 from public.reel_draft_assets a where a.storage_path=s.storage_path)
      and not exists(select 1 from public.instagram_media_assets a where a.storage_path=s.storage_path)
      and not exists(select 1 from public.postonce_tiktok_publish_queue q where q.media_storage_path=s.storage_path)
    order by s.cleanup_after,s.id loop
    exit when claimed>=claim_limit;
    -- Keep 0066's draft -> session lock order. Never wait behind active work.
    if u.draft_id is not null then
      perform 1 from public.mara_drafts where id=u.draft_id for update skip locked;
      if not found then continue;end if;
    end if;
    select s.* into u from public.tiktok_upload_sessions s where s.id=u.id for update skip locked;
    if not found or u.status='deleted' or u.cleanup_after>=now()
      or u.claimed_until>=now() or (u.status='deleting' and u.claimed_until is null) then continue;end if;
    -- Recheck after locks: a reference may have appeared since the cursor
    -- snapshot. Any lookup failure aborts every claim in this transaction.
    if exists(select 1 from public.post_draft_assets where storage_path=u.storage_path)
      or exists(select 1 from public.mara_media_generations where storage_path=u.storage_path)
      or exists(select 1 from public.reel_draft_assets where storage_path=u.storage_path)
      or exists(select 1 from public.instagram_media_assets where storage_path=u.storage_path)
      or exists(select 1 from public.postonce_tiktok_publish_queue where media_storage_path=u.storage_path) then continue;end if;
    update public.tiktok_upload_sessions set status='deleting',claim=gen_random_uuid(),claimed_until=now()+interval '10 minutes'
      where id=u.id returning * into u;
    claimed:=claimed+1;
    return next u;
  end loop;
end $$;
create function public.finish_tiktok_upload_cleanup(p_id uuid,p_claim uuid,p_success boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update public.tiktok_upload_sessions set status=case when p_success then 'deleted' else 'cancelled' end,
    deleted_at=case when p_success then now() else null end,cleanup_after=case when p_success then cleanup_after else now()+interval '1 hour' end,claim=null,claimed_until=null
    where id=p_id and status='deleting' and claim=p_claim;
  return found;
end $$;

revoke all on function public.begin_tiktok_upload(uuid,uuid,uuid,text,bigint,text),public.authorize_tiktok_upload(uuid,uuid,uuid),public.claim_tiktok_upload_validation(uuid,uuid,uuid),public.finish_tiktok_upload(uuid,uuid,uuid,uuid),public.release_tiktok_upload(uuid,uuid,uuid,uuid,boolean),public.claim_tiktok_upload_cleanup(integer),public.finish_tiktok_upload_cleanup(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.begin_tiktok_upload(uuid,uuid,uuid,text,bigint,text),public.authorize_tiktok_upload(uuid,uuid,uuid),public.claim_tiktok_upload_validation(uuid,uuid,uuid),public.finish_tiktok_upload(uuid,uuid,uuid,uuid),public.release_tiktok_upload(uuid,uuid,uuid,uuid,boolean),public.claim_tiktok_upload_cleanup(integer),public.finish_tiktok_upload_cleanup(uuid,uuid,boolean) to service_role;
revoke all on function public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint) from public,anon,authenticated;
grant execute on function public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint) to service_role;
notify pgrst,'reload schema';
commit;
