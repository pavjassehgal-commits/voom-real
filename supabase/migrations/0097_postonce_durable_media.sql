-- 0097: PostOnce durable media reference + in-flight protection.
--
-- LOCAL ONLY until separately approved. Builds on 0095 + 0096 (on staging)
-- without editing them. Still INACTIVE: no real sender exists; nothing here
-- calls the network, signs a URL, schedules a job or registers a webhook.
--
-- Problem: PostOnce receives the video as an external URL inside the
-- create-post body, and an uncertain send is retried with the SAME
-- Idempotency-Key, so the retry body must be byte-identical. A URL generated
-- per attempt would change the body (PostOnce: idempotency_key_reused) or let
-- a retry point at different media. So the URL is created ONCE, before the
-- first possible send, stored on the queue row and frozen after that send.
--
--   1. Media binding: the non-secret fields (path, size, expiry, bound-at,
--      binding claim) on the queue row; the signed URL itself, a bearer
--      credential for the video, in its own table postonce_tiktok_media_urls
--      that no role can read or write directly (only the two definer
--      functions below). So an ordinary queue write that fails a constraint
--      can never put the URL in an error's "Failing row contains" detail.
--   2. bind_postonce_tiktok_media: only the current claim holder may bind,
--      only before the first possible send, only to the owner's CURRENT
--      uploaded asset of the APPROVED version with matching consent, and only
--      a mara-media signed URL for exactly that path, valid 48-73 hours.
--      After a possible send it only returns the stored binding.
--      read_postonce_tiktok_media_binding: a retry's only way to get the
--      stored URL back (current claim holder only; never creates one).
--   3. begin_postonce_tiktok_send (same signature, 0096 logic kept): also
--      requires the binding to match the current asset; a first send also
--      requires the binding made under THIS claim with >= 24 hours left
--      (20-hour retry window + margin); a retry requires an unexpired URL.
--   4. postonce_tiktok_queue_guard (0096 logic kept): rows are born unbound;
--      title, settings and the media binding are frozen after the first
--      possible send; a row whose send may have occurred and is still
--      sending / uncertain / unresolved / processing cannot be deleted, so a
--      draft or account delete (cascading foreign keys) is refused too.
--   5. post_draft_assets guard: the asset row a possibly-sent, unresolved or
--      processing row references cannot be deleted or swapped.
--
-- Rollback: supabase/rollbacks/0097_postonce_durable_media.sql.

begin;

lock table public.postonce_tiktok_publish_queue in share row exclusive mode;

-- ---------------------------------------------------------------------------
-- 1. Binding columns and shape
-- ---------------------------------------------------------------------------
create or replace function public.postonce_valid_media_path(p_path text)
returns boolean language sql immutable set search_path = '' as $$
  select p_path is not null
    and char_length(p_path) <= 437
    and p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._/-]+$'
    and position('..' in p_path) = 0 and position('//' in p_path) = 0 and right(p_path, 1) <> '/'
    -- Direct-upload YouTube objects live in another bucket and are never sent here.
    and p_path !~ '^[0-9a-f-]{36}/youtube-uploads/'
$$;

-- A Supabase Storage signed URL for exactly this object in the private
-- mara-media bucket: https, no credentials, no extra path or query.
create or replace function public.postonce_media_url_matches(p_url text, p_path text)
returns boolean language plpgsql immutable set search_path = '' as $$
declare v_rest text; v_marker text;
begin
  if p_url is null or not public.postonce_valid_media_path(p_path) or char_length(p_url) > 8192 then
    return false;
  end if;
  v_rest := substring(p_url from '^https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?(/.*)$');
  if v_rest is null then return false; end if;
  v_marker := '/storage/v1/object/sign/mara-media/' || p_path || '?token=';
  return left(v_rest, char_length(v_marker)) = v_marker
    and char_length(v_rest) - char_length(v_marker) between 16 and 4096
    and substr(v_rest, char_length(v_marker) + 1) ~ '^[A-Za-z0-9._-]+$';
end $$;

