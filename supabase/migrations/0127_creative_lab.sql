-- 0127: Creative Lab. Staff-only comparisons of the original and improved
-- creative engines, using invented businesses.
--
-- STAGING ONLY until a Production release is separately approved.
--
--   * no table refers to a customer, draft, credit or publishing record, so
--     nothing here can charge, approve, schedule or publish anything;
--   * customers can't read or write any of it (no policy, no grant);
--   * a paid run needs a budget row, which the app can read but not create.
--     Every paid request reserves its full expected cost first, under lock,
--     and is refused once the limit is reached;
--   * reviews are blind: which engine made which side is fixed when the run is
--     created, and no review is accepted after the run is revealed.
--
-- Additive. Undo: supabase/rollbacks/0127_creative_lab.sql
begin;

create table public.creative_lab_budgets (
  id uuid primary key default gen_random_uuid(),
  cap_usd numeric(8,4) not null check (cap_usd > 0 and cap_usd <= 50),
  reserved_usd numeric(8,4) not null default 0,
  -- The only businesses this approval covers.
  brief_keys text[] not null check (cardinality(brief_keys) between 1 and 6),
  approved_by text not null check (char_length(btrim(approved_by)) between 3 and 200),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  closed_at timestamptz,
  constraint creative_lab_budgets_within_cap check (reserved_usd >= 0 and reserved_usd <= cap_usd),
  constraint creative_lab_budgets_short check (expires_at > created_at and expires_at <= created_at + interval '14 days')
);
create unique index creative_lab_budgets_one_open on public.creative_lab_budgets ((true)) where closed_at is null;

