-- 0126: Remember which Terms and Privacy Policy a new account was shown.
--
-- One row per account and pair of versions, written once at sign-up.
--
--   * only an account created within the last hour can be recorded, so an
--     existing customer signing in never gains a record they did not make;
--   * an unknown id records nothing;
--   * the row goes when the account is deleted. Whether proof should outlive an
--     account is a question for Voom's legal adviser, not this file.
--
-- service_role only: customers can neither read nor write it.
-- Undo: supabase/rollbacks/0126_legal_acceptances.sql

create table public.legal_acceptances (
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  terms_version text not null check (char_length(terms_version) between 1 and 40),
  privacy_version text not null check (char_length(privacy_version) between 1 and 40),
  method text not null check (method in ('email_signup', 'google_signup')),
  accepted_at timestamptz not null default now(),
  primary key (owner_user_id, terms_version, privacy_version)
);

alter table public.legal_acceptances enable row level security;
revoke all on table public.legal_acceptances from public, anon, authenticated, service_role;
grant select on table public.legal_acceptances to service_role;

create function public.record_legal_acceptance(p_owner uuid, p_terms_version text, p_privacy_version text, p_method text)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.legal_acceptances (owner_user_id, terms_version, privacy_version, method)
  select u.id, p_terms_version, p_privacy_version, p_method
  from auth.users u
  where u.id = p_owner and u.created_at > now() - interval '1 hour'
  on conflict do nothing;
  return found;
end;
$$;

revoke all on function public.record_legal_acceptance(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.record_legal_acceptance(uuid, text, text, text) to service_role;
