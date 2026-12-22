-- Atomically attach a workflow image only to the exact draft and asset state
-- observed before its provider call. Local migration; no provider calls.
begin;
create function public.complete_workflow_image_generation(
  p_owner uuid, p_draft uuid, p_generation uuid, p_version bigint,
  p_previous_path text, p_path text, p_mime text, p_bytes bigint,
  p_name text, p_provider text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.mara_drafts; g public.mara_media_generations; a public.post_draft_assets;
begin
  select * into d from public.mara_drafts where owner_user_id=p_owner and id=p_draft for update;
  if not found then return false; end if;
  select * into g from public.mara_media_generations
    where owner_user_id=p_owner and draft_id=p_draft and id=p_generation for update;
  if not found or g.media_type <> 'image' then return false; end if;
  -- A completed generation is durable proof of prior commit, even if the
  -- owner subsequently edited or replaced the attachment.
  if g.status='completed' and g.storage_path=p_path then return true; end if;
  if g.status <> 'processing' or d.status='rejected' or d.content_version <> p_version then return false; end if;
  if p_version is null or p_path is null or p_mime not in ('image/jpeg','image/png','image/webp')
     or p_bytes is null or p_bytes<1 or p_bytes>20971520 or p_name is null or length(p_name) not between 1 and 180
     or p_provider is null or length(p_provider) not between 1 and 80
     or p_path !~ ('^' || p_owner::text || '/post-assets/[a-f0-9]{16}-' || p_draft::text || '[.](jpg|png|webp)$')
     or (p_mime='image/jpeg' and right(p_path,4)<>'.jpg')
     or (p_mime='image/png' and right(p_path,4)<>'.png')
     or (p_mime='image/webp' and right(p_path,5)<>'.webp') then
    raise exception 'workflow_image_invalid_asset' using errcode='22023';
  end if;
  select * into a from public.post_draft_assets where owner_user_id=p_owner and draft_id=p_draft for update;
  if found then
    if a.storage_path is distinct from p_previous_path then return false; end if;
    update public.post_draft_assets set storage_path=p_path, display_name=p_name, mime_type=p_mime,
      byte_size=p_bytes, origin='uploaded_asset', status='uploaded'
      where owner_user_id=p_owner and draft_id=p_draft;
  else
    if p_previous_path is not null then return false; end if;
    insert into public.post_draft_assets(owner_user_id,draft_id,storage_path,display_name,mime_type,byte_size,origin,status)
      values(p_owner,p_draft,p_path,p_name,p_mime,p_bytes,'uploaded_asset','uploaded');
  end if;
  update public.mara_media_generations set status='completed',storage_path=p_path,mime_type=p_mime,
    byte_size=p_bytes,provider=p_provider,provider_status='completed',completed_at=now(),error_code=null
    where owner_user_id=p_owner and draft_id=p_draft and id=p_generation and status='processing';
  if not found then raise exception 'workflow_image_generation_changed'; end if;
  return true;
end $$;
revoke all on function public.complete_workflow_image_generation(uuid,uuid,uuid,bigint,text,text,text,bigint,text,text) from public,anon,authenticated;
grant execute on function public.complete_workflow_image_generation(uuid,uuid,uuid,bigint,text,text,text,bigint,text,text) to service_role;
commit;
