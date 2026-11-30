-- 0082: E1 cutover step A2 — version-bound campaign-email enforcement.
--
-- PREPARED FOR REVIEW. Do not apply to any hosted database without explicit
-- owner authorization. Requires 0081 (the dispatch gate) and the drain window
-- described in docs/e1-campaign-email-safety.md.
--
-- Contracts (E1 v4):
--   * An email campaign can only become `approved` inside the transaction that
--     inserted a matching, immutable campaign_email_approvals row (xid8 bound),
--     for its exact content_version. Nothing else can manufacture approval.
--   * Material edits (subject, preview_text, content, cta_url, name, objective,
--     audience_id, kind) bump content_version and clear approval, whichever path
--     wrote them. proposed_send_at is informational and never invalidates.
--   * Every renderer dependency bumps a per-owner render epoch; approvals and
--     claims require the epoch to be unchanged.
--   * Provider transport uses only an immutable, recipient-specific envelope
--     built by the database. One idempotency key per envelope, forever.
--   * Ambiguous outcomes stay `unknown`; replay (same bytes, same key) only
--     before an immutable deadline; no new key without proof of non-submission.
--   * Lock order: L1 campaign advisory → L2 campaign row → L3 linked action →
--     L4 render epoch → L5 recipient → L6 send → L7 envelope state → L8 append.
--
-- Lifecycle email flows, transactional email and non-email campaign actions
-- are not changed. Idempotent where practical; fails closed if 0081 is absent.

begin;

set local lock_timeout = '10s';

do $$
begin
  if not exists (select 1 from public.email_e1_cutover where id) then
    raise exception 'e1_gate_missing: apply 0081 and complete the drain window first';
  end if;
end $$;

-- ─── 1. Columns ─────────────────────────────────────────────────────────────

alter table public.voom_campaigns
  add column if not exists content_version integer not null default 1,
  add column if not exists approval_id uuid,
  add column if not exists approval_provenance text;

alter table public.voom_campaigns
  drop constraint if exists voom_campaigns_content_version_positive;
alter table public.voom_campaigns
  add constraint voom_campaigns_content_version_positive check (content_version >= 1);
alter table public.voom_campaigns
  drop constraint if exists voom_campaigns_approval_provenance_check;
alter table public.voom_campaigns
  add constraint voom_campaigns_approval_provenance_check
  check (approval_provenance is null or approval_provenance in ('owner_versioned', 'legacy_unversioned'));

alter table public.campaign_sends
  add column if not exists current_envelope_id uuid,
  add column if not exists e1_legacy_state text;
alter table public.campaign_sends
  drop constraint if exists campaign_sends_e1_legacy_state_check;
alter table public.campaign_sends
  add constraint campaign_sends_e1_legacy_state_check
  check (e1_legacy_state is null or e1_legacy_state in ('legacy_accepted', 'legacy_unresolved', 'legacy_inflight', 'legacy_not_sent'));

-- ─── 2. Tables ──────────────────────────────────────────────────────────────

create table if not exists public.voom_email_render_epochs (
  owner_user_id uuid primary key references auth.users (id) on delete cascade,
  epoch bigint not null default 1 check (epoch >= 1),
  updated_at timestamptz not null default now()
);

create table if not exists public.campaign_email_approvals (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  campaign_id uuid not null,
  content_version integer not null check (content_version >= 1),
  render_epoch bigint not null check (render_epoch >= 1),
  material_sha256 text not null check (material_sha256 ~ '^[0-9a-f]{64}$'),
  render_sha256 text not null check (render_sha256 ~ '^[0-9a-f]{64}$'),
  manifest jsonb not null,
  subject text not null check (char_length(subject) between 1 and 300),
  html_template text not null check (char_length(html_template) between 1 and 500000),
  text_template text not null check (char_length(text_template) between 1 and 200000),
  from_header text not null check (char_length(from_header) between 3 and 400),
  reply_to text check (reply_to is null or char_length(reply_to) between 3 and 320),
  sender_mode text not null check (sender_mode in ('business_verified', 'voom_fallback')),
  unsubscribe_base text not null check (unsubscribe_base ~ '^https?://[^\s"<>&]+/unsubscribe\?token=$'),
  renderer_version text not null check (char_length(renderer_version) between 1 and 80),
  proposed_send_at_snapshot timestamptz,
  actor text not null default 'owner' check (actor = 'owner'),
  request_id text check (request_id is null or char_length(request_id) <= 120),
  created_xid xid8 not null default pg_current_xact_id(),
  created_at timestamptz not null default now(),
  unique (id, owner_user_id),
  foreign key (campaign_id, owner_user_id)
    references public.voom_campaigns (id, owner_user_id) on delete cascade
);
create index if not exists campaign_email_approvals_campaign_idx
  on public.campaign_email_approvals (owner_user_id, campaign_id, created_at desc);

alter table public.voom_campaigns
  drop constraint if exists voom_campaigns_approval_fk;
alter table public.voom_campaigns
  add constraint voom_campaigns_approval_fk
  foreign key (approval_id, owner_user_id)
  references public.campaign_email_approvals (id, owner_user_id) on delete set null (approval_id);

create table if not exists public.campaign_send_envelopes (
  id uuid primary key,
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  send_id uuid not null,
  seq integer not null check (seq between 1 and 20),
  campaign_id uuid not null,
  recipient_id uuid not null,
  approval_id uuid not null,
  content_version integer not null,
  render_epoch bigint not null,
  manifest_sha256 text not null,
  audience_send boolean not null,
  to_address text not null,
  from_header text not null,
  reply_to text,
  subject text not null,
  html text not null,
  text_body text not null,
  unsubscribe_url text not null,
  tags jsonb not null,
  provider text not null default 'resend' check (provider = 'resend'),
  idempotency_key text not null unique check (char_length(idempotency_key) between 16 and 256),
  request_body text not null,
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  created_xid xid8 not null default pg_current_xact_id(),
  created_at timestamptz not null default now(),
  unique (send_id, seq),
  unique (id, owner_user_id),
  foreign key (send_id, owner_user_id)
    references public.campaign_sends (id, owner_user_id) on delete cascade,
  foreign key (approval_id, owner_user_id)
    references public.campaign_email_approvals (id, owner_user_id) on delete cascade
);

alter table public.campaign_sends
  drop constraint if exists campaign_sends_current_envelope_fk;
alter table public.campaign_sends
  add constraint campaign_sends_current_envelope_fk
  foreign key (current_envelope_id) references public.campaign_send_envelopes (id) on delete set null;

create table if not exists public.campaign_envelope_states (
  envelope_id uuid primary key,
  owner_user_id uuid not null,
  state text not null default 'created'
    check (state in ('created', 'dispatching', 'accepted', 'provider_refused', 'unknown', 'blocked', 'blocked_dependency')),
  first_dispatch_at timestamptz,
  replay_deadline timestamptz,
  provider_email_id text check (provider_email_id is null or char_length(provider_email_id) between 1 and 200),
  delivery_status text check (delivery_status is null or delivery_status in ('delivered', 'complained', 'bounced', 'failed', 'suppressed')),
  needs_operator boolean not null default false,
  operator_reason text check (operator_reason is null or char_length(operator_reason) <= 200),
  blocked_reason text check (blocked_reason is null or char_length(blocked_reason) <= 120),
  updated_at timestamptz not null default now(),
  foreign key (envelope_id, owner_user_id)
    references public.campaign_send_envelopes (id, owner_user_id) on delete cascade,
  check ((first_dispatch_at is null) = (replay_deadline is null))
);
create unique index if not exists campaign_envelope_states_email_idx
  on public.campaign_envelope_states (provider_email_id) where provider_email_id is not null;

create table if not exists public.campaign_send_attempts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null,
  envelope_id uuid not null,
  attempt_no integer not null check (attempt_no between 1 and 20),
  kind text not null check (kind in ('initial', 'replay')),
  started_at timestamptz not null default now(),
  transport_not_after timestamptz not null,
  outcome text check (outcome is null or outcome in ('accepted', 'provider_refused', 'unknown')),
  http_status integer,
  error_code text check (error_code is null or char_length(error_code) <= 120),
  provider_email_id text check (provider_email_id is null or char_length(provider_email_id) <= 200),
  recorded_at timestamptz,
  unique (envelope_id, attempt_no),
  foreign key (envelope_id, owner_user_id)
    references public.campaign_send_envelopes (id, owner_user_id) on delete cascade
);

create table if not exists public.campaign_envelope_events (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null,
  envelope_id uuid not null,
  provider text not null default 'resend',
  event_id text not null check (char_length(event_id) between 1 and 200),
  event_type text not null check (char_length(event_type) between 1 and 120),
  received_at timestamptz not null default now(),
  unique (provider, event_id),
  foreign key (envelope_id, owner_user_id)
    references public.campaign_send_envelopes (id, owner_user_id) on delete cascade
);

create table if not exists public.campaign_webhook_unmatched (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'resend',
  event_id text not null check (char_length(event_id) between 1 and 200),
  event_type text not null check (char_length(event_type) between 1 and 120),
  provider_email_id text check (provider_email_id is null or char_length(provider_email_id) <= 200),
  envelope_tag text check (envelope_tag is null or char_length(envelope_tag) <= 64),
  received_at timestamptz not null default now(),
  unique (provider, event_id)
);

create table if not exists public.campaign_email_events (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  campaign_id uuid,
  send_id uuid,
  envelope_id uuid,
  event_type text not null check (char_length(event_type) between 1 and 60),
  content_version integer,
  actor text not null check (actor in ('owner', 'system', 'webhook', 'operator', 'migration')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists campaign_email_events_campaign_idx
  on public.campaign_email_events (owner_user_id, campaign_id, created_at desc);

alter table public.voom_email_render_epochs enable row level security;
alter table public.campaign_email_approvals enable row level security;
alter table public.campaign_send_envelopes enable row level security;
alter table public.campaign_envelope_states enable row level security;
alter table public.campaign_send_attempts enable row level security;
alter table public.campaign_envelope_events enable row level security;
alter table public.campaign_webhook_unmatched enable row level security;
alter table public.campaign_email_events enable row level security;

-- ─── 3. Helpers (no grants: callable only by owner-run definer code) ───────

create or replace function public.e1_lock_campaign(p_campaign_id uuid, p_exclusive boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('lock_timeout', '5s', true);
  if p_exclusive then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('voom.email_campaign:' || p_campaign_id::text, 0));
  else
    perform pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('voom.email_campaign:' || p_campaign_id::text, 0));
  end if;
end;
$$;

create or replace function public.e1_campaign_material_sha256(c public.voom_campaigns)
returns text language sql immutable set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
    'kind', c.kind, 'name', c.name, 'objective', c.objective, 'subject', c.subject,
    'preview_text', c.preview_text, 'content', c.content, 'cta_url', c.cta_url,
    'audience_id', c.audience_id)::text, 'UTF8')), 'hex')