alter table public.postonce_tiktok_publish_queue
  add column if not exists media_storage_path text,
  add column if not exists media_byte_size bigint,
  add column if not exists media_url_expires_at timestamptz,
  add column if not exists media_bound_at timestamptz,
  add column if not exists media_bound_claim_token uuid;

alter table public.postonce_tiktok_publish_queue
  add constraint postonce_tiktok_queue_media_binding_whole check (
    (media_storage_path is null and media_byte_size is null
      and media_url_expires_at is null and media_bound_at is null and media_bound_claim_token is null)
    or (media_storage_path is not null and media_byte_size is not null
      and media_url_expires_at is not null and media_bound_at is not null and media_bound_claim_token is not null)),
  add constraint postonce_tiktok_queue_media_binding_shape check (media_storage_path is null or (
    public.postonce_valid_media_path(media_storage_path)
    and media_storage_path like owner_user_id::text || '/%'
    and media_byte_size > 0 and media_url_expires_at > media_bound_at));

-- The signed URL, one per queue row, kept apart from the queue row. Written
-- only by bind_postonce_tiktok_media (validated first), read only by the send
-- path's definer functions; never updated by ordinary queue writes, so no
-- queue constraint error can ever carry it. A copy of the path, owner and
-- binding claim lets its own CHECK prove the URL names exactly that object.
create table if not exists public.postonce_tiktok_media_urls (
  queue_id uuid primary key references public.postonce_tiktok_publish_queue (id) on delete cascade,
  owner_user_id uuid not null,
  storage_path text not null,
  bound_claim_token uuid not null,
  url text not null,
  created_at timestamptz not null default now(),
  constraint postonce_tiktok_media_urls_shape check (
    public.postonce_media_url_matches(url, storage_path)
    and storage_path like owner_user_id::text || '/%')
);
alter table public.postonce_tiktok_media_urls enable row level security;
-- No policies and no grants: not even the service role reads it directly.
revoke all on table public.postonce_tiktok_media_urls from public, anon, authenticated, service_role;

create index if not exists postonce_tiktok_queue_media_path_idx
  on public.postonce_tiktok_publish_queue (owner_user_id, media_storage_path)
  where media_storage_path is not null;

