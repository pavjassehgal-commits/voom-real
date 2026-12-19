-- Rollback 0105: restore 0103's begin_postonce_tiktok_send and 0098's
-- claim_due_postonce_tiktok_jobs verbatim, then drop the release objects.
-- Engage the emergency stop first; the guard refuses otherwise.
do $$
begin
  if coalesce((select s.engaged from public.postonce_tiktok_emergency_stop s where s.id), false) is not true then
    raise exception 'postonce_0105_rollback_requires_engaged_stop';
  end if;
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

drop function public.claim_released_postonce_tiktok_jobs(integer, timestamptz, integer, interval);
drop function public.release_postonce_tiktok_business(uuid, integer, text);
drop function public.revoke_postonce_tiktok_business_release(uuid, text);
drop table public.postonce_tiktok_business_releases;

revoke all on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) from public, anon, authenticated;
grant execute on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) to service_role;
revoke all on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;
