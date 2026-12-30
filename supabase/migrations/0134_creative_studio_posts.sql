-- 0134: Creative Studio films for posts that already exist.
--
-- A film can now be made for a planned Reel, Story, TikTok video or YouTube Short, instead of only as a draft of its own.
--   * The post is remembered when the film is asked for and can't be swapped.
--   * When the owner approves the plan and its price, the post is looked at again and its state is written down.
--   * A finished film goes into the post only if the post is still in that state. If the owner has replaced the video,
--     approved another one, or published it meanwhile, the film becomes its own draft. Nothing is overwritten or lost.
--   * If the video in a post is replaced later, the marks that belong to the film go with it.
--
-- Additive. Needs 0133. Undo: supabase/rollbacks/0134_creative_studio_posts.sql
begin;

-- No foreign key: deleting a post must not touch a film's record, which is fixed once it ended.
alter table public.creative_studio_productions
  add column post_id uuid,
  add column ordered jsonb check (ordered is null or jsonb_typeof(ordered) = 'object'),
  add constraint creative_studio_post_is_customers check (post_id is null or owner_user_id is not null);
create index creative_studio_by_post on public.creative_studio_productions (owner_user_id, post_id, created_at desc) where post_id is not null;

-- Whether a film may go into this post now, and which video it has. Nothing here is guessed: a post that isn't found is closed.
create function public.creative_studio_post_state(p_owner uuid, p_post uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object('approved', d.status = 'approved',
      'asset', (select a.storage_path from public.post_draft_assets a where a.owner_user_id = p_owner and a.draft_id = d.id),
      'open', d.status in ('draft', 'approved')
        and (d.kind in ('reel', 'story') or (d.kind = 'tiktok_video' and d.social_channel = 'tiktok') or (d.kind = 'youtube_short' and d.social_channel = 'youtube'))
        and not exists (select 1 from public.instagram_publish_queue q where q.owner_user_id = p_owner and q.draft_id = d.id
          and (q.status in ('publishing', 'published') or q.container_id is not null or q.instagram_media_id is not null))
        and not exists (select 1 from public.tiktok_publish_queue q where q.owner_user_id = p_owner and q.draft_id = d.id
          and (q.status in ('posting', 'provider_processing', 'published') or q.tiktok_publish_id is not null))
        and not exists (select 1 from public.youtube_publish_queue q where q.owner_user_id = p_owner and q.draft_id = d.id
          and (q.status in ('uploading', 'provider_processing', 'published') or q.upload_session_url is not null or q.youtube_video_id is not null))
        and not exists (select 1 from public.postonce_tiktok_publish_queue q where q.owner_user_id = p_owner and q.draft_id = d.id
          and (q.status = 'published' or public.postonce_send_in_flight(q.status, q.first_sent_at))))
    from public.mara_drafts d where d.id = p_post and d.owner_user_id = p_owner
  ), '{"open": false, "approved": false, "asset": null}'::jsonb);
$$;

create function public.creative_studio_post_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s jsonb;
begin
  if tg_op = 'UPDATE' and new.post_id is distinct from old.post_id then raise exception 'creative_studio_is_fixed'; end if;
  if new.post_id is null then
    if new.ordered is not null then raise exception 'creative_studio_invalid'; end if;
    return new;
  end if;
  if tg_op = 'INSERT' or (old.stage = 'plan' and new.stage in ('film', 'review')) then
    perform 1 from public.mara_drafts d where d.id = new.post_id and d.owner_user_id = new.owner_user_id for update;
    s := public.creative_studio_post_state(new.owner_user_id, new.post_id);
    if not (s ->> 'open')::boolean then raise exception 'creative_studio_post_closed'; end if;
    -- The older engine may be making a video for this post right now.
    if exists (select 1 from public.mara_media_generations g where g.owner_user_id = new.owner_user_id and g.draft_id = new.post_id
      and g.media_type = 'video' and g.status in ('queued', 'generating', 'processing')) then raise exception 'creative_studio_post_busy'; end if;
    new.ordered := case when tg_op = 'INSERT' then null else s - 'open' end;
  elsif new.ordered is distinct from old.ordered then raise exception 'creative_studio_is_fixed';
  end if;
  return new;
end $$;
create trigger creative_studio_post_guard before insert or update on public.creative_studio_productions
  for each row execute function public.creative_studio_post_guard();

