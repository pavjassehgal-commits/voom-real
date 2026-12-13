-- 0100 rollback: gives service_role back EXACTLY the privileges 0100 removed
-- on Production — TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on the five
-- 0095 tables, and REFERENCES, TRIGGER and MAINTAIN on postonce_webhook_events
-- — restoring the post-0099 ACLs byte-for-byte. It re-opens TRUNCATE (which
-- skips the row guards), so use it only to undo 0100 itself.
--
-- GUARDED: refuses (raises, changes nothing) unless service_role's
-- table-level privileges are exactly what 0100 leaves on Production defaults:
-- SELECT on the queue, connections, provider claims, emergency stop and send
-- authorizations, and nothing on the connect states, status semantics,
-- webhook events and media URLs. On a database with different defaults
-- (staging) the pre-0100 state was different, so it refuses rather than guess.
--
-- One transaction (psql -v ON_ERROR_STOP=1). Changes only service_role's
-- table privileges; touches no rows, functions, policies, triggers, column
-- grants or other roles.

begin;

do $$
declare
  r record;
  v text;
begin
  for r in select * from (values
      ('draft_tiktok_provider_claims', 'SELECT'),
      ('postonce_connect_states', ''),
      ('postonce_status_semantics', ''),
      ('postonce_tiktok_connections', 'SELECT'),
      ('postonce_tiktok_publish_queue', 'SELECT'),
      ('postonce_webhook_events', ''),
      ('postonce_tiktok_media_urls', ''),
      ('postonce_tiktok_send_authorizations', 'SELECT'),
      ('postonce_tiktok_emergency_stop', 'SELECT')) as x(t, expected) loop
    select coalesce(string_agg(a.privilege_type, ',' order by a.privilege_type), '') into v
      from pg_class c, aclexplode(c.relacl) a
     where c.oid = ('public.' || r.t)::regclass and a.grantee = 'service_role'::regrole;
    if v is distinct from r.expected then
      raise exception 'postonce_0100_rollback_refused_unexpected_table_acl:%:%', r.t, v;
    end if;
  end loop;
end $$;

grant truncate, references, trigger, maintain on table
  public.draft_tiktok_provider_claims,
  public.postonce_connect_states,
  public.postonce_status_semantics,
  public.postonce_tiktok_connections,
  public.postonce_tiktok_publish_queue
to service_role;
grant references, trigger, maintain on table public.postonce_webhook_events to service_role;

commit;
