-- 0122: The operator role, and evidence of when scheduled jobs really ran.
--
-- 1. admin_memberships may hold 'operator' as well as 'viewer'. Both read the
--    console; only an operator may use the existing, already audited functions
--    behind plan changes, credit grants (0093) and stuck-generation recovery
--    (0114). Roles stay immutable: changing one is a revoke plus a new grant by
--    the database owner. No application role can grant either.
-- 2. admin_worker_history(): fixed-shape, read-only summary of pg_cron's own
--    run log. It says a schedule FIRED, not that the work behind it succeeded.
--    Commands (which carry the cron credential) and raw messages never leave.
--
-- Additive. No customer table, policy or function is changed.
begin;

alter table public.admin_memberships drop constraint admin_memberships_role_check;
alter table public.admin_memberships add constraint admin_memberships_role_check check (role in ('viewer', 'operator'));

create or replace function public.admin_worker_history(p_hours integer default 24)
returns table (job text, schedule text, active boolean, runs bigint, failures bigint, last_started_at timestamptz, last_status text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_hours is null or p_hours not between 1 and 168 then raise exception 'invalid_worker_history_window'; end if;
  if to_regclass('cron.job') is null or to_regclass('cron.job_run_details') is null then
    raise exception using errcode = '42P01', message = 'worker_history_not_available';
  end if;
  return query execute $q$
    select left(j.jobname, 80)::text, left(j.schedule, 40)::text, j.active,
      count(d.start_time), count(d.start_time) filter (where d.status = 'failed'), max(d.start_time),
      (array_agg(d.status order by d.start_time desc nulls last))[1]::text
    from cron.job j left join cron.job_run_details d on d.jobid = j.jobid and d.start_time >= now() - make_interval(hours => $1)
    group by j.jobid, j.jobname, j.schedule, j.active order by 1 limit 50 $q$ using p_hours;
end $$;
revoke all on function public.admin_worker_history(integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_worker_history(integer) to service_role;

commit;
