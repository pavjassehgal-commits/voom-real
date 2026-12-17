-- 0105 PostOnce TikTok customer release: routine sending for operator-released businesses.
--
-- 0098/0103 send only the one queue row a live, operator-issued, one-shot
-- authorization names. Customer activation needs routine sends of rows the
-- creator approved and consented to, but only for businesses an operator has
-- released. This migration adds:
--   * postonce_tiktok_business_releases: service-only; one row per business;
--     operator release/revoke functions; a per-business daily send ceiling.
--     Customers cannot read or write it (RLS on, no policies, no grants).
--   * claim_released_postonce_tiktok_jobs: claims due rows of ACTIVE releases
--     (0096 housekeeping, same due/retry conditions as 0098), first sends only
--     while under the business's rolling 24-hour limit.
-- and changes two functions:
--   * claim_due_postonce_tiktok_jobs: a live one-shot authorization still
--     claims ONLY its row (unchanged); with none live, released claims run.
--   * begin_postonce_tiktok_send: the one-shot path is unchanged line for line;
--     with no live authorization the row's business must hold an active
--     release (locked), and the 0103 settings checks and the daily limit apply.
-- Unchanged: the emergency stop (claims and sends still refuse while engaged),
-- the 0097 gate (approval, consent fingerprint, Pause all, cancellation, media
-- binding, connection, retry window), idempotency keys, reconciliation.
-- Guards (raise, change nothing): the two functions must be exactly 0103/0098's,
-- and the emergency stop must be engaged. Released rows: none (activation step).
-- Rollback: supabase/rollbacks/0105_postonce_customer_release.sql.
do $$
begin
  if (select md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = 'public.begin_postonce_tiktok_send(uuid,uuid,uuid)'::regprocedure) is distinct from '621fefce95c4135b1ee62d6e4cd76681'
    or (select md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = 'public.claim_due_postonce_tiktok_jobs(integer,timestamptz,integer,interval)'::regprocedure) is distinct from 'dae6dd65b62eb54f41b3c0933b0b2df2' then
    raise exception 'postonce_0105_unexpected_definition';
  end if;
  if coalesce((select s.engaged from public.postonce_tiktok_emergency_stop s where s.id), false) is not true then
    raise exception 'postonce_0105_requires_engaged_stop';
  end if;
  if to_regclass('public.postonce_tiktok_business_releases') is not null then
    raise exception 'postonce_0105_already_applied';
  end if;
end $$;

create table public.postonce_tiktok_business_releases (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  owner_user_id uuid not null,
  daily_send_limit smallint not null check (daily_send_limit between 1 and 10),
  released_at timestamptz not null default now(),
  released_by text not null check (released_by ~ '^[a-z][a-z0-9_]{0,63}$'),
  revoked_at timestamptz,
  revoked_reason text check (revoked_reason ~ '^[a-z][a-z0-9_]{0,63}$'),
  check ((revoked_at is null) = (revoked_reason is null))
);
create index postonce_tiktok_business_releases_owner_idx on public.postonce_tiktok_business_releases (owner_user_id) where revoked_at is null;
alter table public.postonce_tiktok_business_releases enable row level security;
-- Production's default privileges give service_role ALL on new tables: revoke, then grant read only.
revoke all on table public.postonce_tiktok_business_releases from public, anon, authenticated, service_role;
grant select on table public.postonce_tiktok_business_releases to service_role;

create or replace function public.release_postonce_tiktok_business(
  p_business uuid, p_daily_send_limit integer, p_released_by text
) returns void language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
  if p_business is null or p_daily_send_limit is null or p_daily_send_limit not between 1 and 10
    or p_released_by is null or p_released_by !~ '^[a-z][a-z0-9_]{0,63}$' then
    raise exception 'postonce_release_invalid';
  end if;
  select b.owner_user_id into v_owner from public.businesses b where b.id = p_business;
  if v_owner is null then raise exception 'postonce_release_business_missing'; end if;
  insert into public.postonce_tiktok_business_releases as x (business_id, owner_user_id, daily_send_limit, released_by)
  values (p_business, v_owner, p_daily_send_limit, p_released_by)
  on conflict (business_id) do update
     set owner_user_id = excluded.owner_user_id, daily_send_limit = excluded.daily_send_limit,
         released_at = now(), released_by = excluded.released_by, revoked_at = null, revoked_reason = null;
end $$;

