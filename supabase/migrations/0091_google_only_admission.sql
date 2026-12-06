-- UNNUMBERED LOCAL CANDIDATE. Standalone; does not install/replace any existing hook.
-- Install with Google disabled; activate/prove this hook before enabling Google.
-- No Auth writes, legacy-registry changes, bans, resets, unlinks or ownership transfer.
begin;
create schema voom_google_private;
revoke all on schema voom_google_private from public,anon,authenticated,service_role;

create table voom_google_private.admission_control (
  singleton boolean primary key default true check(singleton),
  existing_user_ids uuid[] not null,
  installed_at timestamptz not null default clock_timestamp(),
  oauth_open boolean not null default false
);
-- Serialize the census with committed Auth account creation. An uncommitted
-- signup cannot already own a committed historical workspace through its FK.
lock table auth.users in share mode;
insert into voom_google_private.admission_control(existing_user_ids)
select coalesce(array_agg(id order by id),array[]::uuid[]) from auth.users;

create function voom_google_private.keep_admission_cohort()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='DELETE' then raise exception 'Frozen Google cohort cannot be deleted'; end if;
  if new.existing_user_ids is distinct from old.existing_user_ids or new.installed_at is distinct from old.installed_at
    then raise exception 'Frozen Google cohort cannot be changed'; end if;
  return new;
end;
$$;
create trigger immutable_google_cohort before update or delete on voom_google_private.admission_control
for each row execute function voom_google_private.keep_admission_cohort();

create table voom_google_private.ownership_approvals (
  user_id uuid primary key,
  reviewed_by text not null check(length(btrim(reviewed_by))>0),
  evidence_reference text not null check(length(btrim(evidence_reference))>0),
  approved_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz
);
-- Empty on installation. Only the trusted schema owner may record explicit,
-- independent per-UUID approval. No browser/service-role approval endpoint.
alter table voom_google_private.admission_control enable row level security;
alter table voom_google_private.ownership_approvals enable row level security;
revoke all on voom_google_private.admission_control,voom_google_private.ownership_approvals
from public,anon,authenticated,service_role,supabase_auth_admin;
grant usage on schema voom_google_private to supabase_auth_admin;
grant select on voom_google_private.admission_control,voom_google_private.ownership_approvals to supabase_auth_admin;
create policy auth_google_control_read on voom_google_private.admission_control for select to supabase_auth_admin using(true);
create policy auth_google_approval_read on voom_google_private.ownership_approvals for select to supabase_auth_admin using(true);

create function public.voom_google_admission_hook(event jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  uid uuid;
  method text := event->>'authentication_method';
  entry jsonb;
  oauth boolean := false;
  c voom_google_private.admission_control%rowtype;
  denial jsonb := '{"error":{"http_code":403,"message":"VOOM_GOOGLE_ADMISSION: Google/OAuth admission denied"}}'::jsonb;
begin
  if jsonb_typeof(event) is distinct from 'object' or jsonb_typeof(event->'claims') is distinct from 'object'
    then return denial; end if;
  uid := (event->>'user_id')::uuid;
  if uid is null or uid is distinct from (event->'claims'->>'sub')::uuid
    or (event->'claims'->>'session_id')::uuid is null then return denial; end if;
  -- Auth's method and AMR, never user metadata/provider lists, establish origin.
  if method is null or method not in ('password','recovery','otp','magiclink','email/signup','invite','email_change',
    'totp','token_refresh','oauth','oauth_provider/authorization_code','sso/saml','anonymous') then return denial; end if;
  oauth := method in ('oauth','oauth_provider/authorization_code','sso/saml');
  if jsonb_typeof(event->'claims'->'amr') is distinct from 'array'
    or jsonb_array_length(event->'claims'->'amr')=0 then return denial; end if;
  for entry in select value from jsonb_array_elements(event->'claims'->'amr') loop
    if jsonb_typeof(entry) is distinct from 'object' or entry->>'method' is null
      or jsonb_typeof(entry->'timestamp') is distinct from 'number' or (entry->>'timestamp') !~ '^[0-9]+$'
      then return denial; end if;
    if entry->>'method' in ('oauth','oauth_provider/authorization_code','sso/saml') then oauth:=true;
    elsif entry->>'method' not in ('password','recovery','otp','magiclink','email/signup','invite','email_change','totp','anonymous')
      then return denial;
    end if;
  end loop;
  -- Preserve ordinary non-OAuth issuance, including recovery and its refresh.
  -- Deliberately does not call the legacy hook that restricts mailbox recovery.
  if not oauth then return jsonb_build_object('claims',event->'claims'); end if;
  select * into c from voom_google_private.admission_control where singleton;
  if c.singleton is null or not c.oauth_open then return denial; end if;
  if uid=any(c.existing_user_ids) and not exists (
    select 1 from voom_google_private.ownership_approvals where user_id=uid
      and revoked_at is null and approved_at<=statement_timestamp()
  ) then return denial; end if;
  return jsonb_build_object('claims',event->'claims');
end;
$$;
revoke all on function voom_google_private.keep_admission_cohort() from public,anon,authenticated,service_role,supabase_auth_admin;
revoke all on function public.voom_google_admission_hook(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.voom_google_admission_hook(jsonb) to supabase_auth_admin;
commit;
