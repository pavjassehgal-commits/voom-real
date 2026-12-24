-- 0118: the data API refuses a session that has ended.
--
-- An access token stays correctly signed for up to an hour after sign-out, a
-- password reset or account deletion. Row security only reads the token, so its
-- holder could keep reading and changing that account's rows by calling the data
-- API directly, without going through the app. PostgREST runs this function at
-- the start of every request; a signed-in request now also needs its session row.
--
-- Server (service_role) and visitor (anon) requests return immediately.
-- Rollback: supabase/rollbacks/0118_live_session_required.sql.
begin;

-- Its own schema, which the data API does not expose: nobody can call it as an RPC.
create schema if not exists api_guard;
revoke all on schema api_guard from public;
grant usage on schema api_guard to anon, authenticated, service_role;

create or replace function api_guard.require_live_session() returns void
language plpgsql stable security definer set search_path = '' as $$
declare v_claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if v_claims is null or v_claims ->> 'role' is distinct from 'authenticated' then return; end if;
  if not exists (
    select 1 from auth.sessions s
     where s.id = (v_claims ->> 'session_id')::uuid and s.user_id = (v_claims ->> 'sub')::uuid
       and (s.not_after is null or s.not_after > now())
  ) then
    raise exception using errcode = 'PT401', message = 'session_ended';
  end if;
end $$;
revoke all on function api_guard.require_live_session() from public;
grant execute on function api_guard.require_live_session() to anon, authenticated, service_role;

-- Refuse to replace a pre-request function somebody else configured.
do $$ begin
  if exists (select 1 from pg_db_role_setting s, unnest(s.setconfig) c
              where c like 'pgrst.db_pre_request=%' and c <> 'pgrst.db_pre_request=api_guard.require_live_session') then
    raise exception '0118: another pre-request function is already configured';
  end if;
end $$;
alter role authenticator set pgrst.db_pre_request = 'api_guard.require_live_session';
notify pgrst, 'reload config';
notify pgrst, 'reload schema';
commit;
