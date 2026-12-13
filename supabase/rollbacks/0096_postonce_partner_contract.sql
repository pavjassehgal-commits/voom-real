-- 0096 rollback: restores the exact 0095 objects. REVERT THE DEPENDENT
-- APPLICATION FIRST (nothing in the application calls 0096 yet).
--
-- One transaction (psql -v ON_ERROR_STOP=1). It REFUSES, changing nothing, if
-- any queue row carries evidence only 0096 can represent (a target-proven
-- publication, a target status or account, a TikTok URL or reference time):
-- 0095 could not hold those rows truthfully. In that case keep 0096 and
-- export those rows first. Webhook de-duplication ids are dropped (no
-- webhook route exists). Rows made 'unresolved' by the retry window stay
-- 'unresolved' (a valid 0095 state; never retried, never assumed failed).
--
-- 0095's worker retries a possibly-delivered send with no age limit, which
-- after PostOnce's 24-hour key retention could post twice. So BEFORE the 0095
-- functions are restored, every row PostOnce may already have received and
-- that 0095 could retry (send_uncertain, or sending with a first-send time,
-- whether its lease is stale or live) becomes 'unresolved' with
-- 'rollback_retry_disabled': never retried, never assumed failed. Accepted
-- post ids, provider claims and every other row are untouched; late accepted
-- evidence still moves such a row to provider_processing.
-- Afterwards the 0095 rollback can run unchanged.

begin;
lock table public.postonce_tiktok_publish_queue in exclusive mode;

do $$
begin
  if exists (select 1 from public.postonce_tiktok_publish_queue
              where status = 'published' or publish_evidence is not null
                 or postonce_target_status is not null or postonce_target_account_id is not null
                 or platform_post_url is not null or platform_ref_recorded_at is not null) then
    raise exception 'postonce_0096_rollback_blocked_target_evidence';
  end if;
end $$;

-- Disable every retry 0095 could make of a possibly-delivered send.
update public.postonce_tiktok_publish_queue
   set status = 'unresolved', claimed_at = null, claim_token = null,
       failure_code = 'rollback_retry_disabled'
 where first_sent_at is not null and status in ('send_uncertain', 'sending');

-- Queue: remove 0096 columns and rules, restore the 0095 proof constraint.
alter table public.postonce_tiktok_publish_queue
  drop constraint if exists postonce_tiktok_queue_published_is_target_proven,
  drop constraint if exists postonce_tiktok_queue_evidence_requires_published,
  drop constraint if exists postonce_tiktok_queue_target_requires_post_id,
  drop constraint if exists postonce_tiktok_queue_platform_ref_valid,
  drop constraint if exists postonce_tiktok_queue_platform_ref_requires_published,
  drop constraint if exists postonce_tiktok_queue_platform_ref_time;
alter table public.postonce_tiktok_publish_queue
  drop column if exists postonce_target_account_id,
  drop column if exists postonce_target_status,
  drop column if exists publish_evidence,
  drop column if exists platform_post_url,
  drop column if exists platform_ref_recorded_at;
alter table public.postonce_tiktok_publish_queue
  add constraint postonce_tiktok_queue_published_is_real check (status <> 'published' or (
    postonce_post_id is not null and postonce_raw_status is not null
    and platform_post_ref is not null and published_at is not null and first_sent_at is not null));

-- Exact 0095 definitions (extracted verbatim from 0095_postonce_tiktok_provider.sql).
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
  if old.status = 'published' and (
    new.status <> 'published'
    or new.published_at is distinct from old.published_at
    or new.platform_post_ref is distinct from old.platform_post_ref) then
    raise exception 'postonce_tiktok_already_published';
  end if;
  if new.status = 'published' and old.status <> 'published'
    and public.postonce_status_meaning(new.postonce_raw_status) <> 'published' then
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

create or replace function public.claim_due_postonce_tiktok_jobs(
  p_limit integer default 5, p_now timestamptz default now(),
  p_max_attempts integer default 5, p_stale_after interval default interval '15 minutes'
) returns setof public.postonce_tiktok_publish_queue
language plpgsql security definer set search_path = '' as $$
begin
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
     order by q.scheduled_at
     limit greatest(coalesce(p_limit, 5), 1)
     for update of q skip locked)
  update public.postonce_tiktok_publish_queue q
     set status = 'sending', claimed_at = p_now, last_attempt_at = p_now,
         attempts = q.attempts + 1, claim_token = gen_random_uuid()
    from due where q.id = due.id
  returning q.*;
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
     set status = v_next, claimed_at = null, claim_token = null,
         failure_code = case when v_next = 'unresolved' then 'approval_changed_after_send' else p_failure_code end
   where id = q.id;
  return v_next;
end $$;

grant execute on function public.record_postonce_tiktok_outcome(uuid, uuid, text, text, text, text) to service_role;

drop function if exists public.record_postonce_tiktok_target_outcome(uuid, uuid, text, text, text, text, text, text, text);
drop function if exists public.attach_postonce_tiktok_platform_ref(uuid, uuid, text, text, text, text);
drop function if exists public.claim_postonce_webhook_event(text, text, timestamptz, interval);
drop function if exists public.finish_postonce_webhook_event(text, uuid, text, uuid, text, text);
drop function if exists public.prune_postonce_webhook_events(interval, integer);
drop table if exists public.postonce_webhook_events;
drop function if exists public.postonce_target_status_meaning(text);
drop function if exists public.postonce_target_failure_code(text);
drop function if exists public.postonce_retry_window();
drop function if exists public.postonce_valid_platform_post_id(text);
drop function if exists public.postonce_valid_platform_post_url(text);

commit;
