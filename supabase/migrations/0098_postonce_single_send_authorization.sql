-- 0098 — PostOnce TikTok: single-send authorization + emergency stop (INACTIVE).
--
-- Purpose: make it possible, later and only with the owner's separate
-- authorization, to send ONE private test post through PostOnce from staging,
-- while making every other send impossible at the database.
--
-- What this adds (0095–0097 objects are NOT edited; two are wrapped):
--   1. postonce_tiktok_send_authorizations — service-only. One row names ONE
--      owner, business, PostOnce TikTok account, draft, approved version and
--      consent fingerprint, with an expiry of at most 24 hours. At most ONE
--      unrevoked authorization can exist in the whole database. At its first
--      send it is bound to exactly one queue row and idempotency key; after
--      that it can only ever re-authorize THAT row under THAT key (byte-
--      identical idempotent recovery), never a second independent post.
--   2. postonce_tiktok_emergency_stop — a single row, ENGAGED at install. While
--      engaged (or if the row is missing) no claim and no send gate passes.
--      Engaging takes the row lock, so it waits for any send gate already in
--      progress to commit; every later gate and claim is refused.
--   3. begin_postonce_tiktok_send — the 0097 gate is renamed
--      begin_postonce_tiktok_send_0097 (callable only from here) and wrapped:
--      the wrapper refuses unless the stop is released AND the claimed row
--      matches the live authorization exactly (re-verified AFTER the 0097 gate
--      has locked the row), the row is SELF_ONLY with comments, Duet and Stitch
--      disabled and no commercial disclosure, and the authorization is unexpired
--      and unbound or bound to this row and key. Every refusal rolls back the
--      whole gate (first_sent_at is not set).
--   4. claim_due_postonce_tiktok_jobs — the 0096 claim is renamed
--      claim_due_postonce_tiktok_jobs_0096 (kept only for the rollback; never
--      called while 0098 is installed) and replaced: it can claim ONLY the row
--      the live, unexpired authorization names, and nothing at all while the
--      stop is engaged or no such authorization exists. Every other queue row
--      is never read for update, claimed, counted or changed.
--   5. claim_authorized_postonce_tiktok_send — claims ONLY the authorized row,
--      with the 0096 eligibility rules and the 0096 housekeeping (retry window,
--      retry budget, account change, claim budget) applied to that row alone.
--   6. grant / revoke / emergency-stop functions, service role only.
--
-- Nothing here sends, schedules, or enables anything. Sending stays disabled in
-- application code unless separately configured, and the stop starts engaged.
-- Rollback: supabase/rollbacks/0098_postonce_single_send_authorization.sql.

