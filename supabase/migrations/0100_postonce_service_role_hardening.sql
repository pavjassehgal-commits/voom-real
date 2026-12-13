-- 0100 — PostOnce TikTok: remove service_role's unused default privileges.
--
-- Production's default privileges give service_role TRUNCATE, REFERENCES,
-- TRIGGER and MAINTAIN (`Dxtm`) on every table `postgres` creates in public.
-- 0096–0098 already revoked them on the webhook-event (partly), media-URL,
-- send-authorization and emergency-stop tables; the other PostOnce tables
-- still inherit them. None is used:
--   TRUNCATE   — the application never truncates; TRUNCATE skips the row
--                guard triggers, so it is the one privilege that could erase
--                queue, consent and send history without any guard firing.
--   REFERENCES — only needed to CREATE a foreign key pointing at the table;
--                service_role creates no tables (and has no CREATE on public).
--   TRIGGER    — only needed to CREATE a trigger on the table.
--   MAINTAIN   — VACUUM/ANALYZE/REINDEX/CLUSTER/LOCK; maintenance runs as the
--                owner, and no application path locks these tables.
-- Every RPC and trigger function is SECURITY DEFINER owned by postgres, and
-- foreign-key checks run as the table owner, so none of them depends on
-- service_role holding these privileges.
--
-- Revokes exactly TRUNCATE, REFERENCES, TRIGGER and MAINTAIN from
-- service_role on the nine PostOnce tables (a no-op where already absent).
-- Leaves untouched: 0099's SELECT and column UPDATE, 0098's SELECT on the stop
-- and authorizations, every EXECUTE, every RLS policy, the authenticated
-- owner-read column grants, and the postgres owner. Grants nothing to anyone.
-- Idempotent and self-verifying. Requires 0099.
--
-- Rollback: supabase/rollbacks/0100_postonce_service_role_hardening.sql.

do $$
begin
  if to_regclass('public.postonce_tiktok_emergency_stop') is null
     or not has_column_privilege('service_role', 'public.postonce_tiktok_publish_queue', 'status', 'update') then
    raise exception 'postonce_0100_requires_0099';
  end if;
end $$;

revoke truncate, references, trigger, maintain on table
  public.draft_tiktok_provider_claims,
  public.postonce_connect_states,
  public.postonce_status_semantics,
  public.postonce_tiktok_connections,
  public.postonce_tiktok_publish_queue,
  public.postonce_webhook_events,
  public.postonce_tiktok_media_urls,
  public.postonce_tiktok_send_authorizations,
  public.postonce_tiktok_emergency_stop
from service_role;

-- Fail the migration (rolling it back) unless the result is exactly right.
do $$
declare
  t text;
  p text;
begin
  foreach t in array array['draft_tiktok_provider_claims', 'postonce_connect_states', 'postonce_status_semantics',
    'postonce_tiktok_connections', 'postonce_tiktok_publish_queue', 'postonce_webhook_events',
    'postonce_tiktok_media_urls', 'postonce_tiktok_send_authorizations', 'postonce_tiktok_emergency_stop'] loop
    foreach p in array array['truncate', 'references', 'trigger', 'maintain'] loop
      if has_table_privilege('service_role', 'public.' || t, p) then
        raise exception 'postonce_0100_privilege_remains:%:%', t, p;
      end if;
    end loop;
    -- Client roles hold no table-level privilege at all (owner-read is column-level).
    foreach p in array array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain'] loop
      if has_table_privilege('anon', 'public.' || t, p)
         or (p <> 'select' and has_table_privilege('authenticated', 'public.' || t, p)) then
        raise exception 'postonce_0100_client_role_privilege:%:%', t, p;
      end if;
    end loop;
  end loop;
  -- What the application needs is still there.
  foreach t in array array['postonce_tiktok_publish_queue', 'postonce_tiktok_connections', 'draft_tiktok_provider_claims'] loop
    if not has_table_privilege('service_role', 'public.' || t, 'select') then
      raise exception 'postonce_0100_service_role_select_lost:%', t;
    end if;
  end loop;
  if not has_column_privilege('service_role', 'public.postonce_tiktok_publish_queue', 'status', 'update')
     or not has_function_privilege('service_role', 'public.postonce_valid_platform_post_url(text)', 'execute')
     or not has_function_privilege('service_role', 'public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval)', 'execute') then
    raise exception 'postonce_0100_service_role_access_lost';
  end if;
end $$;
