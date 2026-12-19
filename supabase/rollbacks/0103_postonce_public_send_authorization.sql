-- 0103 rollback: restores 0098's private-only send authorization and send gate
-- (bodies copied verbatim from 0098 by scripts/postonce/build-0103.mjs).
--
-- REVERT THE DEPENDENT APPLICATION FIRST (an app that offers public TikTok
-- posting through PostOnce must not run against the private-only gate).
--
-- One transaction (psql -v ON_ERROR_STOP=1). REFUSES (raises, changes nothing)
-- when: the two functions are not exactly 0103's (drift); the emergency stop is
-- not engaged; any authorization is still live (revoke it first); or a worker
-- may hold an active sending lease (claimed within the last hour).
-- Nothing PostOnce may have received is reopened: a possibly-delivered row the
-- private-only gate can no longer retry (not SELF_ONLY with everything off)
-- becomes 'unresolved' with 'rollback_retry_disabled' — never assumed failed.

begin;
lock table public.postonce_tiktok_publish_queue in exclusive mode;
lock table public.postonce_tiktok_send_authorizations in exclusive mode;
lock table public.postonce_tiktok_emergency_stop in exclusive mode;

do $$
begin
  if (select md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = 'public.grant_postonce_tiktok_send_authorization(uuid,uuid,bigint,text,text,timestamptz,text)'::regprocedure) is distinct from '6be348b3df391d3423528a247958d359'
    or (select md5(p.prosrc) from pg_catalog.pg_proc p
       where p.oid = 'public.begin_postonce_tiktok_send(uuid,uuid,uuid)'::regprocedure) is distinct from '621fefce95c4135b1ee62d6e4cd76681' then
    raise exception 'postonce_0103_rollback_drift';
  end if;
  if coalesce((select s.engaged from public.postonce_tiktok_emergency_stop s where s.id), false) is not true then
    raise exception 'postonce_0103_rollback_requires_engaged_stop';
  end if;
end $$;

do $$
begin
  if exists (select 1 from public.postonce_tiktok_send_authorizations a
              where a.revoked_at is null and a.expires_at > now()) then
    raise exception 'postonce_0103_rollback_live_authorization';
  end if;
  if exists (select 1 from public.postonce_tiktok_publish_queue
              where status = 'sending' and claim_token is not null
                and claimed_at > now() - interval '1 hour') then
    raise exception 'postonce_rollback_refused_active_lease';
  end if;
end $$;

update public.postonce_tiktok_publish_queue
   set status = 'unresolved', claimed_at = null, claim_token = null,
       failure_code = 'rollback_retry_disabled'
 where first_sent_at is not null and status in ('send_uncertain', 'sending')
   and (privacy_level is distinct from 'SELF_ONLY'
     or disable_comment is not true or disable_duet is not true or disable_stitch is not true
     or brand_content_toggle is not false or brand_organic_toggle is not false);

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

revoke all on function public.grant_postonce_tiktok_send_authorization(uuid, uuid, bigint, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.grant_postonce_tiktok_send_authorization(uuid, uuid, bigint, text, text, timestamptz, text) to service_role;
revoke all on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;
commit;
