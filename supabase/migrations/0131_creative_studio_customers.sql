-- 0131: Creative Studio films for customers.
--
-- STAGING ONLY until a Production release is separately approved.
--
-- A customer's film uses the same table and the same rules as a staff test. What
-- is new is what protects the customer, and it is kept in the database so that no
-- crash, retry or closed page can break it:
--   * approving a film and setting its credits aside happen together or not at all;
--   * a film that ends without being delivered always gives the credits back;
--   * delivering makes one ordinary draft, once, and only then are credits spent.
-- Customers never read or write these tables directly. Server code reads them
-- with the owner's id, and staff screens leave customers' films out.
--
-- Additive. Needs 0130. Undo: supabase/rollbacks/0131_creative_studio_customers.sql
begin;

alter table public.creative_studio_productions
  add column owner_user_id uuid references auth.users (id) on delete cascade,
  -- What the director is told, as it was when the film was started.
  add column brief jsonb check (brief is null or jsonb_typeof(brief) = 'object'),
  add column credits integer check (credits is null or credits between 1 and 500),
  -- The finished film and how often making it was tried.
  add column film jsonb check (film is null or jsonb_typeof(film) = 'object'),
  add column making_at timestamptz,
  add column delivered_at timestamptz,
  add column draft_id uuid,
  add constraint creative_studio_customer_whole check ((owner_user_id is null) = (brief is null) and (owner_user_id is null) = (brief_key <> 'customer')),
  add constraint creative_studio_customer_credits check (owner_user_id is null or stage not in ('film', 'review', 'ready') or credits is not null),
  add constraint creative_studio_delivered_whole check ((delivered_at is null) = (draft_id is null));
create index creative_studio_customer_recent on public.creative_studio_productions (owner_user_id, created_at desc) where owner_user_id is not null;
-- One film at a time, so a double click or a second tab can't start two.
create unique index creative_studio_one_at_a_time on public.creative_studio_productions (owner_user_id)
  where owner_user_id is not null and stage in ('direct', 'plan', 'film', 'review');

create table public.studio_footage (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  path text not null unique check (char_length(path) <= 300),
  shows text not null check (char_length(shows) between 3 and 300),
  seconds numeric(6,3) not null check (seconds between 1 and 30),
  width integer not null check (width > 0),
  height integer not null check (height > 0),
  byte_size bigint not null check (byte_size between 1 and 41943040),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- The owner said they may use it and that the people in it agreed.
  rights_confirmed_at timestamptz not null,
  review jsonb check (review is null or jsonb_typeof(review) = 'object'),
  check_error text check (check_error is null or check_error ~ '^[a-z][a-z0-9_]{1,63}$'),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  constraint studio_footage_own_path check (path = owner_user_id::text || '/studio-footage/' || id::text || '.mp4')
);
create index studio_footage_owner on public.studio_footage (owner_user_id, created_at desc) where removed_at is null;
alter table public.studio_footage enable row level security;
revoke all on table public.studio_footage from public, anon, authenticated, service_role;
grant select on table public.studio_footage to service_role;
grant insert, update on table public.studio_footage to service_role;

create or replace function public.creative_studio_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.mode = 'paid' and not exists (select 1 from public.creative_lab_budgets b where b.closed_at is null and b.expires_at > now() and new.brief_key = any (b.brief_keys)) then
      raise exception 'creative_studio_no_budget';
    end if;
    if new.stage <> 'direct' or new.reserved_usd <> 0 or new.filming_approved_by is not null or new.credits is not null or new.delivered_at is not null then raise exception 'creative_studio_invalid_start'; end if;
    return new;
  end if;
  if (new.created_by, new.brief_key, new.mode, new.wish, new.created_at, new.owner_user_id) is distinct from (old.created_by, old.brief_key, old.mode, old.wish, old.created_at, old.owner_user_id) then
    raise exception 'creative_studio_is_fixed';
  end if;
  -- The owner's own clips are looked at before directing starts. After that the brief stays as it was.
  if new.brief is distinct from old.brief and old.direction is not null then raise exception 'creative_studio_is_fixed'; end if;
  if old.stage = 'ready' and old.owner_user_id is not null and old.delivered_at is null then
    -- Finished, but not in the customer's hands yet: it can be delivered or given up, not changed.
    if new.stage not in ('ready', 'failed') or (to_jsonb(new) - array['stage', 'error_code', 'film', 'making_at', 'delivered_at', 'draft_id', 'finished_at']) is distinct from (to_jsonb(old) - array['stage', 'error_code', 'film', 'making_at', 'delivered_at', 'draft_id', 'finished_at']) then
      raise exception 'creative_studio_is_finished';
    end if;
    return new;
  end if;
  if old.stage in ('ready', 'failed', 'uncertain') then raise exception 'creative_studio_is_finished'; end if;
  if new.delivered_at is not null then raise exception 'creative_studio_not_ready'; end if;
  -- What was approved is what gets filmed, at the price that was shown.
  if old.filming_approved_at is not null and (new.filming_approved_by, new.filming_approved_at, new.video_choice, new.direction, new.credits) is distinct from (old.filming_approved_by, old.filming_approved_at, old.video_choice, old.direction, old.credits) then
    raise exception 'creative_studio_plan_is_approved';
  end if;
  return new;
