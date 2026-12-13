-- 0102 Instagram granted-scope evidence (additive).
--
-- `scopes` keeps holding what Voom REQUESTED and keeps driving publish readiness.
-- These new columns record only what Meta itself CONFIRMED in the OAuth code
-- exchange, and when. Every existing row becomes 'unverified' through the column
-- defaults: no backfill, and no change to status, scopes, expiry, tokens or publishing.
--
-- save_instagram_connection gains one trailing optional argument, p_granted_scopes
-- (default null = unverified). The old 12-argument function is dropped and the new
-- one created in the same transaction. Adding a second, overloaded version instead
-- would make the existing 12-argument named call ambiguous and break connecting.
-- The body is the 0023 body (identical to Production), plus the evidence columns.
--
-- A BEFORE UPDATE trigger clears the evidence whenever any OTHER writer changes
-- the Instagram identity, disconnects, marks access revoked, or erases the row
-- (disconnect, failed renewal, Meta data-deletion erasure). Token renewal and
-- expiry keep it. "Other writer" is decided by an explicit marker that only
-- save_instagram_connection sets around its own upsert (and clears again), never by
-- comparing timestamps: now() is constant inside a transaction, so two confirmed
-- saves in one transaction must not look like a foreign update.
--
-- TRUST BOUNDARY of that marker (voom.instagram_scope_evidence_writer):
-- * It only tells the trigger "this UPDATE is save_instagram_connection's own upsert".
--   It is NOT authentication, and it does NOT prove or authenticate Meta permissions.
--   Evidence comes solely from the server-side OAuth code exchange, which the app passes
--   to save_instagram_connection; the CHECK constraint bounds what can be stored.
-- * It is an ordinary custom setting. Any privileged DIRECT SQL session (postgres,
--   supabase_admin, or a session that can SET ROLE service_role) can set it and then
--   call another writer (e.g. disconnect_instagram_connection) so that stale evidence
--   is NOT cleared. Such sessions can already write these columns or call the writers
--   directly, so this adds no new capability that matters for authorization.
-- * It is not reachable through PostgREST: each RPC runs in its own transaction,
--   set_config is not an exposed function, and no exposed function sets a caller-chosen
--   setting.
-- * Consequence: scope_evidence is advisory evidence. Publish readiness does not read it.
--   Any future enforcement must re-check status and identity, and must not treat
--   meta_confirmed on a non-connected row as current.
--
-- No grants are added. authenticated keeps table-level SELECT (owner-only via RLS),
-- which now includes the three new non-secret columns. Writes stay service_role-only
-- through SECURITY DEFINER functions.
-- Rollback: supabase/rollbacks/0102_instagram_granted_scopes.sql (revert the app first).
--
-- No BEGIN/COMMIT here on purpose: the approved execution procedure
-- (supabase/ops/0102_instagram_granted_scopes.apply.sql) owns the transaction, the
-- lock and statement timeouts, the exact ledger receipt and the PostgREST reload.

alter table public.instagram_connections
  add column granted_scopes text[] null,
  add column scopes_verified_at timestamptz null,
  add column scope_evidence text not null default 'unverified';

alter table public.instagram_connections
  add constraint instagram_connections_scope_evidence_check check (
    (scope_evidence = 'unverified' and granted_scopes is null and scopes_verified_at is null)
    or (
      scope_evidence = 'meta_confirmed'
      and granted_scopes is not null
      and scopes_verified_at is not null
      and cardinality(granted_scopes) between 1 and 3
      and granted_scopes <@ array[
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_insights'
      ]::text[]
    )
  );

comment on column public.instagram_connections.granted_scopes is
  'Scopes Meta confirmed in the OAuth code exchange; null when Meta did not confirm (unverified).';
comment on column public.instagram_connections.scopes_verified_at is
  'When Meta confirmed granted_scopes; null when unverified.';
comment on column public.instagram_connections.scope_evidence is
  'unverified | meta_confirmed. Written only by save_instagram_connection; cleared on identity change, disconnect, revocation or erasure.';

drop function public.save_instagram_connection(
  uuid, text, text, text, text, text, text[], timestamptz, text, text, text, smallint
);

create function public.save_instagram_connection(
  p_owner_user_id uuid,
  p_instagram_user_id text,
  p_username text,
  p_display_name text,
  p_account_type text,
  p_profile_picture_url text,
  p_scopes text[],
  p_token_expires_at timestamptz,
  p_encrypted_access_token text,
  p_token_iv text,
  p_token_auth_tag text,
  p_key_version smallint default 1,
  p_granted_scopes text[] default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  connection_uuid uuid;
  v_granted text[];
  v_verified_at timestamptz;
  v_evidence text := 'unverified';
begin
  if p_granted_scopes is not null then
    select array_agg(distinct s order by s) into v_granted
    from unnest(p_granted_scopes) as s
    where s is not null;
    if v_granted is null
      or not v_granted <@ array[
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_insights'
      ]::text[] then
      raise exception 'instagram_granted_scopes_invalid';
    end if;
    v_verified_at := now();
    v_evidence := 'meta_confirmed';
  end if;

  -- Marks the next upsert as THE evidence writer, so the stale-grant trigger leaves the
  -- evidence written here alone. Transaction-local, and cleared right after the upsert so
  -- any later update in the same transaction is treated as a foreign writer again.
  perform set_config('voom.instagram_scope_evidence_writer', 'save_instagram_connection', true);

  insert into public.instagram_connections (
    owner_user_id, instagram_user_id, username, display_name, account_type,
    profile_picture_url, scopes, status, token_expires_at, last_synced_at,
    connected_at, disconnected_at, granted_scopes, scopes_verified_at, scope_evidence
  ) values (
    p_owner_user_id, p_instagram_user_id, p_username, p_display_name, p_account_type,
    p_profile_picture_url, p_scopes, 'connected', p_token_expires_at, now(), now(), null,
    v_granted, v_verified_at, v_evidence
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
    disconnected_at = null,
    -- Every (re)connect replaces the evidence: a new consent never inherits an old grant.
    granted_scopes = excluded.granted_scopes,
    scopes_verified_at = excluded.scopes_verified_at,
    scope_evidence = excluded.scope_evidence
  returning id into connection_uuid;

  perform set_config('voom.instagram_scope_evidence_writer', '', true);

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
$$;

revoke all on function public.save_instagram_connection(
  uuid, text, text, text, text, text, text[], timestamptz, text, text, text, smallint, text[]
) from public, anon, authenticated;
grant execute on function public.save_instagram_connection(
  uuid, text, text, text, text, text, text[], timestamptz, text, text, text, smallint, text[]
) to service_role;

create function public.instagram_connections_clear_stale_grant()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- save_instagram_connection writes the evidence itself (verified or unverified) and
  -- marks its own upsert. Every other update that changes the identity, disconnects,
  -- revokes or erases the row loses the evidence, whatever the timestamps say.
  if coalesce(current_setting('voom.instagram_scope_evidence_writer', true), '') = 'save_instagram_connection' then
    return new;
  end if;
  if (
       new.instagram_user_id is distinct from old.instagram_user_id
       or new.status in ('disconnected', 'revoked')
       or coalesce(cardinality(new.scopes), 0) = 0
     ) then
    new.granted_scopes := null;
    new.scopes_verified_at := null;
    new.scope_evidence := 'unverified';
  end if;
  return new;
end;
$$;

revoke all on function public.instagram_connections_clear_stale_grant() from public, anon, authenticated, service_role;

create trigger instagram_connections_clear_stale_grant
  before update on public.instagram_connections
  for each row execute function public.instagram_connections_clear_stale_grant();
