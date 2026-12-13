-- 0098 rollback: restores the exact 0097 send gate and 0096 claim (the
-- renamed originals are renamed back, with their 0095 privileges), and drops
-- the authorization and emergency-stop objects.
--
-- REVERT THE DEPENDENT APPLICATION FIRST: the single-send route and guarded
-- sender call 0098 functions, and after this rollback NO database
-- authorization is required to send. Confirm POSTONCE_TIKTOK_SINGLE_SEND_ENABLED
-- and POSTONCE_TIKTOK_REAL_SENDING_ENABLED are unset before running this.
--
-- One transaction (psql -v ON_ERROR_STOP=1). Nothing PostOnce may have
-- received is reopened for another send: every possibly-delivered row a worker
-- could retry (send_uncertain, or sending with a first-send time) becomes
-- 'unresolved' with 'rollback_retry_disabled' — never retried, never assumed
-- failed. provider_processing / published rows are untouched (read only).
--
-- REFUSES (raises, changes nothing) while any worker may hold an active
-- sending lease (claimed within the last hour), exactly as the 0097 rollback.
-- The authorization history is dropped with its table: export it first
-- (select * from public.postonce_tiktok_send_authorizations) into the
-- evidence folder if it is needed.

begin;
lock table public.postonce_tiktok_publish_queue in exclusive mode;
lock table public.postonce_tiktok_send_authorizations in exclusive mode;
lock table public.postonce_tiktok_emergency_stop in exclusive mode;

do $$
begin
  if exists (select 1 from public.postonce_tiktok_publish_queue
              where status = 'sending' and claim_token is not null
                and claimed_at > now() - interval '1 hour') then
    raise exception 'postonce_rollback_refused_active_lease';
  end if;
end $$;

update public.postonce_tiktok_publish_queue
   set status = 'unresolved', claimed_at = null, claim_token = null,
       failure_code = 'rollback_retry_disabled'
 where first_sent_at is not null and status in ('send_uncertain', 'sending');

drop function if exists public.begin_postonce_tiktok_send(uuid, uuid, uuid);
alter function public.begin_postonce_tiktok_send_0097(uuid, uuid, uuid) rename to begin_postonce_tiktok_send;
drop function if exists public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval);
alter function public.claim_due_postonce_tiktok_jobs_0096(integer, timestamptz, integer, interval)
  rename to claim_due_postonce_tiktok_jobs;
revoke all on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) from public, anon, authenticated;
grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;
grant execute on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) to service_role;

drop function if exists public.claim_authorized_postonce_tiktok_send(uuid, timestamptz, integer, interval);
drop function if exists public.grant_postonce_tiktok_send_authorization(uuid, uuid, bigint, text, text, timestamptz, text);
drop function if exists public.revoke_postonce_tiktok_send_authorization(uuid, text);
drop function if exists public.set_postonce_tiktok_emergency_stop(boolean, text);
drop function if exists public.postonce_tiktok_emergency_stopped();
drop table if exists public.postonce_tiktok_emergency_stop;
drop function if exists public.postonce_tiktok_emergency_stop_guard();
drop table if exists public.postonce_tiktok_send_authorizations;
drop function if exists public.postonce_send_authorizations_guard();

commit;
