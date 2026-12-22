-- An Autopilot media receipt is valid only while the draft remains in the
-- same draft lifecycle. In particular, withdrawing and later restoring a draft
-- must not resurrect its earlier automatic-approval authorization.
begin;

create or replace function public.invalidate_autopilot_media_on_status_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status and old.content_meta ? 'autopilotAwaitingMedia' then
    new.content_meta := coalesce(new.content_meta, '{}'::jsonb) - 'autopilotAwaitingMedia';
  end if;
  return new;
end;
$$;

drop trigger if exists autopilot_media_lifecycle_guard on public.mara_drafts;
create trigger autopilot_media_lifecycle_guard before update on public.mara_drafts
for each row execute function public.invalidate_autopilot_media_on_status_change();

-- Remove just the receipt that was observed, without overwriting concurrent
-- edits to other metadata or clearing a newer receipt.
create or replace function public.clear_autopilot_media_receipt(p_owner uuid, p_draft uuid, p_receipt jsonb)
returns void language sql security definer set search_path = '' as $$
  update public.mara_drafts
     set content_meta = coalesce(content_meta, '{}'::jsonb) - 'autopilotAwaitingMedia'
   where owner_user_id = p_owner and id = p_draft
     and content_meta -> 'autopilotAwaitingMedia' = p_receipt;
$$;
revoke all on function public.clear_autopilot_media_receipt(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.clear_autopilot_media_receipt(uuid, uuid, jsonb) to service_role;

-- Check the receipt under the same draft lock used by the existing approval
-- RPC. This closes the withdrawal/edit race between the application read and
-- the approval write. Keep 0080's action-before-draft lock order.
create or replace function public.approve_autopilot_media_post(p_owner uuid, p_draft uuid, p_version bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.mara_drafts%rowtype;
begin
  perform 1 from public.mara_pending_actions
    where owner_user_id = p_owner and tool_name in ('propose_calendar_item','approve_draft')
      and coalesce(sanitized_arguments->>'sourceDraftId',sanitized_arguments->>'draftId') = p_draft::text
    order by id for update;
  select * into d from public.mara_drafts where owner_user_id = p_owner and id = p_draft for update;
  if not found or d.status <> 'draft' or d.content_version <> p_version
    or (d.content_meta -> 'autopilotAwaitingMedia' ->> 'contentVersion') is distinct from (p_version - 1)::text
    or not exists (
      select 1 from public.post_draft_assets a
      join public.mara_media_generations g on g.owner_user_id = a.owner_user_id and g.draft_id = a.draft_id
        and g.storage_path = a.storage_path and g.status = 'completed' and g.spend_source = 'autopilot'
      where a.owner_user_id = p_owner and a.draft_id = p_draft and a.status = 'uploaded'
    ) then
    raise exception 'approval_content_changed';
  end if;
  return public.approve_reviewed_post(p_owner, p_draft, p_version, 'autopilot', null, null);
end;
$$;
revoke all on function public.approve_autopilot_media_post(uuid, uuid, bigint) from public, anon, authenticated;
grant execute on function public.approve_autopilot_media_post(uuid, uuid, bigint) to service_role;

commit;
