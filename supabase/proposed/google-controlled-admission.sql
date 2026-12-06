-- UNNUMBERED candidate. Requires unchanged migration 0091. Installs DISARMED.
-- Does not replace/alter public.voom_google_admission_hook or any Auth account.
-- Select this separate hook only for a separately authorized controlled test.
begin;
create table voom_google_private.controlled_test (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false,
  target_email_sha256 text,
  armed_at timestamptz,
  expires_at timestamptz,
  check(not enabled or (
    target_email_sha256 is not null and target_email_sha256 ~ '^[a-f0-9]{64}$'
    and armed_at is not null and expires_at is not null
    and expires_at > armed_at and expires_at <= armed_at + interval '15 minutes'
  ))
);
insert into voom_google_private.controlled_test(singleton) values(true);
alter table voom_google_private.controlled_test enable row level security;
revoke all on voom_google_private.controlled_test from public,anon,authenticated,service_role,supabase_auth_admin;
grant select on voom_google_private.controlled_test to supabase_auth_admin;
create policy auth_controlled_test_read on voom_google_private.controlled_test
for select to supabase_auth_admin using(true);

create function public.voom_google_controlled_admission_hook(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  baseline jsonb;
  method text := event->>'authentication_method';
  origins jsonb := event->'claims'->'amr';
  uid uuid;
  c voom_google_private.admission_control%rowtype;
  t voom_google_private.controlled_test%rowtype;
  denial jsonb := '{"error":{"http_code":403,"message":"VOOM_GOOGLE_ADMISSION: Google/OAuth admission denied"}}'::jsonb;
begin
  -- Preserve original validation/errors and all ordinary non-OAuth flows.
  -- The tested installed hook remains byte-for-byte unchanged.
  baseline := public.voom_google_admission_hook(event);
  if coalesce(method not in ('oauth','oauth_provider/authorization_code','sso/saml'),true)
    and not coalesce(origins @> '[{"method":"oauth"}]'::jsonb,false)
    and not coalesce(origins @> '[{"method":"oauth_provider/authorization_code"}]'::jsonb,false)
    and not coalesce(origins @> '[{"method":"sso/saml"}]'::jsonb,false)
    then return baseline; end if;

  -- This hook is TEST ONLY even if somebody accidentally opens the base flag.
  select * into c from voom_google_private.admission_control where singleton;
  select * into t from voom_google_private.controlled_test where singleton;
  if c.singleton is null or c.oauth_open or t.singleton is null or not t.enabled
    or t.armed_at > statement_timestamp() or t.expires_at <= statement_timestamp()
    then return denial; end if;
  if jsonb_typeof(event) is distinct from 'object'
    or jsonb_typeof(event->'claims') is distinct from 'object'
    or method is null or method not in ('oauth','token_refresh')
    or jsonb_typeof(origins) is distinct from 'array'
    then return denial; end if;
  if jsonb_array_length(origins) <> 1
    or origins->0->>'method' is distinct from 'oauth'
    or jsonb_typeof(origins->0->'timestamp') is distinct from 'number'
    or (origins->0->>'timestamp') !~ '^[0-9]+$'
    then return denial; end if;
  uid := (event->>'user_id')::uuid;
  if uid is null or uid is distinct from (event->'claims'->>'sub')::uuid
    or (event->'claims'->>'session_id')::uuid is null
    or uid=any(c.existing_user_ids)
    then return denial; end if;

  -- Auth-issued email and server-managed app_metadata, never user_metadata.
  -- Pure Google provenance is required; linked/mixed/alternate flows fail closed.
  if jsonb_typeof(event->'claims'->'email') is distinct from 'string'
    or event->'claims'->'app_metadata'->>'provider' is distinct from 'google'
    or event->'claims'->'app_metadata'->'providers' is distinct from '["google"]'::jsonb
    or encode(sha256(convert_to(lower(btrim(event->'claims'->>'email')),'UTF8')),'hex')
       is distinct from t.target_email_sha256
    then return denial; end if;
  return jsonb_build_object('claims',event->'claims');
end;
$$;
revoke all on function public.voom_google_controlled_admission_hook(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.voom_google_controlled_admission_hook(jsonb) to supabase_auth_admin;
commit;
