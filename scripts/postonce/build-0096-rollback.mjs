// Generates supabase/rollbacks/0096_postonce_partner_contract.sql. The 0095
// function bodies are copied VERBATIM from the 0095 migration (installed on
// staging), so the rollback restores exactly what 0095 defined.
//   node scripts/postonce/build-0096-rollback.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const src = readFileSync(`${repo}/supabase/migrations/0095_postonce_tiktok_provider.sql`, 'utf8');
function extract(name) {
  const start = src.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error('missing ' + name);
  const end = src.indexOf('end $$;', start);
  if (end < 0) throw new Error('no end ' + name);
  return src.slice(start, end + 'end $$;'.length);
}
const fns = ['postonce_tiktok_queue_guard', 'claim_due_postonce_tiktok_jobs', 'begin_postonce_tiktok_send', 'record_postonce_tiktok_send_uncertain'];
const bodies = fns.map(extract);
const out = `-- 0096 rollback: restores the exact 0095 objects. REVERT THE DEPENDENT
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
${bodies.join('\n\n')}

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
`;
writeFileSync(`${repo}/supabase/rollbacks/0096_postonce_partner_contract.sql`, out);
console.log('written', out.length);
