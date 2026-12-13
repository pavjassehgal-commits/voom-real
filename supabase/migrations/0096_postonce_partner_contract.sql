-- 0096: PostOnce Partner API contract (confirmed by PostOnce, 2026-12-10).
--
-- LOCAL ONLY until separately approved. Builds on 0095 (already on staging)
-- without editing it. Still INACTIVE: no real sender exists, nothing here
-- calls the network, schedules a job or registers a webhook.
--
-- What PostOnce confirmed, and what this migration does with it:
--
--   1. Proof of publication is the status of OUR TikTok TARGET, not the
--      overall post. A target status of 'published' means TikTok finished
--      publishing, including private (SELF_ONLY) posts, which never get a
--      platform post id or URL. The overall post statuses ('published',
--      'partial', ...) are stored for diagnostics only and prove nothing.
--      A target counts only if it is the exact PostOnce account the owner
--      consented to for this row (checked in the function AND by a table
--      constraint).
--   2. Target status vocabulary, reviewed here and nowhere else:
--        pending, scheduled, processing, submitted  -> still processing
--        published                                  -> published
--        failed / skipped / cancelled               -> failed (distinct codes)
--      'submitted' means handed to TikTok, NOT published. Any other value is
--      stored verbatim (bounded) and changes nothing.
--      public.postonce_status_semantics stays EMPTY and the 0095
--      overall-status outcome function can no longer publish anything.
--   3. Public posts may receive their TikTok post id/URL up to ~24h after
--      publication: attach once, validated; never replaced by a different one.
--   4. Idempotency keys are retained by PostOnce for at least 24 hours. A
--      possibly-delivered send is retried with its key only within 20 hours of
--      first_sent_at (set by the database immediately BEFORE the first
--      create-post call), measured on the DATABASE clock so no caller can
--      stretch it. After that it becomes 'unresolved': never retried, never
--      assumed failed.
--   5. Signed webhook deliveries are de-duplicated by PostOnce-Event-Id in a
--      service-only table that stores ids and outcomes, never payloads. Each
--      processing lease has an unpredictable token; only the current holder
--      can finish an event, and owner binding is strict per tenant.
--
-- Everything else in 0095 (leases, approval-version and consent checks,
-- account binding, cancellation, Pause all, cross-provider exclusivity, the
-- direct TikTok path) is unchanged; the four functions redefined below keep
-- their 0095 logic and add only the window / proof rules marked "0096".
--
-- Rollback: supabase/rollbacks/0096_postonce_partner_contract.sql (restores
-- the exact 0095 definitions; refuses if a row carries 0096-only evidence).

begin;

lock table public.postonce_tiktok_publish_queue in share row exclusive mode;

-- ---------------------------------------------------------------------------
-- 1. Reviewed vocabulary and the retry window
-- ---------------------------------------------------------------------------
create or replace function public.postonce_target_status_meaning(p_status text)
returns text language sql immutable set search_path = '' as $$
  select case p_status
    when 'published' then 'published'
    when 'failed' then 'failed'
    when 'skipped' then 'failed'
    when 'cancelled' then 'failed'
    when 'pending' then 'pending'
    when 'scheduled' then 'pending'
    when 'processing' then 'pending'
    when 'submitted' then 'pending'
    else 'unknown' end
$$;

create or replace function public.postonce_target_failure_code(p_status text)
returns text language sql immutable set search_path = '' as $$
  select case p_status
    when 'failed' then 'provider_failed'
    when 'skipped' then 'provider_skipped'
    when 'cancelled' then 'provider_cancelled'
    else null end
$$;

-- PostOnce retains idempotency keys for at least 24 hours; 20 leaves a margin
-- for a request that leaves VOOM just before the window closes.
create or replace function public.postonce_retry_window()
returns interval language sql immutable set search_path = '' as $$
  select interval '20 hours'
$$;

