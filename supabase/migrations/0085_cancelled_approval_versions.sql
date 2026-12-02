-- Local Wave 1 candidate only. Apply after 0084; never run against hosted DBs here.
begin;
-- Immutable withdrawal history survives queue deletion, metadata saves and old RPC calls.
create table public.post_approval_revocations (
  draft_id uuid not null references public.mara_drafts(id) on delete cascade,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  content_version bigint not null check (content_version>0),
  reason text not null check (reason in ('cancelled','rejected','expired','withdrawn')),
  created_at timestamptz not null default clock_timestamp(),
  primary key (draft_id,content_version)
);
alter table public.post_approval_revocations enable row level security;
revoke all on public.post_approval_revocations from public,anon,authenticated,service_role;
grant select on public.post_approval_revocations to service_role;
-- Bound when a job is created/rearmed, not when an edit later cancels its OLD version.
alter table public.instagram_publish_queue add column approval_content_version bigint;
update public.instagram_publish_queue q set approval_content_version=coalesce(d.approved_content_version,d.content_version)
  from public.mara_drafts d where d.id=q.draft_id and d.owner_user_id=q.owner_user_id;
-- Historical cancellation lacks a trustworthy old version: conservatively fence the current
-- version. A real edit and fresh review after this migration is the supported recovery.
insert into public.post_approval_revocations(draft_id,owner_user_id,content_version,reason)
  select id,owner_user_id,content_version,'rejected' from public.mara_drafts
  where kind in ('instagram_post','reel','story') and status='rejected';
insert into public.post_approval_revocations(draft_id,owner_user_id,content_version,reason)
  select q.draft_id,q.owner_user_id,q.approval_content_version,
    case when q.status='cancelled' then 'cancelled' else 'expired' end
  from public.instagram_publish_queue q where q.status='cancelled' or q.failure_code='instagram_schedule_expired'
  on conflict do nothing;

-- Cancelled decision cards also withdraw only the snapshot they actually covered.
insert into public.post_approval_revocations(draft_id,owner_user_id,content_version,reason)
  select d.id,d.owner_user_id,(a.sanitized_arguments->>'contentVersion')::bigint,'cancelled'
  from public.mara_pending_actions a join public.mara_drafts d
    on d.owner_user_id=a.owner_user_id and d.id::text=coalesce(a.sanitized_arguments->>'sourceDraftId',a.sanitized_arguments->>'draftId')
  where d.kind in ('instagram_post','reel','story') and a.status='cancelled'
    and a.tool_name in ('propose_calendar_item','approve_draft')
    and a.sanitized_arguments->>'contentVersion' ~ '^[1-9][0-9]{0,14}$'
  on conflict do nothing;

create function public.assert_instagram_approval_not_revoked(p_owner uuid,p_draft uuid,p_version bigint)
returns void language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.post_approval_revocations where draft_id=p_draft and owner_user_id=p_owner and content_version>=p_version)
  then raise exception 'approval_version_revoked' using detail='This version was withdrawn. Save a new content or schedule version, review it and explicitly approve it.'; end if;
end $$;

-- Runs AFTER 0059's BEFORE integrity trigger (alphabetical trigger order), so NEW
-- contains the authoritative version. Lock queue before reading revocations. A queue
-- cancellation never takes a draft lock, avoiding queue -> draft lock inversion.
create function public.guard_instagram_revoked_approval() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.kind in ('instagram_post','reel','story') and new.status='approved' then
    -- Durable batch receipts carry no approval authority. Permit ONLY that metadata
    -- change on an already-approved row so mixed batches can record skipped outcomes.
    if tg_op='UPDATE' and old.status='approved'
      and (to_jsonb(new)-'content_meta'-'updated_at')=(to_jsonb(old)-'content_meta'-'updated_at')
      and (coalesce(new.content_meta,'{}')-'planWeeklyBatches')=(coalesce(old.content_meta,'{}')-'planWeeklyBatches')
      and new.content_meta->'planWeeklyBatches' is distinct from old.content_meta->'planWeeklyBatches'
      then return new; end if;
    perform 1 from public.instagram_publish_queue where draft_id=new.id and owner_user_id=new.owner_user_id for update;
    perform public.assert_instagram_approval_not_revoked(new.owner_user_id,new.id,new.content_version);
  end if;
  return new;