-- ---------------------------------------------------------------------------
-- 1. Authorizations
-- ---------------------------------------------------------------------------
create table if not exists public.postonce_tiktok_send_authorizations (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  postonce_account_id text not null
    check (char_length(postonce_account_id) between 1 and 100 and postonce_account_id ~ '^[A-Za-z0-9_-]+$'),
  draft_id uuid not null,
  approved_content_version bigint not null check (approved_content_version >= 1),
  consent_fingerprint text not null check (consent_fingerprint ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  granted_at timestamptz not null default now(),
  granted_by text not null check (granted_by ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  -- Bound at the first send gate; never changed afterwards.
  queue_id uuid,
  idempotency_key text check (idempotency_key is null or idempotency_key ~ '^voom-post-[A-Za-z0-9_-]{32}$'),
  bound_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text check (revoked_reason is null or revoked_reason ~ '^[a-z][a-z0-9_]{0,63}$'),
  constraint postonce_send_authorizations_window
    check (expires_at > granted_at and expires_at <= granted_at + interval '24 hours'),
  constraint postonce_send_authorizations_binding
    check ((queue_id is null) = (idempotency_key is null) and (queue_id is null) = (bound_at is null)),
  constraint postonce_send_authorizations_revocation
    check ((revoked_at is null) = (revoked_reason is null))
);

-- At most ONE unrevoked authorization in the database, whoever it is for.
create unique index if not exists postonce_send_authorizations_single_live_idx
  on public.postonce_tiktok_send_authorizations ((true)) where revoked_at is null;

alter table public.postonce_tiktok_send_authorizations enable row level security;
revoke all on table public.postonce_tiktok_send_authorizations from public, anon, authenticated, service_role;
grant select on table public.postonce_tiktok_send_authorizations to service_role;

-- Identity is immutable; binding happens once; revocation happens once; rows
-- are never deleted (the rollback drops the table instead).
create or replace function public.postonce_send_authorizations_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'postonce_send_authorization_immutable'; end if;
  if new.id is distinct from old.id or new.owner_user_id is distinct from old.owner_user_id
    or new.business_id is distinct from old.business_id
    or new.postonce_account_id is distinct from old.postonce_account_id
    or new.draft_id is distinct from old.draft_id
    or new.approved_content_version is distinct from old.approved_content_version
    or new.consent_fingerprint is distinct from old.consent_fingerprint
    or new.expires_at is distinct from old.expires_at
    or new.granted_at is distinct from old.granted_at or new.granted_by is distinct from old.granted_by
    or (old.queue_id is not null and (new.queue_id is distinct from old.queue_id
        or new.idempotency_key is distinct from old.idempotency_key or new.bound_at is distinct from old.bound_at))
    or (old.revoked_at is not null and (new.revoked_at is distinct from old.revoked_at
        or new.revoked_reason is distinct from old.revoked_reason)) then
    raise exception 'postonce_send_authorization_immutable';
  end if;
  -- A revoked authorization is never bound afterwards.
  if old.revoked_at is not null and old.queue_id is null and new.queue_id is not null then
    raise exception 'postonce_send_authorization_immutable';
  end if;
  return new;
end $$;

drop trigger if exists postonce_send_authorizations_guard on public.postonce_tiktok_send_authorizations;
create trigger postonce_send_authorizations_guard
  before update or delete on public.postonce_tiktok_send_authorizations
  for each row execute function public.postonce_send_authorizations_guard();

-- ---------------------------------------------------------------------------
-- 2. Emergency stop (one row; engaged at install; missing row = engaged)
-- ---------------------------------------------------------------------------
create table if not exists public.postonce_tiktok_emergency_stop (
  id boolean primary key default true check (id),
  engaged boolean not null,
  changed_at timestamptz not null default now(),
  reason text not null check (reason ~ '^[a-z][a-z0-9_]{0,63}$')
);
insert into public.postonce_tiktok_emergency_stop (id, engaged, reason)
values (true, true, 'installed_engaged') on conflict (id) do nothing;

alter table public.postonce_tiktok_emergency_stop enable row level security;
revoke all on table public.postonce_tiktok_emergency_stop from public, anon, authenticated, service_role;
grant select on table public.postonce_tiktok_emergency_stop to service_role;

create or replace function public.postonce_tiktok_emergency_stop_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'postonce_emergency_stop_row_protected';
end $$;
drop trigger if exists postonce_tiktok_emergency_stop_guard on public.postonce_tiktok_emergency_stop;
create trigger postonce_tiktok_emergency_stop_guard
  before delete or truncate on public.postonce_tiktok_emergency_stop
  for each statement execute function public.postonce_tiktok_emergency_stop_guard();

create or replace function public.postonce_tiktok_emergency_stopped()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select s.engaged from public.postonce_tiktok_emergency_stop s where s.id), true)
$$;