create or replace function public.postonce_valid_platform_post_id(p_id text)
returns boolean language sql immutable set search_path = '' as $$
  select p_id is not null and p_id ~ '^[A-Za-z0-9_.:-]{1,128}$'
$$;

create or replace function public.postonce_valid_platform_post_url(p_url text)
returns boolean language sql immutable set search_path = '' as $$
  select p_url is not null and char_length(p_url) <= 500
     and p_url ~ '^https://([a-z0-9-]+\.)*tiktok\.com/[!-~]*$'
$$;

-- ---------------------------------------------------------------------------
-- 2. Queue: target evidence columns and the new proof rule
-- ---------------------------------------------------------------------------
alter table public.postonce_tiktok_publish_queue
  add column if not exists postonce_target_account_id text
    check (postonce_target_account_id is null or (char_length(postonce_target_account_id) between 1 and 100
      and postonce_target_account_id ~ '^[A-Za-z0-9_-]+$')),
  add column if not exists postonce_target_status text
    check (postonce_target_status is null or postonce_target_status ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  add column if not exists publish_evidence text
    check (publish_evidence is null or publish_evidence = 'target_published'),
  add column if not exists platform_post_url text
    check (platform_post_url is null or public.postonce_valid_platform_post_url(platform_post_url)),
  add column if not exists platform_ref_recorded_at timestamptz;

-- 0095 demanded a platform reference, which private posts never get.
alter table public.postonce_tiktok_publish_queue
  drop constraint if exists postonce_tiktok_queue_published_is_real;
alter table public.postonce_tiktok_publish_queue
  add constraint postonce_tiktok_queue_published_is_target_proven check (status <> 'published' or (
    postonce_post_id is not null and published_at is not null and first_sent_at is not null
    and publish_evidence = 'target_published' and postonce_target_status = 'published'
    and postonce_target_account_id = postonce_account_id)),
  add constraint postonce_tiktok_queue_evidence_requires_published
    check (publish_evidence is null or status = 'published'),
  add constraint postonce_tiktok_queue_target_requires_post_id
    check ((postonce_target_account_id is null and postonce_target_status is null) or postonce_post_id is not null),
  add constraint postonce_tiktok_queue_platform_ref_valid
    check (platform_post_ref is null or public.postonce_valid_platform_post_id(platform_post_ref)),
  add constraint postonce_tiktok_queue_platform_ref_requires_published
    check ((platform_post_ref is null and platform_post_url is null) or status = 'published'),
  add constraint postonce_tiktok_queue_platform_ref_time
    check ((platform_ref_recorded_at is null) = (platform_post_ref is null and platform_post_url is null));

-- Identity, proven facts and the new proof rule (0095 logic + "0096" lines).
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

-- ---------------------------------------------------------------------------
-- 3. Worker lifecycle: the 20-hour retry window (0095 logic + "0096" lines)
-- ---------------------------------------------------------------------------
create or replace function public.claim_due_postonce_tiktok_jobs(
  p_limit integer default 5, p_now timestamptz default now(),
  p_max_attempts integer default 5, p_stale_after interval default interval '15 minutes'
) returns setof public.postonce_tiktok_publish_queue
language plpgsql security definer set search_path = '' as $$
begin
  -- 0096: past PostOnce's idempotency guarantee a retry could duplicate the
  -- post. Stop, never assume failure. Database clock, not p_now.
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null,
         failure_code = 'retry_window_expired'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.first_sent_at is not null
                     and x.first_sent_at <= now() - public.postonce_retry_window()
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                   for update skip locked);
  -- Retry budget spent on a possibly-delivered send: stop, never assume failure.
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null,
         failure_code = 'retry_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.attempts >= p_max_attempts and x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                   for update skip locked);
  -- A possibly-delivered send whose consented account is no longer the
  -- connection's (account replaced or connection deleted while in flight):
  -- never replayed to anyone, never assumed failed.
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null,
         failure_code = 'account_changed_after_send'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                     and not exists (select 1 from public.postonce_tiktok_connections c
                                      where c.id = x.connection_id
                                        and c.postonce_account_id = x.postonce_account_id)
                   for update skip locked);
  -- A stale claim that never sent: safe to fail.
  update public.postonce_tiktok_publish_queue q
     set status = 'failed', claimed_at = null, claim_token = null, failure_code = 'claim_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.attempts >= p_max_attempts and x.first_sent_at is null
                     and x.status = 'sending' and x.claimed_at < p_now - p_stale_after
                   for update skip locked);
  return query
  with due as (
    select q.id from public.postonce_tiktok_publish_queue q
      join public.postonce_tiktok_connections c
        on c.id = q.connection_id and c.status = 'connected'
       and c.postonce_account_id = q.postonce_account_id
     where q.attempts < p_max_attempts and (
        (q.status in ('scheduled', 'waiting_for_media') and q.scheduled_at <= p_now and q.first_sent_at is null)
        or q.status = 'send_uncertain'
        or (q.status = 'sending' and q.claimed_at < p_now - p_stale_after))
       -- 0096: a sent row is retried only inside the window.
       and (q.first_sent_at is null or q.first_sent_at > now() - public.postonce_retry_window())
     order by q.scheduled_at
     limit greatest(coalesce(p_limit, 5), 1)
     for update of q skip locked)
  update public.postonce_tiktok_publish_queue q
     set status = 'sending', claimed_at = p_now, last_attempt_at = p_now,
         attempts = q.attempts + 1, claim_token = gen_random_uuid()
    from due where q.id = due.id
  returning q.*;