create table public.creative_lab_runs (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null,
  brief_key text not null check (brief_key ~ '^[a-z_]{2,40}$'),
  brief_version text not null check (char_length(brief_version) between 1 and 40),
  mode text not null check (mode in ('simulated', 'paid')),
  status text not null default 'planning' check (status in ('planning', 'working', 'ready', 'revealed', 'failed')),
  -- {"s1": "original", ..., "campaign": "improved"}: the engine behind side A.
  side_a jsonb not null check (jsonb_typeof(side_a) = 'object'),
  plan jsonb,
  -- Every writing request for the plan: what was sent, how long it took, what it cost.
  requests jsonb not null default '[]'::jsonb check (jsonb_typeof(requests) = 'array'),
  claimed_at timestamptz,
  reserved_usd numeric(8,4) not null default 0 check (reserved_usd >= 0),
  error_code text check (error_code is null or error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  created_at timestamptz not null default now(),
  revealed_at timestamptz,
  constraint creative_lab_runs_reveal_consistent check ((status = 'revealed') = (revealed_at is not null))
);
-- One paid run for each business: repeating until it wins is not a test. Only a run that failed can be tried again.
create unique index creative_lab_runs_one_paid on public.creative_lab_runs (brief_key, brief_version) where mode = 'paid' and status <> 'failed';
create index creative_lab_runs_recent on public.creative_lab_runs (created_at desc);

create table public.creative_lab_outputs (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.creative_lab_runs (id) on delete cascade,
  engine text not null check (engine in ('original', 'improved')),
  slot_id text not null check (slot_id ~ '^s[1-7]$'),
  position smallint not null check (position between 1 and 7),
  format text not null check (format in ('post', 'story', 'reel')),
  stage text not null default 'text' check (stage in ('text', 'picture', 'opening', 'video_submit', 'video_wait', 'done', 'failed', 'uncertain')),
  claimed_at timestamptz,
  words jsonb,
  concept jsonb,
  prompts jsonb,
  checks jsonb,
  requests jsonb not null default '[]'::jsonb check (jsonb_typeof(requests) = 'array'),
  opening_path text,
  media_path text,
  media_mime text check (media_mime is null or media_mime in ('image/jpeg', 'image/png', 'image/webp', 'video/mp4')),
  provider_job_id text,
  polling_url text,
  text_requests smallint not null default 0 check (text_requests >= 0),
  reserved_usd numeric(8,4) not null default 0 check (reserved_usd >= 0),
  reported_usd numeric(8,4) check (reported_usd is null or reported_usd >= 0),
  error_code text check (error_code is null or error_code ~ '^[a-z][a-z0-9_]{1,63}$'),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (run_id, engine, slot_id)
);

create table public.creative_lab_reviews (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.creative_lab_runs (id) on delete cascade,
  reviewer text not null check (reviewer ~ '^[a-z][a-z0-9_]{1,30}$'),
  slot_id text not null check (slot_id = 'campaign' or slot_id ~ '^s[1-7]$'),
  preferred text not null check (preferred in ('a', 'b', 'neither')),
  side_a jsonb not null check (jsonb_typeof(side_a) = 'object'),
  side_b jsonb not null check (jsonb_typeof(side_b) = 'object'),
  note text check (note is null or char_length(note) <= 500),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  unique (run_id, reviewer, slot_id)
);

create function public.creative_lab_run_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.mode = 'paid' and not exists (select 1 from public.creative_lab_budgets b where b.closed_at is null and b.expires_at > now() and new.brief_key = any (b.brief_keys)) then
      raise exception 'creative_lab_no_budget';
    end if;
    if new.status <> 'planning' or new.reserved_usd <> 0 then raise exception 'creative_lab_invalid_start'; end if;
    return new;
  end if;
  if (new.created_by, new.brief_key, new.brief_version, new.mode, new.side_a, new.created_at)
    is distinct from (old.created_by, old.brief_key, old.brief_version, old.mode, old.side_a, old.created_at) then
    raise exception 'creative_lab_run_is_fixed';
  end if;
  if old.status = 'revealed' then raise exception 'creative_lab_already_revealed'; end if;
  if new.status = 'revealed' and old.status <> 'ready' then raise exception 'creative_lab_not_ready'; end if;
  return new;
end $$;
create trigger creative_lab_run_guard before insert or update on public.creative_lab_runs
  for each row execute function public.creative_lab_run_guard();

create function public.creative_lab_review_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then raise exception 'creative_lab_reviews_are_final'; end if;
  -- Lock the run, so a review can't slip in while it is being revealed.
  perform 1 from public.creative_lab_runs r where r.id = new.run_id and r.status = 'ready' for share;
  if not found then raise exception 'creative_lab_not_open_for_review'; end if;
  return new;
end $$;
create trigger creative_lab_review_guard before insert or update on public.creative_lab_reviews
  for each row execute function public.creative_lab_review_guard();

-- Reserve the full expected cost before a paid request. False: do not send it.
create function public.creative_lab_reserve_spend(p_run uuid, p_output uuid, p_usd numeric)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_budget uuid;
begin
  if p_usd is null or p_usd <= 0 or p_usd > 1 then raise exception 'creative_lab_invalid_amount'; end if;
  if not exists (select 1 from public.creative_lab_runs r where r.id = p_run and r.mode = 'paid' and r.status in ('planning', 'working')) then return false; end if;
  if p_output is not null and not exists (select 1 from public.creative_lab_outputs o where o.id = p_output and o.run_id = p_run) then return false; end if;
  update public.creative_lab_budgets b set reserved_usd = b.reserved_usd + p_usd
    where b.closed_at is null and b.expires_at > now() and b.reserved_usd + p_usd <= b.cap_usd
    returning b.id into v_budget;
  if v_budget is null then return false; end if;
  if p_output is null then
    update public.creative_lab_runs r set reserved_usd = r.reserved_usd + p_usd where r.id = p_run;
  else
    update public.creative_lab_outputs o set reserved_usd = o.reserved_usd + p_usd where o.id = p_output;
  end if;
  return true;
end $$;

alter table public.creative_lab_budgets enable row level security;
alter table public.creative_lab_runs enable row level security;
alter table public.creative_lab_outputs enable row level security;
alter table public.creative_lab_reviews enable row level security;
revoke all on table public.creative_lab_budgets from public, anon, authenticated, service_role;
grant select on table public.creative_lab_budgets to service_role;
revoke all on table public.creative_lab_runs from public, anon, authenticated, service_role;
grant select on table public.creative_lab_runs to service_role;
grant insert on table public.creative_lab_runs to service_role;
grant update on table public.creative_lab_runs to service_role;
revoke all on table public.creative_lab_outputs from public, anon, authenticated, service_role;
grant select on table public.creative_lab_outputs to service_role;
grant insert on table public.creative_lab_outputs to service_role;
grant update on table public.creative_lab_outputs to service_role;
revoke all on table public.creative_lab_reviews from public, anon, authenticated, service_role;
grant select on table public.creative_lab_reviews to service_role;
grant insert on table public.creative_lab_reviews to service_role;
revoke all on function public.creative_lab_run_guard() from public, anon, authenticated, service_role;
revoke all on function public.creative_lab_review_guard() from public, anon, authenticated, service_role;
revoke all on function public.creative_lab_reserve_spend(uuid, uuid, numeric) from public, anon, authenticated, service_role;
grant execute on function public.creative_lab_reserve_spend(uuid, uuid, numeric) to service_role;

-- Private, with no policy: only the server can read it, through short links.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('creative-lab', 'creative-lab', false, 104857600, array['image/jpeg', 'image/png', 'image/webp', 'video/mp4'])
on conflict (id) do nothing;

commit;