end $$;
create trigger mara_drafts_zz_revocation_guard before insert or update on public.mara_drafts
  for each row execute function public.guard_instagram_revoked_approval();

create function public.record_instagram_draft_withdrawal() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.kind in ('instagram_post','reel','story') then
    if new.status='rejected' or (tg_op='UPDATE' and old.status='approved' and new.status<>'approved') then
      insert into public.post_approval_revocations(draft_id,owner_user_id,content_version,reason)
        values(new.id,new.owner_user_id,case when new.status='rejected' then new.content_version else old.content_version end,
          case when new.status='rejected' then 'rejected' else 'withdrawn' end) on conflict do nothing;
    end if;
  end if;
  return null;
end $$;
create trigger mara_drafts_record_withdrawal after insert or update on public.mara_drafts
  for each row execute function public.record_instagram_draft_withdrawal();

create function public.record_instagram_cancelled_decision() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='cancelled' and new.tool_name in ('propose_calendar_item','approve_draft')
    and new.sanitized_arguments->>'contentVersion' ~ '^[1-9][0-9]{0,14}$' then
    insert into public.post_approval_revocations(draft_id,owner_user_id,content_version,reason)
      select d.id,d.owner_user_id,(new.sanitized_arguments->>'contentVersion')::bigint,'cancelled'
      from public.mara_drafts d where d.owner_user_id=new.owner_user_id
        and d.id::text=coalesce(new.sanitized_arguments->>'sourceDraftId',new.sanitized_arguments->>'draftId')
        and d.kind in ('instagram_post','reel','story') on conflict do nothing;
  end if;
  return null;
end $$;
create trigger mara_decision_record_withdrawal after insert or update on public.mara_pending_actions
  for each row execute function public.record_instagram_cancelled_decision();

create function public.guard_instagram_queue_approval_version() returns trigger
language plpgsql security definer set search_path='' as $$
declare d public.mara_drafts%rowtype; terminal boolean;
begin
  -- MVCC read, never a draft lock: cancellations (including Pause all) already own
  -- the queue row. The approval boundary takes draft -> queue locks and rechecks.
  select * into d from public.mara_drafts where id=new.draft_id and owner_user_id=new.owner_user_id;
  if not found then raise exception 'draft_not_found'; end if;
  terminal := new.status='cancelled' or new.failure_code='instagram_schedule_expired';
  if tg_op='INSERT' then
    new.approval_content_version:=coalesce(d.approved_content_version,d.content_version);
  else
    new.approval_content_version:=old.approval_content_version;
  end if;
  -- 0080 parks an authorized schedule-only reschedule in 'failed' until sync.
  -- Its approval now covers the NEW schedule version, even before queue sync.
  if not terminal and new.status='failed' and d.status='approved'
    and d.approved_content_version=d.content_version
    and (tg_op='INSERT' or (old.status<>'cancelled' and old.failure_code is distinct from 'instagram_schedule_expired'))
    then new.approval_content_version:=d.content_version; end if;
  if terminal then
    insert into public.post_approval_revocations(draft_id,owner_user_id,content_version,reason)
      values(d.id,d.owner_user_id,coalesce(new.approval_content_version,d.content_version),
        case when new.status='cancelled' then 'cancelled' else 'expired' end) on conflict do nothing;
  elsif tg_op='INSERT' or (tg_op='UPDATE' and
    (old.status='cancelled' or old.failure_code='instagram_schedule_expired' or new.status in ('scheduled','waiting_for_media','permission_required','publishing'))) then
    -- Preserve already-submitted provider reconciliation; it does not authorize new work.
    if new.container_id is null and new.instagram_media_id is null then
      perform public.assert_instagram_approval_not_revoked(d.owner_user_id,d.id,d.content_version);
      if d.status<>'approved' or d.approved_content_version is distinct from d.content_version then raise exception 'approval_content_changed'; end if;
      new.approval_content_version:=d.content_version;
    end if;
  end if;
  return new;
