-- Rollback for 0102_instagram_granted_scopes.sql.
-- Order: revert the app (it passes p_granted_scopes) BEFORE running this.
-- Loses only the granted-scope evidence. Connections, scopes, tokens, status and
-- publishing are untouched. The 12-argument function below is the exact Production
-- body captured with pg_get_functiondef on 2026-12-13 (identical to 0023), with
-- Production's ACL {postgres=X, service_role=X}.
-- No BEGIN/COMMIT here on purpose: the approved procedure
-- (supabase/ops/0102_instagram_granted_scopes.rollback.sql) owns the transaction,
-- timeouts, removal of the exact 0102 ledger receipt and the PostgREST reload.

lock table public.instagram_connections in access exclusive mode;

drop trigger instagram_connections_clear_stale_grant on public.instagram_connections;
drop function public.instagram_connections_clear_stale_grant();

drop function public.save_instagram_connection(
  uuid, text, text, text, text, text, text[], timestamptz, text, text, text, smallint, text[]
);

create function public.save_instagram_connection(p_owner_user_id uuid, p_instagram_user_id text, p_username text, p_display_name text, p_account_type text, p_profile_picture_url text, p_scopes text[], p_token_expires_at timestamp with time zone, p_encrypted_access_token text, p_token_iv text, p_token_auth_tag text, p_key_version smallint DEFAULT 1)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  connection_uuid uuid;
begin
  insert into public.instagram_connections (
    owner_user_id, instagram_user_id, username, display_name, account_type,
    profile_picture_url, scopes, status, token_expires_at, last_synced_at,
    connected_at, disconnected_at
  ) values (
    p_owner_user_id, p_instagram_user_id, p_username, p_display_name, p_account_type,
    p_profile_picture_url, p_scopes, 'connected', p_token_expires_at, now(), now(), null
  )
  on conflict (owner_user_id) do update set
    instagram_user_id = excluded.instagram_user_id,
    username = excluded.username,
    display_name = excluded.display_name,
    account_type = excluded.account_type,
    profile_picture_url = excluded.profile_picture_url,
    scopes = excluded.scopes,
    status = 'connected',
    token_expires_at = excluded.token_expires_at,
    last_synced_at = now(),
    connected_at = now(),
    disconnected_at = null
  returning id into connection_uuid;

  insert into public.instagram_connection_secrets (
    connection_id, owner_user_id, encrypted_access_token, token_iv, token_auth_tag, key_version
  ) values (
    connection_uuid, p_owner_user_id, p_encrypted_access_token, p_token_iv,
    p_token_auth_tag, coalesce(p_key_version, 1)
  )
  on conflict (connection_id) do update set
    owner_user_id = excluded.owner_user_id,
    encrypted_access_token = excluded.encrypted_access_token,
    token_iv = excluded.token_iv,
    token_auth_tag = excluded.token_auth_tag,
    key_version = excluded.key_version;

  return connection_uuid;
end;
$function$;

revoke all on function public.save_instagram_connection(
  uuid, text, text, text, text, text, text[], timestamptz, text, text, text, smallint
) from public, anon, authenticated;
grant execute on function public.save_instagram_connection(
  uuid, text, text, text, text, text, text[], timestamptz, text, text, text, smallint
) to service_role;

alter table public.instagram_connections drop constraint instagram_connections_scope_evidence_check;
alter table public.instagram_connections
  drop column scope_evidence,
  drop column scopes_verified_at,
  drop column granted_scopes;
