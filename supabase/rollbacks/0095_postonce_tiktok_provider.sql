-- 0095 rollback: REVERT THE DEPENDENT APPLICATION FIRST.
--
-- Two separate transactions, run in order (psql -v ON_ERROR_STOP=1):
--
-- STAGE 1 — always safe, never deletes a queue row or post evidence.
--   Freezes every PostOnce SEND path (sync, claim, begin-send, return-claim)
--   and detaches 0095 from mara_drafts and businesses (pre-0095 approval and
--   Pause all behaviour). PostOnce rows that never reached PostOnce can no
--   longer be sent, so they are cancelled and their drafts' PostOnce claims
--   released. Cross-provider exclusivity is KEPT for every draft that may
--   have reached PostOnce (a send was attempted or a post id exists): the
--   direct-queue guard and those claims stay, so the direct path can never
--   publish such a draft a second time. Only when no such draft exists is the
--   direct-queue guard dropped, restoring the exact pre-0095 direct path.
--   Evidence paths (accepted / outcome / uncertain / not-delivered) stay
--   callable so in-flight PostOnce posts can still be reconciled.
--
-- STAGE 2 — removes the PostOnce objects, ONLY if nothing could have been
--   delivered. It aborts (and changes nothing) if any PostOnce row was ever
--   sent or carries a PostOnce post id; in that case keep Stage 1 only and
--   export those rows before any further removal. Rows that were never sent
--   (scheduled/cancelled/etc.) and the connection metadata are dropped; VOOM
--   stores no PostOnce tokens, and the PostOnce account itself is untouched.
--   draft_tiktok_provider_claims is dropped: it only mirrors queue state.

-- ===================== STAGE 1 =====================
begin;
-- Block concurrent PostOnce sends and direct-queue writes until commit, so the
-- "may have reached PostOnce" decision below cannot go stale.
lock table public.postonce_tiktok_publish_queue in exclusive mode;
lock table public.tiktok_publish_queue in share row exclusive mode;
revoke execute on function public.sync_approved_postonce_tiktok_draft(uuid, uuid, bigint, timestamptz, text, jsonb, text) from service_role;
revoke execute on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) from service_role;
revoke execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) from service_role;
revoke execute on function public.return_postonce_tiktok_claim(uuid, uuid, uuid, text, text) from service_role;
drop trigger if exists mara_drafts_withdraw_unapproved_postonce_jobs on public.mara_drafts;
drop trigger if exists businesses_pause_postonce_tiktok_jobs on public.businesses;
-- Never-sent rows can no longer be sent: cancel them (no row is deleted).
update public.postonce_tiktok_publish_queue
   set status = 'cancelled', claimed_at = null, claim_token = null, parked_status = null
 where first_sent_at is null and postonce_post_id is null
   and status in ('scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'sending');
-- Release PostOnce claims only for drafts PostOnce can never have received.
delete from public.draft_tiktok_provider_claims c
 where c.provider = 'postonce'
   and not exists (select 1 from public.postonce_tiktok_publish_queue q
                    where q.owner_user_id = c.owner_user_id and q.draft_id = c.draft_id
                      and (q.first_sent_at is not null or q.postonce_post_id is not null));
do $$
begin
  if exists (select 1 from public.draft_tiktok_provider_claims where provider = 'postonce') then
    raise notice 'postonce_rollback_stage1_kept_direct_guard: drafts that may have reached PostOnce stay exclusive';
  else
    drop trigger if exists tiktok_publish_queue_provider_guard on public.tiktok_publish_queue;
  end if;
end $$;
commit;

-- ===================== STAGE 2 =====================
begin;
lock table public.postonce_tiktok_publish_queue in access exclusive mode;
do $$
begin
  if exists (select 1 from public.postonce_tiktok_publish_queue
              where first_sent_at is not null or postonce_post_id is not null) then
    raise exception 'postonce_rollback_blocked_potentially_delivered_rows'
      using hint = 'Keep stage 1 only. Export and reconcile these rows before removing PostOnce objects.';
  end if;
end $$;


drop function public.record_postonce_tiktok_outcome(uuid, uuid, text, text, text, text);
drop function public.confirm_postonce_tiktok_not_delivered(uuid, uuid, text);
drop function public.fail_postonce_tiktok_send(uuid, uuid, uuid, text);
drop function public.record_postonce_tiktok_accepted(uuid, uuid, text, text);
drop function public.record_postonce_tiktok_send_uncertain(uuid, uuid, uuid, text);
drop function public.return_postonce_tiktok_claim(uuid, uuid, uuid, text, text);
drop function public.begin_postonce_tiktok_send(uuid, uuid, uuid);
drop function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval);
drop function public.release_tiktok_draft_provider(uuid, uuid);
drop function public.cancel_postonce_tiktok_publish_queue_item(uuid, uuid);
drop function public.sync_approved_postonce_tiktok_draft(uuid, uuid, bigint, timestamptz, text, jsonb, text);
drop function public.consume_postonce_connect_state(uuid, text);
drop function public.create_postonce_connect_state(uuid, text, integer);
drop function public.set_postonce_tiktok_connection_status(uuid, text);
drop function public.record_postonce_tiktok_connection(uuid, uuid, text, text, text, text);
-- Tables after the functions whose signatures use their row types;
-- trigger functions after the tables that carry the triggers.
drop trigger if exists tiktok_publish_queue_provider_guard on public.tiktok_publish_queue;
drop table public.postonce_tiktok_publish_queue;
drop table public.postonce_tiktok_connections;
drop table public.postonce_connect_states;
drop table public.postonce_status_semantics;
drop table public.draft_tiktok_provider_claims;
drop function public.pause_postonce_tiktok_autopilot_jobs();
drop function public.withdraw_unapproved_postonce_tiktok_jobs();
drop function public.postonce_tiktok_queue_provider_guard();
drop function public.postonce_tiktok_queue_paused_guard();
drop function public.postonce_tiktok_queue_guard();
drop function public.postonce_bounded_raw(text);
drop function public.postonce_status_meaning(text);
drop function public.postonce_tiktok_connections_guard();
drop function public.tiktok_publish_queue_provider_guard();
drop function public.claim_tiktok_draft_provider(uuid, uuid, text);
commit;