end $$;

-- Persist-before-send gate (0095 logic + the "0096" window check: the final
-- enforcement point, even for a worker that already holds a lease).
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

-- Uncertain outcome (0095 logic + "0096": past the window it is unresolved).
create or replace function public.record_postonce_tiktok_send_uncertain(
  p_id uuid, p_owner uuid, p_claim_token uuid, p_failure_code text
) returns text language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; d public.mara_drafts; v_next text;
begin
  select * into q from public.postonce_tiktok_publish_queue
    where id = p_id and owner_user_id = p_owner for update;
  if q.id is null or q.status <> 'sending' or q.claim_token is distinct from p_claim_token
    or q.first_sent_at is null then
    return null;
  end if;
  select * into d from public.mara_drafts where id = q.draft_id and owner_user_id = p_owner;
  v_next := case when d.id is not null and d.status = 'approved'
      and d.approved_content_version = q.approved_content_version
      and d.content_version = q.approved_content_version
      and d.content_meta#>>'{tiktokPost,fingerprint}' is not distinct from q.consent_fingerprint
      and d.content_meta#>>'{tiktokPost,creatorOpenId}' is not distinct from ('postonce:' || q.postonce_account_id)
      and exists (select 1 from public.postonce_tiktok_connections c
                   where c.id = q.connection_id and c.postonce_account_id = q.postonce_account_id)
    then 'send_uncertain' else 'unresolved' end;
  update public.postonce_tiktok_publish_queue
     set status = case when v_next = 'send_uncertain'
                        and q.first_sent_at <= now() - public.postonce_retry_window()
                       then 'unresolved' else v_next end,
         claimed_at = null, claim_token = null,
         failure_code = case
           when v_next = 'unresolved' then 'approval_changed_after_send'
           when q.first_sent_at <= now() - public.postonce_retry_window() then 'retry_window_expired'
           else p_failure_code end
   where id = q.id;
  return (select status from public.postonce_tiktok_publish_queue where id = q.id);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Provider evidence for OUR target, and late TikTok references
