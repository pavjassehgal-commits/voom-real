// Generates supabase/rollbacks/0097_postonce_durable_media.sql. The 0096
// function bodies are copied VERBATIM from the 0096 migration (installed on
// staging), so the rollback restores exactly what 0096 defined.
//   node scripts/postonce/build-0097-rollback.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const src = readFileSync(`${repo}/supabase/migrations/0096_postonce_partner_contract.sql`, 'utf8');
function extract(name) {
  const start = src.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error('missing ' + name);
  const end = src.indexOf('end $$;', start);
  if (end < 0) throw new Error('no end ' + name);
  return src.slice(start, end + 'end $$;'.length);
}
const bodies = ['postonce_tiktok_queue_guard', 'begin_postonce_tiktok_send'].map(extract);
const out = `-- 0097 rollback: restores the exact 0096 objects. REVERT THE DEPENDENT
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
${bodies.join('\n\n')}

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
`;
writeFileSync(`${repo}/supabase/rollbacks/0097_postonce_durable_media.sql`, out);
console.log('wrote supabase/rollbacks/0097_postonce_durable_media.sql');
