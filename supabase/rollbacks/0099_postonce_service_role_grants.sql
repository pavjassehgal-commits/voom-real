-- 0099 rollback: removes ONLY the service_role privileges 0099 adds (SELECT
-- on three tables, UPDATE on four queue columns, EXECUTE on two validators).
--
-- REVERT THE DEPENDENT APPLICATION FIRST (or roll back 0095–0098 as well):
-- without these privileges the PostOnce reads fail closed, which blocks
-- TikTok drafts, campaigns, the plan workflow and post deletion for any
-- customer the reads touch. Production commit 6717c01 does not read these
-- tables and is unaffected.
--
-- GUARDED: refuses (raises, changes nothing) unless service_role holds
-- exactly what 0099 produces on top of Production's default privileges:
-- table-level `rDxtm` on the three tables, column-level UPDATE on only
-- status, claimed_at, claim_token and failure_code of the queue, and EXECUTE
-- (held by postgres and service_role only) on the two validators. On a
-- database whose defaults already granted service_role more (staging), the
-- SELECT predates 0099, so this rollback refuses rather than remove it.
--
-- One transaction (psql -v ON_ERROR_STOP=1). Changes only service_role's
-- privileges; touches no rows, function bodies, policies, triggers or other
-- roles.

begin;

do $$
declare
  t text;
  v_table text;
  v_cols text;
begin
  foreach t in array array['postonce_tiktok_publish_queue', 'postonce_tiktok_connections', 'draft_tiktok_provider_claims'] loop
    select string_agg(a.privilege_type, ',' order by a.privilege_type) into v_table
      from pg_class c, aclexplode(c.relacl) a
     where c.oid = ('public.' || t)::regclass
       and a.grantee = 'service_role'::regrole;
    if v_table is distinct from 'MAINTAIN,REFERENCES,SELECT,TRIGGER,TRUNCATE' then
      raise exception 'postonce_0099_rollback_refused_unexpected_table_acl:%:%', t, coalesce(v_table, 'none');
    end if;
  end loop;

  select string_agg(att.attname || ':' || a.privilege_type, ',' order by att.attname, a.privilege_type) into v_cols
    from pg_attribute att, aclexplode(att.attacl) a
   where att.attrelid = 'public.postonce_tiktok_publish_queue'::regclass
     and a.grantee = 'service_role'::regrole;
  if v_cols is distinct from 'claim_token:UPDATE,claimed_at:UPDATE,failure_code:UPDATE,status:UPDATE' then
    raise exception 'postonce_0099_rollback_refused_unexpected_column_acl:%', coalesce(v_cols, 'none');
  end if;

  foreach t in array array['public.postonce_valid_platform_post_id(text)', 'public.postonce_valid_platform_post_url(text)'] loop
    select coalesce(proacl::text, 'default') into v_table from pg_proc where oid = t::regprocedure;
    if v_table is distinct from '{postgres=X/postgres,service_role=X/postgres}' then
      raise exception 'postonce_0099_rollback_refused_unexpected_function_acl:%:%', t, v_table;
    end if;
  end loop;
end $$;

revoke update (status, claimed_at, claim_token, failure_code)
  on table public.postonce_tiktok_publish_queue from service_role;
revoke select on table public.postonce_tiktok_publish_queue from service_role;
revoke select on table public.postonce_tiktok_connections from service_role;
revoke select on table public.draft_tiktok_provider_claims from service_role;
revoke execute on function public.postonce_valid_platform_post_id(text) from service_role;
revoke execute on function public.postonce_valid_platform_post_url(text) from service_role;

commit;