-- ---------------------------------------------------------------------------
-- Applies one status read for the TikTok target of an accepted post (from a
-- GET of the post or a verified webhook followed by that GET). The caller
-- passes the target it found for this row's account; a target for any other
-- account is refused outright. Raw values are stored bounded and verbatim.
create or replace function public.record_postonce_tiktok_target_outcome(
  p_id uuid, p_owner uuid, p_post_id text, p_target_account_id text, p_target_status text,
  p_post_status text default null, p_platform_post_id text default null,
  p_platform_post_url text default null, p_failure_code text default null
) returns text language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue;
  v_target text := public.postonce_bounded_raw(p_target_status);
  v_post text := public.postonce_bounded_raw(p_post_status);
  v_ref text := case when public.postonce_valid_platform_post_id(p_platform_post_id) then p_platform_post_id end;
  v_url text := case when public.postonce_valid_platform_post_url(p_platform_post_url) then p_platform_post_url end;
  v_meaning text;
begin
  select * into q from public.postonce_tiktok_publish_queue
    where id = p_id and owner_user_id = p_owner for update;
  if q.id is null then raise exception 'postonce_tiktok_row_not_found'; end if;
  if q.postonce_post_id is null or q.postonce_post_id is distinct from p_post_id then
    raise exception 'postonce_tiktok_post_id_mismatch';
  end if;
  if p_target_account_id is null or p_target_account_id is distinct from q.postonce_account_id then
    raise exception 'postonce_tiktok_target_account_mismatch';
  end if;
  if q.status = 'published' then
    -- Already proven: only a late reference may be added (never replaced).
    if v_ref is not null or v_url is not null then
      perform public.attach_postonce_tiktok_platform_ref(p_id, p_owner, p_post_id, p_target_account_id, v_ref, v_url);
    end if;
    return 'published';
  end if;
  if q.status <> 'provider_processing' then return q.status; end if;
  v_meaning := public.postonce_target_status_meaning(v_target);
  if v_meaning = 'published' then
    update public.postonce_tiktok_publish_queue set status = 'published',
      publish_evidence = 'target_published', postonce_target_status = v_target,
      postonce_target_account_id = p_target_account_id,
      postonce_raw_status = coalesce(v_post, postonce_raw_status),
      platform_post_ref = v_ref, platform_post_url = v_url,
      platform_ref_recorded_at = case when v_ref is not null or v_url is not null then now() end,
      published_at = now(), last_provider_check_at = now(), failure_code = null
    where id = q.id;
    return 'published';
  elsif v_meaning = 'failed' then
    update public.postonce_tiktok_publish_queue set status = 'failed',
      postonce_target_status = v_target, postonce_target_account_id = p_target_account_id,
      postonce_raw_status = coalesce(v_post, postonce_raw_status),
      failure_code = coalesce(case when p_failure_code ~ '^[a-z][a-z0-9_]{0,63}$' then p_failure_code end,
                              public.postonce_target_failure_code(v_target)),
      last_provider_check_at = now()
    where id = q.id;
    return 'failed';
  end if;
  -- Still processing, or a status nobody reviewed: record it, conclude nothing.
  update public.postonce_tiktok_publish_queue set
    postonce_target_status = coalesce(v_target, postonce_target_status),
    postonce_target_account_id = p_target_account_id,
    postonce_raw_status = coalesce(v_post, postonce_raw_status),
    last_provider_check_at = now()
  where id = q.id;
  return 'provider_processing';
end $$;

