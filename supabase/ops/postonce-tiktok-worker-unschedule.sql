-- Rollback for postonce-tiktok-worker-schedule.sql. Removes ONLY the PostOnce worker job.
-- Engage the database stop first if any send must be prevented immediately:
--   select public.set_postonce_tiktok_emergency_stop(true, 'owner_rollback');
begin;
select cron.unschedule('voom-postonce-tiktok-publish-5m') as removed
 where exists (select 1 from cron.job where jobname = 'voom-postonce-tiktok-publish-5m');
select count(*) as remaining from cron.job where jobname = 'voom-postonce-tiktok-publish-5m';
commit;
