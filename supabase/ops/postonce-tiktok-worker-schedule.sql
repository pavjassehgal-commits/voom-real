-- PostOnce TikTok publish worker schedule. MANUAL OPS FILE, NOT A MIGRATION.
-- Activation step only, after 0105 and the matching app deployment, with a
-- separate owner approval and Production identity verification. Creates ONE
-- job; never rewrites, renames or re-enables any other job. Reuses the existing
-- Vault reference to the Production CRON_SECRET (never printed, never rotated).
-- With either PostOnce stop engaged the job only reconciles and reports counts.
-- Rollback: supabase/ops/postonce-tiktok-worker-unschedule.sql.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
do $schedule$
begin
  if to_regclass('cron.job') is null or to_regclass('vault.decrypted_secrets') is null
    or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null
    or to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'Required pg_cron/pg_net/Vault objects are missing; no jobs changed';
  end if;
  if to_regclass('public.postonce_tiktok_business_releases') is null then
    raise exception '0105 is not applied; no jobs changed';
  end if;
  if (select count(*) from vault.decrypted_secrets where name = 'voom_instagram_cron_secret') <> 1
    or not exists (select 1 from vault.decrypted_secrets where name = 'voom_instagram_cron_secret'
      and decrypted_secret is not null and length(btrim(decrypted_secret)) > 0) then
    raise exception 'Required Vault reference is missing, empty or ambiguous; no jobs changed';
  end if;
  -- No LOCK on cron.job: the Management API role lacks it (42501). The name/route guard
  -- below runs in the same statement as the create, and a duplicate name aborts.
  if exists (select 1 from cron.job where jobname = 'voom-postonce-tiktok-publish-5m'
             or command like '%/api/cron/postonce-tiktok-publish%') then
    raise exception 'A PostOnce worker job already exists; no jobs changed';
  end if;
  perform cron.schedule('voom-postonce-tiktok-publish-5m', '*/5 * * * *', $command$select net.http_post(
  url := 'https://voom.today/api/cron/postonce-tiktok-publish',
  headers := jsonb_build_object('Authorization', 'Bearer ' ||
    (select decrypted_secret from vault.decrypted_secrets where name = 'voom_instagram_cron_secret')),
  body := '{}'::jsonb, timeout_milliseconds := 70000
);$command$);
end $schedule$;
-- Readback without the command text (it references the secret by name only).
select jobid, jobname, schedule, active from cron.job where jobname = 'voom-postonce-tiktok-publish-5m';
commit;