-- Attaches a TikTok post id and/or URL to a PUBLISHED row, once. The same
-- value again is a no-op; a different value is a conflict and changes nothing.
create or replace function public.attach_postonce_tiktok_platform_ref(
  p_id uuid, p_owner uuid, p_post_id text, p_target_account_id text,
  p_platform_post_id text, p_platform_post_url text
) returns text language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue;
begin
  if p_platform_post_id is null and p_platform_post_url is null then
    raise exception 'postonce_tiktok_platform_ref_invalid';
  end if;
  if (p_platform_post_id is not null and not public.postonce_valid_platform_post_id(p_platform_post_id))
    or (p_platform_post_url is not null and not public.postonce_valid_platform_post_url(p_platform_post_url)) then
    raise exception 'postonce_tiktok_platform_ref_invalid';
  end if;
  select * into q from public.postonce_tiktok_publish_queue
    where id = p_id and owner_user_id = p_owner for update;
  if q.id is null then raise exception 'postonce_tiktok_row_not_found'; end if;
  if q.postonce_post_id is distinct from p_post_id then raise exception 'postonce_tiktok_post_id_mismatch'; end if;
  if p_target_account_id is distinct from q.postonce_account_id then
    raise exception 'postonce_tiktok_target_account_mismatch';
  end if;
  if q.status <> 'published' then raise exception 'postonce_tiktok_not_published'; end if;
  if p_target_account_id is distinct from q.postonce_target_account_id then
    raise exception 'postonce_tiktok_target_account_mismatch';
  end if;
  if (p_platform_post_id is not null and q.platform_post_ref is not null and q.platform_post_ref <> p_platform_post_id)
    or (p_platform_post_url is not null and q.platform_post_url is not null and q.platform_post_url <> p_platform_post_url) then
    raise exception 'postonce_tiktok_platform_ref_conflict';
  end if;
  if (p_platform_post_id is null or q.platform_post_ref is not null)
    and (p_platform_post_url is null or q.platform_post_url is not null) then
    return 'unchanged';
  end if;
  update public.postonce_tiktok_publish_queue set
    platform_post_ref = coalesce(platform_post_ref, p_platform_post_id),
    platform_post_url = coalesce(platform_post_url, p_platform_post_url),
    platform_ref_recorded_at = coalesce(platform_ref_recorded_at, now())
  where id = q.id;
  return 'attached';
end $$;

-- The 0095 overall-status outcome path cannot prove anything any more (the
-- guard above refuses it); it is withdrawn from the service role so only the
-- target-scoped function above records outcomes.
revoke execute on function public.record_postonce_tiktok_outcome(uuid, uuid, text, text, text, text) from service_role;

-- ---------------------------------------------------------------------------
-- 5. Webhook delivery de-duplication (service-only; ids, never payloads)
-- ---------------------------------------------------------------------------
-- PostOnce retries a delivery for about 21 hours under the same event id.
-- A row is claimed by one processor at a time under an unpredictable lease
-- token. If processing fails the row stays unfinished and a later delivery may
-- re-claim it after a short lease, receiving a NEW token; the old token is
-- dead, so a slow worker whose lease was taken over can never finish (or
-- record a different outcome for) the event. Only these functions write the
-- table: direct writes are revoked even from the service role.
create table if not exists public.postonce_webhook_events (
  event_id text primary key check (event_id ~ '^[A-Za-z0-9_.:-]{1,200}$'),
  event_type text not null check (event_type ~ '^[a-z][a-z0-9_.]{0,63}$'),
  signed_at timestamptz not null,
  received_at timestamptz not null default now(),
  claimed_at timestamptz not null default now(),
  -- Current lease; cleared when the event is finished.
  claim_token uuid default gen_random_uuid(),
  attempts integer not null default 1 check (attempts between 1 and 100),
  -- Bound only after the event's post/account is matched to this owner.
  owner_user_id uuid references auth.users (id) on delete set null,
  postonce_post_id text check (postonce_post_id is null or postonce_post_id ~ '^[!-~]{1,200}$'),
  postonce_account_id text check (postonce_account_id is null or (char_length(postonce_account_id) between 1 and 100
    and postonce_account_id ~ '^[A-Za-z0-9_-]+$')),
  processed_at timestamptz,
  outcome text check (outcome is null or outcome ~ '^[a-z][a-z0-9_]{0,63}$'),
  check ((processed_at is null) = (outcome is null)),
  check ((processed_at is null) = (claim_token is not null))
);
create index if not exists postonce_webhook_events_received_idx on public.postonce_webhook_events (received_at);
create index if not exists postonce_webhook_events_owner_idx
  on public.postonce_webhook_events (owner_user_id) where owner_user_id is not null;
