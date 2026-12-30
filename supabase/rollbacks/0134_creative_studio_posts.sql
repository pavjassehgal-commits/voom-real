-- Undo 0134. Films already in a post stay there. A film under way for a post arrives as a draft of its own instead.
begin;
drop trigger post_draft_assets_film_replaced on public.post_draft_assets;
drop trigger creative_studio_test_film_guard on public.mara_drafts;
drop trigger creative_studio_post_guard on public.creative_studio_productions;
drop function public.creative_studio_film_replaced(), public.creative_studio_post_guard(), public.creative_studio_test_film_guard();
create or replace function public.deliver_customer_film(p_owner uuid, p_film uuid, p_conversation uuid, p_channel text, p_title text, p_caption text, p_path text, p_bytes bigint, p_seconds numeric, p_meta jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare f public.creative_studio_productions;
begin
  perform pg_advisory_xact_lock(hashtext(p_owner::text));
  select * into f from public.creative_studio_productions x where x.id = p_film and x.owner_user_id = p_owner for update;
  if not found then raise exception 'creative_studio_not_found'; end if;
  if f.delivered_at is not null then return f.draft_id; end if;
  if f.stage <> 'ready' then raise exception 'creative_studio_not_ready'; end if;
  if p_path is null or p_path !~ ('^' || p_owner::text || '/mara-generated-videos/[a-f0-9]{16}-' || p_film::text || '[.]mp4$')
    or p_bytes is null or p_bytes < 1 or p_bytes > 104857600 or p_seconds is null or p_seconds < 3 or p_seconds > 30 then
    raise exception 'creative_studio_invalid_film' using errcode = '22023';
  end if;
  insert into public.mara_drafts (id, conversation_id, owner_user_id, kind, channel, title, content, status, content_meta)
    values (p_film, p_conversation, p_owner, 'reel', p_channel, left(p_title, 160), left(p_caption, 12000), 'draft', coalesce(p_meta, '{}'::jsonb));
  insert into public.post_draft_assets (owner_user_id, draft_id, storage_path, display_name, mime_type, byte_size, origin, status)
    values (p_owner, p_film, p_path, left(p_title, 170) || '.mp4', 'video/mp4', p_bytes, 'uploaded_asset', 'uploaded');
  insert into public.mara_media_generations (id, owner_user_id, conversation_id, draft_id, media_type, prompt, aspect_ratio, status, provider, storage_path, mime_type, byte_size, duration_seconds, idempotency_key, completed_at)
    values (p_film, p_owner, p_conversation, p_film, 'video', left('Film: ' || p_title, 4000), '9:16', 'completed', 'studio', p_path, 'video/mp4', p_bytes, round(p_seconds), 'studio-film:' || p_film::text, now());
  perform public.settle_media_credits(p_owner, p_film::text);
  if not exists (select 1 from public.voom_credit_ledger l where l.owner_user_id = p_owner and l.generation_id = p_film::text and l.status = 'settled' and l.credits = f.credits) then
    raise exception 'creative_studio_not_settled';
  end if;
  update public.creative_studio_productions set delivered_at = now(), draft_id = p_film, making_at = null where id = p_film;
  return p_film;
end $$;
drop function public.creative_studio_post_state(uuid, uuid);
drop index public.creative_studio_by_post;
alter table public.creative_studio_productions drop constraint creative_studio_post_is_customers, drop column post_id, drop column ordered;
commit;
