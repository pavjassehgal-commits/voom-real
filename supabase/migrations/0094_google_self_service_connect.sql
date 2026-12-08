-- Self-service dual-authentication enrollment. No Auth identity/account writes.
-- Install only after protected staging acceptance and explicit Production authorization.
begin;
create table voom_google_private.password_google_protected_users (
 user_id uuid primary key, enrolled_at timestamptz not null default clock_timestamp()
);
-- Enroll only FUTURE password-first registrations; do not alter the frozen census
-- or retroactively restrict existing eligible Google-first customers.
create function voom_google_private.enroll_password_google_user() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if coalesce(new.encrypted_password,'')<>'' and new.raw_app_meta_data->>'provider'='email' then
  insert into voom_google_private.password_google_protected_users(user_id) values(new.id) on conflict do nothing;
 end if;
 return new;
end; $$;
create trigger enroll_password_google_user after insert on auth.users
for each row execute function voom_google_private.enroll_password_google_user();
create table voom_google_private.google_connect_requests (
 id uuid primary key, user_id uuid not null, account_session_id uuid not null,
 binding_hash text not null check(binding_hash ~ '^[a-f0-9]{64}$'),
 nonce_hash text not null check(nonce_hash ~ '^[a-f0-9]{64}$'),
 email_hash text not null check(email_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null default clock_timestamp()+interval '10 minutes',
 state text not null check(state in ('password_pending','google_pending','failed','approved')),
 password_session_id uuid, password_verified_at timestamptz, password_fingerprint text,
 google_subject text, google_issued_at timestamptz, google_token_hash text, google_client_id text, google_key_id text, approved_at timestamptz
);
create index google_connect_user_time on voom_google_private.google_connect_requests(user_id,created_at);
alter table voom_google_private.google_connect_requests enable row level security;
alter table voom_google_private.password_google_protected_users enable row level security;
revoke all on voom_google_private.google_connect_requests, voom_google_private.password_google_protected_users
 from public,anon,authenticated,service_role,supabase_auth_admin;
grant select on voom_google_private.password_google_protected_users to supabase_auth_admin;
create policy auth_password_google_read on voom_google_private.password_google_protected_users for select to supabase_auth_admin using(true);

-- Single service-only RPC. No browser-provided UUID or Google assertion reaches
-- this function directly. The app verifies Google's signature/audience/nonce first.
create function public.voom_google_connect(p_action text, p_user uuid, p_session uuid,
 p_request uuid, p_binding text, p_nonce text default null,
 p_password_session uuid default null, p_google_subject text default null,
 p_google_email_hash text default null, p_google_issued_at timestamptz default null,
 p_google_token_hash text default null, p_google_client_id text default null, p_google_key_id text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 u auth.users%rowtype; r voom_google_private.google_connect_requests%rowtype;
 mailbox_hash text;
begin
 -- Serialize all requests for one UUID (including rate limiting and approval).
 select * into u from auth.users where id=p_user for update;
 if u.id is null or u.email_confirmed_at is null or u.deleted_at is not null
  or u.banned_until>clock_timestamp() or coalesce(u.encrypted_password,'')=''
  or coalesce(u.is_sso_user,false) or coalesce(u.is_anonymous,false)
  or coalesce(u.email_change,'')<>''
  or exists(select 1 from auth.mfa_factors where user_id=p_user and status='verified')
  or not exists(select 1 from auth.sessions where id=p_session and user_id=p_user
    and (not_after is null or not_after>clock_timestamp()))
 then raise exception 'connect_account_unavailable'; end if;
 mailbox_hash:=encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex');
 if p_action='begin' then
  if exists(select 1 from voom_google_private.ownership_approvals where user_id=p_user and revoked_at is not null)
   then raise exception 'connect_review_required'; end if;
  if (select count(*) from voom_google_private.google_connect_requests
   where user_id=p_user and created_at>clock_timestamp()-interval '15 minutes')>=5
   then raise exception 'connect_rate_limited'; end if;
  -- A new start invalidates any outstanding proof in this browser/session.
  update voom_google_private.google_connect_requests set state='failed'
   where user_id=p_user and state in ('password_pending','google_pending');
  insert into voom_google_private.google_connect_requests(id,user_id,account_session_id,binding_hash,nonce_hash,email_hash,state)
   values(p_request,p_user,p_session,p_binding,p_nonce,mailbox_hash,'password_pending');
  return jsonb_build_object('id',p_request);
 end if;
 select * into r from voom_google_private.google_connect_requests where id=p_request for update;
 if r.id is null or r.user_id<>p_user or r.account_session_id<>p_session
  or r.binding_hash<>p_binding or r.expires_at<=clock_timestamp() or r.email_hash<>mailbox_hash
 then raise exception 'connect_expired'; end if;
 if p_action='fail' and r.state in ('password_pending','google_pending') then
  update voom_google_private.google_connect_requests set state='failed' where id=r.id;
  return '{}'::jsonb;
 end if;
 if p_action='password' and r.state='password_pending' then
  if not exists(select 1 from auth.sessions s where s.id=p_password_session and s.user_id=p_user
   and s.created_at>=r.created_at-interval '5 seconds' and s.created_at<=clock_timestamp()
   and (s.not_after is null or s.not_after>clock_timestamp())
   and exists(select 1 from auth.mfa_amr_claims m where m.session_id=s.id and m.authentication_method='password')
   and not exists(select 1 from auth.mfa_amr_claims m where m.session_id=s.id and m.authentication_method<>'password'))
   then raise exception 'connect_password_required'; end if;
  update voom_google_private.google_connect_requests set state='google_pending',
   password_session_id=p_password_session,password_verified_at=clock_timestamp(),
   password_fingerprint=encode(sha256(convert_to(u.encrypted_password,'UTF8')),'hex') where id=r.id;
  return '{}'::jsonb;
 end if;
 if p_action='read' and r.state='google_pending' then
  return jsonb_build_object('nonce_hash',r.nonce_hash,'created_at',r.created_at);
 end if;
 if p_action='approve' and r.state='google_pending' then
  -- Recheck fresh password session still exists and ownership has not changed.
  if not exists(select 1 from auth.sessions where id=r.password_session_id and user_id=p_user)
   or r.password_fingerprint is distinct from encode(sha256(convert_to(u.encrypted_password,'UTF8')),'hex')
   or p_google_token_hash is null or p_google_token_hash !~ '^[a-f0-9]{64}$'
   or p_google_client_id is null or p_google_client_id !~ '^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$'
   or p_google_subject is null or length(p_google_subject) not between 1 and 255
   or p_google_email_hash is distinct from mailbox_hash
   or p_google_issued_at is null or p_google_issued_at<r.password_verified_at-interval '5 seconds'
   or p_google_issued_at>clock_timestamp()+interval '5 seconds'
   then raise exception 'connect_proofs_mismatch'; end if;
  if exists(select 1 from auth.identities where provider='google' and provider_id=p_google_subject and user_id<>p_user)
   then raise exception 'connect_different_account'; end if;
  if exists(select 1 from auth.identities where provider='google' and user_id=p_user and provider_id<>p_google_subject)
   then raise exception 'connect_different_google'; end if;
  if exists(select 1 from voom_google_private.ownership_approvals where user_id=p_user and revoked_at is not null)
   then raise exception 'connect_review_required'; end if;
  insert into voom_google_private.ownership_approvals(user_id,reviewed_by,evidence_reference)
   values(p_user,'self-service/password+google-oidc/v1','google-connect:'||r.id::text)
   on conflict(user_id) do nothing; -- Preserve any existing independent review.
  update voom_google_private.google_connect_requests set state='approved', google_subject=p_google_subject,
   google_issued_at=p_google_issued_at,google_token_hash=p_google_token_hash,
   google_client_id=p_google_client_id,google_key_id=p_google_key_id,approved_at=clock_timestamp() where id=r.id;
  return jsonb_build_object('approved',true);
 end if;
 raise exception 'connect_invalid_state';
end; $$;
revoke all on function voom_google_private.enroll_password_google_user() from public,anon,authenticated,service_role,supabase_auth_admin;
revoke all on function public.voom_google_connect(text,uuid,uuid,uuid,text,text,uuid,text,text,timestamptz,text,text,text) from public,anon,authenticated,supabase_auth_admin;
grant execute on function public.voom_google_connect(text,uuid,uuid,uuid,text,text,uuid,text,text,timestamptz,text,text,text) to service_role;
create or replace function public.voom_google_admission_hook(event jsonb)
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
  if (uid=any(c.existing_user_ids) or exists (select 1 from voom_google_private.password_google_protected_users where user_id=uid)) and not exists (
    select 1 from voom_google_private.ownership_approvals where user_id=uid
      and revoked_at is null and approved_at<=statement_timestamp()
  ) then return denial; end if;
  return jsonb_build_object('claims',event->'claims');
end;
$$;

-- Existing hook's ACL is retained by CREATE OR REPLACE. No hook selection,
-- Google provider configuration, admission flags, census or quarantine changes.
commit;