alter table public.postonce_webhook_events enable row level security;
revoke all on table public.postonce_webhook_events from public, anon, authenticated;
revoke insert, update, delete, truncate on table public.postonce_webhook_events from service_role;

-- Call AFTER the signature and its 5-minute tolerance have been verified.
-- result 'new' or 'retry': process it, holding lease_token;
-- 'duplicate' (already processed) or 'in_progress' (another lease is live):
-- do nothing (lease_token is null). The signed time is re-checked here as
-- defense in depth.
create or replace function public.claim_postonce_webhook_event(
  p_event_id text, p_event_type text, p_signed_at timestamptz, p_lease interval default interval '2 minutes'
) returns table (result text, lease_token uuid)
language plpgsql security definer set search_path = '' as $$
declare e public.postonce_webhook_events; v_token uuid;
begin
  if p_event_id is null or p_event_id !~ '^[A-Za-z0-9_.:-]{1,200}$'
    or p_event_type is null or p_event_type !~ '^[a-z][a-z0-9_.]{0,63}$' then
    raise exception 'postonce_webhook_event_invalid';
  end if;
  if p_signed_at is null or p_signed_at < now() - interval '5 minutes' or p_signed_at > now() + interval '5 minutes' then
    raise exception 'postonce_webhook_signature_stale';
  end if;
  if p_lease is null or p_lease < interval '30 seconds' or p_lease > interval '15 minutes' then
    raise exception 'postonce_webhook_lease_invalid';
  end if;
  insert into public.postonce_webhook_events as w (event_id, event_type, signed_at, claim_token)
    values (p_event_id, p_event_type, p_signed_at, gen_random_uuid())
    on conflict (event_id) do nothing
    returning w.claim_token into v_token;
  if v_token is not null then return query select 'new'::text, v_token; return; end if;
  select * into e from public.postonce_webhook_events w where w.event_id = p_event_id for update;
  if e.event_type is distinct from p_event_type then raise exception 'postonce_webhook_event_type_mismatch'; end if;
  if e.processed_at is not null then return query select 'duplicate'::text, null::uuid; return; end if;
  if e.claimed_at > now() - p_lease or e.attempts >= 100 then
    return query select 'in_progress'::text, null::uuid; return;
  end if;
  v_token := gen_random_uuid();
  update public.postonce_webhook_events w
     set claimed_at = now(), attempts = w.attempts + 1, signed_at = p_signed_at, claim_token = v_token
   where w.event_id = p_event_id;
  return query select 'retry'::text, v_token;
end $$;

