-- 0095 — PostOnce TikTok provider foundation (INACTIVE).
--
-- Adds the storage a future PostOnce TikTok publisher needs, and an atomic
-- per-draft provider claim so the same TikTok draft can never be sent by both
-- VOOM's direct TikTok publisher (0049) and PostOnce.
--
-- Nothing here calls PostOnce, schedules a job or redefines an existing
-- function. The only changes touching existing tables are three additive
-- triggers:
--   - public.tiktok_publish_queue (section 2): records a 'direct' claim when a
--     direct row becomes live; blocks direct only if PostOnce holds the draft;
--   - public.mara_drafts (section 7): retires PostOnce rows when an approval is
--     revoked or its approved version changes;
--   - public.businesses (section 7): Pause all cancels unsent PostOnce
--     Autopilot rows, as 0059/0080 do for the direct queues.
-- Every existing approval, consent, pause, cancel and publish-evidence rule is
-- unchanged. Rollback: supabase/rollbacks/0095_postonce_tiktok_provider.sql.
--
-- Security model
--   - All writes go through SECURITY DEFINER functions granted to service_role
--     only. anon/authenticated have no write privileges on any new table.
--   - Owners may read their own connection and queue rows (RLS), and only the
--     non-sensitive columns (column grants). Claims, connect states and the
--     status-semantics table are service-only.
--   - VOOM stores NO PostOnce or TikTok tokens: PostOnce holds them.
--
-- UNRESOLVED PROVIDER REQUIREMENTS (publishing stays disabled until confirmed)
--   - PostOnce post/target status vocabulary and meaning. Raw values are stored
--     bounded and verbatim; public.postonce_status_semantics ships EMPTY, so no
--     raw status means "published" or "failed" until a reviewed migration says so.
--   - Success evidence for private / SELF_ONLY posts (platform_post_ref).
--   - Webhook signing format.
--   - Idempotency-key retention window and lookup-by-key support, which
--     decide how an 'unresolved' send can be reconciled automatically.
begin;

-- ---------------------------------------------------------------------------
-- 1. Per-draft provider claim (cross-provider exclusivity)
-- ---------------------------------------------------------------------------
create table if not exists public.draft_tiktok_provider_claims (
  owner_user_id uuid not null,
  draft_id uuid not null,
  provider text not null check (provider in ('direct', 'postonce')),
  claimed_at timestamptz not null default now(),
  primary key (owner_user_id, draft_id),
  foreign key (draft_id, owner_user_id)
    references public.mara_drafts (id, owner_user_id) on delete cascade
);

alter table public.draft_tiktok_provider_claims enable row level security;
revoke all on table public.draft_tiktok_provider_claims from public, anon, authenticated;

-- Atomic claim: inserts the claim, or locks and returns the existing holder.
-- INSERT .. ON CONFLICT DO UPDATE is atomic under concurrency: a second
-- transaction waits for the first, then sees the committed holder. The no-op
-- update (provider = existing provider) never changes the holder.
create or replace function public.claim_tiktok_draft_provider(
  p_owner uuid, p_draft uuid, p_provider text
) returns text language plpgsql security definer set search_path = '' as $$
declare v_holder text;
begin
  if p_provider is null or p_provider not in ('direct', 'postonce') then
    raise exception 'tiktok_provider_invalid';
  end if;
  insert into public.draft_tiktok_provider_claims as c (owner_user_id, draft_id, provider)
    values (p_owner, p_draft, p_provider)
    on conflict (owner_user_id, draft_id) do update set provider = c.provider
    returning c.provider into v_holder;
  return v_holder;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Additive guard on the EXISTING direct queue
-- ---------------------------------------------------------------------------
-- Fires only when a direct row is inserted or changes status to anything but
-- 'cancelled'. It claims the draft for 'direct'; if PostOnce holds the draft:
--   - a worker claim (status -> 'posting') skips the row (returns NULL), so
--     claim_due_tiktok_post_jobs keeps working for every other row;
--   - any other insert/update fails closed, rolling back the caller (e.g.
--     sync_approved_tiktok_draft and its Calendar mirror).
-- Cancelling is always allowed. While no PostOnce row exists nothing can hold
-- a 'postonce' claim, so the direct path behaves exactly as before.
create or replace function public.tiktok_publish_queue_provider_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_holder text;
begin
  if new.status = 'cancelled' then return new; end if;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  v_holder := public.claim_tiktok_draft_provider(new.owner_user_id, new.draft_id, 'direct');
  if v_holder = 'direct' then return new; end if;
  if tg_op = 'UPDATE' and new.status = 'posting' then return null; end if;
  raise exception 'tiktok_draft_claimed_by_postonce';
end $$;

-- Block direct-queue writes for the rest of this transaction, so no row can
-- become live between the trigger's creation and the backfill below.
lock table public.tiktok_publish_queue in share row exclusive mode;

drop trigger if exists tiktok_publish_queue_provider_guard on public.tiktok_publish_queue;
create trigger tiktok_publish_queue_provider_guard
  before insert or update on public.tiktok_publish_queue
  for each row execute function public.tiktok_publish_queue_provider_guard();

-- Existing direct rows keep their provider: every row that is live, was ever
-- claimed for posting, or carries a TikTok publish id is claimed 'direct'.
insert into public.draft_tiktok_provider_claims (owner_user_id, draft_id, provider)
select distinct owner_user_id, draft_id, 'direct'
  from public.tiktok_publish_queue
  where status <> 'cancelled' or attempts > 0 or tiktok_publish_id is not null
on conflict (owner_user_id, draft_id) do nothing;

