-- 0125: Name the failed videos whose credits were never returned.
--
-- A video is charged when the provider accepts it. If it then fails for good the
-- app refunds it at once; this read lets the worker find any that were missed.
--
--   * read-only: it changes no row, and refunds still go through 0087's
--     refund_media_credits, which moves a charge to refunded once;
--   * a job Voom itself timed out can still deliver for 24 hours, so it is only
--     listed after 25: a refund can never be followed by the finished video;
--   * a job the provider may or may not have accepted is never listed; its
--     credits stay held for an operator (0114, 0116).
--
-- service_role only. No table, policy or existing function changes.
-- Undo: supabase/rollbacks/0125_failed_video_refund_sweep.sql

create function public.list_unrefunded_failed_videos(p_limit integer default 25)
returns table (owner_user_id uuid, generation_id text)
language sql stable security definer set search_path = '' as $$
  select g.owner_user_id, g.id::text
  from public.mara_media_generations g
  join public.voom_credit_ledger l
    on l.owner_user_id = g.owner_user_id and l.generation_id = g.id::text and l.media_type = 'video'
  where g.media_type = 'video' and g.status = 'failed' and g.storage_path is null
    and l.status in ('reserved', 'settled')
    and coalesce(g.error_code, '') not in ('submission_uncertain', 'planning_submission_uncertain')
    and case
      -- Accepted by the provider, then failed.
      when g.provider_job_id is not null then
        g.error_code is distinct from 'provider_timeout' or g.created_at < now() - interval '25 hours'
      -- Never accepted: only outcomes that prove it, and only while still reserved.
      else l.status = 'reserved' and g.updated_at < now() - interval '10 minutes' and (
        g.error_code in ('rate_limited', 'rejected', 'insufficient_credits', 'unsupported_input', 'not_configured', 'preparation_failed')
        or (g.error_code = 'provider_timeout' and g.provider_diagnostic ->> 'reason' = 'abandoned_before_submission'))
    end
  order by g.created_at, g.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100);
$$;

revoke all on function public.list_unrefunded_failed_videos(integer) from public, anon, authenticated;
grant execute on function public.list_unrefunded_failed_videos(integer) to service_role;