create or replace function public.deliver_customer_film(p_owner uuid, p_film uuid, p_conversation uuid, p_channel text, p_title text, p_caption text, p_path text, p_bytes bigint, p_seconds numeric, p_meta jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare f public.creative_studio_productions; d public.mara_drafts; s jsonb; v_meta jsonb;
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
  -- Into the post it was made for, if that post is still the one the owner ordered it for. Its words, time, campaign and
  -- place in the plan stay. New media withdraws an approval, as everywhere else (0059), so the owner always sees it first.
  if f.post_id is not null then
    -- Cards before drafts, the order approving a post uses (0080).
    perform 1 from public.mara_pending_actions a where a.owner_user_id = p_owner and a.tool_name = 'choose_reel_production' and a.status = 'pending' and a.new_value ->> 'draftId' = f.post_id::text order by a.id for update;
    select * into d from public.mara_drafts x where x.id = f.post_id and x.owner_user_id = p_owner for update;
    s := public.creative_studio_post_state(p_owner, f.post_id);
    if (s ->> 'open')::boolean and (s ->> 'asset') is not distinct from (f.ordered ->> 'asset')
      and not ((s ->> 'approved')::boolean and s ->> 'asset' is not null and not (f.ordered ->> 'approved')::boolean) then
      insert into public.post_draft_assets (owner_user_id, draft_id, storage_path, display_name, mime_type, byte_size, origin, status)
        values (p_owner, f.post_id, p_path, left(p_title, 170) || '.mp4', 'video/mp4', p_bytes, 'uploaded_asset', 'uploaded')
        on conflict (owner_user_id, draft_id) do update set storage_path = excluded.storage_path, display_name = excluded.display_name,
          mime_type = excluded.mime_type, byte_size = excluded.byte_size, origin = excluded.origin, status = excluded.status;
      -- TikTok's consent was for other footage. YouTube asks whether footage is synthetic: "yes" is known, "no" is the owner's to say.
      v_meta := coalesce(p_meta, '{}'::jsonb) || jsonb_build_object('filmId', p_film);
      if d.kind in ('tiktok_video', 'youtube_short') then v_meta := v_meta || '{"maraGeneratedVideo":true}'::jsonb; end if;
      if v_meta ->> 'containsSyntheticMedia' is distinct from 'true' then v_meta := v_meta - 'containsSyntheticMedia'; end if;
      update public.mara_drafts set content_meta = (coalesce(content_meta, '{}'::jsonb) - array['tiktokPost', 'containsSyntheticMedia', 'studioFilm', 'aiGenerated', 'testOnly', 'filmId']) || v_meta
        where id = f.post_id and owner_user_id = p_owner;
      insert into public.mara_media_generations (id, owner_user_id, conversation_id, draft_id, media_type, prompt, aspect_ratio, status, provider, storage_path, mime_type, byte_size, duration_seconds, idempotency_key, completed_at)
        values (p_film, p_owner, d.conversation_id, f.post_id, 'video', left('Film: ' || p_title, 4000), '9:16', 'completed', 'studio', p_path, 'video/mp4', p_bytes, round(p_seconds), 'studio-film:' || p_film::text, now());
      perform public.settle_media_credits(p_owner, p_film::text);
      if not exists (select 1 from public.voom_credit_ledger l where l.owner_user_id = p_owner and l.generation_id = p_film::text and l.status = 'settled' and l.credits = f.credits) then
        raise exception 'creative_studio_not_settled';
      end if;
      update public.creative_studio_productions set delivered_at = now(), draft_id = f.post_id, making_at = null where id = p_film;
      -- A Reel MARA suggested in a conversation waits in Approvals for its video. Here it is.
      update public.mara_pending_actions a set new_value = a.new_value || jsonb_build_object('selectedProductionMethod', 'create_with_mara', 'productionStatus', 'produced', 'generationId', p_film),
          result_summary = 'MARA made this Reel''s film. Review it before approving. Nothing was published.', error_summary = null
        where a.owner_user_id = p_owner and a.tool_name = 'choose_reel_production' and a.status = 'pending' and a.new_value ->> 'draftId' = f.post_id::text;
      return f.post_id;
    end if;
  end if;
  -- A film of its own, or one whose post has changed since: a draft of its own, so nothing that was paid for is lost.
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

-- "Made by the Studio", "contains AI footage" and "test film" are about one video, not about the post it is in.
create function public.creative_studio_film_replaced() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_draft uuid := case when tg_op = 'DELETE' then old.draft_id else new.draft_id end; v_owner uuid := case when tg_op = 'DELETE' then old.owner_user_id else new.owner_user_id end;
begin
  update public.mara_drafts d set content_meta = d.content_meta - array['studioFilm', 'aiGenerated', 'testOnly', 'filmId', 'containsSyntheticMedia']
    where d.id = v_draft and d.owner_user_id = v_owner and d.content_meta ->> 'studioFilm' = 'true'
      and (tg_op = 'DELETE' or new.storage_path not like '%-' || coalesce(d.content_meta ->> 'filmId', d.id::text) || '.mp4');
  return null;
end $$;
create trigger post_draft_assets_film_replaced after update or delete on public.post_draft_assets
  for each row execute function public.creative_studio_film_replaced();

-- A film from a test run must never reach a platform. Instagram's worker already refuses one (0131); TikTok and YouTube refuse it here.
create function public.creative_studio_test_film_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'approved' and new.content_meta ->> 'testOnly' = 'true' then raise exception 'creative_studio_test_film'; end if;
  return new;
end $$;
create trigger creative_studio_test_film_guard before insert or update on public.mara_drafts
  for each row when (new.kind in ('tiktok_video', 'youtube_short')) execute function public.creative_studio_test_film_guard();

revoke all on function public.creative_studio_post_state(uuid, uuid), public.creative_studio_post_guard(), public.creative_studio_film_replaced(), public.creative_studio_test_film_guard() from public, anon, authenticated, service_role;
grant execute on function public.creative_studio_post_state(uuid, uuid) to service_role;

commit;