-- ---------------------------------------------------------------------------
-- 3. PostOnce TikTok connections (no secrets: PostOnce holds the tokens)
-- ---------------------------------------------------------------------------
create table if not exists public.postonce_tiktok_connections (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null unique references auth.users (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  -- HMAC of the business id (lib/postonce/tenant.ts). Never the raw id.
  external_user_id text not null unique
    check (external_user_id ~ '^voom-b-[A-Za-z0-9_-]{32}$'),
  postonce_account_id text not null
    check (char_length(postonce_account_id) between 1 and 100 and postonce_account_id ~ '^[A-Za-z0-9_-]+$'),
  username text check (username is null or char_length(username) <= 100),
  nickname text check (nickname is null or char_length(nickname) <= 200),
  status text not null default 'connected'
    check (status in ('connected', 'reconnect_required', 'disconnected')),
  verified_at timestamptz not null,
  connected_at timestamptz not null default now(),
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint postonce_tiktok_connections_disconnected_at
    check ((status = 'disconnected') = (disconnected_at is not null))
);

-- One PostOnce account can back at most one live VOOM connection.
create unique index if not exists postonce_tiktok_connections_account_live_idx
  on public.postonce_tiktok_connections (postonce_account_id)
  where status <> 'disconnected';

create or replace function public.postonce_tiktok_connections_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (
    new.owner_user_id is distinct from old.owner_user_id
    or new.business_id is distinct from old.business_id
    or new.external_user_id is distinct from old.external_user_id
  ) then
    -- Changing a business's PostOnce identity requires a controlled
    -- account-identity migration, never an in-place update.
    raise exception 'postonce_identity_immutable';
  end if;
  if not exists (
    select 1 from public.businesses b
     where b.id = new.business_id and b.owner_user_id = new.owner_user_id
  ) then
    raise exception 'postonce_business_owner_mismatch';
  end if;
  return new;
end $$;

drop trigger if exists postonce_tiktok_connections_10_guard on public.postonce_tiktok_connections;
create trigger postonce_tiktok_connections_10_guard
  before insert or update on public.postonce_tiktok_connections
  for each row execute function public.postonce_tiktok_connections_guard();

drop trigger if exists set_postonce_tiktok_connections_updated_at on public.postonce_tiktok_connections;
create trigger set_postonce_tiktok_connections_updated_at
  before update on public.postonce_tiktok_connections
  for each row execute function public.set_updated_at();

alter table public.postonce_tiktok_connections enable row level security;
revoke all on table public.postonce_tiktok_connections from public, anon, authenticated;
grant select (id, owner_user_id, username, nickname, status, verified_at, connected_at, disconnected_at)
  on public.postonce_tiktok_connections to authenticated;
drop policy if exists postonce_tiktok_connections_owner_read on public.postonce_tiktok_connections;
create policy postonce_tiktok_connections_owner_read
  on public.postonce_tiktok_connections for select to authenticated
  using ((select auth.uid()) = owner_user_id);

-- ---------------------------------------------------------------------------
-- 4. Connect states (PostOnce's return parameters are unsigned)
-- ---------------------------------------------------------------------------
create table if not exists public.postonce_connect_states (
  state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint postonce_connect_states_ttl
    check (expires_at > created_at and expires_at <= created_at + interval '15 minutes')
);
create index if not exists postonce_connect_states_owner_idx
  on public.postonce_connect_states (owner_user_id, created_at desc);
create index if not exists postonce_connect_states_expiry_idx
  on public.postonce_connect_states (expires_at);

alter table public.postonce_connect_states enable row level security;
revoke all on table public.postonce_connect_states from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Provider status semantics (ships EMPTY — see header)
-- ---------------------------------------------------------------------------
-- Maps a raw PostOnce status to its reviewed meaning. A raw status that is not
-- listed means 'unknown': it is stored, never treated as success or failure.
create table if not exists public.postonce_status_semantics (
  raw_status text primary key check (raw_status ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  meaning text not null check (meaning in ('published', 'failed', 'pending')),
  reviewed_note text not null check (char_length(reviewed_note) between 1 and 500),
  created_at timestamptz not null default now()
);
alter table public.postonce_status_semantics enable row level security;
revoke all on table public.postonce_status_semantics from public, anon, authenticated;

create or replace function public.postonce_status_meaning(p_raw text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select meaning from public.postonce_status_semantics where raw_status = p_raw), 'unknown')
$$;

-- Bounded verbatim copy of a provider value; NULL when it cannot be stored safely.
create or replace function public.postonce_bounded_raw(p_raw text)
returns text language sql immutable set search_path = '' as $$
  select case when p_raw ~ '^[A-Za-z0-9_.:-]{1,64}$' then p_raw else null end
$$;

-- ---------------------------------------------------------------------------
-- 6. PostOnce TikTok publish queue
-- ---------------------------------------------------------------------------
-- Status meaning:
--   scheduled / waiting_for_media / needs_declaration / reconnect_required
--       pre-send; cancellable; PostOnce has never been contacted for this row
--   sending            claimed by ONE worker (claim_token); a create-post call
--                      may follow only after begin_postonce_tiktok_send
--   send_uncertain     a create-post call was made but its outcome is unknown;
--                      only a retry with the SAME idempotency key may follow
--   unresolved         delivery outcome unknown AND a retry is no longer
--                      allowed (approval changed, account changed or retry
--                      budget spent). Never retried, never assumed failed;
--                      only provider evidence or an operator check closes it
--   provider_processing PostOnce accepted the post (post id known)
--   published          reviewed 'published' meaning + platform reference
--   failed / cancelled terminal
create table if not exists public.postonce_tiktok_publish_queue (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  -- Nulled if the connection row is ever deleted; the consented account below
  -- is what binds the row, and a row without a connection is never claimed.
  connection_id uuid references public.postonce_tiktok_connections (id) on delete set null,
  -- The exact PostOnce account the owner consented to for this row.
  postonce_account_id text not null
    check (char_length(postonce_account_id) between 1 and 100 and postonce_account_id ~ '^[A-Za-z0-9_-]+$'),
  consent_fingerprint text check (consent_fingerprint is null or consent_fingerprint ~ '^[a-f0-9]{64}$'),
  draft_id uuid not null,
  calendar_item_id uuid references public.content_calendar_items (id) on delete set null,
  approved_content_version bigint not null check (approved_content_version >= 1),
  -- HMAC of business + draft + approved version (lib/postonce/tenant.ts).
  idempotency_key text not null unique
    check (idempotency_key ~ '^voom-post-[A-Za-z0-9_-]{32}$'),
  title text not null check (char_length(title) between 1 and 2200),
  privacy_level text check (privacy_level is null or privacy_level in (
    'PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY')),
  disable_comment boolean,
  disable_duet boolean,
  disable_stitch boolean,
  brand_content_toggle boolean,
  brand_organic_toggle boolean,
  is_aigc boolean,
  scheduled_at timestamptz not null,
  status text not null default 'scheduled' check (status in (
    'scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required',
    'sending', 'send_uncertain', 'unresolved', 'provider_processing', 'published', 'failed', 'cancelled')),
  parked_status text check (parked_status is null or parked_status in ('scheduled', 'waiting_for_media', 'needs_declaration')),
  attempts integer not null default 0 check (attempts between 0 and 25),
  send_count integer not null default 0 check (send_count between 0 and 25),
  claim_token uuid,
  claimed_at timestamptz,
  last_attempt_at timestamptz,
  -- Set (once, never cleared) immediately BEFORE the first create-post call.
  first_sent_at timestamptz,
  postonce_post_id text unique
    check (postonce_post_id is null or postonce_post_id ~ '^[!-~]{1,200}$'),
  postonce_raw_status text check (postonce_raw_status is null or postonce_raw_status ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  platform_post_ref text check (platform_post_ref is null
    or (char_length(platform_post_ref) between 1 and 300 and platform_post_ref ~ '^[!-~]+$')),
  last_provider_check_at timestamptz,
  failure_code text check (failure_code is null or failure_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_user_id, draft_id, approved_content_version),
  foreign key (draft_id, owner_user_id)
    references public.mara_drafts (id, owner_user_id) on delete cascade,
  constraint postonce_tiktok_queue_published_is_real check (status <> 'published' or (
    postonce_post_id is not null and postonce_raw_status is not null
    and platform_post_ref is not null and published_at is not null and first_sent_at is not null)),
  constraint postonce_tiktok_queue_published_at_requires_published
    check (published_at is null or status = 'published'),
  constraint postonce_tiktok_queue_post_id_requires_send
    check (postonce_post_id is null or first_sent_at is not null),
  constraint postonce_tiktok_queue_in_flight_requires_send
    check (status not in ('send_uncertain', 'unresolved', 'provider_processing') or first_sent_at is not null),
  constraint postonce_tiktok_queue_processing_requires_post_id
    check (status <> 'provider_processing' or postonce_post_id is not null),
  constraint postonce_tiktok_queue_token_only_while_sending
    check ((status = 'sending') = (claim_token is not null)),
  constraint postonce_tiktok_queue_parked_only_when_parked
    check (parked_status is null or status = 'reconnect_required')
);

-- At most one live (non-terminal-failure, non-cancelled) row per draft.
create unique index if not exists postonce_tiktok_queue_one_live_idx
  on public.postonce_tiktok_publish_queue (owner_user_id, draft_id)
  where status not in ('cancelled', 'failed');
create index if not exists postonce_tiktok_queue_due_idx
  on public.postonce_tiktok_publish_queue (scheduled_at)
  where status in ('scheduled', 'waiting_for_media', 'sending', 'send_uncertain');
create index if not exists postonce_tiktok_queue_owner_idx
  on public.postonce_tiktok_publish_queue (owner_user_id, scheduled_at desc);
create index if not exists postonce_tiktok_queue_connection_idx
  on public.postonce_tiktok_publish_queue (connection_id) where connection_id is not null;

-- Immutable identity and proven facts.
create or replace function public.postonce_tiktok_queue_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'published' then raise exception 'postonce_tiktok_already_published'; end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.connection_id is not null and not exists (
      select 1 from public.postonce_tiktok_connections c
       where c.id = new.connection_id and c.owner_user_id = new.owner_user_id) then
      raise exception 'postonce_connection_owner_mismatch';
    end if;
    return new;
  end if;
  if new.owner_user_id is distinct from old.owner_user_id
    or new.draft_id is distinct from old.draft_id
    or new.approved_content_version is distinct from old.approved_content_version
    or new.idempotency_key is distinct from old.idempotency_key
    or (new.connection_id is distinct from old.connection_id and new.connection_id is not null) then
    raise exception 'postonce_tiktok_identity_immutable';
  end if;
  -- Account and consent may be re-bound only while PostOnce has never been contacted.
  if old.first_sent_at is not null and (
    new.postonce_account_id is distinct from old.postonce_account_id
    or new.consent_fingerprint is distinct from old.consent_fingerprint) then
    raise exception 'postonce_tiktok_consent_immutable_after_send';
  end if;
  if old.first_sent_at is not null and new.first_sent_at is distinct from old.first_sent_at then
    raise exception 'postonce_tiktok_send_marker_immutable';
  end if;
  if old.postonce_post_id is not null and new.postonce_post_id is distinct from old.postonce_post_id then
    raise exception 'postonce_tiktok_post_id_immutable';
  end if;
  if old.status = 'published' and (
    new.status <> 'published'
    or new.published_at is distinct from old.published_at
    or new.platform_post_ref is distinct from old.platform_post_ref) then
    raise exception 'postonce_tiktok_already_published';
  end if;
  if new.status = 'published' and old.status <> 'published'
    and public.postonce_status_meaning(new.postonce_raw_status) <> 'published' then
    raise exception 'postonce_tiktok_publication_unproven';
  end if;
  -- A row PostOnce may have received can never return to a pre-send state.
  if old.first_sent_at is not null and new.status in (
    'scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'cancelled') then
    raise exception 'postonce_tiktok_already_sent';
  end if;
  -- An unresolved send closes only on provider evidence or an operator check.
  if old.status = 'unresolved' and new.status not in ('unresolved', 'provider_processing', 'failed') then
    raise exception 'postonce_tiktok_unresolved_transition';
  end if;
  return new;
end $$;

-- Paused automation: an Autopilot draft cannot be claimed for sending while
-- its business is paused (mirrors 0059 without changing it). This is stricter
-- than 0059: it also holds RETRIES of an uncertain send, because a replay may
-- be the first request PostOnce actually receives.
create or replace function public.postonce_tiktok_queue_paused_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_origin text; v_paused boolean;
begin
  if new.status <> 'sending' then return new; end if;
  select d.approval_origin, (b.automation_paused_at is not null)
    into v_origin, v_paused
  from public.mara_drafts d
  join public.businesses b on b.owner_user_id = d.owner_user_id
  where d.id = new.draft_id and d.owner_user_id = new.owner_user_id;
  if v_origin = 'autopilot' and coalesce(v_paused, false) then return null; end if;
  return new;
end $$;

-- Provider claim for PostOnce rows (mirror of section 2).
create or replace function public.postonce_tiktok_queue_provider_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_holder text;
begin
  if new.status = 'cancelled' then return new; end if;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  v_holder := public.claim_tiktok_draft_provider(new.owner_user_id, new.draft_id, 'postonce');
  if v_holder = 'postonce' then return new; end if;
  if tg_op = 'UPDATE' and new.status = 'sending' then return null; end if;
  raise exception 'tiktok_draft_claimed_by_direct';
end $$;

drop trigger if exists postonce_tiktok_queue_10_guard on public.postonce_tiktok_publish_queue;
create trigger postonce_tiktok_queue_10_guard
  before insert or update or delete on public.postonce_tiktok_publish_queue
  for each row execute function public.postonce_tiktok_queue_guard();
drop trigger if exists postonce_tiktok_queue_20_paused_guard on public.postonce_tiktok_publish_queue;
create trigger postonce_tiktok_queue_20_paused_guard
  before update on public.postonce_tiktok_publish_queue
  for each row execute function public.postonce_tiktok_queue_paused_guard();
drop trigger if exists postonce_tiktok_queue_30_provider_guard on public.postonce_tiktok_publish_queue;
create trigger postonce_tiktok_queue_30_provider_guard
  before insert or update on public.postonce_tiktok_publish_queue
  for each row execute function public.postonce_tiktok_queue_provider_guard();
drop trigger if exists set_postonce_tiktok_queue_updated_at on public.postonce_tiktok_publish_queue;
create trigger set_postonce_tiktok_queue_updated_at
  before update on public.postonce_tiktok_publish_queue
  for each row execute function public.set_updated_at();

alter table public.postonce_tiktok_publish_queue enable row level security;
revoke all on table public.postonce_tiktok_publish_queue from public, anon, authenticated;
grant select (id, owner_user_id, draft_id, calendar_item_id, approved_content_version, title,
  privacy_level, disable_comment, disable_duet, disable_stitch, brand_content_toggle,
  brand_organic_toggle, is_aigc, scheduled_at, status, failure_code,
  published_at, created_at, updated_at)
  on public.postonce_tiktok_publish_queue to authenticated;
drop policy if exists postonce_tiktok_queue_owner_read on public.postonce_tiktok_publish_queue;
create policy postonce_tiktok_queue_owner_read
  on public.postonce_tiktok_publish_queue for select to authenticated
  using ((select auth.uid()) = owner_user_id);

-- ---------------------------------------------------------------------------
-- 7. Additive triggers on existing tables: approval changes and Pause all
-- ---------------------------------------------------------------------------
-- Approval revoked (edit, explicit reject): cancel every row PostOnce has never
-- received; an uncertain send becomes 'unresolved' (never retried for content
-- the owner no longer approves, never assumed failed).
-- Approval kept but its version advanced (owner-authorized reschedule): older
-- unsent rows are retired as failed 'superseded' (not 'cancelled', so the
-- Autopilot cancel rule does not block re-sync of the new version).
-- 0059's withdraw_unapproved_draft_jobs is unchanged and still owns Calendar.
create or replace function public.withdraw_unapproved_postonce_tiktok_jobs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'approved' and new.status is distinct from 'approved' then
    update public.postonce_tiktok_publish_queue
       set status = 'cancelled', claimed_at = null, claim_token = null, parked_status = null
     where owner_user_id = new.owner_user_id and draft_id = new.id and first_sent_at is null
       and status in ('scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'sending');
    update public.postonce_tiktok_publish_queue
       set status = 'unresolved', claimed_at = null, failure_code = 'approval_revoked_after_send'
     where owner_user_id = new.owner_user_id and draft_id = new.id and status = 'send_uncertain';
  elsif new.status = 'approved'
    and new.approved_content_version is distinct from old.approved_content_version then
    update public.postonce_tiktok_publish_queue
       set status = 'failed', claimed_at = null, claim_token = null, parked_status = null,
           failure_code = 'superseded'
     where owner_user_id = new.owner_user_id and draft_id = new.id and first_sent_at is null
       and approved_content_version is distinct from new.approved_content_version
       and status in ('scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'sending');
    update public.postonce_tiktok_publish_queue
       set status = 'unresolved', claimed_at = null, failure_code = 'version_changed_after_send'
     where owner_user_id = new.owner_user_id and draft_id = new.id and status = 'send_uncertain'
       and approved_content_version is distinct from new.approved_content_version;
  end if;
  return null;
end $$;

drop trigger if exists mara_drafts_withdraw_unapproved_postonce_jobs on public.mara_drafts;
create trigger mara_drafts_withdraw_unapproved_postonce_jobs
  after update on public.mara_drafts
  for each row execute function public.withdraw_unapproved_postonce_tiktok_jobs();

-- Pause all (0059/0080 set businesses.automation_paused_at under the owner
-- lock): cancel unsent Autopilot PostOnce rows, matching the direct queues —
-- including 'failed' rows that never reached PostOnce (0080 cancels unclaimed
-- direct 'failed' rows too), so an automatic re-sync after resume cannot
-- re-arm them. Rows PostOnce may have received (first_sent_at or a post id)
-- are untouched; uncertain retries are held by the paused guard instead.
create or replace function public.pause_postonce_tiktok_autopilot_jobs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.automation_paused_at is null and new.automation_paused_at is not null then
    update public.postonce_tiktok_publish_queue q
       set status = 'cancelled', claimed_at = null, claim_token = null, parked_status = null
      from public.mara_drafts d
     where q.owner_user_id = new.owner_user_id and d.id = q.draft_id
       and d.owner_user_id = new.owner_user_id and d.approval_origin = 'autopilot'
       and q.first_sent_at is null and q.postonce_post_id is null
       and q.status in ('scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'sending', 'failed');
  end if;
  return null;
end $$;

drop trigger if exists businesses_pause_postonce_tiktok_jobs on public.businesses;
create trigger businesses_pause_postonce_tiktok_jobs
  after update on public.businesses
  for each row execute function public.pause_postonce_tiktok_autopilot_jobs();

-- ---------------------------------------------------------------------------
-- 8. Service-role functions: connections and connect states
-- ---------------------------------------------------------------------------
-- Called only AFTER the server proved ownership via PostOnce's account list.
-- Same account: re-verifies and restores rows parked by reconnect_required.
-- Different account: unsent rows stay/become parked (they were consented for
-- the old account and need a new consent + sync); uncertain sends become
-- 'unresolved'. Approved content is never redirected to another account.
create or replace function public.record_postonce_tiktok_connection(
  p_owner uuid, p_business uuid, p_external_user_id text, p_account_id text,
  p_username text, p_nickname text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_conn public.postonce_tiktok_connections;
begin
  select * into v_conn from public.postonce_tiktok_connections
    where owner_user_id = p_owner for update;
  if not found then
    insert into public.postonce_tiktok_connections (
      owner_user_id, business_id, external_user_id, postonce_account_id,
      username, nickname, status, verified_at)
    values (p_owner, p_business, p_external_user_id, p_account_id,
      p_username, p_nickname, 'connected', now())
    returning * into v_conn;
    return v_conn.id;
  end if;
  if v_conn.business_id is distinct from p_business
    or v_conn.external_user_id is distinct from p_external_user_id then
    raise exception 'postonce_identity_immutable';
  end if;
  update public.postonce_tiktok_connections set
    postonce_account_id = p_account_id, username = p_username, nickname = p_nickname,
    status = 'connected', verified_at = now(), disconnected_at = null,
    connected_at = case when v_conn.status = 'disconnected' then now() else v_conn.connected_at end
  where id = v_conn.id;
  -- Rows consented for another account: park unsent, resolve nothing by guesswork.
  update public.postonce_tiktok_publish_queue
     set parked_status = case when status = 'sending' then 'scheduled' else status end,
         status = 'reconnect_required', claimed_at = null, claim_token = null
   where owner_user_id = p_owner and postonce_account_id <> p_account_id and first_sent_at is null
     and status in ('scheduled', 'waiting_for_media', 'needs_declaration', 'sending');
  update public.postonce_tiktok_publish_queue
     set status = 'unresolved', claimed_at = null, failure_code = 'account_changed_after_send'
   where owner_user_id = p_owner and postonce_account_id <> p_account_id and status = 'send_uncertain';
  -- Rows consented for THIS account and parked only by a reconnect: restore.
  update public.postonce_tiktok_publish_queue
     set status = parked_status, parked_status = null
   where owner_user_id = p_owner and postonce_account_id = p_account_id
     and status = 'reconnect_required' and parked_status is not null and first_sent_at is null;
  return v_conn.id;
end $$;

-- Marks the connection unusable and parks every pre-send row. Rows PostOnce
-- may already have received are never touched (and are not claimed while the
-- connection is unusable).
create or replace function public.set_postonce_tiktok_connection_status(
  p_owner uuid, p_status text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_status not in ('reconnect_required', 'disconnected') then
    raise exception 'postonce_connection_status_invalid';
  end if;
  update public.postonce_tiktok_connections set
    status = p_status,
    disconnected_at = case when p_status = 'disconnected' then now() else null end
  where owner_user_id = p_owner and status <> 'disconnected'
  returning id into v_id;
  if v_id is null then return false; end if;
  update public.postonce_tiktok_publish_queue
     set parked_status = case when status = 'sending' then 'scheduled' else status end,
         status = 'reconnect_required', claimed_at = null, claim_token = null
   where owner_user_id = p_owner and first_sent_at is null
     and status in ('scheduled', 'waiting_for_media', 'needs_declaration', 'sending');
  return true;
end $$;

create or replace function public.create_postonce_connect_state(
  p_owner uuid, p_state_hash text, p_ttl_seconds integer default 300
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_ttl_seconds is null or p_ttl_seconds < 30 or p_ttl_seconds > 900 then
    raise exception 'postonce_connect_state_ttl_invalid';
  end if;
  -- Serialise this owner's state creation so the limit holds under concurrency.
  perform pg_advisory_xact_lock(hashtextextended('voom:postonce_connect_state:' || p_owner::text, 0));
  delete from public.postonce_connect_states
    where owner_user_id = p_owner and (expires_at <= now() or consumed_at is not null);
  -- Bounded global sweep of long-expired states.
  delete from public.postonce_connect_states
    where ctid in (select ctid from public.postonce_connect_states
                    where expires_at < now() - interval '1 hour' limit 100);
  if (select count(*) from public.postonce_connect_states where owner_user_id = p_owner) >= 5 then
    raise exception 'postonce_connect_state_limit';
  end if;
  insert into public.postonce_connect_states (state_hash, owner_user_id, expires_at)
    values (p_state_hash, p_owner, now() + make_interval(secs => p_ttl_seconds));
  return true;
end $$;

-- Single use, owner-bound, unexpired.
create or replace function public.consume_postonce_connect_state(
  p_owner uuid, p_state_hash text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_hash text;
begin
  update public.postonce_connect_states set consumed_at = now()
    where state_hash = p_state_hash and owner_user_id = p_owner
      and consumed_at is null and expires_at > now()
    returning state_hash into v_hash;
  return v_hash is not null;
end $$;

-- ---------------------------------------------------------------------------
-- 9. Service-role functions: approval projection, cancel, release
-- ---------------------------------------------------------------------------
-- PostOnce sibling of sync_approved_tiktok_draft (0084), which is unchanged.
-- Same exact-version, schedule and consent rules; additionally requires a
-- live PostOnce connection whose account the consent names, and the draft's
-- provider claim. Never grants approval; only projects an approved version.
create or replace function public.sync_approved_postonce_tiktok_draft(
  p_owner uuid, p_draft uuid, p_version bigint, p_scheduled_at timestamptz,
  p_title text, p_fields jsonb, p_idempotency_key text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  d public.mara_drafts; conn public.postonce_tiktok_connections;
  live public.postonce_tiktok_publish_queue; same public.postonce_tiktok_publish_queue;
  latest public.postonce_tiktok_publish_queue;
  s jsonb; fields jsonb; c uuid; v_status text; v_holder text; v_fp text;
begin
  if p_idempotency_key is null or p_idempotency_key !~ '^voom-post-[A-Za-z0-9_-]{32}$' then
    raise exception 'postonce_idempotency_key_invalid';
  end if;
  if p_title is null or char_length(trim(p_title)) = 0 or char_length(p_title) > 2200 then
    raise exception 'postonce_tiktok_title_invalid';
  end if;
  -- Same owner-scoped draft lock as 0084 (serializes with direct sync and attachment).
  select * into d from public.mara_drafts where id = p_draft and owner_user_id = p_owner for update;
  if d.id is null or d.kind <> 'tiktok_video'
    or d.social_channel is distinct from 'tiktok' or d.social_format is distinct from 'video'
    or d.status <> 'approved' or p_version is null
    or d.content_version is distinct from p_version
    or d.approved_content_version is distinct from p_version
    or p_scheduled_at is null or d.proposed_publish_at is distinct from p_scheduled_at then
    return false;
  end if;
  if jsonb_typeof(p_fields) is distinct from 'object' or not (p_fields ? 'consent')
    or coalesce(d.content_meta->'tiktokPost', 'null'::jsonb) is distinct from p_fields->'consent' then
    return false;
  end if;
  select * into conn from public.postonce_tiktok_connections where owner_user_id = p_owner for share;
  if conn.id is null or conn.status <> 'connected' then return false; end if;
  fields := '{}'::jsonb;
  if p_fields->'consent' <> 'null'::jsonb then
    -- Consent must name THIS PostOnce account; a direct TikTok open_id never matches.
    if p_fields->'consent'->>'creatorOpenId' is distinct from ('postonce:' || conn.postonce_account_id) then
      return false;
    end if;
    v_fp := p_fields->'consent'->>'fingerprint';
    if v_fp is null or v_fp !~ '^[a-f0-9]{64}$' then return false; end if;
    s := d.content_meta#>'{tiktokPost,settings}';
    fields := jsonb_build_object('privacyLevel', s->>'privacy',
      'disableComment', not (s->>'allowComment')::boolean,
      'disableDuet', not (s->>'allowDuet')::boolean,
      'disableStitch', not (s->>'allowStitch')::boolean,
      'brandContentToggle', (s->>'commercial')::boolean and (s->>'brandedContent')::boolean,
      'brandOrganicToggle', (s->>'commercial')::boolean and (s->>'yourBrand')::boolean,
      'isAigc', (s->>'aiGenerated')::boolean);
  end if;
  if p_fields - 'consent' is distinct from fields then return false; end if;

  -- Lock this draft's PostOnce rows BEFORE the claim row: the same
  -- queue-then-claim order the row triggers use, so no lock cycle with a worker.
  perform 1 from public.postonce_tiktok_publish_queue
    where owner_user_id = p_owner and draft_id = p_draft for update;
  -- Exclusivity: claim the draft for PostOnce (atomic; waits for a concurrent claimer).
  v_holder := public.claim_tiktok_draft_provider(p_owner, p_draft, 'postonce');
  if v_holder <> 'postonce' then return false; end if;

  select * into live from public.postonce_tiktok_publish_queue
    where owner_user_id = p_owner and draft_id = p_draft and status not in ('cancelled', 'failed');
  if live.status in ('sending', 'send_uncertain', 'unresolved', 'provider_processing', 'published') then
    return false;
  end if;
  -- Pause all: an automatic sync cannot revive an Autopilot item that was cancelled.
  select * into latest from public.postonce_tiktok_publish_queue
    where owner_user_id = p_owner and draft_id = p_draft order by updated_at desc, created_at desc limit 1;
  if latest.status = 'cancelled' and d.approval_origin = 'autopilot' then return false; end if;

  select * into same from public.postonce_tiktok_publish_queue
    where owner_user_id = p_owner and draft_id = p_draft and approved_content_version = p_version;
  if same.id is not null then
    if same.idempotency_key is distinct from p_idempotency_key then
      raise exception 'postonce_idempotency_key_mismatch';
    end if;
    -- A version PostOnce may have received is never re-armed: a new send needs a new approval.
    if same.first_sent_at is not null then return false; end if;
  end if;
  -- An unsent older version is superseded by this approval.
  if live.id is not null and live.approved_content_version <> p_version then
    update public.postonce_tiktok_publish_queue
       set status = 'failed', claimed_at = null, claim_token = null, parked_status = null,
           failure_code = 'superseded'
     where id = live.id;
  end if;

  v_status := case
    when p_fields->>'privacyLevel' is null then 'needs_declaration'
    when not exists (select 1 from public.post_draft_assets
                      where owner_user_id = p_owner and draft_id = p_draft and status = 'uploaded')
      then 'waiting_for_media'
    else 'scheduled' end;

  insert into public.content_calendar_items(owner_user_id, title, channel, content, topic, publish_at, status,
    source_draft_id, social_channel, social_format)
    values (p_owner, d.title, 'TikTok', d.content, left(coalesce(d.content_meta->>'concept', ''), 500),
      d.proposed_publish_at, 'scheduled', d.id, 'tiktok', 'video')
    on conflict (owner_user_id, source_draft_id) do update set title = excluded.title, channel = excluded.channel,
      content = excluded.content, topic = excluded.topic, publish_at = excluded.publish_at, status = excluded.status,
      social_channel = excluded.social_channel, social_format = excluded.social_format
    returning id into c;

  if same.id is not null then
    update public.postonce_tiktok_publish_queue set
      connection_id = conn.id, postonce_account_id = conn.postonce_account_id, consent_fingerprint = v_fp,
      calendar_item_id = c, title = p_title,
      privacy_level = p_fields->>'privacyLevel',
      disable_comment = (p_fields->>'disableComment')::boolean,
      disable_duet = (p_fields->>'disableDuet')::boolean,
      disable_stitch = (p_fields->>'disableStitch')::boolean,
      brand_content_toggle = (p_fields->>'brandContentToggle')::boolean,
      brand_organic_toggle = (p_fields->>'brandOrganicToggle')::boolean,
      is_aigc = (p_fields->>'isAigc')::boolean,
      scheduled_at = p_scheduled_at, status = v_status, parked_status = null,
      failure_code = null, claimed_at = null, claim_token = null
    where id = same.id;
  else
    insert into public.postonce_tiktok_publish_queue (
      owner_user_id, connection_id, postonce_account_id, consent_fingerprint, draft_id, calendar_item_id,
      approved_content_version, idempotency_key, title, privacy_level, disable_comment, disable_duet,
      disable_stitch, brand_content_toggle, brand_organic_toggle, is_aigc, scheduled_at, status)
    values (p_owner, conn.id, conn.postonce_account_id, v_fp, p_draft, c, p_version, p_idempotency_key, p_title,
      p_fields->>'privacyLevel', (p_fields->>'disableComment')::boolean,
      (p_fields->>'disableDuet')::boolean, (p_fields->>'disableStitch')::boolean,
      (p_fields->>'brandContentToggle')::boolean, (p_fields->>'brandOrganicToggle')::boolean,
      (p_fields->>'isAigc')::boolean, p_scheduled_at, v_status);
  end if;
  return true;
end $$;

-- Cancels only rows PostOnce has never received.
create or replace function public.cancel_postonce_tiktok_publish_queue_item(
  p_owner uuid, p_draft uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_updated integer;
begin
  update public.postonce_tiktok_publish_queue
     set status = 'cancelled', claimed_at = null, claim_token = null, parked_status = null
   where owner_user_id = p_owner and draft_id = p_draft and first_sent_at is null
     and status in ('scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'sending');
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end $$;

-- Releases a draft's provider claim, only when the holder provably never sent
-- it. Locks draft, both queues, then the claim (the same queue-before-claim
-- order the guards use) so a concurrent revival either commits first and is
-- seen, or waits and then fails its own claim.
create or replace function public.release_tiktok_draft_provider(
  p_owner uuid, p_draft uuid
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_holder text;
begin
  perform 1 from public.mara_drafts where id = p_draft and owner_user_id = p_owner for update;
  perform 1 from public.tiktok_publish_queue where owner_user_id = p_owner and draft_id = p_draft for update;
  perform 1 from public.postonce_tiktok_publish_queue where owner_user_id = p_owner and draft_id = p_draft for update;
  select provider into v_holder from public.draft_tiktok_provider_claims
    where owner_user_id = p_owner and draft_id = p_draft for update;
  if v_holder is null then return true; end if;
  if v_holder = 'direct' and exists (
    select 1 from public.tiktok_publish_queue
     where owner_user_id = p_owner and draft_id = p_draft
       and (status <> 'cancelled' or attempts > 0 or tiktok_publish_id is not null)) then
    return false;
  end if;
  if v_holder = 'postonce' and exists (
    select 1 from public.postonce_tiktok_publish_queue
     where owner_user_id = p_owner and draft_id = p_draft
       and (status not in ('cancelled', 'failed') or first_sent_at is not null or postonce_post_id is not null)) then
    return false;
  end if;
  delete from public.draft_tiktok_provider_claims where owner_user_id = p_owner and draft_id = p_draft;
  return true;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Service-role functions: worker lifecycle (no network here)
-- ---------------------------------------------------------------------------
-- Every claim gets a fresh claim_token. Only the CURRENT token may send,
-- return a claim, record an uncertain outcome or record a definitive failure.
-- Provider evidence (an accepted post id) is recorded whoever reports it.
create or replace function public.claim_due_postonce_tiktok_jobs(
  p_limit integer default 5, p_now timestamptz default now(),
  p_max_attempts integer default 5, p_stale_after interval default interval '15 minutes'
) returns setof public.postonce_tiktok_publish_queue
language plpgsql security definer set search_path = '' as $$
begin
  -- Retry budget spent on a possibly-delivered send: stop, never assume failure.
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null,
         failure_code = 'retry_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.attempts >= p_max_attempts and x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                   for update skip locked);
  -- A possibly-delivered send whose consented account is no longer the
  -- connection's (account replaced or connection deleted while in flight):
  -- never replayed to anyone, never assumed failed.
  update public.postonce_tiktok_publish_queue q
     set status = 'unresolved', claimed_at = null, claim_token = null,
         failure_code = 'account_changed_after_send'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.first_sent_at is not null
                     and (x.status = 'send_uncertain'
                          or (x.status = 'sending' and x.claimed_at < p_now - p_stale_after))
                     and not exists (select 1 from public.postonce_tiktok_connections c
                                      where c.id = x.connection_id
                                        and c.postonce_account_id = x.postonce_account_id)
                   for update skip locked);
  -- A stale claim that never sent: safe to fail.
  update public.postonce_tiktok_publish_queue q
     set status = 'failed', claimed_at = null, claim_token = null, failure_code = 'claim_budget_exhausted'
   where q.id in (select x.id from public.postonce_tiktok_publish_queue x
                   where x.attempts >= p_max_attempts and x.first_sent_at is null
                     and x.status = 'sending' and x.claimed_at < p_now - p_stale_after
                   for update skip locked);
  return query
  with due as (
    select q.id from public.postonce_tiktok_publish_queue q
      join public.postonce_tiktok_connections c
        on c.id = q.connection_id and c.status = 'connected'
       and c.postonce_account_id = q.postonce_account_id
     where q.attempts < p_max_attempts and (
        (q.status in ('scheduled', 'waiting_for_media') and q.scheduled_at <= p_now and q.first_sent_at is null)
        or q.status = 'send_uncertain'
        or (q.status = 'sending' and q.claimed_at < p_now - p_stale_after))
     order by q.scheduled_at
     limit greatest(coalesce(p_limit, 5), 1)
     for update of q skip locked)
  update public.postonce_tiktok_publish_queue q
     set status = 'sending', claimed_at = p_now, last_attempt_at = p_now,
         attempts = q.attempts + 1, claim_token = gen_random_uuid()
    from due where q.id = due.id
  returning q.*;
end $$;

-- Persist-before-send: the last gate before the network. Requires the current
-- claim token, then re-checks the exact approved version, the consent
-- fingerprint and account, the live connection for THAT account, and the
-- pause. Marks the row as possibly received by PostOnce and returns the ONE
-- idempotency key and the ONE account every create-post attempt must use.
create or replace function public.begin_postonce_tiktok_send(p_id uuid, p_owner uuid, p_claim_token uuid)
returns table (idempotency_key text, postonce_account_id text)
language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; d public.mara_drafts; v_conn_ok boolean;
begin
  select * into q from public.postonce_tiktok_publish_queue x
    where x.id = p_id and x.owner_user_id = p_owner for update;
  if q.id is null or q.status <> 'sending' or p_claim_token is null
    or q.claim_token is distinct from p_claim_token then
    raise exception 'postonce_tiktok_not_claimed';
  end if;
  select * into d from public.mara_drafts x where x.id = q.draft_id and x.owner_user_id = p_owner;
  if d.id is null or d.status <> 'approved'
    or d.approved_content_version is distinct from q.approved_content_version
    or d.content_version is distinct from q.approved_content_version then
    raise exception 'postonce_tiktok_approval_changed';
  end if;
  if q.consent_fingerprint is null
    or d.content_meta#>>'{tiktokPost,fingerprint}' is distinct from q.consent_fingerprint
    or d.content_meta#>>'{tiktokPost,creatorOpenId}' is distinct from ('postonce:' || q.postonce_account_id) then
    raise exception 'postonce_tiktok_consent_changed';
  end if;
  if d.approval_origin = 'autopilot' and exists (
    select 1 from public.businesses b
     where b.owner_user_id = p_owner and b.automation_paused_at is not null) then
    raise exception 'postonce_tiktok_automation_paused';
  end if;
  -- FOR SHARE: an account change waits for this send to commit, and vice versa.
  select true into v_conn_ok from public.postonce_tiktok_connections c
   where c.id = q.connection_id and c.status = 'connected'
     and c.postonce_account_id = q.postonce_account_id
   for share;
  if v_conn_ok is null then raise exception 'postonce_tiktok_connection_unavailable'; end if;
  update public.postonce_tiktok_publish_queue x
     set first_sent_at = coalesce(x.first_sent_at, now()), send_count = x.send_count + 1
   where x.id = q.id;
  return query select q.idempotency_key, q.postonce_account_id;
end $$;

-- Pre-send exits only (media missing, declaration needed, reconnect, invalid).
create or replace function public.return_postonce_tiktok_claim(
  p_id uuid, p_owner uuid, p_claim_token uuid, p_status text, p_failure_code text default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_updated integer;
begin
  if p_status not in ('scheduled', 'waiting_for_media', 'needs_declaration', 'reconnect_required', 'failed') then
    raise exception 'postonce_tiktok_return_status_invalid';
  end if;
  update public.postonce_tiktok_publish_queue
     set status = p_status, claimed_at = null, claim_token = null, failure_code = p_failure_code,
         parked_status = case when p_status = 'reconnect_required' then 'scheduled' else null end
   where id = p_id and owner_user_id = p_owner and status = 'sending'
     and claim_token = p_claim_token and first_sent_at is null;
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end $$;

-- The create-post outcome is unknown (timeout, reset, truncated body). If the
-- approval, consent or account no longer matches, the row becomes 'unresolved'
-- (a retry would send content the owner no longer approves).
create or replace function public.record_postonce_tiktok_send_uncertain(
  p_id uuid, p_owner uuid, p_claim_token uuid, p_failure_code text
) returns text language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; d public.mara_drafts; v_next text;
begin
  select * into q from public.postonce_tiktok_publish_queue
    where id = p_id and owner_user_id = p_owner for update;
  if q.id is null or q.status <> 'sending' or q.claim_token is distinct from p_claim_token
    or q.first_sent_at is null then
    return null;
  end if;
  select * into d from public.mara_drafts where id = q.draft_id and owner_user_id = p_owner;
  v_next := case when d.id is not null and d.status = 'approved'
      and d.approved_content_version = q.approved_content_version
      and d.content_version = q.approved_content_version
      and d.content_meta#>>'{tiktokPost,fingerprint}' is not distinct from q.consent_fingerprint
      and d.content_meta#>>'{tiktokPost,creatorOpenId}' is not distinct from ('postonce:' || q.postonce_account_id)
      and exists (select 1 from public.postonce_tiktok_connections c
                   where c.id = q.connection_id and c.postonce_account_id = q.postonce_account_id)
    then 'send_uncertain' else 'unresolved' end;
  update public.postonce_tiktok_publish_queue
     set status = v_next, claimed_at = null, claim_token = null,
         failure_code = case when v_next = 'unresolved' then 'approval_changed_after_send' else p_failure_code end
   where id = q.id;
  return v_next;
end $$;

-- PostOnce accepted the post (returned its id). Not published. Accepted
-- evidence is recorded regardless of claim token, and a post id is never lost:
--   sending / send_uncertain / unresolved -> provider_processing
--   failed (after a send)                -> provider_processing, or, if a newer
--                                            version is live, stays failed with
--                                            the post id and 'accepted_after_failure'
create or replace function public.record_postonce_tiktok_accepted(
  p_id uuid, p_owner uuid, p_post_id text, p_raw_status text
) returns text language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; v_raw text := public.postonce_bounded_raw(p_raw_status);
begin
  if p_post_id is null or p_post_id !~ '^[!-~]{1,200}$' then raise exception 'postonce_tiktok_post_id_invalid'; end if;
  select * into q from public.postonce_tiktok_publish_queue
    where id = p_id and owner_user_id = p_owner for update;
  if q.id is null or q.first_sent_at is null then return null; end if;
  if q.postonce_post_id is not null then
    if q.postonce_post_id is distinct from p_post_id then raise exception 'postonce_tiktok_post_id_mismatch'; end if;
    return q.status;
  end if;
  if q.status in ('sending', 'send_uncertain', 'unresolved') then
    update public.postonce_tiktok_publish_queue set
      postonce_post_id = p_post_id, postonce_raw_status = v_raw,
      status = 'provider_processing', claimed_at = null, claim_token = null, failure_code = null,
      last_provider_check_at = now()
    where id = q.id;
    return 'provider_processing';
  elsif q.status = 'failed' then
    begin
      update public.postonce_tiktok_publish_queue set
        postonce_post_id = p_post_id, postonce_raw_status = v_raw,
        status = 'provider_processing', failure_code = null, last_provider_check_at = now()
      where id = q.id;
      return 'provider_processing';
    exception when unique_violation then
      update public.postonce_tiktok_publish_queue set
        postonce_post_id = p_post_id, postonce_raw_status = v_raw,
        failure_code = 'accepted_after_failure', last_provider_check_at = now()
      where id = q.id;
      return 'failed';
    end;
  end if;
  return q.status;
end $$;

-- PostOnce definitively rejected the create-post call (current claim only).
-- Still counts as sent: the row can never be re-armed or released.
create or replace function public.fail_postonce_tiktok_send(
  p_id uuid, p_owner uuid, p_claim_token uuid, p_failure_code text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_updated integer;
begin
  update public.postonce_tiktok_publish_queue
     set status = 'failed', claimed_at = null, claim_token = null, failure_code = p_failure_code
   where id = p_id and owner_user_id = p_owner and status = 'sending'
     and claim_token = p_claim_token and first_sent_at is not null and postonce_post_id is null;
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end $$;

-- An operator verified on the TikTok account that an 'unresolved' send was not
-- delivered. No provider-derived evidence is accepted here until PostOnce's
-- lookup semantics are confirmed (see header).
create or replace function public.confirm_postonce_tiktok_not_delivered(
  p_id uuid, p_owner uuid, p_evidence text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare v_updated integer;
begin
  if p_evidence is distinct from 'operator_verified_absent' then
    raise exception 'postonce_tiktok_evidence_invalid';
  end if;
  update public.postonce_tiktok_publish_queue
     set status = 'failed', failure_code = 'not_delivered_operator_verified'
   where id = p_id and owner_user_id = p_owner and status = 'unresolved' and postonce_post_id is null;
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end $$;

-- Applies a provider status read (GET post, polling or a verified webhook).
-- The raw status is stored bounded and verbatim; its meaning comes ONLY from
-- public.postonce_status_semantics (empty until reviewed):
--   'published' meaning WITH a platform reference -> published
--   'failed' meaning                              -> failed
--   anything else (incl. unknown)                 -> stays provider_processing
create or replace function public.record_postonce_tiktok_outcome(
  p_id uuid, p_owner uuid, p_post_id text, p_raw_status text,
  p_platform_post_ref text default null, p_failure_code text default null
) returns text language plpgsql security definer set search_path = '' as $$
declare q public.postonce_tiktok_publish_queue; v_raw text := public.postonce_bounded_raw(p_raw_status);
  v_meaning text; v_ref text;
begin
  select * into q from public.postonce_tiktok_publish_queue
    where id = p_id and owner_user_id = p_owner for update;
  if q.id is null then raise exception 'postonce_tiktok_row_not_found'; end if;
  if q.postonce_post_id is null or q.postonce_post_id is distinct from p_post_id then
    raise exception 'postonce_tiktok_post_id_mismatch';
  end if;
  if q.status <> 'provider_processing' then return q.status; end if;
  v_meaning := public.postonce_status_meaning(v_raw);
  v_ref := case when char_length(p_platform_post_ref) between 1 and 300 and p_platform_post_ref ~ '^[!-~]+$'
    then p_platform_post_ref else null end;
  if v_meaning = 'published' and v_ref is not null then
    update public.postonce_tiktok_publish_queue set status = 'published',
      postonce_raw_status = v_raw, platform_post_ref = v_ref,
      published_at = now(), last_provider_check_at = now(), failure_code = null
    where id = q.id;
    return 'published';
  elsif v_meaning = 'failed' then
    update public.postonce_tiktok_publish_queue set status = 'failed',
      postonce_raw_status = v_raw, failure_code = coalesce(p_failure_code, 'provider_failed'),
      last_provider_check_at = now()
    where id = q.id;
    return 'failed';
  else
    update public.postonce_tiktok_publish_queue set
      postonce_raw_status = coalesce(v_raw, postonce_raw_status), last_provider_check_at = now()
    where id = q.id;
    return 'provider_processing';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 11. Privileges: every function is service_role only
-- ---------------------------------------------------------------------------
revoke all on function public.claim_tiktok_draft_provider(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.tiktok_publish_queue_provider_guard() from public, anon, authenticated;
revoke all on function public.postonce_tiktok_connections_guard() from public, anon, authenticated;
revoke all on function public.postonce_status_meaning(text) from public, anon, authenticated;
revoke all on function public.postonce_bounded_raw(text) from public, anon, authenticated;
revoke all on function public.postonce_tiktok_queue_guard() from public, anon, authenticated;
revoke all on function public.postonce_tiktok_queue_paused_guard() from public, anon, authenticated;
revoke all on function public.postonce_tiktok_queue_provider_guard() from public, anon, authenticated;
revoke all on function public.withdraw_unapproved_postonce_tiktok_jobs() from public, anon, authenticated;
revoke all on function public.pause_postonce_tiktok_autopilot_jobs() from public, anon, authenticated;
revoke all on function public.record_postonce_tiktok_connection(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.set_postonce_tiktok_connection_status(uuid, text) from public, anon, authenticated;
revoke all on function public.create_postonce_connect_state(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.consume_postonce_connect_state(uuid, text) from public, anon, authenticated;
revoke all on function public.sync_approved_postonce_tiktok_draft(uuid, uuid, bigint, timestamptz, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.cancel_postonce_tiktok_publish_queue_item(uuid, uuid) from public, anon, authenticated;
revoke all on function public.release_tiktok_draft_provider(uuid, uuid) from public, anon, authenticated;
revoke all on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) from public, anon, authenticated;
revoke all on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.return_postonce_tiktok_claim(uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.record_postonce_tiktok_send_uncertain(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.record_postonce_tiktok_accepted(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.fail_postonce_tiktok_send(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.confirm_postonce_tiktok_not_delivered(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.record_postonce_tiktok_outcome(uuid, uuid, text, text, text, text) from public, anon, authenticated;

grant execute on function public.claim_tiktok_draft_provider(uuid, uuid, text) to service_role;
grant execute on function public.record_postonce_tiktok_connection(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.set_postonce_tiktok_connection_status(uuid, text) to service_role;
grant execute on function public.create_postonce_connect_state(uuid, text, integer) to service_role;
grant execute on function public.consume_postonce_connect_state(uuid, text) to service_role;
grant execute on function public.sync_approved_postonce_tiktok_draft(uuid, uuid, bigint, timestamptz, text, jsonb, text) to service_role;
grant execute on function public.cancel_postonce_tiktok_publish_queue_item(uuid, uuid) to service_role;
grant execute on function public.release_tiktok_draft_provider(uuid, uuid) to service_role;
grant execute on function public.claim_due_postonce_tiktok_jobs(integer, timestamptz, integer, interval) to service_role;
grant execute on function public.begin_postonce_tiktok_send(uuid, uuid, uuid) to service_role;
grant execute on function public.return_postonce_tiktok_claim(uuid, uuid, uuid, text, text) to service_role;
grant execute on function public.record_postonce_tiktok_send_uncertain(uuid, uuid, uuid, text) to service_role;
grant execute on function public.record_postonce_tiktok_accepted(uuid, uuid, text, text) to service_role;
grant execute on function public.fail_postonce_tiktok_send(uuid, uuid, uuid, text) to service_role;
grant execute on function public.confirm_postonce_tiktok_not_delivered(uuid, uuid, text) to service_role;
grant execute on function public.record_postonce_tiktok_outcome(uuid, uuid, text, text, text, text) to service_role;

commit;
