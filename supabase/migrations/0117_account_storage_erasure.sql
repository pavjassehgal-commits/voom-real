-- 0117: deleting an account also deletes its stored files, recoverably.
--
-- Every Voom object lives at `<owner id>/...` in its bucket. Deleting the auth
-- user cascades through the tables and used to leave those objects behind with
-- nothing left to find them by. A job is now recorded in the SAME transaction as
-- the deletion, with no foreign key to the account, and a worker removes the
-- files through the Storage API. The job is finished only when the database
-- itself sees no object left, after every upload link issued before the deletion
-- has expired.
--
-- It also lets an account be deleted once it has published to TikTok: the
-- history guards still refuse every other deletion.
--
-- Additive. Nothing existing is deleted by applying it.
-- Rollback: supabase/rollbacks/0117_account_storage_erasure.sql.
begin;

create table public.account_storage_erasures (
  -- Deliberately not a foreign key: it must outlive the account.
  owner_user_id uuid primary key,
  status text not null default 'pending' check (status in ('pending', 'settling', 'done')),
  requested_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  claim uuid,
  claimed_until timestamptz,
  attempts integer not null default 0,
  objects_removed integer not null default 0,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  completed_at timestamptz,
  check ((claim is null) = (claimed_until is null)),
  check ((status = 'done') = (completed_at is not null))
);
create index account_storage_erasures_due_idx on public.account_storage_erasures (next_attempt_at) where status <> 'done';
alter table public.account_storage_erasures enable row level security;
revoke all on table public.account_storage_erasures from public, anon, authenticated, service_role;
grant select on table public.account_storage_erasures to service_role;

create function public.account_storage_erasure_enqueue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.account_storage_erasures (owner_user_id) values (old.id)
  on conflict (owner_user_id) do update set status = 'pending', requested_at = now(), next_attempt_at = now(),
    claim = null, claimed_until = null, attempts = 0, last_error_code = null, completed_at = null;
  return old;
end $$;
create trigger account_storage_erasure_enqueue after delete on auth.users
  for each row execute function public.account_storage_erasure_enqueue();

-- Leases due jobs. An account that exists is never touched, whatever the table says.
create function public.claim_account_storage_erasures(p_limit integer default 5)
returns table (owner_user_id uuid, claim uuid)
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.account_storage_erasures e where e.status = 'done' and e.completed_at < now() - interval '30 days';
  return query
  with due as (
    select e.owner_user_id from public.account_storage_erasures e
     where e.status <> 'done' and e.next_attempt_at <= now()
       and (e.claimed_until is null or e.claimed_until < now())
       and not exists (select 1 from auth.users u where u.id = e.owner_user_id)
     order by e.next_attempt_at limit greatest(1, least(coalesce(p_limit, 5), 20))
     for update skip locked)
  update public.account_storage_erasures e
     set claim = gen_random_uuid(), claimed_until = now() + interval '10 minutes', attempts = e.attempts + 1
    from due where e.owner_user_id = due.owner_user_id
  returning e.owner_user_id, e.claim;
end $$;

-- A file another live account still uses is kept and reported, never deleted.
create function public.account_storage_object_shared(p_owner uuid, p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.post_draft_assets a where a.storage_path = p_name and a.owner_user_id <> p_owner)
      or exists (select 1 from public.mara_media_generations a where a.storage_path = p_name and a.owner_user_id <> p_owner)
      or exists (select 1 from public.reel_draft_assets a where a.storage_path = p_name and a.owner_user_id <> p_owner)
      or exists (select 1 from public.instagram_media_assets a where a.storage_path = p_name and a.owner_user_id <> p_owner)
      or exists (select 1 from public.postonce_tiktok_publish_queue a where a.media_storage_path = p_name and a.owner_user_id <> p_owner)
      or exists (select 1 from public.voom_email_assets a where position(p_name in a.public_path) > 0 and a.owner_user_id <> p_owner)
      or exists (select 1 from public.brand_kits a where position(p_name in a.assets::text) > 0 and a.owner_user_id <> p_owner)
$$;