-- Marks a claimed event processed, once, by the CURRENT lease holder only.
-- A stale token (lease taken over) or an already-processed event is refused,
-- so duplicate deliveries can never record two outcomes.
-- Tenant binding is strict:
--   * a post id and an account id given together must be the SAME queue row
--     (that post was sent to that account), never two tenants' identifiers;
--   * an owner is bound only if every identifier given belongs to that owner,
--     and at least one identifier is given; an account-only event binds only
--     to the account's one current (non-disconnected) owner, never a former
--     or ambiguous one.
create or replace function public.finish_postonce_webhook_event(
  p_event_id text, p_lease_token uuid, p_outcome text, p_owner uuid default null,
  p_post_id text default null, p_account_id text default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare e public.postonce_webhook_events;
begin
  if p_outcome is null or p_outcome !~ '^[a-z][a-z0-9_]{0,63}$' then raise exception 'postonce_webhook_outcome_invalid'; end if;
  if (p_post_id is not null and p_post_id !~ '^[!-~]{1,200}$')
    or (p_account_id is not null and p_account_id !~ '^[A-Za-z0-9_-]{1,100}$') then
    raise exception 'postonce_webhook_reference_invalid';
  end if;
  select * into e from public.postonce_webhook_events where event_id = p_event_id for update;
  if e.event_id is null then raise exception 'postonce_webhook_event_not_found'; end if;
  if e.processed_at is not null then raise exception 'postonce_webhook_already_processed'; end if;
  if p_lease_token is null or e.claim_token is distinct from p_lease_token then
    raise exception 'postonce_webhook_claim_stale';
  end if;
  if p_post_id is not null and p_account_id is not null and not exists (
    select 1 from public.postonce_tiktok_publish_queue q
     where q.postonce_post_id = p_post_id and q.postonce_account_id = p_account_id) then
    raise exception 'postonce_webhook_owner_mismatch';
  end if;
  if p_owner is not null and (
    (p_post_id is null and p_account_id is null)
    or (p_post_id is not null and not exists (
          select 1 from public.postonce_tiktok_publish_queue q
           where q.owner_user_id = p_owner and q.postonce_post_id = p_post_id))
    -- Account-only: the account's single CURRENT (non-disconnected) owner.
    -- Ambiguity (no live connection, or more than one) refuses attribution.
    or (p_post_id is null and p_account_id is not null and (
          (select count(*) from public.postonce_tiktok_connections c
            where c.postonce_account_id = p_account_id and c.status <> 'disconnected') <> 1
          or not exists (
          select 1 from public.postonce_tiktok_connections c
           where c.owner_user_id = p_owner and c.postonce_account_id = p_account_id
             and c.status <> 'disconnected')))) then
    raise exception 'postonce_webhook_owner_mismatch';
  end if;
  update public.postonce_webhook_events set
    processed_at = now(), outcome = p_outcome, claim_token = null, owner_user_id = p_owner,
    postonce_post_id = p_post_id, postonce_account_id = p_account_id
  where event_id = e.event_id;
  return true;
end $$;

-- Retention: de-duplication must outlive PostOnce's ~21-hour retry period, so
-- nothing younger than 2 days is ever pruned. Not scheduled anywhere.
create or replace function public.prune_postonce_webhook_events(
  p_older_than interval default interval '30 days', p_limit integer default 1000
) returns integer language plpgsql security definer set search_path = '' as $$
declare v_deleted integer;
begin
  if p_older_than is null or p_older_than < interval '2 days' then
    raise exception 'postonce_webhook_retention_too_short';
  end if;
  delete from public.postonce_webhook_events
   where event_id in (select event_id from public.postonce_webhook_events
                       where received_at < now() - p_older_than
                       order by received_at
                       limit least(greatest(coalesce(p_limit, 1000), 1), 10000));
  get diagnostics v_deleted = row_count;
  return v_deleted;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Privileges: every new function is service_role only
-- ---------------------------------------------------------------------------
revoke all on function public.postonce_target_status_meaning(text) from public, anon, authenticated;
revoke all on function public.postonce_target_failure_code(text) from public, anon, authenticated;
revoke all on function public.postonce_retry_window() from public, anon, authenticated;
revoke all on function public.postonce_valid_platform_post_id(text) from public, anon, authenticated;
revoke all on function public.postonce_valid_platform_post_url(text) from public, anon, authenticated;
revoke all on function public.record_postonce_tiktok_target_outcome(uuid, uuid, text, text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.attach_postonce_tiktok_platform_ref(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.claim_postonce_webhook_event(text, text, timestamptz, interval) from public, anon, authenticated;
revoke all on function public.finish_postonce_webhook_event(text, uuid, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.prune_postonce_webhook_events(interval, integer) from public, anon, authenticated;
grant execute on function public.record_postonce_tiktok_target_outcome(uuid, uuid, text, text, text, text, text, text, text) to service_role;
grant execute on function public.attach_postonce_tiktok_platform_ref(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.claim_postonce_webhook_event(text, text, timestamptz, interval) to service_role;
grant execute on function public.finish_postonce_webhook_event(text, uuid, text, uuid, text, text) to service_role;
grant execute on function public.prune_postonce_webhook_events(interval, integer) to service_role;

commit;