-- Engaging waits for every send gate in progress (they hold the row FOR SHARE)
-- and then blocks all later claims and gates. Returns the new state.
create or replace function public.set_postonce_tiktok_emergency_stop(p_engaged boolean, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v boolean;
begin
  if p_engaged is null or p_reason is null or p_reason !~ '^[a-z][a-z0-9_]{0,63}$' then
    raise exception 'postonce_emergency_stop_invalid';
  end if;
  insert into public.postonce_tiktok_emergency_stop as s (id, engaged, changed_at, reason)
  values (true, p_engaged, now(), p_reason)
  on conflict (id) do update set engaged = excluded.engaged, changed_at = excluded.changed_at, reason = excluded.reason
  returning s.engaged into v;
  return v;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Grant / revoke
-- ---------------------------------------------------------------------------
-- Grants the ONE authorization. Everything it names must already be true now:
-- the draft approved at exactly this version with this consent fingerprint for
-- this PostOnce account; the owner's connected PostOnce connection on this
-- account; one never-sent queue row for that version, SELF_ONLY, comments, Duet
-- and Stitch disabled, no commercial disclosure. Expiry: 5 minutes to 24 hours.
create or replace function public.grant_postonce_tiktok_send_authorization(
  p_owner uuid, p_draft uuid, p_approved_content_version bigint, p_consent_fingerprint text,
  p_postonce_account_id text, p_expires_at timestamptz, p_granted_by text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare d public.mara_drafts; c public.postonce_tiktok_connections; q public.postonce_tiktok_publish_queue; v_id uuid;
begin
  if p_owner is null or p_draft is null or p_approved_content_version is null or p_consent_fingerprint is null
    or p_postonce_account_id is null or p_expires_at is null or p_granted_by is null
    or p_expires_at < now() + interval '5 minutes' or p_expires_at > now() + interval '24 hours' then
    raise exception 'postonce_send_authorization_invalid';
  end if;
  select * into d from public.mara_drafts x where x.id = p_draft and x.owner_user_id = p_owner;
  if d.id is null or d.status <> 'approved'
    or d.approved_content_version is distinct from p_approved_content_version
    or d.content_version is distinct from p_approved_content_version
    or d.content_meta#>>'{tiktokPost,fingerprint}' is distinct from p_consent_fingerprint
    or d.content_meta#>>'{tiktokPost,creatorOpenId}' is distinct from ('postonce:' || p_postonce_account_id) then
    raise exception 'postonce_send_authorization_draft_mismatch';
  end if;
  select * into c from public.postonce_tiktok_connections x where x.owner_user_id = p_owner;
  if c.id is null or c.status <> 'connected' or c.postonce_account_id is distinct from p_postonce_account_id
    or not exists (select 1 from public.businesses b where b.id = c.business_id and b.owner_user_id = p_owner) then
    raise exception 'postonce_send_authorization_connection_mismatch';
  end if;
  select * into q from public.postonce_tiktok_publish_queue x
   where x.owner_user_id = p_owner and x.draft_id = p_draft and x.approved_content_version = p_approved_content_version;
  if q.id is null or q.status not in ('scheduled', 'waiting_for_media') or q.first_sent_at is not null
    or q.connection_id is distinct from c.id or q.postonce_account_id is distinct from p_postonce_account_id
    or q.consent_fingerprint is distinct from p_consent_fingerprint
    or q.privacy_level is distinct from 'SELF_ONLY'
    or q.disable_comment is not true or q.disable_duet is not true or q.disable_stitch is not true
    or q.brand_content_toggle is not false or q.brand_organic_toggle is not false then
    raise exception 'postonce_send_authorization_queue_mismatch';
  end if;
  begin
    insert into public.postonce_tiktok_send_authorizations (owner_user_id, business_id, postonce_account_id, draft_id,
      approved_content_version, consent_fingerprint, expires_at, granted_by)
    values (p_owner, c.business_id, p_postonce_account_id, p_draft, p_approved_content_version,
      p_consent_fingerprint, p_expires_at, p_granted_by)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'postonce_send_authorization_exists';
  end;
  return v_id;
end $$;

-- Revoking waits for a send gate in progress on this authorization (it holds the
-- row FOR UPDATE), then refuses every later gate, including retries.
create or replace function public.revoke_postonce_tiktok_send_authorization(p_id uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_reason is null or p_reason !~ '^[a-z][a-z0-9_]{0,63}$' then raise exception 'postonce_send_authorization_invalid'; end if;
  update public.postonce_tiktok_send_authorizations a
     set revoked_at = now(), revoked_reason = p_reason
   where a.id = p_id and a.revoked_at is null;
  get diagnostics n = row_count;
  return n = 1;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Claims
-- ---------------------------------------------------------------------------
alter function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval)
  rename to claim_due_postonce_tiktok_jobs_0096;
revoke all on function public.claim_due_postonce_tiktok_jobs_0096(integer, timestamptz, integer, interval)
  from public, anon, authenticated, service_role;

-- Claims ONLY the row the live authorization names. 0096 eligibility: due and
-- never sent, uncertain, or a stale lease; inside the retry window; attempts
-- left; connection connected on the consented account and business. The 0096
-- housekeeping runs first, on THIS row only, so the authorized row keeps the
-- 0096 lease, retry-window and budget semantics exactly.
create or replace function public.claim_authorized_postonce_tiktok_send(
  p_authorization_id uuid, p_now timestamptz default now(),
  p_max_attempts integer default 5, p_stale_after interval default interval '15 minutes'
) returns setof public.postonce_tiktok_publish_queue
language plpgsql security definer set search_path = '' as $$
declare a public.postonce_tiktok_send_authorizations; v_target uuid; v_id uuid;
begin
  if public.postonce_tiktok_emergency_stopped() then raise exception 'postonce_tiktok_emergency_stop'; end if;
  select * into a from public.postonce_tiktok_send_authorizations x
   where x.id = p_authorization_id and x.revoked_at is null;
  if a.id is null then raise exception 'postonce_tiktok_send_not_authorized'; end if;
  if a.expires_at <= now() then raise exception 'postonce_tiktok_send_authorization_expired'; end if;
  -- The one row this authorization can ever name (unique per owner, draft, version).
  select q.id into v_target from public.postonce_tiktok_publish_queue q
   where q.owner_user_id = a.owner_user_id and q.draft_id = a.draft_id
     and q.approved_content_version = a.approved_content_version
     and q.postonce_account_id = a.postonce_account_id
     and q.consent_fingerprint = a.consent_fingerprint
     and (a.queue_id is null or (q.id = a.queue_id and q.idempotency_key = a.idempotency_key));
  if v_target is null then return; end if;

  -- 0096 housekeeping, this row only (same conditions and codes as 0096).
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null, failure_code = 'retry_window_expired'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.id = v_target and x.first_sent_at is not null
                     and x.first_sent_at <= now() - public.postonce_retry_window()
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                   for update skip locked);
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null, failure_code = 'retry_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.id = v_target and x.attempts >= p_max_attempts and x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                   for update skip locked);
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null, failure_code = 'account_changed_after_send'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.id = v_target and x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                     and not exists (select 1 from public.postonce_tiktok_connections c
                                      where c.id = x.connection_id
                                        and c.postonce_account_id = x.postonce_account_id)
                   for update skip locked);
  update public.postonce_tiktok_publish_queue q
     set status = 'failed', claimed_at = null, claim_token = null, failure_code = 'claim_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.id = v_target and x.attempts >= p_max_attempts and x.first_sent_at is null
                     and x.status = 'sending' and x.claimed_at < p_now - p_stale_after
                   for update skip locked);

  select q.id into v_id from public.postonce_tiktok_publish_queue q
    join public.postonce_tiktok_connections c
      on c.id = q.connection_id and c.status = 'connected'
     and c.postonce_account_id = q.postonce_account_id and c.business_id = a.business_id
   where q.id = v_target
     and q.attempts < p_max_attempts
     and ((q.status in ('scheduled', 'waiting_for_media') and q.scheduled_at <= p_now and q.first_sent_at is null)
          or q.status = 'send_uncertain'
          or (q.status = 'sending' and q.claimed_at < p_now - p_stale_after))
     and (q.first_sent_at is null or q.first_sent_at > now() - public.postonce_retry_window())
   for update of q skip locked;
  if v_id is null then return; end if;
  return query
  update public.postonce_tiktok_publish_queue q
     set status = 'sending', claimed_at = p_now, last_attempt_at = p_now,
         attempts = q.attempts + 1, claim_token = gen_random_uuid()
   where q.id = v_id
  returning q.*;