-- The next files to remove, in every bucket, strictly under this owner's folder.
create function public.account_storage_erasure_objects(p_owner uuid, p_claim uuid, p_limit integer default 100)
returns table (bucket_id text, name text)
language plpgsql security definer set search_path = '' as $$
begin
  update public.account_storage_erasures e set claimed_until = now() + interval '10 minutes'
   where e.owner_user_id = p_owner and e.claim = p_claim and e.claimed_until > now()
     and not exists (select 1 from auth.users u where u.id = p_owner);
  if not found then raise exception 'account_storage_claim_lost'; end if;
  return query
    select o.bucket_id::text, o.name::text from storage.objects o
     where o.name like p_owner::text || '/%' and not public.account_storage_object_shared(p_owner, o.name)
     order by o.bucket_id, o.name limit greatest(1, least(coalesce(p_limit, 100), 500));
end $$;

-- The database decides the outcome by looking; the worker's word is not enough.
create function public.finish_account_storage_erasure(p_owner uuid, p_claim uuid, p_removed integer, p_error text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare e public.account_storage_erasures; v_left bigint; v_shared bigint; v_status text; v_error text; v_next timestamptz;
begin
  select * into e from public.account_storage_erasures x where x.owner_user_id = p_owner and x.claim = p_claim for update;
  if not found then return 'claim_lost'; end if;
  select count(*), count(*) filter (where public.account_storage_object_shared(p_owner, o.name))
    into v_left, v_shared from storage.objects o where o.name like p_owner::text || '/%';
  if p_error is not null then
    v_status := 'pending'; v_error := p_error;
    v_next := now() + least(interval '6 hours', interval '5 minutes' * power(2, least(e.attempts, 7)));
  elsif v_left > v_shared then
    v_status := 'pending'; v_next := now();
  elsif v_shared > 0 then
    v_status := 'pending'; v_error := 'shared_objects_kept'; v_next := now() + interval '1 day';
  elsif now() < e.requested_at + interval '26 hours' then
    -- A sign-in lasts one hour and a resumable upload link 24: look once more after both.
    v_status := 'settling'; v_next := e.requested_at + interval '26 hours';
  else
    v_status := 'done';
  end if;
  update public.account_storage_erasures x set status = v_status, last_error_code = v_error,
    next_attempt_at = coalesce(v_next, x.next_attempt_at), claim = null, claimed_until = null,
    attempts = case when v_error is null then 0 else x.attempts end,
    objects_removed = x.objects_removed + greatest(0, coalesce(p_removed, 0)),
    completed_at = case when v_status = 'done' then now() end
   where x.owner_user_id = p_owner;
  return v_status;
end $$;

revoke all on function public.account_storage_erasure_enqueue(), public.account_storage_object_shared(uuid, text),
  public.claim_account_storage_erasures(integer), public.account_storage_erasure_objects(uuid, uuid, integer),
  public.finish_account_storage_erasure(uuid, uuid, integer, text) from public, anon, authenticated, service_role;
grant execute on function public.claim_account_storage_erasures(integer), public.account_storage_erasure_objects(uuid, uuid, integer),
  public.finish_account_storage_erasure(uuid, uuid, integer, text) to service_role;

-- History guards: allow only the cascade of a deleted account, recognised by the
-- account row already being gone in this transaction. Deleting a post, a business
-- or the row itself is refused as before, and so is a send still in flight.
do $$
declare v_def text;
  r record;
begin
  for r in select * from (values
    ('public.tiktok_publish_queue_guard()', $a$if old.status = 'published' then
      raise exception 'tiktok_publish_already_published';
    end if;
    return old;$a$, $b$if old.status = 'published' and exists (select 1 from auth.users u where u.id = old.owner_user_id) then
      raise exception 'tiktok_publish_already_published';
    end if;
    return old;$b$),
    ('public.postonce_tiktok_queue_guard()', $a$if old.status = 'published' then raise exception 'postonce_tiktok_already_published'; end if;$a$,
      $b$if old.status = 'published' and exists (select 1 from auth.users u where u.id = old.owner_user_id) then raise exception 'postonce_tiktok_already_published'; end if;$b$),
    ('public.postonce_send_authorizations_guard()', $a$if tg_op = 'DELETE' then raise exception 'postonce_send_authorization_immutable'; end if;$a$,
      $b$if tg_op = 'DELETE' then
    if exists (select 1 from auth.users u where u.id = old.owner_user_id) then raise exception 'postonce_send_authorization_immutable'; end if;
    return old;
  end if;$b$)
  ) as x(fn, before_text, after_text) loop
    v_def := pg_get_functiondef(r.fn::regprocedure);
    if (length(v_def) - length(replace(v_def, r.before_text, ''))) <> length(r.before_text) then
      raise exception '0117: unexpected definition of %', r.fn;
    end if;
    execute replace(v_def, r.before_text, r.after_text);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