end $$;

-- However a customer's film ends, credits that bought nothing go back in the same step.
create function public.creative_studio_give_back() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.owner_user_id is not null and new.credits is not null and new.delivered_at is null
    and new.stage in ('failed', 'uncertain') and old.stage not in ('failed', 'uncertain') then
    perform public.refund_media_credits(new.owner_user_id, new.id::text);
    if exists (select 1 from public.voom_credit_ledger l where l.owner_user_id = new.owner_user_id and l.generation_id = new.id::text and l.status in ('reserved', 'settled')) then
      raise exception 'creative_studio_not_refunded';
    end if;
  end if;
  return new;
end $$;
create trigger creative_studio_give_back after update on public.creative_studio_productions
  for each row execute function public.creative_studio_give_back();

-- The customer approves this plan at this price. Returns what the credit ledger answered.
create function public.approve_customer_film(p_owner uuid, p_film uuid, p_credits integer, p_choice text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f public.creative_studio_productions; r jsonb;
begin
  -- The ledger takes the owner's lock first everywhere else, so it is taken first here too.
  perform pg_advisory_xact_lock(hashtext(p_owner::text));
  select * into f from public.creative_studio_productions x where x.id = p_film and x.owner_user_id = p_owner for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if f.filming_approved_at is not null and f.stage in ('film', 'review', 'ready') then return jsonb_build_object('ok', true, 'already', true); end if;
  if f.stage <> 'plan' or p_choice not in ('lite', 'fast') then return jsonb_build_object('ok', false, 'reason', 'not_waiting'); end if;
  r := public.reserve_media_credits(p_owner, p_film::text, 'video', p_credits, 'user_request');
  if not coalesce((r ->> 'ok')::boolean, false) then return r; end if;
  update public.creative_studio_productions set stage = case when jsonb_array_length(f.shots) > 0 then 'film' else 'review' end,
    credits = p_credits, video_choice = p_choice, filming_approved_by = p_owner, filming_approved_at = now(), claimed_at = null
    where id = p_film;
  return r;
end $$;

-- Puts a finished film where every other post is: one ordinary draft, waiting for the owner's approval.
create function public.deliver_customer_film(p_owner uuid, p_film uuid, p_conversation uuid, p_channel text, p_title text, p_caption text, p_path text, p_bytes bigint, p_seconds numeric, p_meta jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare f public.creative_studio_productions;
begin
  perform pg_advisory_xact_lock(hashtext(p_owner::text));
  select * into f from public.creative_studio_productions x where x.id = p_film and x.owner_user_id = p_owner for update;
  if not found then raise exception 'creative_studio_not_found'; end if;
  if f.delivered_at is not null then return f.draft_id; end if;
  if f.stage <> 'ready' then raise exception 'creative_studio_not_ready'; end if;
  if p_path is null or p_path !~ ('^' || p_owner::text || '/mara-generated-videos/[a-f0-9]{16}-' || p_film::text || '[.]mp4$')
    or p_bytes is null or p_bytes < 1 or p_bytes > 104857600 or p_seconds is null or p_seconds < 3 or p_seconds > 30 then
    raise exception 'creative_studio_invalid_film' using errcode = '22023';
  end if;
  insert into public.mara_drafts (id, conversation_id, owner_user_id, kind, channel, title, content, status, content_meta)
    values (p_film, p_conversation, p_owner, 'reel', p_channel, left(p_title, 160), left(p_caption, 12000), 'draft', coalesce(p_meta, '{}'::jsonb));
  insert into public.post_draft_assets (owner_user_id, draft_id, storage_path, display_name, mime_type, byte_size, origin, status)
    values (p_owner, p_film, p_path, left(p_title, 170) || '.mp4', 'video/mp4', p_bytes, 'uploaded_asset', 'uploaded');
  insert into public.mara_media_generations (id, owner_user_id, conversation_id, draft_id, media_type, prompt, aspect_ratio, status, provider, storage_path, mime_type, byte_size, duration_seconds, idempotency_key, completed_at)
    values (p_film, p_owner, p_conversation, p_film, 'video', left('Film: ' || p_title, 4000), '9:16', 'completed', 'studio', p_path, 'video/mp4', p_bytes, round(p_seconds), 'studio-film:' || p_film::text, now());
  perform public.settle_media_credits(p_owner, p_film::text);
  if not exists (select 1 from public.voom_credit_ledger l where l.owner_user_id = p_owner and l.generation_id = p_film::text and l.status = 'settled' and l.credits = f.credits) then
    raise exception 'creative_studio_not_settled';
  end if;
  update public.creative_studio_productions set delivered_at = now(), draft_id = p_film, making_at = null where id = p_film;
  return p_film;
end $$;

revoke all on function public.creative_studio_guard() from public, anon, authenticated, service_role;
revoke all on function public.creative_studio_give_back() from public, anon, authenticated, service_role;
revoke all on function public.approve_customer_film(uuid, uuid, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.deliver_customer_film(uuid, uuid, uuid, text, text, text, text, bigint, numeric, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.approve_customer_film(uuid, uuid, integer, text) to service_role;
grant execute on function public.deliver_customer_film(uuid, uuid, uuid, text, text, text, text, bigint, numeric, jsonb) to service_role;

commit;