-- Possibly received by PostOnce and not yet final: must keep its row and media.
create or replace function public.postonce_send_in_flight(p_status text, p_first_sent_at timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select p_first_sent_at is not null
    and coalesce(p_status in ('sending', 'send_uncertain', 'unresolved', 'provider_processing'), false)
$$;

-- ---------------------------------------------------------------------------
-- 2. Bind once per publishing attempt
-- ---------------------------------------------------------------------------
create or replace function public.bind_postonce_tiktok_media(
  p_id uuid, p_owner uuid, p_claim_token uuid,
  p_storage_path text, p_byte_size bigint, p_url text, p_expires_at timestamptz
) returns table (storage_path text, byte_size bigint, url text, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; d public.mara_drafts; a public.post_draft_assets;
  v_draft uuid; v_url text;
begin
  -- Lock order: the asset row (FOR SHARE) BEFORE the queue row, the same order
  -- an asset replacement takes (asset -> draft version bump -> queue
  -- withdrawal), so the two can never deadlock. draft_id is immutable.
  select x.draft_id into v_draft from public.postonce_tiktok_publish_queue x
   where x.id = p_id and x.owner_user_id = p_owner;
  select * into a from public.post_draft_assets x
   where x.owner_user_id = p_owner and x.draft_id = v_draft for share;
  select * into q from public.postonce_tiktok_publish_queue x
    where x.id = p_id and x.owner_user_id = p_owner for update;
  if q.id is null or q.status <> 'sending' or p_claim_token is null
    or q.claim_token is distinct from p_claim_token then
    raise exception 'postonce_tiktok_not_claimed';
  end if;
  -- After a possible send the binding is what PostOnce may hold: never replaced.
  -- This claim already bound: the first binding wins (one URL per attempt).
  if q.first_sent_at is not null or q.media_bound_claim_token = p_claim_token then
    v_url := public.postonce_stored_media_url(q);
    if v_url is null then raise exception 'postonce_tiktok_media_unbound_after_send'; end if;
    return query select q.media_storage_path, q.media_byte_size, v_url, q.media_url_expires_at;
    return;
  end if;
  select * into d from public.mara_drafts x where x.id = q.draft_id and x.owner_user_id = p_owner;
  if d.id is null or d.status <> 'approved'
    or d.approved_content_version is distinct from q.approved_content_version
    or d.content_version is distinct from q.approved_content_version then
    raise exception 'postonce_tiktok_approval_changed';
  end if;
  if q.consent_fingerprint is null
    or d.content_meta#>>'{tiktokPost,fingerprint}' is distinct from q.consent_fingerprint
    or d.content_meta#>>'{tiktokPost,creatorOpenId}' is distinct from ('postonce:' || q.postonce_account_id) then
    raise exception 'postonce_tiktok_consent_changed';
  end if;
  -- The asset locked above (a concurrent replacement waits for this binding).
  if a.id is null or a.status <> 'uploaded' or a.storage_path is distinct from p_storage_path
    or a.byte_size is distinct from p_byte_size or a.mime_type not in ('video/mp4', 'video/quicktime') then
    raise exception 'postonce_tiktok_media_changed';
  end if;
  if not public.postonce_media_url_matches(p_url, p_storage_path)
    or p_storage_path not like p_owner::text || '/%'
    or p_expires_at is null
    or p_expires_at < now() + interval '48 hours'
    or p_expires_at > now() + interval '73 hours' then
    raise exception 'postonce_tiktok_media_reference_invalid';
  end if;
  update public.postonce_tiktok_publish_queue x
     set media_storage_path = p_storage_path, media_byte_size = p_byte_size,
         media_url_expires_at = p_expires_at, media_bound_at = now(), media_bound_claim_token = p_claim_token
   where x.id = q.id;
  insert into public.postonce_tiktok_media_urls as u (queue_id, owner_user_id, storage_path, bound_claim_token, url)
  values (q.id, p_owner, p_storage_path, p_claim_token, p_url)
  on conflict (queue_id) do update
    set storage_path = excluded.storage_path, bound_claim_token = excluded.bound_claim_token,
        url = excluded.url, created_at = now();
  return query select p_storage_path, p_byte_size, p_url, p_expires_at;
end $$;

-- The stored URL of a queue row's CURRENT binding, or null when the URL row is
-- missing or belongs to another binding (path, owner or claim differ).
create or replace function public.postonce_stored_media_url(q public.postonce_tiktok_publish_queue)
returns text language sql stable security definer set search_path = '' as $$
  select u.url from public.postonce_tiktok_media_urls u
   where q.media_bound_claim_token is not null
     and u.queue_id = q.id and u.owner_user_id = q.owner_user_id
     and u.storage_path = q.media_storage_path
     and u.bound_claim_token = q.media_bound_claim_token
$$;

-- A retry's only way back to the stored binding (current claim holder only).
-- Never creates or changes one; returns no row when nothing is bound.
create or replace function public.read_postonce_tiktok_media_binding(p_id uuid, p_owner uuid, p_claim_token uuid)
returns table (storage_path text, byte_size bigint, url text, expires_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; v_url text;
begin
  select * into q from public.postonce_tiktok_publish_queue x where x.id = p_id and x.owner_user_id = p_owner;
  if q.id is null or q.status <> 'sending' or p_claim_token is null
    or q.claim_token is distinct from p_claim_token then
    raise exception 'postonce_tiktok_not_claimed';
  end if;
  v_url := public.postonce_stored_media_url(q);
  if v_url is null then return; end if;
  return query select q.media_storage_path, q.media_byte_size, v_url, q.media_url_expires_at;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Send gate (0096 logic + "0097" media lines)
-- ---------------------------------------------------------------------------
create or replace function public.begin_postonce_tiktok_send(p_id uuid, p_owner uuid, p_claim_token uuid)
returns table (idempotency_key text, postonce_account_id text)
language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; d public.mara_drafts; a public.post_draft_assets; v_conn_ok boolean; v_draft uuid;
begin
  -- 0097 lock order: asset (FOR SHARE) before the queue row, as in an asset
  -- replacement, so a send and a replacement serialize instead of deadlocking.
  select x.draft_id into v_draft from public.postonce_tiktok_publish_queue x
   where x.id = p_id and x.owner_user_id = p_owner;
  select * into a from public.post_draft_assets x
   where x.owner_user_id = p_owner and x.draft_id = v_draft for share;
  select * into q from public.postonce_tiktok_publish_queue x
    where x.id = p_id and x.owner_user_id = p_owner for update;
  if q.id is null or q.status <> 'sending' or p_claim_token is null
    or q.claim_token is distinct from p_claim_token then
    raise exception 'postonce_tiktok_not_claimed';
  end if;
  if q.first_sent_at is not null and q.first_sent_at <= now() - public.postonce_retry_window() then
    raise exception 'postonce_tiktok_retry_window_expired';
  end if;
  select * into d from public.mara_drafts x where x.id = q.draft_id and x.owner_user_id = p_owner;
  if d.id is null or d.status <> 'approved'
    or d.approved_content_version is distinct from q.approved_content_version
    or d.content_version is distinct from q.approved_content_version then
    raise exception 'postonce_tiktok_approval_changed';
  end if;
  if q.consent_fingerprint is null
    or d.content_meta#>>'{tiktokPost,fingerprint}' is distinct from q.consent_fingerprint
    or d.content_meta#>>'{tiktokPost,creatorOpenId}' is distinct from ('postonce:' || q.postonce_account_id) then
    raise exception 'postonce_tiktok_consent_changed';
  end if;
  if d.approval_origin = 'autopilot' and exists (
    select 1 from public.businesses b
     where b.owner_user_id = p_owner and b.automation_paused_at is not null) then
    raise exception 'postonce_tiktok_automation_paused';
  end if;
  -- 0097: the bound media must be the owner's current asset (locked above: a
  -- replacement waits for this send to commit, then meets the asset guard),
  -- and its stored URL must belong to exactly this binding.
  if public.postonce_stored_media_url(q) is null or a.id is null or a.status <> 'uploaded'
    or a.storage_path is distinct from q.media_storage_path
    or a.byte_size is distinct from q.media_byte_size then
    raise exception 'postonce_tiktok_media_changed';
  end if;
  -- 0097: a first send uses a URL bound under THIS claim that outlives the
  -- whole retry window; a retry may only reuse the stored, unexpired URL.
  if q.first_sent_at is null and (
    q.media_bound_claim_token is distinct from p_claim_token
    or q.media_url_expires_at < now() + interval '24 hours') then
    raise exception 'postonce_tiktok_media_binding_stale';
  end if;
  if q.first_sent_at is not null and q.media_url_expires_at <= now() then
    raise exception 'postonce_tiktok_media_expired';
  end if;
  -- FOR SHARE: an account change waits for this send to commit, and vice versa.
  select true into v_conn_ok from public.postonce_tiktok_connections c
   where c.id = q.connection_id and c.status = 'connected'
     and c.postonce_account_id = q.postonce_account_id
   for share;
  if v_conn_ok is null then raise exception 'postonce_tiktok_connection_unavailable'; end if;
  update public.postonce_tiktok_publish_queue x
     set first_sent_at = coalesce(x.first_sent_at, now()), send_count = x.send_count + 1
   where x.id = q.id;
  return query select q.idempotency_key, q.postonce_account_id;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Queue guard (0096 logic + "0097" lines)
-- ---------------------------------------------------------------------------
create or replace function public.postonce_tiktok_queue_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'published' then raise exception 'postonce_tiktok_already_published'; end if;
    -- 0097: a possibly-delivered, unfinished send keeps its row, including
    -- when a draft or account delete cascades here.
    if public.postonce_send_in_flight(old.status, old.first_sent_at) then
      raise exception 'postonce_tiktok_send_in_flight';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.connection_id is not null and not exists (
      select 1 from public.postonce_tiktok_connections c
       where c.id = new.connection_id and c.owner_user_id = new.owner_user_id) then
      raise exception 'postonce_connection_owner_mismatch';
    end if;
    -- 0096: nothing is born published or with provider evidence.
    if new.status = 'published' or new.publish_evidence is not null
      or new.postonce_target_status is not null or new.postonce_target_account_id is not null then
      raise exception 'postonce_tiktok_publication_unproven';
    end if;
    -- 0097: media is bound only by a claim holder (bind_postonce_tiktok_media).
    if new.media_storage_path is not null or new.media_bound_claim_token is not null then
      raise exception 'postonce_tiktok_media_bound_at_insert';
    end if;
    return new;
  end if;
  if new.owner_user_id is distinct from old.owner_user_id
    or new.draft_id is distinct from old.draft_id
    or new.approved_content_version is distinct from old.approved_content_version
    or new.idempotency_key is distinct from old.idempotency_key
    or (new.connection_id is distinct from old.connection_id and new.connection_id is not null) then
    raise exception 'postonce_tiktok_identity_immutable';
  end if;
  -- Account and consent may be re-bound only while PostOnce has never been contacted.
  if old.first_sent_at is not null and (
    new.postonce_account_id is distinct from old.postonce_account_id
    or new.consent_fingerprint is distinct from old.consent_fingerprint) then
    raise exception 'postonce_tiktok_consent_immutable_after_send';
  end if;
  -- 0097: everything the create-post body is built from is frozen too.
  if old.first_sent_at is not null and (
    new.title is distinct from old.title
    or new.privacy_level is distinct from old.privacy_level
    or new.disable_comment is distinct from old.disable_comment
    or new.disable_duet is distinct from old.disable_duet
    or new.disable_stitch is distinct from old.disable_stitch
    or new.brand_content_toggle is distinct from old.brand_content_toggle
    or new.brand_organic_toggle is distinct from old.brand_organic_toggle
    or new.is_aigc is distinct from old.is_aigc
    or new.media_storage_path is distinct from old.media_storage_path
    or new.media_byte_size is distinct from old.media_byte_size
    or new.media_url_expires_at is distinct from old.media_url_expires_at
    or new.media_bound_at is distinct from old.media_bound_at
    or new.media_bound_claim_token is distinct from old.media_bound_claim_token) then
    raise exception 'postonce_tiktok_request_immutable_after_send';
  end if;
  if old.first_sent_at is not null and new.first_sent_at is distinct from old.first_sent_at then
    raise exception 'postonce_tiktok_send_marker_immutable';
  end if;
  if old.postonce_post_id is not null and new.postonce_post_id is distinct from old.postonce_post_id then
    raise exception 'postonce_tiktok_post_id_immutable';
  end if;
  -- 0096: a published row keeps its proof; a TikTok reference may be added
  -- once (null -> value) and never replaced.
  if old.status = 'published' and (
    new.status <> 'published'
    or new.published_at is distinct from old.published_at
    or new.publish_evidence is distinct from old.publish_evidence
    or new.postonce_target_status is distinct from old.postonce_target_status
    or new.postonce_target_account_id is distinct from old.postonce_target_account_id
    or (old.platform_post_ref is not null and new.platform_post_ref is distinct from old.platform_post_ref)
    or (old.platform_post_url is not null and new.platform_post_url is distinct from old.platform_post_url)
    or (old.platform_ref_recorded_at is not null and new.platform_ref_recorded_at is distinct from old.platform_ref_recorded_at)) then
    raise exception 'postonce_tiktok_already_published';
  end if;
  -- 0096: publication is proven only by OUR target's reviewed 'published'
  -- status, reported for the exact consented account, after PostOnce accepted.
  if new.status = 'published' and old.status <> 'published' and (
    old.status <> 'provider_processing'
    or new.publish_evidence is distinct from 'target_published'
    or public.postonce_target_status_meaning(new.postonce_target_status) <> 'published'
    or new.postonce_target_account_id is distinct from old.postonce_account_id) then
    raise exception 'postonce_tiktok_publication_unproven';
  end if;
  -- A row PostOnce may have received can never return to a pre-send state.
  if old.first_sent_at is not null and new.status in (
    'scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'cancelled') then
    raise exception 'postonce_tiktok_already_sent';
  end if;
  -- An unresolved send closes only on provider evidence or an operator check.
  if old.status = 'unresolved' and new.status not in ('unresolved', 'provider_processing', 'failed') then
    raise exception 'postonce_tiktok_unresolved_transition';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 5. The referenced asset row stays while PostOnce may still need the video
-- ---------------------------------------------------------------------------
create or replace function public.postonce_tiktok_asset_in_use_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE'
    and new.owner_user_id is not distinct from old.owner_user_id
    and new.draft_id is not distinct from old.draft_id
    and new.storage_path is not distinct from old.storage_path
    and new.byte_size is not distinct from old.byte_size
    and new.mime_type is not distinct from old.mime_type
    and new.status is not distinct from old.status then
    return new;
  end if;
  if exists (select 1 from public.postonce_tiktok_publish_queue q
              where q.owner_user_id = old.owner_user_id
                and (q.media_storage_path = old.storage_path or q.draft_id = old.draft_id)
                and public.postonce_send_in_flight(q.status, q.first_sent_at)) then
    raise exception 'postonce_tiktok_media_in_use';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

drop trigger if exists post_draft_assets_postonce_in_use on public.post_draft_assets;
create trigger post_draft_assets_postonce_in_use
  before update or delete on public.post_draft_assets
  for each row execute function public.postonce_tiktok_asset_in_use_guard();

-- The stored URL follows its queue row: set only while PostOnce has never
-- been contacted, frozen after a possible send, and removed only together
-- with a deletable queue row (the cascade runs after that row is gone).
create or replace function public.postonce_tiktok_media_urls_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue;
begin
  select * into q from public.postonce_tiktok_publish_queue x
   where x.id = case when tg_op = 'DELETE' then old.queue_id else new.queue_id end;
  if tg_op = 'DELETE' then
    if q.id is not null and q.first_sent_at is not null then
      raise exception 'postonce_tiktok_request_immutable_after_send';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.queue_id is distinct from old.queue_id
    or new.owner_user_id is distinct from old.owner_user_id) then
    raise exception 'postonce_tiktok_identity_immutable';
  end if;
  if q.id is null or q.owner_user_id is distinct from new.owner_user_id then
    raise exception 'postonce_tiktok_media_binding_orphan';
  end if;
  if q.first_sent_at is not null then
    raise exception 'postonce_tiktok_request_immutable_after_send';
  end if;
  return new;
end $$;

drop trigger if exists postonce_tiktok_media_urls_guard on public.postonce_tiktok_media_urls;
create trigger postonce_tiktok_media_urls_guard
  before insert or update or delete on public.postonce_tiktok_media_urls
  for each row execute function public.postonce_tiktok_media_urls_guard();

-- ---------------------------------------------------------------------------
-- 6. Privileges (the new columns are deliberately NOT granted to authenticated)
-- ---------------------------------------------------------------------------
revoke all on function public.postonce_valid_media_path(text) from public, anon, authenticated;
revoke all on function public.postonce_media_url_matches(text, text) from public, anon, authenticated;
revoke all on function public.postonce_send_in_flight(text, timestamptz) from public, anon, authenticated;
revoke all on function public.bind_postonce_tiktok_media(uuid, uuid, uuid, text, bigint, text, timestamptz) from public, anon, authenticated;
revoke all on function public.postonce_tiktok_asset_in_use_guard() from public, anon, authenticated;
revoke all on function public.postonce_tiktok_media_urls_guard() from public, anon, authenticated;
revoke all on function public.postonce_stored_media_url(public.postonce_tiktok_publish_queue) from public, anon, authenticated, service_role;
revoke all on function public.read_postonce_tiktok_media_binding(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.bind_postonce_tiktok_media(uuid, uuid, uuid, text, bigint, text, timestamptz) to service_role;
grant execute on function public.read_postonce_tiktok_media_binding(uuid, uuid, uuid) to service_role;
-- The queue's binding-shape CHECK runs with the privileges of whoever writes
-- the row (the service role's direct worker updates), so it must call this.
-- (The URL table is written only by the definer function above.)
grant execute on function public.postonce_valid_media_path(text) to service_role;

commit;