end $$;
create trigger instagram_queue_approval_version_guard before insert or update on public.instagram_publish_queue
  for each row execute function public.guard_instagram_queue_approval_version();
create or replace function public.approve_reviewed_post(
  p_owner_user_id uuid, p_draft_id uuid, p_content_version bigint,
  p_origin text default 'user', p_action_id uuid default null, p_campaign_action_id uuid default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  d public.mara_drafts%rowtype;
  a public.mara_pending_actions%rowtype;
  v_timezone text;
begin
  if p_content_version is null or p_content_version < 1 then raise exception 'approval_content_changed'; end if;
  if p_origin not in ('user', 'autopilot') then raise exception 'approval_invalid_state'; end if;
  -- Lock sibling decisions in a stable order before the draft. Two cards for
  -- one draft cannot each hold a different action while waiting for the other.
  perform 1 from public.mara_pending_actions
    where owner_user_id=p_owner_user_id and tool_name in ('propose_calendar_item','approve_draft')
      and coalesce(sanitized_arguments->>'sourceDraftId',sanitized_arguments->>'draftId')=p_draft_id::text
    order by id for update;
  if p_action_id is not null then
    select * into a from public.mara_pending_actions where id=p_action_id and owner_user_id=p_owner_user_id for update;
    if not found or a.status <> 'executing' or a.tool_name not in ('propose_calendar_item','approve_draft')
      or coalesce(a.sanitized_arguments->>'sourceDraftId',a.sanitized_arguments->>'draftId') is distinct from p_draft_id::text
      or a.sanitized_arguments->>'contentVersion' is distinct from p_content_version::text then
      raise exception 'approval_content_changed';
    end if;
  end if;
  if p_campaign_action_id is not null then
    perform 1 from public.voom_campaign_actions where id=p_campaign_action_id and owner_user_id=p_owner_user_id
      and draft_id=p_draft_id and status in ('proposed','needs_approval','approved','scheduled','failed') for update;
    if not found then raise exception 'approval_invalid_state'; end if;
  end if;
  select * into d from public.mara_drafts where id=p_draft_id and owner_user_id=p_owner_user_id for update;
  if not found or d.content_version <> p_content_version then raise exception 'approval_content_changed'; end if;
  -- Never bypass native platform-specific consent via this Instagram boundary.
  if d.kind not in ('instagram_post','reel','story') or d.status not in ('draft','approved') then
    raise exception 'approval_invalid_state';
  end if;
  perform 1 from public.instagram_publish_queue where draft_id=d.id and owner_user_id=p_owner_user_id for update;
  if exists(select 1 from public.instagram_publish_queue where draft_id=d.id and owner_user_id=p_owner_user_id
    and (status in ('publishing','published') or container_id is not null or instagram_media_id is not null)) then
    raise exception 'approval_invalid_state';
  end if;
  perform public.assert_instagram_approval_not_revoked(p_owner_user_id,d.id,d.content_version);
  select coalesce(nullif(timezone,''),'Asia/Dubai') into v_timezone from public.businesses where owner_user_id=p_owner_user_id;
  if v_timezone is null or not exists(select 1 from pg_catalog.pg_timezone_names where name=v_timezone) then
    raise exception 'approval_timezone_unavailable';
  end if;
  -- Stored timestamptz is authoritative. Comparing instants is independent of
  -- the viewer's timezone; the server UI interprets new choices in this zone.
  if (p_action_id is not null and a.tool_name='propose_calendar_item' and d.proposed_publish_at is null)
    or (d.proposed_publish_at is not null and d.proposed_publish_at < clock_timestamp() + public.content_schedule_lead()) then
    raise exception 'approval_schedule_expired';
  end if;
  if d.kind <> 'story' and btrim(d.content)='' then raise exception 'approval_incomplete'; end if;
  if d.kind in ('instagram_post','reel','story') and not exists(select 1 from public.post_draft_assets
    where draft_id=d.id and owner_user_id=p_owner_user_id and status='uploaded') then raise exception 'approval_incomplete'; end if;
  if d.status='approved' and d.approved_content_version is distinct from d.content_version then raise exception 'approval_content_changed'; end if;
  if d.status <> 'approved' then
    update public.mara_drafts set status='approved', approval_origin=p_origin where id=d.id and owner_user_id=p_owner_user_id;
  end if;
  if p_action_id is not null then
    update public.mara_pending_actions set status='confirmed',result_summary='Approved the reviewed version.',error_summary=null,executed_at=clock_timestamp()
      where id=p_action_id and owner_user_id=p_owner_user_id;
  end if;
  -- Only explicit owner approval may reopen a terminal queue row; Autopilot
  -- must preserve Pause-all cancellations. Keep it unclaimable until sync.
  update public.instagram_publish_queue set status='failed',failure_code='owner_approved_sync_required',
    failure_message='Owner approved the current version; synchronize this item to finish scheduling.'
    where p_origin='user' and owner_user_id=p_owner_user_id and draft_id=p_draft_id and container_id is null and instagram_media_id is null
      and (status='cancelled' or failure_code='instagram_schedule_expired');
  -- Close only snapshots covering this version; obsolete cards cannot later run.
  update public.mara_pending_actions set
    status=case when sanitized_arguments->>'contentVersion'=p_content_version::text then 'confirmed' else 'cancelled' end,
    result_summary='Resolved by the reviewed draft decision.',executed_at=clock_timestamp()
    where owner_user_id=p_owner_user_id and status in ('pending','failed')
      and tool_name in ('propose_calendar_item','approve_draft')
      and coalesce(sanitized_arguments->>'sourceDraftId',sanitized_arguments->>'draftId')=d.id::text;
  if p_campaign_action_id is not null then
    update public.voom_campaign_actions set status='approved' where id=p_campaign_action_id and owner_user_id=p_owner_user_id;
  end if;
  update public.mara_tool_runs r set
    status=case when pa.status='confirmed' then 'succeeded' else 'rejected' end,
    result_summary=pa.result_summary, completed_at=clock_timestamp()
    from public.mara_pending_actions pa where r.pending_action_id=pa.id and r.owner_user_id=p_owner_user_id
      and pa.owner_user_id=p_owner_user_id and pa.status in ('confirmed','cancelled')
      and coalesce(pa.sanitized_arguments->>'sourceDraftId',pa.sanitized_arguments->>'draftId')=d.id::text
      and r.status in ('pending_confirmation','running');
  return d.status <> 'approved';
end $$;
revoke all on function public.approve_reviewed_post(uuid,uuid,bigint,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.approve_reviewed_post(uuid,uuid,bigint,text,uuid,uuid) to service_role;


create or replace function public.sync_reviewed_post_calendar(p_owner_user_id uuid,p_draft_id uuid,p_content_version bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.mara_drafts%rowtype;
begin
  select * into d from public.mara_drafts where id=p_draft_id and owner_user_id=p_owner_user_id for update;
  if not found or d.status <> 'approved' or d.content_version is distinct from p_content_version
    or d.approved_content_version is distinct from p_content_version then raise exception 'approval_content_changed'; end if;
  perform 1 from public.instagram_publish_queue where draft_id=d.id and owner_user_id=p_owner_user_id for update;
  perform public.assert_instagram_approval_not_revoked(p_owner_user_id,d.id,d.content_version);
  if d.proposed_publish_at is not null and d.proposed_publish_at+public.instagram_publish_grace() <= clock_timestamp() then
    perform public.expire_instagram_publish_jobs(clock_timestamp(),p_owner_user_id,p_draft_id);
    return;
  end if;
  insert into public.content_calendar_items(owner_user_id,source_draft_id,title,channel,content,topic,publish_at,status)
    values(p_owner_user_id,d.id,left(d.title,160),case d.kind when 'reel' then 'Reel' when 'story' then 'Story' else 'Instagram' end,
      left(d.content,12000),case d.kind when 'reel' then 'Instagram Reel' when 'story' then 'Instagram Story' else 'Instagram Post' end,
      coalesce(d.proposed_publish_at,clock_timestamp()),case when d.proposed_publish_at is null then 'approved' else 'scheduled' end)
    on conflict(owner_user_id,source_draft_id) do update set title=excluded.title,content=excluded.content,channel=excluded.channel,publish_at=excluded.publish_at,status=excluded.status;
end $$;
revoke all on function public.sync_reviewed_post_calendar(uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function public.sync_reviewed_post_calendar(uuid,uuid,bigint) to service_role;

-- Weekly final approval reuses 0080 authority, under its SAME lock order. Expected
-- words are compared structurally in SQL; the server also verifies the SHA fingerprint.
-- Consent-bearing native channels cannot enter this Instagram boundary.
create function public.approve_weekly_reviewed_post(p_owner_user_id uuid,p_draft_id uuid,p_content_version bigint,p_fingerprint text,p_words jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare d public.mara_drafts%rowtype; changed boolean;
begin
  perform 1 from public.mara_pending_actions where owner_user_id=p_owner_user_id
    and tool_name in ('propose_calendar_item','approve_draft')
    and coalesce(sanitized_arguments->>'sourceDraftId',sanitized_arguments->>'draftId')=p_draft_id::text order by id for update;
  select * into d from public.mara_drafts where id=p_draft_id and owner_user_id=p_owner_user_id for update;
  if not found or d.kind not in ('instagram_post','reel','story') or d.content_version is distinct from p_content_version
    or d.status<>'draft' or d.source_plan_id is null then raise exception 'approval_content_changed'; end if;
  perform 1 from public.instagram_publish_queue where draft_id=d.id and owner_user_id=p_owner_user_id for update;
  perform public.assert_instagram_approval_not_revoked(p_owner_user_id,d.id,d.content_version);
  -- A queue of any kind requires individual inspection; no partial retries/recovery here.
  if exists(select 1 from public.instagram_publish_queue where draft_id=d.id and owner_user_id=p_owner_user_id)
    then raise exception 'approval_invalid_state'; end if;
  if d.proposed_publish_at is null or not isfinite(d.proposed_publish_at) then raise exception 'approval_schedule_expired'; end if;
  if exists(select 1 from public.mara_media_generations where draft_id=d.id and owner_user_id=p_owner_user_id
    and status in ('pending_confirmation','queued','processing','generating')) then raise exception 'approval_incomplete'; end if;
  if not exists(select 1 from public.post_draft_assets where draft_id=d.id and owner_user_id=p_owner_user_id
    and status='uploaded' and mime_type in ('image/jpeg','image/png','video/mp4')
    and (d.kind<>'reel' or mime_type='video/mp4')) then raise exception 'approval_incomplete'; end if;
  if p_fingerprint is null or p_fingerprint !~ '^[a-f0-9]{64}$'
    or d.content_meta->'planWordsReview'->>'fingerprint' is distinct from p_fingerprint
    or coalesce((d.content_meta->'planWordsReview'->>'version')::bigint,0) not between 1 and d.content_version
    or p_words is distinct from jsonb_build_array(d.title,d.content,coalesce(d.media_brief,''),d.kind,
      coalesce(nullif(d.content_meta->'description','null'::jsonb),'""'::jsonb),coalesce(nullif(d.content_meta->'script','null'::jsonb),'[]'::jsonb))
    then raise exception 'approval_content_changed'; end if;
  -- A connection can disappear after the UI read. Verify it again inside this transaction.
  if not exists(select 1 from public.instagram_connections where owner_user_id=p_owner_user_id and status='connected'
    and scopes @> array['instagram_business_content_publish']::text[]
    and (token_expires_at is null or token_expires_at>clock_timestamp()))
    then raise exception 'approval_incomplete'; end if;
  changed:=public.approve_reviewed_post(p_owner_user_id,p_draft_id,p_content_version,'user');
  return changed;
end $$;
revoke all on function public.assert_instagram_approval_not_revoked(uuid,uuid,bigint),
  public.guard_instagram_revoked_approval(),public.record_instagram_draft_withdrawal(),
  public.guard_instagram_queue_approval_version(),public.record_instagram_cancelled_decision(),public.approve_weekly_reviewed_post(uuid,uuid,bigint,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.assert_instagram_approval_not_revoked(uuid,uuid,bigint),
  public.approve_weekly_reviewed_post(uuid,uuid,bigint,text,jsonb) to service_role;
commit;