create or replace function public.revoke_postonce_tiktok_business_release(p_business uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_reason is null or p_reason !~ '^[a-z][a-z0-9_]{0,63}$' then raise exception 'postonce_release_invalid'; end if;
  update public.postonce_tiktok_business_releases x set revoked_at = now(), revoked_reason = p_reason
   where x.business_id = p_business and x.revoked_at is null;
  return found;
end $$;

create or replace function public.claim_released_postonce_tiktok_jobs(
  p_limit integer, p_now timestamptz, p_max_attempts integer, p_stale_after interval
) returns setof public.postonce_tiktok_publish_queue
language plpgsql security definer set search_path = '' as $$
declare v_limit integer := greatest(1, least(coalesce(p_limit, 5), 10));
begin
  if public.postonce_tiktok_emergency_stopped() then return; end if;
  -- 0096 housekeeping (same conditions and codes), for released businesses' rows.
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null, failure_code = 'retry_window_expired'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.owner_user_id in (select y.owner_user_id from public.postonce_tiktok_business_releases y where y.revoked_at is null) and x.first_sent_at is not null
                     and x.first_sent_at <= now() - public.postonce_retry_window()
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                   for update skip locked);
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null, failure_code = 'retry_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.owner_user_id in (select y.owner_user_id from public.postonce_tiktok_business_releases y where y.revoked_at is null) and x.attempts >= p_max_attempts and x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                   for update skip locked);
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null, failure_code = 'account_changed_after_send'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.owner_user_id in (select y.owner_user_id from public.postonce_tiktok_business_releases y where y.revoked_at is null) and x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                     and not exists (select 1 from public.postonce_tiktok_connections c
                                      where c.id = x.connection_id
                                        and c.postonce_account_id = x.postonce_account_id)
                   for update skip locked);
  update public.postonce_tiktok_publish_queue q
     set status = 'failed', claimed_at = null, claim_token = null, failure_code = 'claim_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.owner_user_id in (select y.owner_user_id from public.postonce_tiktok_business_releases y where y.revoked_at is null) and x.attempts >= p_max_attempts and x.first_sent_at is null
                     and x.status = 'sending' and x.claimed_at < p_now - p_stale_after
                   for update skip locked);

  -- Due rows of ACTIVE releases on a connected, matching account. A first send
  -- is only claimed while the business is under its rolling 24-hour limit
  -- (begin_postonce_tiktok_send re-checks it under the release lock).
  return query
  with picked as (
    select q.id from public.postonce_tiktok_publish_queue q
      join public.postonce_tiktok_connections c
        on c.id = q.connection_id and c.status = 'connected' and c.postonce_account_id = q.postonce_account_id
      join public.postonce_tiktok_business_releases r
        on r.business_id = c.business_id and r.owner_user_id = q.owner_user_id and r.revoked_at is null
     where q.attempts < p_max_attempts
       and ((q.status in ('scheduled', 'waiting_for_media') and q.scheduled_at <= p_now and q.first_sent_at is null
             and (select count(*) from public.postonce_tiktok_publish_queue y
                   where y.owner_user_id = q.owner_user_id
                     and y.first_sent_at > now() - interval '24 hours') < r.daily_send_limit)
            or q.status = 'send_uncertain'
            or (q.status = 'sending' and q.claimed_at < p_now - p_stale_after))
       and (q.first_sent_at is null or q.first_sent_at > now() - public.postonce_retry_window())
     order by q.scheduled_at, q.id
     limit v_limit
     for update of q skip locked
  )
  update public.postonce_tiktok_publish_queue q
     set status = 'sending', claimed_at = p_now, last_attempt_at = p_now,
         attempts = q.attempts + 1, claim_token = gen_random_uuid()
    from picked where q.id = picked.id
  returning q.*;
end $$;

create or replace function public.claim_due_postonce_tiktok_jobs(
  p_limit integer default 5, p_now timestamptz default now(),
  p_max_attempts integer default 5, p_stale_after interval default interval '15 minutes'
) returns setof public.postonce_tiktok_publish_queue
language plpgsql security definer set search_path = '' as $$
declare v_auth uuid;
begin
  if public.postonce_tiktok_emergency_stopped() then return; end if;
  select x.id into v_auth from public.postonce_tiktok_send_authorizations x
   where x.revoked_at is null and x.expires_at > now();
  -- 0105: no one-shot authorization in force -> routine claims for released businesses.
  if v_auth is null then
    return query select * from public.claim_released_postonce_tiktok_jobs(p_limit, p_now, p_max_attempts, p_stale_after);
    return;
  end if;
  begin
    return query select * from public.claim_authorized_postonce_tiktok_send(v_auth, p_now, p_max_attempts, p_stale_after);
  exception when raise_exception then
    -- Stop engaged, revoked or expired between the check above and the claim: nothing.
    if sqlerrm in ('postonce_tiktok_emergency_stop', 'postonce_tiktok_send_not_authorized',
                   'postonce_tiktok_send_authorization_expired') then
      return;
    end if;
    raise;
  end;
end $$;

create or replace function public.begin_postonce_tiktok_send(p_id uuid, p_owner uuid, p_claim_token uuid)
returns table (idempotency_key text, postonce_account_id text)
language plpgsql security definer set search_path = '' as $$
declare s public.postonce_tiktok_emergency_stop; a public.postonce_tiktok_send_authorizations;
  q public.postonce_tiktok_publish_queue; v_key text; v_account text; v_business uuid;
  r public.postonce_tiktok_business_releases; v_release_business uuid; v_fresh boolean;
