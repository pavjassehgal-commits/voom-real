-- Engage the database stop first; leaves 0105, manual releases and all customer data intact.
do $$ begin
  if coalesce((select engaged from public.postonce_tiktok_emergency_stop where id), false) is not true
    then raise exception 'postonce_0106_rollback_requires_engaged_stop'; end if;
end $$;
drop trigger if exists postonce_auto_release_on_onboarding on public.businesses;
drop function if exists public.postonce_auto_release_on_onboarding();
drop function if exists public.exclude_postonce_tiktok_business(uuid,text);
-- Revoke only automatic rows. Keep tombstones so rollback cannot revive them.
update public.postonce_tiktok_business_releases
   set revoked_at=now(),revoked_reason='automatic_rollback'
 where released_by='automatic_onboarding' and revoked_at is null;
drop table if exists public.postonce_tiktok_activation_exclusions;
