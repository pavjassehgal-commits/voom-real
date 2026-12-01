-- TikTok approval mirrors are one transaction, serialized with attachment.
-- This function never grants approval; it only projects an already-approved
-- exact version. Existing approval, attachment, claim and worker RPCs stay intact.
begin;

create or replace function public.sync_approved_tiktok_draft(
  p_owner uuid, p_draft uuid, p_version bigint, p_scheduled_at timestamptz,
  p_title text, p_fields jsonb
) returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.mara_drafts; q public.tiktok_publish_queue; c uuid; s jsonb; fields jsonb;
begin
  -- Lock even when no queue row exists: attachment and draft edits use this
  -- same owner-scoped draft lock, followed by the queue lock.
  select * into d from public.mara_drafts
    where id=p_draft and owner_user_id=p_owner for update;
  if d.id is null or d.kind <> 'tiktok_video'
    or d.social_channel is distinct from 'tiktok' or d.social_format is distinct from 'video'
    or d.status <> 'approved' or p_version is null
    or d.content_version is distinct from p_version
    or d.approved_content_version is distinct from p_version
    or p_scheduled_at is null or d.proposed_publish_at is distinct from p_scheduled_at then
    return false;
  end if;
  -- Consent-only changes do not bump content_version. Require the request's
  -- exact persisted confirmation (fingerprint, settings AND confirmation
  -- time/identity) while holding the draft lock. Never refresh an old request
  -- to the newest confirmation, or treat a missing token as fresh consent.
  if jsonb_typeof(p_fields) is distinct from 'object' or not (p_fields ? 'consent')
    or coalesce(d.content_meta->'tiktokPost','null'::jsonb) is distinct from p_fields->'consent' then
    return false;
  end if;
  fields := '{}'::jsonb;
  if p_fields->'consent' <> 'null'::jsonb then
    s := d.content_meta#>'{tiktokPost,settings}';
    fields := jsonb_build_object('privacyLevel',s->>'privacy',
      'disableComment',not (s->>'allowComment')::boolean,
      'disableDuet',not (s->>'allowDuet')::boolean,
      'disableStitch',not (s->>'allowStitch')::boolean,
      'brandContentToggle',(s->>'commercial')::boolean and (s->>'brandedContent')::boolean,
      'brandOrganicToggle',(s->>'commercial')::boolean and (s->>'yourBrand')::boolean,
      'isAigc',(s->>'aiGenerated')::boolean);
  end if;
  -- The queued settings must describe that confirmation, not a second stale
  -- field snapshot. Explicit null consent still parks work undeclared.
  if p_fields-'consent' is distinct from fields then return false; end if;
  select * into q from public.tiktok_publish_queue
    where owner_user_id=p_owner and draft_id=p_draft for update;
  if q.status in ('posting','provider_processing','published') or q.tiktok_publish_id is not null then
    return false;
  end if;
  -- An automatic sync cannot undo Pause all, including after Resume. A fresh
  -- explicit owner approval follows the existing platform approval path.
  if q.status='cancelled' and d.approval_origin='autopilot' then return false; end if;

  insert into public.content_calendar_items(owner_user_id,title,channel,content,topic,publish_at,status,
    source_draft_id,social_channel,social_format)
    values(p_owner,d.title,'TikTok',d.content,left(coalesce(d.content_meta->>'concept',''),500),
      d.proposed_publish_at,'scheduled',d.id,'tiktok','video')
    on conflict(owner_user_id,source_draft_id) do update set title=excluded.title,channel=excluded.channel,
      content=excluded.content,topic=excluded.topic,publish_at=excluded.publish_at,status=excluded.status,
      social_channel=excluded.social_channel,social_format=excluded.social_format
    returning id into c;
  -- Keep the existing provider queue's validation, identity and state rules.
  select * into q from public.upsert_tiktok_publish_queue_item(p_owner,p_draft,c,p_title,
    p_fields->>'privacyLevel',(p_fields->>'disableComment')::boolean,
    (p_fields->>'disableDuet')::boolean,(p_fields->>'disableStitch')::boolean,
    (p_fields->>'brandContentToggle')::boolean,(p_fields->>'brandOrganicToggle')::boolean,
    (p_fields->>'isAigc')::boolean,p_scheduled_at,
    not exists(select 1 from public.post_draft_assets where owner_user_id=p_owner and draft_id=p_draft and status='uploaded'));
  -- Also fail closed if another legacy enqueue created a provider-owned row
  -- after our absent-row read. Raising rolls back the Calendar insert too.
  if q.id is null or q.calendar_item_id is distinct from c
    or q.status in ('posting','provider_processing','published') or q.tiktok_publish_id is not null then
    raise exception 'tiktok_sync_queue_changed';
  end if;
  return true;
end $$;

revoke all on function public.sync_approved_tiktok_draft(uuid,uuid,bigint,timestamptz,text,jsonb) from public,anon,authenticated;
grant execute on function public.sync_approved_tiktok_draft(uuid,uuid,bigint,timestamptz,text,jsonb) to service_role;
commit;