begin
  -- Lock order: stop (SHARE) -> authorization (UPDATE) -> the 0097 gate's own
  -- order (asset SHARE -> queue UPDATE -> connection SHARE). Nothing else takes
  -- the stop or authorization rows together with those, so no cycle exists.
  select * into s from public.postonce_tiktok_emergency_stop x where x.id for share;
  if s.id is null or s.engaged then raise exception 'postonce_tiktok_emergency_stop'; end if;
  select * into a from public.postonce_tiktok_send_authorizations x where x.revoked_at is null for update;
  if a.id is null then
    -- 0105 customer release: no one-shot authorization is live, so the row's
    -- business must hold an active operator release. Locked FOR UPDATE so two
    -- sends of one business serialize on the daily limit below.
    select c.business_id, x.first_sent_at is null into v_release_business, v_fresh
      from public.postonce_tiktok_publish_queue x
      join public.postonce_tiktok_connections c on c.id = x.connection_id
     where x.id = p_id and x.owner_user_id = p_owner;
    select * into r from public.postonce_tiktok_business_releases y
     where y.business_id = v_release_business and y.revoked_at is null for update;
    if r.business_id is null then raise exception 'postonce_tiktok_send_not_authorized'; end if;
  end if;

  -- The 0097 gate: claim, retry window, approval, consent, pause, media binding,
  -- connection; sets first_sent_at. A refusal below rolls all of it back.
  select g.idempotency_key, g.postonce_account_id into v_key, v_account
    from public.begin_postonce_tiktok_send_0097(p_id, p_owner, p_claim_token) g;

  -- Re-read under the lock the 0097 gate now holds: this is the row that sends.
  select * into q from public.postonce_tiktok_publish_queue x where x.id = p_id and x.owner_user_id = p_owner;
  select c.business_id into v_business from public.postonce_tiktok_connections c where c.id = q.connection_id;
  if a.id is null then
    -- 0105: the released business, its owner, the consented account and key, and
    -- every explicit setting (the 0097 gate already proved approval and consent).
    if q.id is null or r.owner_user_id <> p_owner or r.business_id is distinct from v_business
      or v_account is distinct from q.postonce_account_id or v_key is distinct from q.idempotency_key
    or q.privacy_level is null
    or q.privacy_level not in ('PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY')
    or q.disable_comment is null or q.disable_duet is null or q.disable_stitch is null
    or q.brand_content_toggle is null or q.brand_organic_toggle is null or q.is_aigc is null
    or (q.brand_content_toggle and q.privacy_level = 'SELF_ONLY') then
      raise exception 'postonce_tiktok_send_not_authorized';
    end if;
    -- A first send counts against the business's rolling 24-hour limit; a retry
    -- of an already-sent row does not. Raising rolls the 0097 gate back.
    if v_fresh and (select count(*) from public.postonce_tiktok_publish_queue y
                     where y.owner_user_id = p_owner and y.id <> q.id
                       and y.first_sent_at > now() - interval '24 hours') >= r.daily_send_limit then
      raise exception 'postonce_tiktok_daily_send_limit';
    end if;
    return query select v_key, v_account;
    return;
  end if;
  if q.id is null or a.owner_user_id <> p_owner or a.draft_id <> q.draft_id
    or a.business_id is distinct from v_business
    or a.postonce_account_id <> q.postonce_account_id or v_account is distinct from a.postonce_account_id
    or a.approved_content_version <> q.approved_content_version
    or a.consent_fingerprint is distinct from q.consent_fingerprint
    or v_key is distinct from q.idempotency_key
    -- 0103 (audited public posting): every setting explicit and valid; nothing defaults.
    or q.privacy_level is null
    or q.privacy_level not in ('PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY')
    or q.disable_comment is null or q.disable_duet is null or q.disable_stitch is null
    or q.brand_content_toggle is null or q.brand_organic_toggle is null or q.is_aigc is null
    or (q.brand_content_toggle and q.privacy_level = 'SELF_ONLY') then
    raise exception 'postonce_tiktok_send_not_authorized';
  end if;
  if a.expires_at <= now() then raise exception 'postonce_tiktok_send_authorization_expired'; end if;
  if a.queue_id is not null and (a.queue_id <> q.id or a.idempotency_key <> q.idempotency_key) then
    raise exception 'postonce_tiktok_send_authorization_consumed';
  end if;
  if a.queue_id is null then
    update public.postonce_tiktok_send_authorizations x
       set queue_id = q.id, idempotency_key = q.idempotency_key, bound_at = now()
     where x.id = a.id;
  end if;
  return query select v_key, v_account;
end $$;

revoke all on function public.release_postonce_tiktok_business(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.release_postonce_tiktok_business(uuid, integer, text) to service_role;
revoke all on function public.revoke_postonce_tiktok_business_release(uuid, text) from public, anon, authenticated;
grant execute on function public.revoke_postonce_tiktok_business_release(uuid, text) to service_role;
revoke all on function public.claim_released_postonce_tiktok_jobs(integer, timestamptz, integer, interval) from public, anon, authenticated, service_role;
revoke all on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) from public, anon, authenticated;
grant execute on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) to service_role;
revoke all on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;
