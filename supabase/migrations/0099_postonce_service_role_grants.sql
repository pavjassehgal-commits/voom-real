-- 0099 — PostOnce TikTok: service-role table privileges (ADDITIVE ONLY).
--
-- Why: Production's default privileges for tables that `postgres` creates in
-- `public` give service_role only TRUNCATE, REFERENCES, TRIGGER and MAINTAIN
-- (`Dxtm`). Staging's give it everything, so staging never showed that
-- 0095–0098 grant service_role EXECUTE on every RPC but no SELECT on the
-- tables the server reads directly with the service-role client. Applied to
-- Production as written, those reads fail with 42501 and the always-on,
-- fail-closed in-flight checks break TikTok drafts, campaigns, the plan
-- workflow and post deletion.
--
-- What this grants, to service_role ONLY (every grant is derived from a
-- direct table read or write in lib/postonce; RPCs are SECURITY DEFINER and
-- already have EXECUTE):
--   SELECT on postonce_tiktok_publish_queue  — in-flight locks and media holds,
--          post sheet, draft cancellation, webhook and reconciliation reads.
--   SELECT on postonce_tiktok_connections    — connection status, notice,
--          post sheet and webhook account check.
--   SELECT on draft_tiktok_provider_claims   — which provider holds a draft.
--   UPDATE (status, claimed_at, claim_token, failure_code)
--          on postonce_tiktok_publish_queue  — the worker's single fenced
--          'sending' → 'unresolved' transition (no RPC exists for it). The
--          queue guard triggers still decide which transitions are legal.
--   EXECUTE on postonce_valid_platform_post_id(text) and
--          postonce_valid_platform_post_url(text) — the queue's CHECK
--          constraints call these, and PostgreSQL checks EXECUTE for the
--          updating role, so without them that UPDATE fails with 42501. Both
--          are IMMUTABLE, SECURITY INVOKER SQL regex predicates that read no
--          table (0097 already grants postonce_valid_media_path, the third
--          constraint helper, to service_role for the same reason).
--
-- Nothing is granted to anon, authenticated or PUBLIC, and nothing is
-- revoked. No RLS policy, function, trigger, constraint, emergency stop or
-- send authorization changes. Every statement is idempotent; on a database
-- whose defaults already grant more (staging), only the explicit column and
-- function grants are new entries.
--
-- Rollback: supabase/rollbacks/0099_postonce_service_role_grants.sql.

do $$
begin
  if to_regclass('public.postonce_tiktok_publish_queue') is null
     or to_regclass('public.postonce_tiktok_connections') is null
     or to_regclass('public.draft_tiktok_provider_claims') is null
     or to_regclass('public.postonce_tiktok_emergency_stop') is null then
    raise exception 'postonce_0099_requires_0095_to_0098';
  end if;
end $$;

grant select on table public.postonce_tiktok_publish_queue to service_role;
grant select on table public.postonce_tiktok_connections to service_role;
grant select on table public.draft_tiktok_provider_claims to service_role;
grant update (status, claimed_at, claim_token, failure_code)
  on table public.postonce_tiktok_publish_queue to service_role;
grant execute on function public.postonce_valid_platform_post_id(text) to service_role;
grant execute on function public.postonce_valid_platform_post_url(text) to service_role;

-- Fail the migration (rolling it back) unless the result is exactly right.
do $$
declare
  t text;
begin
  foreach t in array array['postonce_tiktok_publish_queue', 'postonce_tiktok_connections', 'draft_tiktok_provider_claims'] loop
    if not has_table_privilege('service_role', 'public.' || t, 'select') then
      raise exception 'postonce_0099_service_role_select_missing:%', t;
    end if;
    if has_table_privilege('anon', 'public.' || t, 'select')
       or has_table_privilege('authenticated', 'public.' || t, 'select') then
      raise exception 'postonce_0099_client_role_table_select:%', t;
    end if;
  end loop;
  if not has_column_privilege('service_role', 'public.postonce_tiktok_publish_queue', 'status', 'update') then
    raise exception 'postonce_0099_service_role_update_missing';
  end if;
  if not has_function_privilege('service_role', 'public.postonce_valid_platform_post_id(text)', 'execute')
     or not has_function_privilege('service_role', 'public.postonce_valid_platform_post_url(text)', 'execute') then
    raise exception 'postonce_0099_service_role_execute_missing';
  end if;
  if has_function_privilege('anon', 'public.postonce_valid_platform_post_url(text)', 'execute')
     or has_function_privilege('authenticated', 'public.postonce_valid_platform_post_url(text)', 'execute')
     or has_function_privilege('anon', 'public.postonce_valid_platform_post_id(text)', 'execute')
     or has_function_privilege('authenticated', 'public.postonce_valid_platform_post_id(text)', 'execute') then
    raise exception 'postonce_0099_client_role_execute';
  end if;
end $$;