end $$;

-- The general claim under 0098: the authorized row or nothing. No other queue
-- row is locked, claimed, counted or changed (no 0096 global housekeeping).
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
  if v_auth is null then return; end if;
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

-- ---------------------------------------------------------------------------
-- 5. Send gate
-- ---------------------------------------------------------------------------
alter function public.begin_postonce_tiktok_send(uuid, uuid, uuid) rename to begin_postonce_tiktok_send_0097;
revoke all on function public.begin_postonce_tiktok_send_0097(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.begin_postonce_tiktok_send(p_id uuid, p_owner uuid, p_claim_token uuid)
returns table (idempotency_key text, postonce_account_id text)
language plpgsql security definer set search_path = '' as $$
declare s public.postonce_tiktok_emergency_stop; a public.postonce_tiktok_send_authorizations;
  q public.postonce_tiktok_publish_queue; v_key text; v_account text; v_business uuid;
begin
  -- Lock order: stop (SHARE) -> authorization (UPDATE) -> the 0097 gate's own
  -- order (asset SHARE -> queue UPDATE -> connection SHARE). Nothing else takes
  -- the stop or authorization rows together with those, so no cycle exists.
  select * into s from public.postonce_tiktok_emergency_stop x where x.id for share;
  if s.id is null or s.engaged then raise exception 'postonce_tiktok_emergency_stop'; end if;
  select * into a from public.postonce_tiktok_send_authorizations x where x.revoked_at is null for update;
  if a.id is null then raise exception 'postonce_tiktok_send_not_authorized'; end if;

  -- The 0097 gate: claim, retry window, approval, consent, pause, media binding,
  -- connection; sets first_sent_at. A refusal below rolls all of it back.
  select g.idempotency_key, g.postonce_account_id into v_key, v_account
    from public.begin_postonce_tiktok_send_0097(p_id, p_owner, p_claim_token) g;

  -- Re-read under the lock the 0097 gate now holds: this is the row that sends.
  select * into q from public.postonce_tiktok_publish_queue x where x.id = p_id and x.owner_user_id = p_owner;
  select c.business_id into v_business from public.postonce_tiktok_connections c where c.id = q.connection_id;
  if q.id is null or a.owner_user_id <> p_owner or a.draft_id <> q.draft_id
    or a.business_id is distinct from v_business
    or a.postonce_account_id <> q.postonce_account_id or v_account is distinct from a.postonce_account_id
    or a.approved_content_version <> q.approved_content_version
    or a.consent_fingerprint is distinct from q.consent_fingerprint
    or v_key is distinct from q.idempotency_key
    or q.privacy_level is distinct from 'SELF_ONLY'
    or q.disable_comment is not true or q.disable_duet is not true or q.disable_stitch is not true
    or q.brand_content_toggle is not false or q.brand_organic_toggle is not false then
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

-- ---------------------------------------------------------------------------
-- 6. Privileges (service role only; nothing for anon or authenticated)
-- ---------------------------------------------------------------------------
revoke all on function public.postonce_send_authorizations_guard() from public, anon, authenticated, service_role;
revoke all on function public.postonce_tiktok_emergency_stop_guard() from public, anon, authenticated, service_role;
revoke all on function public.postonce_tiktok_emergency_stopped() from public, anon, authenticated;
revoke all on function public.set_postonce_tiktok_emergency_stop(boolean, text) from public, anon, authenticated;
revoke all on function public.grant_postonce_tiktok_send_authorization(uuid, uuid, bigint, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.revoke_postonce_tiktok_send_authorization(uuid, text) from public, anon, authenticated;
revoke all on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) from public, anon, authenticated;
revoke all on function public.claim_authorized_postonce_tiktok_send(uuid, timestamptz, integer, interval) from public, anon, authenticated;
revoke all on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.postonce_tiktok_emergency_stopped() to service_role;
grant execute on function public.set_postonce_tiktok_emergency_stop(boolean, text) to service_role;
grant execute on function public.grant_postonce_tiktok_send_authorization(uuid, uuid, bigint, text, text, timestamptz, text) to service_role;
grant execute on function public.revoke_postonce_tiktok_send_authorization(uuid, text) to service_role;
grant execute on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) to service_role;
grant execute on function public.claim_authorized_postonce_tiktok_send(uuid, timestamptz, integer, interval) to service_role;
grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;
