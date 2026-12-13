-- 0097 rollback: restores the exact 0096 objects. REVERT THE DEPENDENT
-- APPLICATION FIRST (the worker's media binding calls 0097).
--
-- One transaction (psql -v ON_ERROR_STOP=1). Nothing PostOnce may have
-- received is reopened for another send:
--   - The stored media URL is what makes a retry byte-identical. Once it is
--     dropped, a retry could only carry a different body. So BEFORE the
--     columns are dropped, every possibly-delivered row the 0096 worker could
--     retry (send_uncertain, or sending with a first-send time, stale or live
--     lease) becomes 'unresolved' with 'rollback_retry_disabled': never
--     retried, never assumed failed. Late accepted evidence still moves such
--     a row to provider_processing; provider_processing and published rows
--     are untouched and are only ever read, never re-sent.
--   - A never-sent row loses only its binding; under 0096 it is gated as
--     before (and the 0096 application's sender refuses without media).
--   - 'unresolved' rows keep blocking a new row for the same draft (0095
--     one-live-row index), so the same approved version cannot be re-queued.
-- After rollback the in-flight delete protection and the asset guard are
-- gone (0096 behaviour): do not delete drafts with unresolved rows until they
-- are resolved.
--
-- REFUSES (raises, changes nothing) while any worker may hold an active
-- sending lease: status 'sending' with a claim token, claimed within the last
-- hour (4x the worker's default 15-minute lease window, so a longer configured
-- window is still covered). A live worker may be
-- between the gate and PostOnce's answer; rolling back under it would discard
-- the post id it is about to record. Stop the worker schedule, wait for the
-- leases to finish or go stale, then run this again.

begin;
lock table public.postonce_tiktok_publish_queue in exclusive mode;
lock table public.post_draft_assets in share row exclusive mode;

do $$
begin
  if exists (select 1 from public.postonce_tiktok_publish_queue
              where status = 'sending' and claim_token is not null
                and claimed_at > now() - interval '1 hour') then
    raise exception 'postonce_rollback_refused_active_lease';
  end if;
end $$;

-- Disable every retry the 0096 worker could make of a possibly-delivered send.
update public.postonce_tiktok_publish_queue
   set status = 'unresolved', claimed_at = null, claim_token = null,
       failure_code = 'rollback_retry_disabled'
 where first_sent_at is not null and status in ('send_uncertain', 'sending');

drop trigger if exists post_draft_assets_postonce_in_use on public.post_draft_assets;
drop function if exists public.postonce_tiktok_asset_in_use_guard();
drop function if exists public.bind_postonce_tiktok_media(uuid, uuid, uuid, text, bigint, text, timestamptz);
drop function if exists public.read_postonce_tiktok_media_binding(uuid, uuid, uuid);

-- Exact 0096 definitions (extracted verbatim from 0096_postonce_partner_contract.sql).
create or replace function public.postonce_tiktok_queue_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'published' then raise exception 'postonce_tiktok_already_published'; end if;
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

create or replace function public.begin_postonce_tiktok_send(p_id uuid, p_owner uuid, p_claim_token uuid)
returns table (idempotency_key text, postonce_account_id text)
language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; d public.mara_drafts; v_conn_ok boolean;
begin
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

drop function if exists public.postonce_stored_media_url(public.postonce_tiktok_publish_queue);
drop table if exists public.postonce_tiktok_media_urls;
drop function if exists public.postonce_tiktok_media_urls_guard();
drop index if exists public.postonce_tiktok_queue_media_path_idx;
alter table public.postonce_tiktok_publish_queue
  drop constraint if exists postonce_tiktok_queue_media_binding_whole,
  drop constraint if exists postonce_tiktok_queue_media_binding_shape;
alter table public.postonce_tiktok_publish_queue
  drop column if exists media_storage_path,
  drop column if exists media_byte_size,
  drop column if exists media_url_expires_at,
  drop column if exists media_bound_at,
  drop column if exists media_bound_claim_token;
drop function if exists public.postonce_send_in_flight(text, timestamptz);
drop function if exists public.postonce_media_url_matches(text, text);
drop function if exists public.postonce_valid_media_path(text);

commit;
