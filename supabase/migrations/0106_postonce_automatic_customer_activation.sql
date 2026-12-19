-- Automatic PostOnce access after completed onboarding. Additive to 0105.
-- Existing operator revocations are never reversed by onboarding or plan edits.
-- Apply with the database emergency stop engaged; rollback in the same state.
do $$ begin
  if coalesce((select engaged from public.postonce_tiktok_emergency_stop where id), false) is not true
    then raise exception 'postonce_0106_requires_engaged_stop'; end if;
  if to_regclass('public.postonce_tiktok_business_releases') is null
    then raise exception 'postonce_0106_requires_0105'; end if;
  if (select md5(prosrc) from pg_catalog.pg_proc
      where oid='public.begin_postonce_tiktok_send(uuid,uuid,uuid)'::regprocedure)
        is distinct from 'a9684b84d68ba362ed4d5fd94bb67869'
    or (select md5(prosrc) from pg_catalog.pg_proc
      where oid='public.claim_due_postonce_tiktok_jobs(integer,timestamptz,integer,interval)'::regprocedure)
        is distinct from '8d1f6f7ac2518b91855fed8251789a91'
    then raise exception 'postonce_0106_unexpected_0105_definition'; end if;
  if to_regclass('public.postonce_tiktok_activation_exclusions') is not null
    then raise exception 'postonce_0106_already_applied'; end if;
end $$;

create table public.postonce_tiktok_activation_exclusions (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  reason text not null check (reason ~ '^[a-z][a-z0-9_]{0,63}$')
);
alter table public.postonce_tiktok_activation_exclusions enable row level security;
revoke all on table public.postonce_tiktok_activation_exclusions from public, anon, authenticated, service_role;
grant select on table public.postonce_tiktok_activation_exclusions to service_role;

-- Known Production review/QA patterns. Separate QA project remains isolated.
insert into public.postonce_tiktok_activation_exclusions(business_id,reason)
select b.id,'production_qa' from public.businesses b
join auth.users u on u.id=b.owner_user_id
where lower(u.email) ~ '\+(voomprodtest|voomstg)[a-z0-9_-]*@|@(test|dev)\.com$|@example\.invalid$|@voom\.today$'
   or coalesce(b.brand_name,'') ~* '(^|[^[:alnum:]])(qa|synthetic|smoke)([^[:alnum:]]|$)|^Voom Prod Test$';

create function public.postonce_auto_release_on_onboarding()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_email text; v_confirmed timestamptz; v_banned timestamptz; v_deleted timestamptz;
  v_limit smallint;
begin
  -- A disabled/incomplete workspace or explicit exclusion closes only an
  -- automatically issued release. A manually revoked row is never revived.
  select u.email, u.email_confirmed_at, u.banned_until, u.deleted_at
    into v_email, v_confirmed, v_banned, v_deleted
    from auth.users u where u.id = new.owner_user_id;
  if new.onboarding_completed is not true or v_confirmed is null or v_deleted is not null
    or v_banned > now() or v_email is null
    or lower(v_email) ~ '\+(voomprodtest|voomstg)[a-z0-9_-]*@'
    or lower(v_email) ~ '@(test|dev)\.com$|@example\.invalid$|@voom\.today$'
    or coalesce(new.brand_name,'') ~* '(^|[^[:alnum:]])(qa|synthetic|smoke)([^[:alnum:]]|$)|^Voom Prod Test$'
    or exists(select 1 from public.postonce_tiktok_activation_exclusions e where e.business_id=new.id) then
    update public.postonce_tiktok_business_releases r
       set revoked_at=now(), revoked_reason='automatic_ineligible'
     where r.business_id=new.id and r.released_by='automatic_onboarding' and r.revoked_at is null;
    return null;
  end if;
  -- Unknown plans fail closed. 0105's database ceiling follows plan changes;
  -- the application applies the same plan limit independently.
  v_limit := case new.plan when 'free' then 1 when 'pro' then 3 when 'max' then 10 else null end;
  if v_limit is null then
    update public.postonce_tiktok_business_releases r
       set revoked_at=now(),revoked_reason='automatic_ineligible'
     where r.business_id=new.id and r.released_by='automatic_onboarding' and r.revoked_at is null;
    return null;
  end if;
  insert into public.postonce_tiktok_business_releases as r
    (business_id,owner_user_id,daily_send_limit,released_by)
    values(new.id,new.owner_user_id,v_limit,'automatic_onboarding')
  on conflict (business_id) do update set daily_send_limit=excluded.daily_send_limit
    where r.revoked_at is null and r.released_by='automatic_onboarding'
      and r.owner_user_id=excluded.owner_user_id;
  return null;
end $$;
revoke all on function public.postonce_auto_release_on_onboarding() from public, anon, authenticated, service_role;
create trigger postonce_auto_release_on_onboarding
after insert or update of onboarding_completed, plan, brand_name on public.businesses
for each row execute function public.postonce_auto_release_on_onboarding();

-- An operator can mark a Production QA/quarantined workspace in one atomic
-- call: it immediately revokes any release and prevents later auto-releases.
create function public.exclude_postonce_tiktok_business(p_business uuid,p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_business is null or p_reason is null or p_reason !~ '^[a-z][a-z0-9_]{0,63}$'
    then raise exception 'postonce_exclusion_invalid'; end if;
  insert into public.postonce_tiktok_activation_exclusions(business_id,reason)
    values(p_business,p_reason) on conflict (business_id) do update set reason=excluded.reason;
  update public.postonce_tiktok_business_releases
     set revoked_at=now(),revoked_reason='operator_exclusion'
   where business_id=p_business and revoked_at is null;
end $$;
revoke all on function public.exclude_postonce_tiktok_business(uuid,text) from public,anon,authenticated;
grant execute on function public.exclude_postonce_tiktok_business(uuid,text) to service_role;

-- Backfill completed, confirmed Production customers. The trigger's eligibility
-- checks apply identically; conflicts cannot undo a revocation or a manual ceiling.
insert into public.postonce_tiktok_business_releases
  (business_id,owner_user_id,daily_send_limit,released_by)
select b.id,b.owner_user_id,
  (case b.plan when 'free' then 1 when 'pro' then 3 when 'max' then 10 end)::smallint,
  'automatic_onboarding'
from public.businesses b join auth.users u on u.id=b.owner_user_id
where b.onboarding_completed and u.email_confirmed_at is not null
  and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
  and u.email is not null
  and lower(u.email) !~ '\+(voomprodtest|voomstg)[a-z0-9_-]*@'
  and lower(u.email) !~ '@(test|dev)\.com$|@example\.invalid$|@voom\.today$'
  and coalesce(b.brand_name,'') !~* '(^|[^[:alnum:]])(qa|synthetic|smoke)([^[:alnum:]]|$)|^Voom Prod Test$'
  and b.plan in ('free','pro','max')
  and not exists(select 1 from public.postonce_tiktok_activation_exclusions e where e.business_id=b.id)
on conflict (business_id) do nothing;