$$;

create or replace function public.e1_lock_render_epoch(p_owner uuid)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_epoch bigint;
begin
  insert into public.voom_email_render_epochs (owner_user_id, epoch) values (p_owner, 1)
  on conflict (owner_user_id) do nothing;
  select epoch into v_epoch from public.voom_email_render_epochs where owner_user_id = p_owner for share;
  return v_epoch;
end;
$$;

-- A missing row means the implicit initial epoch 1 (every reader coalesces to
-- 1), so the FIRST mutation must create the row at 2 — never at 1, which would
-- leave a token or approval reviewed at the implicit epoch current. The single
-- INSERT … ON CONFLICT is atomic: a concurrent first mutation waits on the
-- inserted row and then increments it (1 → 2 → 3), so both always advance.
create or replace function public.e1_bump_render_epoch(p_owner uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_owner is null then return; end if;
  insert into public.voom_email_render_epochs (owner_user_id, epoch) values (p_owner, 2)
  on conflict (owner_user_id) do update
    set epoch = public.voom_email_render_epochs.epoch + 1, updated_at = now();
end;
$$;

create or replace function public.e1_audit(
  p_owner uuid, p_campaign uuid, p_send uuid, p_envelope uuid, p_type text,
  p_version integer, p_actor text, p_detail jsonb default '{}'::jsonb
) returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.campaign_email_events (owner_user_id, campaign_id, send_id, envelope_id, event_type, content_version, actor, detail)
  values (p_owner, p_campaign, p_send, p_envelope, p_type, p_version, p_actor, coalesce(p_detail, '{}'::jsonb));
end;
$$;

-- Live audience membership, mirroring resolveAudienceChannelEligibility.
create or replace function public.e1_contact_eligible(p_owner uuid, p_audience uuid, p_email text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_type text; v_tag text;
begin
  if p_audience is null then
    -- Single-recipient sends: suppression and opt-out are checked separately.
    return true;
  end if;
  select type, tag_filter into v_type, v_tag from public.audiences where id = p_audience and owner_id = p_owner;
  if not found then return false; end if;
  if v_type = 'all_email_subscribers' then
    return exists (select 1 from public.contacts c where c.owner_id = p_owner and lower(c.email) = p_email and c.email_status = 'subscribed');
  elsif v_type = 'tag' then
    return exists (select 1 from public.contacts c where c.owner_id = p_owner and lower(c.email) = p_email
                   and c.email_status = 'subscribed' and v_tag = any (c.tags));
  elsif v_type = 'manual' then
    return exists (select 1 from public.audience_members m join public.contacts c on c.id = m.contact_id and c.owner_id = m.owner_id
                   where m.owner_id = p_owner and m.audience_id = p_audience and lower(c.email) = p_email and c.email_status = 'subscribed');
  end if;
  return false;
end;
$$;

-- Decodes the payload half of an unsubscribe token: v1:<owner>:<email>.
create or replace function public.e1_unsubscribe_payload(p_url text, p_base text)
returns text language plpgsql immutable set search_path = '' as $$
declare v_token text; v_payload text; v_b64 text;
begin
  if p_url is null or p_base is null or left(p_url, char_length(p_base)) <> p_base then return null; end if;
  if p_url ~ '[\s"<>&'']' then return null; end if;
  v_token := substr(p_url, char_length(p_base) + 1);
  if v_token !~ '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' then return null; end if;
  v_b64 := translate(split_part(v_token, '.', 1), '-_', '+/');
  v_b64 := v_b64 || repeat('=', (4 - char_length(v_b64) % 4) % 4);
  begin
    v_payload := convert_from(decode(v_b64, 'base64'), 'UTF8');
  exception when others then
    return null;
  end;
  return v_payload;
end;
$$;

-- ─── 4. Backfill (before the guard triggers exist) ─────────────────────────

update public.voom_campaigns
set approval_provenance = 'legacy_unversioned'
where kind = 'email' and status = 'approved' and approval_provenance is null;

update public.campaign_sends
set e1_legacy_state = case
  when internal_status in ('accepted', 'delivered') then 'legacy_accepted'
  when internal_status = 'failed' then 'legacy_unresolved'
  when internal_status in ('queued', 'sending') then 'legacy_inflight'
  else 'legacy_not_sent'
end
where e1_legacy_state is null and current_envelope_id is null;

-- Every existing owner gets an explicit row at the implicit initial epoch, so
-- pre-A2 owners never depend on the missing-row path (new owners still may;
-- e1_bump_render_epoch handles that by starting at 2).
insert into public.voom_email_render_epochs (owner_user_id, epoch)
select u.id, 1 from auth.users u
on conflict (owner_user_id) do nothing;

-- ─── 5. Campaign triggers ───────────────────────────────────────────────────

create or replace function public.e1_campaign_before_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.content_version := 1;
  if new.kind = 'email' then
    new.approval_id := null;
    new.approval_provenance := null;
    if new.status = 'approved' then
      -- Autopilot/builds may prepare email; only the owner can approve it.
      new.status := 'draft';
      new.approved_at := null;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.e1_campaign_before_update()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.content_version is distinct from old.content_version then
    raise exception 'content_version_is_managed';
  end if;
  if new.kind = 'email' or old.kind = 'email' then
    if public.e1_campaign_material_sha256(new) is distinct from public.e1_campaign_material_sha256(old) then
      new.content_version := old.content_version + 1;
      new.approval_id := null;
      new.approval_provenance := null;
      if new.status = 'approved' then
        new.status := 'draft';
      end if;
      if new.status <> 'approved' then
        new.approved_at := null;
      end if;
    end if;
    if new.status <> 'approved' then
      new.approval_id := null;
      new.approval_provenance := null;
      new.approved_at := null;
    end if;
  end if;
  return new;
end;
$$;

-- Final-state check: no BEFORE trigger can alter the row afterwards.
create or replace function public.e1_campaign_after_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_ok boolean;
begin
  if new.kind <> 'email' then return null; end if;
  if new.status = 'approved' and (
       tg_op = 'INSERT'
       or old.status is distinct from 'approved'
       or old.approval_id is distinct from new.approval_id
       or old.content_version is distinct from new.content_version
       or old.approval_provenance is distinct from new.approval_provenance
     ) then
    select exists (
      select 1 from public.campaign_email_approvals a
      where a.id = new.approval_id
        and a.owner_user_id = new.owner_user_id
        and a.campaign_id = new.id
        and a.content_version = new.content_version
        and a.created_xid = pg_catalog.pg_current_xact_id()
    ) into v_ok;
    if not coalesce(v_ok, false) or new.approval_provenance is distinct from 'owner_versioned' then
      raise exception 'campaign_approval_not_authorized' using errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'UPDATE' and old.status = 'approved' and new.status <> 'approved' then
    update public.voom_campaign_actions
    set status = 'needs_approval'
    where owner_user_id = new.owner_user_id and email_campaign_id = new.id and status = 'approved';
  end if;
  return null;
end;
$$;

drop trigger if exists e1_campaign_before_insert on public.voom_campaigns;
create trigger e1_campaign_before_insert before insert on public.voom_campaigns
  for each row execute function public.e1_campaign_before_insert();
drop trigger if exists e1_campaign_before_update on public.voom_campaigns;
create trigger e1_campaign_before_update before update on public.voom_campaigns
  for each row execute function public.e1_campaign_before_update();
drop trigger if exists e1_campaign_after_write on public.voom_campaigns;
create trigger e1_campaign_after_write after insert or update on public.voom_campaigns
  for each row execute function public.e1_campaign_after_write();

create or replace function public.e1_email_action_status_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_ok boolean;
begin
  if new.channel <> 'email' or new.status <> 'approved' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'approved' and old.email_campaign_id is not distinct from new.email_campaign_id then
    return new;
  end if;
  select exists (
    select 1 from public.voom_campaigns c
    where c.id = new.email_campaign_id and c.owner_user_id = new.owner_user_id
      and c.status = 'approved' and c.approval_provenance = 'owner_versioned' and c.approval_id is not null
  ) into v_ok;
  if coalesce(v_ok, false) then return new; end if;
  if tg_op = 'INSERT' then
    new.status := 'needs_approval';
    return new;
  end if;
  raise exception 'email_action_approval_requires_campaign_approval' using errcode = 'P0001';
end;
$$;

drop trigger if exists e1_email_action_status_guard on public.voom_campaign_actions;
create trigger e1_email_action_status_guard before insert or update of status, email_campaign_id on public.voom_campaign_actions
  for each row execute function public.e1_email_action_status_guard();

-- ─── 6. Render-dependency epoch triggers ────────────────────────────────────

create or replace function public.e1_epoch_row_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
  if tg_op = 'UPDATE' and (to_jsonb(old) - 'updated_at') = (to_jsonb(new) - 'updated_at') then
    return null;
  end if;
  if tg_op = 'DELETE' then
    v_owner := (to_jsonb(old) ->> 'owner_user_id')::uuid;
  else
    v_owner := (to_jsonb(new) ->> 'owner_user_id')::uuid;
  end if;
  perform public.e1_bump_render_epoch(v_owner);
  if tg_op = 'UPDATE' and (to_jsonb(old) ->> 'owner_user_id') is distinct from (to_jsonb(new) ->> 'owner_user_id') then
    perform public.e1_bump_render_epoch((to_jsonb(old) ->> 'owner_user_id')::uuid);
  end if;
  return null;
end;
$$;

create or replace function public.e1_epoch_business_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE'
     and old.brand_name is not distinct from new.brand_name
     and old.brand_description is not distinct from new.brand_description
     and old.industry is not distinct from new.industry
     and old.brand_personality is not distinct from new.brand_personality
     and old.owner_user_id is not distinct from new.owner_user_id then
    return null;
  end if;
  perform public.e1_bump_render_epoch(new.owner_user_id);
  return null;
end;
$$;

create or replace function public.e1_epoch_audience_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.type is not distinct from new.type and old.tag_filter is not distinct from new.tag_filter then
    return null;
  end if;
  perform public.e1_bump_render_epoch(new.owner_id);
  return null;
end;
$$;

drop trigger if exists zz_e1_render_epoch on public.voom_email_assets;
create trigger zz_e1_render_epoch after insert or update or delete on public.voom_email_assets
  for each row execute function public.e1_epoch_row_change();
drop trigger if exists zz_e1_render_epoch on public.voom_email_brands;
create trigger zz_e1_render_epoch after insert or update or delete on public.voom_email_brands
  for each row execute function public.e1_epoch_row_change();
drop trigger if exists zz_e1_render_epoch on public.voom_email_identities;
create trigger zz_e1_render_epoch after insert or update or delete on public.voom_email_identities
  for each row execute function public.e1_epoch_row_change();
drop trigger if exists zz_e1_render_epoch on public.businesses;
create trigger zz_e1_render_epoch after insert or update on public.businesses
  for each row execute function public.e1_epoch_business_change();
drop trigger if exists zz_e1_render_epoch on public.audiences;
create trigger zz_e1_render_epoch after update of type, tag_filter on public.audiences
  for each row execute function public.e1_epoch_audience_change();

-- ─── 7. Immutability ───────────────────────────────────────────────────────

create or replace function public.e1_refuse_mutation()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'e1_append_only: % rows are immutable', tg_table_name using errcode = 'P0001';
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['campaign_email_approvals', 'campaign_send_envelopes', 'campaign_email_events', 'campaign_envelope_events'] loop
    execute format('drop trigger if exists e1_immutable on public.%I', t);
    execute format('create trigger e1_immutable before update on public.%I for each row execute function public.e1_refuse_mutation()', t);
    execute format('drop trigger if exists e1_no_truncate on public.%I', t);
    execute format('create trigger e1_no_truncate before truncate on public.%I for each statement execute function public.e1_refuse_mutation()', t);
  end loop;
end $$;

create or replace function public.e1_attempt_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.outcome is not null then
    raise exception 'e1_attempt_outcome_is_final' using errcode = 'P0001';
  end if;
  if (to_jsonb(new) - array['outcome', 'http_status', 'error_code', 'provider_email_id', 'recorded_at'])
     is distinct from (to_jsonb(old) - array['outcome', 'http_status', 'error_code', 'provider_email_id', 'recorded_at']) then
    raise exception 'e1_attempt_identity_is_immutable' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists e1_attempt_guard on public.campaign_send_attempts;
create trigger e1_attempt_guard before update on public.campaign_send_attempts
  for each row execute function public.e1_attempt_guard();

create or replace function public.e1_envelope_state_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.envelope_id <> old.envelope_id or new.owner_user_id <> old.owner_user_id then
    raise exception 'e1_envelope_state_identity_is_immutable';
  end if;
  if old.first_dispatch_at is not null then
    if new.first_dispatch_at is distinct from old.first_dispatch_at then
      raise exception 'e1_first_dispatch_at_is_write_once' using errcode = 'P0001';
    end if;
    new.replay_deadline := old.replay_deadline;
  elsif new.first_dispatch_at is not null then
    new.replay_deadline := new.first_dispatch_at + interval '22 hours';
  else
    new.replay_deadline := null;
  end if;
  if old.provider_email_id is not null and new.provider_email_id is distinct from old.provider_email_id then
    raise exception 'e1_provider_email_id_is_write_once' using errcode = 'P0001';
  end if;
  if old.state = 'accepted' and new.state <> 'accepted' then
    raise exception 'e1_accepted_is_final' using errcode = 'P0001';
  end if;
  if old.state in ('blocked', 'blocked_dependency') and new.state <> old.state then
    raise exception 'e1_blocked_is_final' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists e1_envelope_state_guard on public.campaign_envelope_states;
create trigger e1_envelope_state_guard before update on public.campaign_envelope_states
  for each row execute function public.e1_envelope_state_guard();

create or replace function public.e1_envelope_state_insert_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.state <> 'created' or new.first_dispatch_at is not null or new.provider_email_id is not null then
    raise exception 'e1_envelope_state_must_start_created';
  end if;
  new.replay_deadline := null;
  return new;
end;
$$;
drop trigger if exists e1_envelope_state_insert_guard on public.campaign_envelope_states;
create trigger e1_envelope_state_insert_guard before insert on public.campaign_envelope_states
  for each row execute function public.e1_envelope_state_insert_guard();

-- ─── 8. Owner-facing ordered campaign writes ───────────────────────────────

create or replace function public.create_email_campaign_v2(p_owner_user_id uuid, p_payload jsonb)
returns public.voom_campaigns language plpgsql security definer set search_path = '' as $$
declare v_campaign public.voom_campaigns;
begin
  perform set_config('lock_timeout', '5s', true);
  insert into public.voom_campaigns (
    owner_user_id, kind, name, objective, audience, audience_id, subject, preview_text,
    content, cta_url, proposed_send_at, status
  ) values (
    p_owner_user_id, 'email',
    left(trim(coalesce(p_payload ->> 'name', '')), 160),
    coalesce(p_payload ->> 'objective', ''),
    coalesce(p_payload ->> 'audience', ''),
    nullif(p_payload ->> 'audience_id', '')::uuid,
    p_payload ->> 'subject',
    p_payload ->> 'preview_text',
    coalesce(p_payload ->> 'content', ''),
    nullif(p_payload ->> 'cta_url', ''),
    nullif(p_payload ->> 'proposed_send_at', '')::timestamptz,
    'draft'
  ) returning * into v_campaign;
  perform public.e1_audit(p_owner_user_id, v_campaign.id, null, null, 'created', v_campaign.content_version, 'owner', '{}'::jsonb);
  return v_campaign;
end;
$$;

create or replace function public.update_email_campaign_content_v2(p_owner_user_id uuid, p_campaign_id uuid, p_patch jsonb)
returns public.voom_campaigns language plpgsql security definer set search_path = '' as $$
declare
  v_old public.voom_campaigns;
  v_new public.voom_campaigns;
  v_material_changed boolean;
begin
  perform public.e1_lock_campaign(p_campaign_id, true);
  select * into v_old from public.voom_campaigns
  where id = p_campaign_id and owner_user_id = p_owner_user_id
  for no key update;
  if not found or v_old.kind <> 'email' then
    raise exception 'campaign_not_found';
  end if;
  if v_old.is_automated then
    raise exception 'campaign_managed_by_timeline';
  end if;

  v_new := v_old;
  if p_patch ? 'name' then v_new.name := left(trim(coalesce(p_patch ->> 'name', '')), 160); end if;
  if p_patch ? 'objective' then v_new.objective := coalesce(p_patch ->> 'objective', ''); end if;
  if p_patch ? 'audience' then v_new.audience := coalesce(p_patch ->> 'audience', ''); end if;
  if p_patch ? 'audience_id' then v_new.audience_id := nullif(p_patch ->> 'audience_id', '')::uuid; end if;
  if p_patch ? 'subject' then v_new.subject := p_patch ->> 'subject'; end if;
  if p_patch ? 'preview_text' then v_new.preview_text := p_patch ->> 'preview_text'; end if;
  if p_patch ? 'content' then v_new.content := coalesce(p_patch ->> 'content', ''); end if;
  if p_patch ? 'cta_url' then v_new.cta_url := nullif(p_patch ->> 'cta_url', ''); end if;
  if p_patch ? 'proposed_send_at' then v_new.proposed_send_at := nullif(p_patch ->> 'proposed_send_at', '')::timestamptz; end if;

  v_material_changed := public.e1_campaign_material_sha256(v_new) is distinct from public.e1_campaign_material_sha256(v_old);
  if v_material_changed and exists (
    select 1 from public.campaign_sends s
    where s.owner_user_id = p_owner_user_id and s.campaign_id = p_campaign_id
      and (s.current_envelope_id is not null or s.e1_legacy_state is distinct from 'legacy_not_sent')
  ) then
    raise exception 'campaign_content_locked';
  end if;

  update public.voom_campaigns
  set name = v_new.name, objective = v_new.objective, audience = v_new.audience,
      audience_id = v_new.audience_id, subject = v_new.subject, preview_text = v_new.preview_text,
      content = v_new.content, cta_url = v_new.cta_url, proposed_send_at = v_new.proposed_send_at
  where id = p_campaign_id and owner_user_id = p_owner_user_id
  returning * into v_new;

  if v_material_changed then
    perform public.e1_audit(p_owner_user_id, p_campaign_id, null, null,
      case when v_old.status = 'approved' then 'approval_invalidated' else 'content_changed' end,
      v_new.content_version, 'owner', '{}'::jsonb);
  end if;
  return v_new;
end;
$$;

-- Timeline sync after an explicit owner approval of this exact email: every
-- linked email action that has not executed becomes approved, INCLUDING one
-- that a previous rejection of this email skipped (an email action's stored
-- 'skipped' only ever comes from rejecting its email). Called with L1/L2 held.
create or replace function public.e1_sync_email_actions_approved(p_owner uuid, p_campaign uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.voom_campaign_actions
  set status = 'approved'
  where owner_user_id = p_owner and email_campaign_id = p_campaign
    and channel = 'email' and status not in ('executed', 'approved');
end;
$$;

create or replace function public.approve_campaign_email_v2(
  p_owner_user_id uuid,
  p_campaign_id uuid,
  p_expected_version integer,
  p_expected_epoch bigint,
  p_manifest jsonb,
  p_request_id text default null
) returns public.campaign_email_approvals
language plpgsql security definer set search_path = '' as $$
declare
  v_campaign public.voom_campaigns;
  v_epoch bigint;
  v_approval public.campaign_email_approvals;
  v_placeholder constant text := '{{voom_unsubscribe_url}}';
  v_html text := p_manifest ->> 'html_template';
  v_text text := p_manifest ->> 'text_template';
begin
  -- Expected values are validated HERE, independently of any HTTP layer: a
  -- NULL or malformed expectation must never compare as "unknown" and pass.
  if p_owner_user_id is null or p_campaign_id is null
     or p_expected_version is null or p_expected_version < 1
     or p_expected_epoch is null or p_expected_epoch < 1
     or p_manifest is null or pg_catalog.jsonb_typeof(p_manifest) <> 'object'
     or coalesce(p_manifest ->> 'material_sha256', '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_manifest ->> 'render_sha256', '') !~ '^[0-9a-f]{64}$'
     or nullif(pg_catalog.btrim(coalesce(p_manifest ->> 'subject', '')), '') is null
     or nullif(pg_catalog.btrim(coalesce(p_manifest ->> 'from_header', '')), '') is null
     or coalesce(p_manifest ->> 'sender_mode', '') not in ('business_verified', 'voom_fallback')
     or coalesce(p_manifest ->> 'unsubscribe_base', '') !~ '^https?://[^[:space:]]+$'
     or nullif(pg_catalog.btrim(coalesce(p_manifest ->> 'renderer_version', '')), '') is null then
    raise exception 'approval_expected_values_invalid' using errcode = 'P0001';
  end if;
  perform public.e1_lock_campaign(p_campaign_id, true);
  select * into v_campaign from public.voom_campaigns
  where id = p_campaign_id and owner_user_id = p_owner_user_id
  for no key update;
  if not found or v_campaign.kind <> 'email' then
    raise exception 'campaign_not_found';
  end if;
  v_epoch := public.e1_lock_render_epoch(p_owner_user_id);

  if v_campaign.content_version <> p_expected_version then
    raise exception 'approval_version_stale' using errcode = 'P0001';
  end if;
  if v_epoch <> p_expected_epoch then
    raise exception 'approval_dependencies_stale' using errcode = 'P0001';
  end if;
  if (p_manifest ->> 'material_sha256') is distinct from public.e1_campaign_material_sha256(v_campaign) then
    raise exception 'approval_material_mismatch' using errcode = 'P0001';
  end if;
  if v_html is null or v_text is null
     or (char_length(v_html) - char_length(replace(v_html, v_placeholder, ''))) <> char_length(v_placeholder)
     or (char_length(v_text) - char_length(replace(v_text, v_placeholder, ''))) <> char_length(v_placeholder) then
    raise exception 'approval_template_invalid' using errcode = 'P0001';
  end if;

  -- Idempotent repeat of the same reviewed approval: keep the existing row so
  -- envelopes already bound to it stay valid.
  if v_campaign.status = 'approved' and v_campaign.approval_provenance = 'owner_versioned' then
    select * into v_approval from public.campaign_email_approvals
    where id = v_campaign.approval_id and owner_user_id = p_owner_user_id
      and content_version = v_campaign.content_version and render_epoch = v_epoch
      and render_sha256 = p_manifest ->> 'render_sha256';
    if found then
      perform public.e1_sync_email_actions_approved(p_owner_user_id, p_campaign_id);
      return v_approval;
    end if;
  end if;

  insert into public.campaign_email_approvals (
    owner_user_id, campaign_id, content_version, render_epoch, material_sha256, render_sha256,
    manifest, subject, html_template, text_template, from_header, reply_to, sender_mode,
    unsubscribe_base, renderer_version, proposed_send_at_snapshot, request_id
  ) values (
    p_owner_user_id, p_campaign_id, v_campaign.content_version, v_epoch,
    p_manifest ->> 'material_sha256', p_manifest ->> 'render_sha256',
    p_manifest - array['html_template', 'text_template'],
    p_manifest ->> 'subject', v_html, v_text, p_manifest ->> 'from_header',
    nullif(p_manifest ->> 'reply_to', ''), p_manifest ->> 'sender_mode',
    p_manifest ->> 'unsubscribe_base', p_manifest ->> 'renderer_version',
    v_campaign.proposed_send_at, left(p_request_id, 120)
  ) returning * into v_approval;

  update public.voom_campaigns
  set status = 'approved', approved_at = now(), approval_id = v_approval.id,
      approval_provenance = 'owner_versioned'
  where id = p_campaign_id and owner_user_id = p_owner_user_id;

  perform public.e1_sync_email_actions_approved(p_owner_user_id, p_campaign_id);

  perform public.e1_audit(p_owner_user_id, p_campaign_id, null, null, 'approved', v_campaign.content_version, 'owner',
    jsonb_build_object('approval_id', v_approval.id, 'render_epoch', v_epoch, 'render_sha256', v_approval.render_sha256));
  return v_approval;
end;
$$;

create or replace function public.reject_campaign_email_v2(p_owner_user_id uuid, p_campaign_id uuid)
returns public.voom_campaigns language plpgsql security definer set search_path = '' as $$
declare v_campaign public.voom_campaigns;
begin
  perform public.e1_lock_campaign(p_campaign_id, true);
  select * into v_campaign from public.voom_campaigns
  where id = p_campaign_id and owner_user_id = p_owner_user_id
  for no key update;
  if not found or v_campaign.kind <> 'email' then
    raise exception 'campaign_not_found';
  end if;
  update public.voom_campaigns set status = 'rejected'
  where id = p_campaign_id and owner_user_id = p_owner_user_id
  returning * into v_campaign;
  update public.voom_campaign_actions set status = 'skipped'
  where owner_user_id = p_owner_user_id and email_campaign_id = p_campaign_id and channel = 'email'
    and status not in ('executed', 'skipped');
  perform public.e1_audit(p_owner_user_id, p_campaign_id, null, null, 'rejected', v_campaign.content_version, 'owner', '{}'::jsonb);
  return v_campaign;
end;
$$;

-- Read-only: current send eligibility (distinct from historical status).
create or replace function public.campaign_email_send_eligibility(p_owner_user_id uuid, p_campaign_id uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_campaign public.voom_campaigns; v_approval public.campaign_email_approvals; v_epoch bigint;
begin
  select * into v_campaign from public.voom_campaigns where id = p_campaign_id and owner_user_id = p_owner_user_id;
  if not found then return 'not_found'; end if;
  if v_campaign.kind <> 'email' then return 'not_email'; end if;
  if v_campaign.status <> 'approved' then return 'not_approved'; end if;
  if v_campaign.approval_provenance = 'legacy_unversioned' then return 'legacy_approval_needs_review'; end if;
  select * into v_approval from public.campaign_email_approvals where id = v_campaign.approval_id and owner_user_id = p_owner_user_id;
  if not found or v_approval.content_version <> v_campaign.content_version then return 'approval_stale_version'; end if;
  select epoch into v_epoch from public.voom_email_render_epochs where owner_user_id = p_owner_user_id;
  if coalesce(v_epoch, 1) <> v_approval.render_epoch then return 'approval_stale_dependencies'; end if;
  return 'eligible';
end;
$$;

-- Read-only review state for the app: the database's own version, epoch,
-- material hash AND the saved campaign fields they describe, all read in ONE
-- statement (one snapshot). The app renders the review preview from exactly
-- this snapshot, so the version, fingerprint, content and audience an owner
-- reviews can never come from different moments.
create or replace function public.campaign_email_review_state(p_owner_user_id uuid, p_campaign_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object(
      'found', true,
      'content_version', c.content_version,
      'render_epoch', coalesce(ep.epoch, 1),
      'material_sha256', public.e1_campaign_material_sha256(c),
      'status', c.status,
      'approval_id', c.approval_id,
      'approval_provenance', c.approval_provenance,
      'approved_content_version', ap.content_version,
      'approved_render_epoch', ap.render_epoch,
      'eligibility', case
        when c.status <> 'approved' then 'not_approved'
        when c.approval_provenance = 'legacy_unversioned' then 'legacy_approval_needs_review'
        when ap.id is null or ap.content_version <> c.content_version then 'approval_stale_version'
        when coalesce(ep.epoch, 1) <> ap.render_epoch then 'approval_stale_dependencies'
        else 'eligible'
      end,
      'snapshot', jsonb_build_object(
        'name', c.name,
        'objective', c.objective,
        'subject', c.subject,
        'preview_text', c.preview_text,
        'content', c.content,
        'cta_url', c.cta_url,
        'audience_id', c.audience_id,
        'audience_name', au.name,
        'proposed_send_at', c.proposed_send_at
      )
    )
    from public.voom_campaigns c
    left join public.voom_email_render_epochs ep on ep.owner_user_id = c.owner_user_id
    left join public.campaign_email_approvals ap on ap.id = c.approval_id and ap.owner_user_id = c.owner_user_id
    left join public.audiences au on au.id = c.audience_id and au.owner_id = c.owner_user_id
    where c.id = p_campaign_id and c.owner_user_id = p_owner_user_id and c.kind = 'email'
  ), jsonb_build_object('found', false))
$$;

-- Read-only per-envelope delivery truth for the owner UI: counts by envelope
-- state and the (bounded) list of envelopes whose outcome is not accepted, with
-- whether the owner can still Resolve them (same bytes, same key) before the
-- immutable replay deadline. Recipient addresses are returned to the server
-- only; the application masks them before anything reaches a browser.
create or replace function public.campaign_email_delivery_state(p_owner_user_id uuid, p_campaign_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with cur as (
    select e.id, e.to_address, e.approval_id, e.created_at, st.state, st.delivery_status,
           st.replay_deadline, st.blocked_reason
    from public.campaign_sends s
    join public.campaign_send_envelopes e on e.id = s.current_envelope_id and e.owner_user_id = s.owner_user_id
    join public.campaign_envelope_states st on st.envelope_id = e.id
    where s.owner_user_id = p_owner_user_id and s.campaign_id = p_campaign_id
  )
  select jsonb_build_object(
    'counts', jsonb_build_object(
      'created', (select count(*) from cur where state = 'created'),
      'dispatching', (select count(*) from cur where state = 'dispatching'),
      'accepted', (select count(*) from cur where state = 'accepted'),
      'delivered', (select count(*) from cur where state = 'accepted' and delivery_status = 'delivered'),
      'unknown', (select count(*) from cur where state = 'unknown'),
      'provider_refused', (select count(*) from cur where state = 'provider_refused'),
      'blocked', (select count(*) from cur where state in ('blocked', 'blocked_dependency'))
    ),
    'unresolved', coalesce((
      select jsonb_agg(jsonb_build_object(
        'envelope_id', u.id,
        'to_address', u.to_address,
        'state', u.state,
        'replay_deadline', u.replay_deadline,
        'replay_open', u.state in ('unknown', 'provider_refused')
          and u.replay_deadline is not null and u.replay_deadline > now() + interval '5 seconds'
      ) order by u.created_at)
      from (select * from cur where state in ('unknown', 'provider_refused', 'dispatching') order by created_at limit 50) u
    ), '[]'::jsonb),
    'legacy_unresolved', (
      select count(*) from public.campaign_sends s
      where s.owner_user_id = p_owner_user_id and s.campaign_id = p_campaign_id
        and s.current_envelope_id is null and s.e1_legacy_state in ('legacy_unresolved', 'legacy_inflight')
    )
  )
$$;

-- ─── 9. Claim, transport and outcomes ──────────────────────────────────────

create or replace function public.claim_campaign_send_v2(
  p_owner_user_id uuid,
  p_campaign_id uuid,
  p_expected_approval_id uuid,
  p_contact text,
  p_contact_name text,
  p_consent_source text,
  p_unsubscribe_url text,
  p_audience_send boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_campaign public.voom_campaigns;
  v_approval public.campaign_email_approvals;
  v_epoch bigint;
  v_contact text := lower(trim(coalesce(p_contact, '')));
  v_recipient public.campaign_recipients;
  v_send public.campaign_sends;
  v_state public.campaign_envelope_states;
  v_envelope_id uuid;
  v_seq integer;
  v_html text;
  v_text text;
  v_tags jsonb;
  v_body jsonb;
  v_body_text text;
  v_placeholder constant text := '{{voom_unsubscribe_url}}';
begin
  if p_owner_user_id is null or p_campaign_id is null or p_expected_approval_id is null then
    -- A send must name the exact approval the owner saw; never "whatever is current".
    raise exception 'claim_expected_approval_required' using errcode = 'P0001';
  end if;
  perform public.e1_lock_campaign(p_campaign_id, false);
  select * into v_campaign from public.voom_campaigns
  where id = p_campaign_id and owner_user_id = p_owner_user_id
  for share;
  if not found or v_campaign.kind <> 'email' then
    raise exception 'campaign_not_found';
  end if;
  if v_campaign.status <> 'approved' or v_campaign.approval_provenance is distinct from 'owner_versioned'
     or v_campaign.approval_id is distinct from p_expected_approval_id then
    raise exception 'campaign_not_send_eligible' using errcode = 'P0001';
  end if;
  select * into v_approval from public.campaign_email_approvals
  where id = v_campaign.approval_id and owner_user_id = p_owner_user_id;
  if not found or v_approval.content_version <> v_campaign.content_version then
    raise exception 'campaign_not_send_eligible' using errcode = 'P0001';
  end if;
  v_epoch := public.e1_lock_render_epoch(p_owner_user_id);
  if v_epoch <> v_approval.render_epoch then
    raise exception 'approval_dependencies_stale' using errcode = 'P0001';
  end if;
  if coalesce(p_audience_send, false) <> (v_campaign.audience_id is not null) then
    raise exception 'campaign_recipient_mode_mismatch';
  end if;
  if v_contact !~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$' then
    raise exception 'invalid_email_contact';
  end if;
  if exists (select 1 from public.voom_email_suppressions where owner_id = p_owner_user_id and lower(email) = v_contact) then
    raise exception 'recipient_suppressed' using errcode = 'P0001';
  end if;
  if not public.e1_contact_eligible(p_owner_user_id, v_campaign.audience_id, v_contact) then
    raise exception 'recipient_not_eligible' using errcode = 'P0001';
  end if;
  if public.e1_unsubscribe_payload(p_unsubscribe_url, v_approval.unsubscribe_base)
     is distinct from ('v1:' || p_owner_user_id::text || ':' || v_contact) then
    raise exception 'unsubscribe_url_mismatch' using errcode = 'P0001';
  end if;

  insert into public.campaign_recipients (owner_user_id, campaign_id, kind, contact, contact_name, consent_at, consent_source)
  values (p_owner_user_id, p_campaign_id, 'email', v_contact, nullif(trim(coalesce(p_contact_name, '')), ''), now(),
          left(coalesce(nullif(trim(p_consent_source), ''), 'voom-campaign-send'), 200))
  on conflict (owner_user_id, campaign_id, contact) do nothing;
  select * into v_recipient from public.campaign_recipients
  where owner_user_id = p_owner_user_id and campaign_id = p_campaign_id and contact = v_contact
  for update;
  if v_recipient.opt_out_at is not null then
    raise exception 'recipient_opted_out' using errcode = 'P0001';
  end if;

  select * into v_send from public.campaign_sends
  where owner_user_id = p_owner_user_id and campaign_id = p_campaign_id and recipient_id = v_recipient.id
  for update;

  if found then
    if v_send.current_envelope_id is null then
      if v_send.e1_legacy_state is distinct from 'legacy_not_sent' then
        return jsonb_build_object('outcome', 'legacy_send_exists', 'send_id', v_send.id,
          'legacy_state', v_send.e1_legacy_state);
      end if;
    else
      select * into v_state from public.campaign_envelope_states where envelope_id = v_send.current_envelope_id for update;
      if v_state.state not in ('blocked', 'blocked_dependency') then
        return jsonb_build_object('outcome', 'envelope_exists', 'send_id', v_send.id,
          'envelope_id', v_send.current_envelope_id, 'state', v_state.state);
      end if;
    end if;
  else
    insert into public.campaign_sends (owner_user_id, campaign_id, recipient_id, channel, provider, internal_status, attempts, idempotency_key)
    values (p_owner_user_id, p_campaign_id, v_recipient.id, 'email', 'resend', 'queued', 0,
            'voom-send-' || gen_random_uuid()::text)
    returning * into v_send;
  end if;

  select coalesce(max(seq), 0) + 1 into v_seq from public.campaign_send_envelopes where send_id = v_send.id;
  v_envelope_id := gen_random_uuid();
  v_html := replace(v_approval.html_template, v_placeholder, p_unsubscribe_url);
  v_text := replace(v_approval.text_template, v_placeholder, p_unsubscribe_url);
  v_tags := jsonb_build_array(
    jsonb_build_object('name', 'voom_envelope_id', 'value', v_envelope_id::text),
    jsonb_build_object('name', 'voom_campaign_id', 'value', p_campaign_id::text)
  );
  v_body := jsonb_build_object(
    'from', v_approval.from_header,
    'to', jsonb_build_array(v_contact),
    'subject', v_approval.subject,
    'html', v_html,
    'text', v_text,
    'headers', jsonb_build_object('List-Unsubscribe', '<' || p_unsubscribe_url || '>'),
    'tags', v_tags
  );
  if v_approval.reply_to is not null then
    v_body := v_body || jsonb_build_object('reply_to', v_approval.reply_to);
  end if;
  v_body_text := v_body::text;

  insert into public.campaign_send_envelopes (
    id, owner_user_id, send_id, seq, campaign_id, recipient_id, approval_id, content_version,
    render_epoch, manifest_sha256, audience_send, to_address, from_header, reply_to, subject,
    html, text_body, unsubscribe_url, tags, idempotency_key, request_body, request_sha256
  ) values (
    v_envelope_id, p_owner_user_id, v_send.id, v_seq, p_campaign_id, v_recipient.id, v_approval.id,
    v_approval.content_version, v_approval.render_epoch, v_approval.material_sha256,
    coalesce(p_audience_send, false), v_contact, v_approval.from_header, v_approval.reply_to,
    v_approval.subject, v_html, v_text, p_unsubscribe_url, v_tags,
    'voom-env-' || v_envelope_id::text, v_body_text,
    encode(sha256(convert_to(v_body_text, 'UTF8')), 'hex')
  );
  insert into public.campaign_envelope_states (envelope_id, owner_user_id) values (v_envelope_id, p_owner_user_id);

  update public.campaign_sends
  set current_envelope_id = v_envelope_id, internal_status = 'queued',
      last_error_code = null, last_error_message = null, e1_legacy_state = null
  where id = v_send.id and owner_user_id = p_owner_user_id;

  perform public.e1_audit(p_owner_user_id, p_campaign_id, v_send.id, v_envelope_id, 'claimed',
    v_approval.content_version, 'owner', jsonb_build_object('seq', v_seq));
  return jsonb_build_object('outcome', 'claimed', 'send_id', v_send.id, 'envelope_id', v_envelope_id,
    'state', 'created', 'request_sha256', encode(sha256(convert_to(v_body_text, 'UTF8')), 'hex'));
end;
$$;

create or replace function public.begin_campaign_send_transport(
  p_owner_user_id uuid,
  p_envelope_id uuid,
  p_kind text,
  p_live_from_header text,
  p_live_unsubscribe_base text,
  p_unsubscribe_signature_valid boolean
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_env public.campaign_send_envelopes;
  v_campaign public.voom_campaigns;
  v_approval public.campaign_email_approvals;
  v_epoch bigint;
  v_recipient public.campaign_recipients;
  v_send public.campaign_sends;
  v_state public.campaign_envelope_states;
  v_reason text;
  v_dependency boolean := false;
  v_remaining numeric;
  v_attempt_no integer;
  v_not_after timestamptz;
begin
  if p_kind not in ('initial', 'replay') then
    raise exception 'invalid_transport_kind';
  end if;
  select * into v_env from public.campaign_send_envelopes where id = p_envelope_id and owner_user_id = p_owner_user_id;
  if not found then
    raise exception 'envelope_not_found';
  end if;

  perform public.e1_lock_campaign(v_env.campaign_id, false);
  select * into v_campaign from public.voom_campaigns where id = v_env.campaign_id and owner_user_id = p_owner_user_id for share;
  v_epoch := public.e1_lock_render_epoch(p_owner_user_id);
  select * into v_recipient from public.campaign_recipients where id = v_env.recipient_id and owner_user_id = p_owner_user_id for update;
  select * into v_send from public.campaign_sends where id = v_env.send_id and owner_user_id = p_owner_user_id for update;
  select * into v_state from public.campaign_envelope_states where envelope_id = p_envelope_id for update;
  select * into v_approval from public.campaign_email_approvals where id = v_env.approval_id and owner_user_id = p_owner_user_id;

  if v_send.current_envelope_id is distinct from p_envelope_id then
    return jsonb_build_object('ok', false, 'reason', 'envelope_superseded', 'state', v_state.state);
  end if;
  if p_kind = 'initial' and v_state.state <> 'created' then
    return jsonb_build_object('ok', false, 'reason', 'envelope_not_created', 'state', v_state.state);
  end if;
  if p_kind = 'replay' then
    if v_state.state not in ('unknown', 'provider_refused') then
      return jsonb_build_object('ok', false, 'reason', 'envelope_not_replayable', 'state', v_state.state);
    end if;
    if v_state.replay_deadline is null or v_state.replay_deadline <= now() + interval '5 seconds' then
      return jsonb_build_object('ok', false, 'reason', 'replay_deadline_passed', 'state', v_state.state);
    end if;
  end if;

  -- Live eligibility, re-checked immediately before transport.
  if v_campaign.status <> 'approved' or v_campaign.approval_id is distinct from v_env.approval_id
     or v_campaign.content_version <> v_env.content_version then
    v_reason := 'approval_changed'; v_dependency := true;
  elsif v_epoch <> v_env.render_epoch then
    v_reason := 'dependencies_changed'; v_dependency := true;
  elsif p_live_from_header is distinct from v_env.from_header then
    v_reason := 'sender_changed'; v_dependency := true;
  elsif p_live_unsubscribe_base is distinct from v_approval.unsubscribe_base then
    v_reason := 'unsubscribe_base_changed'; v_dependency := true;
  elsif not coalesce(p_unsubscribe_signature_valid, false) then
    v_reason := 'unsubscribe_signature_invalid'; v_dependency := true;
  elsif v_recipient.opt_out_at is not null then
    v_reason := 'recipient_opted_out';
  elsif exists (select 1 from public.voom_email_suppressions where owner_id = p_owner_user_id and lower(email) = v_env.to_address) then
    v_reason := 'recipient_suppressed';
  elsif v_env.audience_send and not public.e1_contact_eligible(p_owner_user_id, v_campaign.audience_id, v_env.to_address) then
    v_reason := 'recipient_not_eligible';
  end if;

  if v_reason is not null then
    if p_kind = 'initial' then
      update public.campaign_envelope_states
      set state = case when v_dependency then 'blocked_dependency' else 'blocked' end, blocked_reason = v_reason
      where envelope_id = p_envelope_id;
      update public.campaign_sends set internal_status = 'skipped', last_error_code = left(v_reason, 120)
      where id = v_send.id and owner_user_id = p_owner_user_id;
      perform public.e1_audit(p_owner_user_id, v_env.campaign_id, v_send.id, p_envelope_id, 'blocked', v_env.content_version, 'system',
        jsonb_build_object('reason', v_reason));
    end if;
    return jsonb_build_object('ok', false, 'reason', v_reason, 'state',
      case when p_kind = 'initial' then case when v_dependency then 'blocked_dependency' else 'blocked' end else v_state.state end);
  end if;

  if v_state.first_dispatch_at is null then
    update public.campaign_envelope_states set first_dispatch_at = now(), state = 'dispatching'
    where envelope_id = p_envelope_id returning * into v_state;
  else
    update public.campaign_envelope_states set state = 'dispatching'
    where envelope_id = p_envelope_id returning * into v_state;
  end if;

  v_remaining := least(60, extract(epoch from (v_state.replay_deadline - now())));
  if v_remaining < 5 then
    raise exception 'replay_deadline_passed';
  end if;
  v_not_after := now() + make_interval(secs => v_remaining);
  select coalesce(max(attempt_no), 0) + 1 into v_attempt_no from public.campaign_send_attempts where envelope_id = p_envelope_id;
  insert into public.campaign_send_attempts (owner_user_id, envelope_id, attempt_no, kind, transport_not_after)
  values (p_owner_user_id, p_envelope_id, v_attempt_no, p_kind, v_not_after);

  update public.campaign_sends
  set internal_status = 'sending', claimed_at = coalesce(claimed_at, now()), attempts = least(attempts + 1, 20)
  where id = v_send.id and owner_user_id = p_owner_user_id;

  perform public.e1_audit(p_owner_user_id, v_env.campaign_id, v_send.id, p_envelope_id, 'transport_begin', v_env.content_version, 'system',
    jsonb_build_object('attempt_no', v_attempt_no, 'kind', p_kind));
  return jsonb_build_object('ok', true, 'attempt_no', v_attempt_no, 'idempotency_key', v_env.idempotency_key,
    'request_body', v_env.request_body, 'request_sha256', v_env.request_sha256,
    'seconds_remaining', floor(v_remaining), 'replay_deadline', v_state.replay_deadline);
end;
$$;

create or replace function public.e1_apply_acceptance(
  p_owner uuid, p_envelope uuid, p_send uuid, p_email_id text, p_source text
) returns text language plpgsql security definer set search_path = '' as $$
declare v_state public.campaign_envelope_states;
begin
  select * into v_state from public.campaign_envelope_states where envelope_id = p_envelope for update;
  if v_state.state in ('blocked', 'blocked_dependency', 'created') then
    update public.campaign_envelope_states set needs_operator = true, operator_reason = 'event_for_unsubmitted_envelope'
    where envelope_id = p_envelope;
    return 'anomaly';
  end if;
  if v_state.state = 'accepted' then
    if p_email_id is not null and v_state.provider_email_id is not null and p_email_id <> v_state.provider_email_id then
      update public.campaign_envelope_states set needs_operator = true, operator_reason = 'provider_email_id_conflict'
      where envelope_id = p_envelope;
      return 'conflict';
    end if;
    if p_email_id is not null and v_state.provider_email_id is null then
      update public.campaign_envelope_states set provider_email_id = p_email_id where envelope_id = p_envelope;
    end if;
    return 'already_accepted';
  end if;
  update public.campaign_envelope_states
  set state = 'accepted', provider_email_id = coalesce(provider_email_id, p_email_id)
  where envelope_id = p_envelope;
  update public.campaign_sends
  set internal_status = case when internal_status = 'delivered' then 'delivered' else 'accepted' end,
      accepted_at = coalesce(accepted_at, now()), claimed_at = coalesce(claimed_at, now()),
      provider_message_id = coalesce(provider_message_id, p_email_id),
      provider_status = coalesce(provider_status, 'accepted'), last_error_code = null, last_error_message = null
  where id = p_send and owner_user_id = p_owner;
  perform public.e1_audit(p_owner, null, p_send, p_envelope, 'accepted', null, 'system', jsonb_build_object('source', p_source));
  return 'accepted';
end;
$$;

create or replace function public.record_campaign_send_outcome_v2(
  p_owner_user_id uuid,
  p_envelope_id uuid,
  p_attempt_no integer,
  p_outcome text,
  p_http_status integer default null,
  p_error_code text default null,
  p_provider_email_id text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_env public.campaign_send_envelopes;
  v_send public.campaign_sends;
  v_state public.campaign_envelope_states;
  v_attempt public.campaign_send_attempts;
  v_latest integer;
  v_result text;
begin
  if p_outcome not in ('accepted', 'provider_refused', 'unknown') then
    raise exception 'invalid_provider_outcome';
  end if;
  if p_outcome = 'accepted' and nullif(trim(coalesce(p_provider_email_id, '')), '') is null then
    raise exception 'provider_email_id_required';
  end if;
  select * into v_env from public.campaign_send_envelopes where id = p_envelope_id and owner_user_id = p_owner_user_id;
  if not found then raise exception 'envelope_not_found'; end if;
  perform set_config('lock_timeout', '5s', true);
  select * into v_send from public.campaign_sends where id = v_env.send_id and owner_user_id = p_owner_user_id for update;
  select * into v_state from public.campaign_envelope_states where envelope_id = p_envelope_id for update;
  select * into v_attempt from public.campaign_send_attempts where envelope_id = p_envelope_id and attempt_no = p_attempt_no for update;
  if not found then raise exception 'attempt_not_found'; end if;

  if v_attempt.outcome is null then
    update public.campaign_send_attempts
    set outcome = p_outcome, http_status = p_http_status, error_code = left(p_error_code, 120),
        provider_email_id = left(p_provider_email_id, 200), recorded_at = now()
    where id = v_attempt.id;
  end if;

  select max(attempt_no) into v_latest from public.campaign_send_attempts where envelope_id = p_envelope_id;

  if p_outcome = 'accepted' then
    v_result := public.e1_apply_acceptance(p_owner_user_id, p_envelope_id, v_send.id, left(trim(p_provider_email_id), 200), 'response');
  elsif v_state.state = 'dispatching' and p_attempt_no = v_latest then
    update public.campaign_envelope_states set state = p_outcome where envelope_id = p_envelope_id;
    update public.campaign_sends
    set internal_status = case when p_outcome = 'provider_refused' then 'failed' else 'sending' end,
        last_error_code = left(coalesce(p_error_code, p_outcome), 120)
    where id = v_send.id and owner_user_id = p_owner_user_id;
    perform public.e1_audit(p_owner_user_id, v_env.campaign_id, v_send.id, p_envelope_id, p_outcome, v_env.content_version, 'system',
      jsonb_build_object('attempt_no', p_attempt_no, 'http_status', p_http_status));
    v_result := p_outcome;
  else
    v_result := 'ignored_late_outcome';
  end if;
  return jsonb_build_object('result', v_result);
end;
$$;

create or replace function public.record_campaign_envelope_webhook(
  p_envelope_tag text,
  p_provider_email_id text,
  p_event_id text,
  p_event_type text,
  p_received_at timestamptz default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_env public.campaign_send_envelopes;
  v_state public.campaign_envelope_states;
  v_send public.campaign_sends;
  v_inserted uuid;
  v_type text := lower(trim(coalesce(p_event_type, '')));
  v_rank_old integer;
  v_rank_new integer;
  v_delivery text;
  v_tag uuid;
  v_result text := 'recorded';
begin
  if char_length(coalesce(p_event_id, '')) not between 1 and 200 or char_length(v_type) not between 1 and 120 then
    raise exception 'invalid_webhook_event';
  end if;
  begin
    v_tag := nullif(trim(coalesce(p_envelope_tag, '')), '')::uuid;
  exception when others then
    v_tag := null;
  end;
  if v_tag is not null then
    select * into v_env from public.campaign_send_envelopes where id = v_tag;
  end if;
  if v_env.id is null and nullif(trim(coalesce(p_provider_email_id, '')), '') is not null then
    select e.* into v_env from public.campaign_send_envelopes e
    join public.campaign_envelope_states s on s.envelope_id = e.id
    where s.provider_email_id = trim(p_provider_email_id);
  end if;
  if v_env.id is null then
    insert into public.campaign_webhook_unmatched (event_id, event_type, provider_email_id, envelope_tag, received_at)
    values (p_event_id, v_type, left(p_provider_email_id, 200), left(p_envelope_tag, 64), coalesce(p_received_at, now()))
    on conflict (provider, event_id) do nothing;
    return jsonb_build_object('result', 'unmatched');
  end if;

  perform set_config('lock_timeout', '5s', true);
  select * into v_send from public.campaign_sends where id = v_env.send_id and owner_user_id = v_env.owner_user_id for update;
  select * into v_state from public.campaign_envelope_states where envelope_id = v_env.id for update;

  insert into public.campaign_envelope_events (owner_user_id, envelope_id, event_id, event_type, received_at)
  values (v_env.owner_user_id, v_env.id, p_event_id, v_type, coalesce(p_received_at, now()))
  on conflict (provider, event_id) do nothing
  returning id into v_inserted;
  if v_inserted is null then
    return jsonb_build_object('result', 'duplicate');
  end if;
  insert into public.campaign_delivery_events (owner_user_id, send_id, provider, event_id, event_type, received_at)
  values (v_env.owner_user_id, v_send.id, 'resend', p_event_id, v_type, coalesce(p_received_at, now()))
  on conflict (owner_user_id, provider, event_id) do nothing;

  if v_type in ('email.delivery_delayed', 'delivery_delayed', 'email.scheduled', 'scheduled') then
    return jsonb_build_object('result', 'recorded_only');
  end if;

  -- Any other provider event about this envelope proves the provider has it.
  v_result := public.e1_apply_acceptance(v_env.owner_user_id, v_env.id, v_send.id,
    nullif(trim(coalesce(p_provider_email_id, '')), ''), 'webhook');
  if v_result in ('anomaly', 'conflict') then
    return jsonb_build_object('result', v_result);
  end if;

  v_delivery := case
    when v_type in ('email.delivered', 'delivered') then 'delivered'
    when v_type in ('email.complained', 'complained') then 'complained'
    when v_type in ('email.bounced', 'bounced') then 'bounced'
    when v_type in ('email.failed', 'failed') then 'failed'
    when v_type in ('email.suppressed', 'suppressed') then 'suppressed'
    else null end;
  if v_delivery is null then
    return jsonb_build_object('result', 'accepted_evidence');
  end if;

  select * into v_state from public.campaign_envelope_states where envelope_id = v_env.id;
  v_rank_old := case when v_state.delivery_status is null then 0
                     when v_state.delivery_status = 'delivered' then 1 else 2 end;
  v_rank_new := case v_delivery when 'delivered' then 1 else 2 end;
  -- A confirmed delivery is only ever followed by a recipient complaint; a
  -- late bounce/failure/suppression never downgrades it.
  if v_rank_new >= v_rank_old
     and not (v_state.delivery_status is not distinct from 'delivered' and v_delivery <> 'complained') then
    update public.campaign_envelope_states set delivery_status = v_delivery where envelope_id = v_env.id;
  end if;
  if v_delivery = 'delivered' then
    update public.campaign_sends
    set internal_status = 'delivered', provider_status = v_type,
        accepted_at = coalesce(accepted_at, coalesce(p_received_at, now())),
        delivered_at = coalesce(delivered_at, coalesce(p_received_at, now()))
    where id = v_send.id and owner_user_id = v_env.owner_user_id;
  elsif v_delivery in ('bounced', 'failed') then
    update public.campaign_sends
    set provider_status = v_type,
        internal_status = case when internal_status = 'delivered' then 'delivered' else 'failed' end,
        last_error_code = left(v_type, 120)
    where id = v_send.id and owner_user_id = v_env.owner_user_id;
  else
    update public.campaign_sends set provider_status = v_type
    where id = v_send.id and owner_user_id = v_env.owner_user_id;
  end if;
  return jsonb_build_object('result', 'delivery_' || v_delivery);
end;
$$;

create or replace function public.sweep_stale_campaign_dispatch(p_owner_user_id uuid, p_campaign_id uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; v_count integer := 0; v_send public.campaign_sends; v_state public.campaign_envelope_states;
begin
  perform set_config('lock_timeout', '5s', true);
  for r in
    select e.id envelope_id, e.send_id, a.attempt_no
    from public.campaign_send_envelopes e
    join public.campaign_envelope_states s on s.envelope_id = e.id
    join public.campaign_send_attempts a on a.envelope_id = e.id
    where e.owner_user_id = p_owner_user_id and e.campaign_id = p_campaign_id
      and s.state = 'dispatching' and a.outcome is null
      and a.attempt_no = (select max(attempt_no) from public.campaign_send_attempts x where x.envelope_id = e.id)
      and a.started_at < now() - interval '15 minutes'
  loop
    select * into v_send from public.campaign_sends where id = r.send_id and owner_user_id = p_owner_user_id for update;
    select * into v_state from public.campaign_envelope_states where envelope_id = r.envelope_id for update;
    if v_state.state = 'dispatching' then
      update public.campaign_send_attempts set outcome = 'unknown', error_code = 'sweep_timeout', recorded_at = now()
      where envelope_id = r.envelope_id and attempt_no = r.attempt_no and outcome is null;
      update public.campaign_envelope_states set state = 'unknown' where envelope_id = r.envelope_id;
      perform public.e1_audit(p_owner_user_id, p_campaign_id, r.send_id, r.envelope_id, 'unknown', null, 'system',
        jsonb_build_object('reason', 'sweep_timeout'));
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

create or replace function public.record_campaign_send_reconciliation(
  p_owner_user_id uuid, p_envelope_id uuid, p_provider_email_id text, p_evidence jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_env public.campaign_send_envelopes; v_send public.campaign_sends; v_result text;
begin
  if nullif(trim(coalesce(p_provider_email_id, '')), '') is null then
    raise exception 'provider_email_id_required';
  end if;
  select * into v_env from public.campaign_send_envelopes where id = p_envelope_id and owner_user_id = p_owner_user_id;
  if not found then raise exception 'envelope_not_found'; end if;
  perform set_config('lock_timeout', '5s', true);
  select * into v_send from public.campaign_sends where id = v_env.send_id and owner_user_id = p_owner_user_id for update;
  v_result := public.e1_apply_acceptance(p_owner_user_id, p_envelope_id, v_send.id, left(trim(p_provider_email_id), 200), 'reconciliation');
  perform public.e1_audit(p_owner_user_id, v_env.campaign_id, v_send.id, p_envelope_id, 'reconciled', v_env.content_version, 'operator',
    coalesce(p_evidence, '{}'::jsonb) || jsonb_build_object('result', v_result));
  return jsonb_build_object('result', v_result);
end;
$$;

-- ─── 10. Legacy entry points, re-ordered or restricted ─────────────────────

create or replace function public.set_voom_campaign_approval(p_owner_user_id uuid, p_campaign_id uuid, p_action text)
returns public.voom_campaigns language plpgsql security definer set search_path = '' as $$
declare v_action text := lower(trim(coalesce(p_action, '')));
begin
  if v_action not in ('approve', 'reject') then raise exception 'invalid_campaign_action'; end if;
  if v_action = 'approve' then
    raise exception 'campaign_approval_requires_version' using errcode = 'P0001';
  end if;
  return public.reject_campaign_email_v2(p_owner_user_id, p_campaign_id);
end;
$$;

create or replace function public.set_campaign_action_email_approval(p_owner_user_id uuid, p_action_id uuid, p_action text)
returns public.voom_campaign_actions language plpgsql security definer set search_path = '' as $$
declare v_decision text := lower(trim(coalesce(p_action, ''))); v_action public.voom_campaign_actions;
begin
  if v_decision not in ('approve', 'reject') then raise exception 'invalid_action_decision'; end if;
  if v_decision = 'approve' then
    raise exception 'campaign_approval_requires_version' using errcode = 'P0001';
  end if;
  select * into v_action from public.voom_campaign_actions
  where id = p_action_id and owner_user_id = p_owner_user_id and channel = 'email';
  if not found or v_action.email_campaign_id is null then raise exception 'campaign_action_not_found'; end if;
  perform public.reject_campaign_email_v2(p_owner_user_id, v_action.email_campaign_id);
  select * into v_action from public.voom_campaign_actions where id = p_action_id;
  return v_action;
end;
$$;

do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'update_campaign_action_content'
               and pg_get_function_identity_arguments(p.oid) = 'p_owner_user_id uuid, p_action_id uuid, p_patch jsonb, p_idempotency_key text, p_reset_review boolean')
     and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'e1_update_campaign_action_content_body') then
    alter function public.update_campaign_action_content(uuid, uuid, jsonb, text, boolean)
      rename to e1_update_campaign_action_content_body;
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'add_campaign_recipient')
     and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'e1_add_campaign_recipient_body') then
    alter function public.add_campaign_recipient(uuid, uuid, text, text, timestamptz, text)
      rename to e1_add_campaign_recipient_body;
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'record_campaign_send_provider_result')
     and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'e1_record_campaign_send_provider_result_body') then
    alter function public.record_campaign_send_provider_result(uuid, uuid, text, text, text, text, text)
      rename to e1_record_campaign_send_provider_result_body;
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'record_campaign_delivery_event')
     and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'e1_record_campaign_delivery_event_body') then
    alter function public.record_campaign_delivery_event(uuid, uuid, text, text, text, timestamptz, text)
      rename to e1_record_campaign_delivery_event_body;
  end if;
end $$;

revoke all on function public.e1_update_campaign_action_content_body(uuid, uuid, jsonb, text, boolean) from public, anon, authenticated, service_role;
revoke all on function public.e1_add_campaign_recipient_body(uuid, uuid, text, text, timestamptz, text) from public, anon, authenticated, service_role;
revoke all on function public.e1_record_campaign_send_provider_result_body(uuid, uuid, text, text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.e1_record_campaign_delivery_event_body(uuid, uuid, text, text, text, timestamptz, text) from public, anon, authenticated, service_role;

create or replace function public.update_campaign_action_content(
  p_owner_user_id uuid,
  p_action_id uuid,
  p_patch jsonb,
  p_idempotency_key text default null,
  p_reset_review boolean default false
) returns public.voom_campaign_actions
language plpgsql security definer set search_path = '' as $$
declare v_action public.voom_campaign_actions;
begin
  -- L0: unlocked resolution; then L1 → L2 before the body takes L3.
  select * into v_action from public.voom_campaign_actions
  where id = p_action_id and owner_user_id = p_owner_user_id;
  if found and v_action.channel = 'email' and v_action.email_campaign_id is not null then
    perform public.e1_lock_campaign(v_action.email_campaign_id, true);
    perform 1 from public.voom_campaigns
    where id = v_action.email_campaign_id and owner_user_id = p_owner_user_id
    for no key update;
  end if;
  return public.e1_update_campaign_action_content_body(p_owner_user_id, p_action_id, p_patch, p_idempotency_key, p_reset_review);
end;
$$;

create or replace function public.add_campaign_recipient(
  p_owner_user_id uuid, p_campaign_id uuid, p_contact text, p_contact_name text,
  p_consent_at timestamptz, p_consent_source text
) returns public.campaign_recipients
language plpgsql security definer set search_path = '' as $$
begin
  perform public.e1_lock_campaign(p_campaign_id, false);
  return public.e1_add_campaign_recipient_body(p_owner_user_id, p_campaign_id, p_contact, p_contact_name, p_consent_at, p_consent_source);
end;
$$;

-- Grandfathered results only: a legacy claim made before the gate.
create or replace function public.record_campaign_send_provider_result(
  p_owner_user_id uuid, p_send_id uuid, p_outcome text,
  p_provider_status text default null, p_provider_message_id text default null,
  p_error_code text default null, p_error_message text default null
) returns public.campaign_sends
language plpgsql security definer set search_path = '' as $$
declare v_send public.campaign_sends; v_gate timestamptz;
begin
  select gate_at into v_gate from public.email_e1_cutover where id;
  select * into v_send from public.campaign_sends where id = p_send_id and owner_user_id = p_owner_user_id;
  if not found then raise exception 'campaign_send_not_found'; end if;
  if v_send.current_envelope_id is not null or v_send.claimed_at is null or v_send.claimed_at >= v_gate then
    raise exception 'campaign_send_requires_envelope_outcome' using errcode = 'P0001';
  end if;
  v_send := public.e1_record_campaign_send_provider_result_body(p_owner_user_id, p_send_id, p_outcome,
    p_provider_status, p_provider_message_id, p_error_code, p_error_message);
  update public.campaign_sends
  set e1_legacy_state = case when v_send.internal_status in ('accepted', 'delivered') then 'legacy_accepted' else 'legacy_unresolved' end
  where id = p_send_id and owner_user_id = p_owner_user_id
  returning * into v_send;
  return v_send;
end;
$$;

create or replace function public.record_campaign_delivery_event(
  p_owner_user_id uuid, p_send_id uuid, p_provider text, p_event_id text,
  p_event_type text, p_received_at timestamptz, p_provider_status text default null
) returns public.campaign_sends
language plpgsql security definer set search_path = '' as $$
declare v_send public.campaign_sends; v_email_id text;
begin
  select * into v_send from public.campaign_sends where id = p_send_id and owner_user_id = p_owner_user_id;
  if not found then raise exception 'campaign_send_not_found'; end if;
  if v_send.current_envelope_id is not null then
    select provider_email_id into v_email_id from public.campaign_envelope_states where envelope_id = v_send.current_envelope_id;
    perform public.record_campaign_envelope_webhook(v_send.current_envelope_id::text, coalesce(v_email_id, v_send.provider_message_id),
      p_event_id, coalesce(p_provider_status, p_event_type), p_received_at);
    select * into v_send from public.campaign_sends where id = p_send_id;
    return v_send;
  end if;
  return public.e1_record_campaign_delivery_event_body(p_owner_user_id, p_send_id, p_provider, p_event_id, p_event_type, p_received_at, p_provider_status);
end;
$$;

-- ─── 11. Privileges ────────────────────────────────────────────────────────

revoke insert, update, delete, truncate, references, trigger, maintain on table public.voom_campaigns from anon, authenticated, service_role;
grant select on table public.voom_campaigns to authenticated, service_role;

revoke insert, update, delete, truncate, references, trigger, maintain on table
  public.campaign_sends, public.campaign_recipients, public.campaign_delivery_events
from anon, authenticated, service_role;
grant select on table public.campaign_sends, public.campaign_recipients, public.campaign_delivery_events to service_role;
grant select on table public.campaign_sends, public.campaign_recipients to authenticated;

revoke insert, update, delete, truncate, references, trigger, maintain on table public.voom_campaign_actions from anon, authenticated, service_role;
grant select on table public.voom_campaign_actions to authenticated, service_role;
-- Social/Instagram rejection paths set only `status` (lib/campaign/server.ts).
grant update (status) on table public.voom_campaign_actions to service_role;

revoke truncate, references, trigger, maintain on table
  public.voom_email_assets, public.voom_email_brands, public.voom_email_identities,
  public.businesses, public.audiences, public.audience_members, public.contacts, public.voom_email_suppressions
from anon, authenticated, service_role;

revoke all on table
  public.voom_email_render_epochs, public.campaign_email_approvals, public.campaign_send_envelopes,
  public.campaign_envelope_states, public.campaign_send_attempts, public.campaign_envelope_events,
  public.campaign_webhook_unmatched, public.campaign_email_events
from public, anon, authenticated, service_role;
grant select on table
  public.voom_email_render_epochs, public.campaign_email_approvals, public.campaign_send_envelopes,
  public.campaign_envelope_states, public.campaign_send_attempts, public.campaign_envelope_events,
  public.campaign_email_events
to service_role;

do $$
declare f text;
begin
  foreach f in array array[
    'public.e1_lock_campaign(uuid, boolean)',
    'public.e1_campaign_material_sha256(public.voom_campaigns)',
    'public.e1_lock_render_epoch(uuid)',
    'public.e1_bump_render_epoch(uuid)',
    'public.e1_audit(uuid, uuid, uuid, uuid, text, integer, text, jsonb)',
    'public.e1_contact_eligible(uuid, uuid, text)',
    'public.e1_unsubscribe_payload(text, text)',
    'public.e1_apply_acceptance(uuid, uuid, uuid, text, text)',
    'public.e1_campaign_before_insert()', 'public.e1_campaign_before_update()', 'public.e1_campaign_after_write()',
    'public.e1_email_action_status_guard()', 'public.e1_epoch_row_change()', 'public.e1_epoch_business_change()',
    'public.e1_epoch_audience_change()', 'public.e1_refuse_mutation()', 'public.e1_attempt_guard()',
    'public.e1_envelope_state_guard()', 'public.e1_envelope_state_insert_guard()',
    'public.e1_sync_email_actions_approved(uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  foreach f in array array[
    'public.create_email_campaign_v2(uuid, jsonb)',
    'public.update_email_campaign_content_v2(uuid, uuid, jsonb)',
    'public.approve_campaign_email_v2(uuid, uuid, integer, bigint, jsonb, text)',
    'public.reject_campaign_email_v2(uuid, uuid)',
    'public.campaign_email_send_eligibility(uuid, uuid)',
    'public.campaign_email_review_state(uuid, uuid)',
    'public.campaign_email_delivery_state(uuid, uuid)',
    'public.claim_campaign_send_v2(uuid, uuid, uuid, text, text, text, text, boolean)',
    'public.begin_campaign_send_transport(uuid, uuid, text, text, text, boolean)',
    'public.record_campaign_send_outcome_v2(uuid, uuid, integer, text, integer, text, text)',
    'public.record_campaign_envelope_webhook(text, text, text, text, timestamptz)',
    'public.sweep_stale_campaign_dispatch(uuid, uuid)',
    'public.record_campaign_send_reconciliation(uuid, uuid, text, jsonb)',
    'public.set_voom_campaign_approval(uuid, uuid, text)',
    'public.set_campaign_action_email_approval(uuid, uuid, text)',
    'public.update_campaign_action_content(uuid, uuid, jsonb, text, boolean)',
    'public.add_campaign_recipient(uuid, uuid, text, text, timestamptz, text)',
    'public.record_campaign_send_provider_result(uuid, uuid, text, text, text, text, text)',
    'public.record_campaign_delivery_event(uuid, uuid, text, text, text, timestamptz, text)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

insert into public.campaign_email_events (owner_user_id, campaign_id, event_type, content_version, actor, detail)
select owner_user_id, id, 'legacy_approval_marked', content_version, 'migration', '{}'::jsonb
from public.voom_campaigns
where kind = 'email' and approval_provenance = 'legacy_unversioned'
  and not exists (select 1 from public.campaign_email_events e where e.campaign_id = voom_campaigns.id and e.event_type = 'legacy_approval_marked');

update public.email_e1_cutover set enforced_at = coalesce(enforced_at, now()) where id;

commit;
