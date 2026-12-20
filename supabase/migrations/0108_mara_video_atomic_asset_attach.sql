-- 0108 — atomically attach a standard MARA-generated video and complete its job.
--
-- 0107 raises only the byte ceiling for the owner/draft-bound MARA MP4 path.
-- This function closes the acknowledgement gap between the post_draft_assets
-- write and the generation completion write: both commit (or roll back) in one
-- transaction. If PostgREST loses the response after commit, the caller reads
-- back mara_media_generations by owner + draft + generation and confirms the
-- committed path before reporting success. A processing generation is the
-- durable reconciliation handle; an uncertain response never authorizes a
-- refund or a second paid submission.
--
-- The expected prior asset path is a compare-and-swap guard. If a customer
-- replaces the asset while MARA is rendering, this function returns false and
-- leaves that newer asset untouched. The caller may compensate only after
-- observing this definitive refusal.
--
-- No migration application is performed by this file or its tests against a
-- shared or Production database.

begin;

create or replace function public.complete_mara_video_generation(
  p_owner uuid,
  p_draft uuid,
  p_generation uuid,
  p_expected_previous_path text,
  p_path text,
  p_bytes bigint,
  p_duration numeric,
  p_name text,
  p_provider_status text,
  p_polling_url text
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  d public.mara_drafts;
  g public.mara_media_generations;
  a public.post_draft_assets;
  v_current_path text;
  v_asset_found boolean;
begin
  -- Global lock order for the attachment transaction: draft -> generation ->
  -- asset. It matches the native-video completion path and serializes the
  -- compare-and-swap against edits/replacements for this draft.
  select * into d from public.mara_drafts x
   where x.id = p_draft and x.owner_user_id = p_owner
   for update;
  if not found then return false; end if;
  if d.kind not in ('reel', 'story') then return false; end if;

  select * into g from public.mara_media_generations x
   where x.id = p_generation and x.owner_user_id = p_owner and x.draft_id = p_draft
   for update;
  if not found then return false; end if;
  if g.media_type <> 'video' then return false; end if;

  -- Idempotent replay after a committed response was lost, including a retry
  -- after a later user asset replacement: the generation row is the durable
  -- proof that this exact delivery already completed.
  if g.status = 'completed' and g.storage_path = p_path then return true; end if;
  if g.status <> 'processing' then return false; end if;
  if exists (
    select 1 from public.mara_media_generations x
     where x.owner_user_id = p_owner and x.draft_id = p_draft
       and x.media_type = 'video' and x.created_at > g.created_at
  ) then return false; end if;

  if p_path is null
     or char_length(p_path) > 500
     or p_path !~ ('^' || p_owner::text || '/mara-generated-videos/[a-f0-9]{16}-' || p_draft::text || '[.]mp4$')
     or p_bytes is null or p_bytes < 1 or p_bytes > 524288000
     or p_duration is null or p_duration < 3 or p_duration > 30
     or p_name is null or char_length(p_name) < 1 or char_length(p_name) > 180 then
    raise exception 'mara_video_invalid_asset' using errcode = '22023';
  end if;

  select * into a
    from public.post_draft_assets x
   where x.owner_user_id = p_owner and x.draft_id = p_draft
   for update;
  if not found then
    v_asset_found := false;
  else
    v_asset_found := true;
    v_current_path := a.storage_path;
  end if;

  if v_asset_found then
    -- Replaying the same attachment is safe. Otherwise only replace the path
    -- that the worker observed before upload; a newer customer asset wins.
    if v_current_path is distinct from p_path
       and v_current_path is distinct from p_expected_previous_path then
      return false;
    end if;
    -- A prior worker/version may have committed the matching asset row but
    -- lost the generation-state update. If every delivery field already
    -- matches, do not rewrite it: this avoids needless UPDATE triggers and
    -- lets reconciliation finish by changing only the generation row.
    if a.storage_path is distinct from p_path
       or a.mime_type is distinct from 'video/mp4'
       or a.byte_size is distinct from p_bytes
       or a.origin is distinct from 'uploaded_asset'
       or a.status is distinct from 'uploaded' then
      update public.post_draft_assets
         set storage_path = p_path,
             display_name = p_name,
             mime_type = 'video/mp4',
             byte_size = p_bytes,
             origin = 'uploaded_asset',
             status = 'uploaded'
       where owner_user_id = p_owner and draft_id = p_draft;
    end if;
  else
    if p_expected_previous_path is not null then return false; end if;
    insert into public.post_draft_assets(
      owner_user_id, draft_id, storage_path, display_name, mime_type, byte_size, origin, status
    ) values (
      p_owner, p_draft, p_path, p_name, 'video/mp4', p_bytes, 'uploaded_asset', 'uploaded'
    );
  end if;

  update public.mara_media_generations
     set status = 'completed',
         storage_path = p_path,
         mime_type = 'video/mp4',
         byte_size = p_bytes,
         duration_seconds = round(p_duration),
         completed_at = now(),
         error_code = null,
         provider_status = coalesce(nullif(p_provider_status, ''), 'completed'),
         provider_polling_url = coalesce(p_polling_url, provider_polling_url),
         provider_retry_after_at = null,
         provider_diagnostic = null
   where id = p_generation and owner_user_id = p_owner and draft_id = p_draft
     and status = 'processing';
  if not found then
    -- Roll back the asset-row update too; never leave a half-completed attach.
    raise exception 'mara_video_generation_changed' using errcode = 'P0001';
  end if;
  return true;
end $$;

revoke all on function public.complete_mara_video_generation(uuid, uuid, uuid, text, text, bigint, numeric, text, text, text)
  from public, anon, authenticated;
grant execute on function public.complete_mara_video_generation(uuid, uuid, uuid, text, text, bigint, numeric, text, text, text)
  to service_role;

commit;
