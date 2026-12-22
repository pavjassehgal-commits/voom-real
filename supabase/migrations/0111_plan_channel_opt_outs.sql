-- Preserve existing channel choices while permitting newly created businesses
-- to include connected channels by default. No provider work is started here.
begin;

alter table public.businesses
  add column automation_plan_channel_opt_outs text[] not null default '{}'::text[];

-- Earlier Settings represented "not planned" only by absence from this
-- array. Preserve that choice rather than assuming the owner consented to a
-- newly automatic channel. Future accounts start with no explicit opt-outs.
update public.businesses b set automation_plan_channel_opt_outs = array(
  select c.channel from unnest(array['instagram','tiktok','youtube','linkedin']) c(channel)
  where not exists (
    select 1 from unnest(b.preferred_channels) p(value)
    where lower(btrim(p.value)) = c.channel
       or left(regexp_replace(lower(btrim(p.value)), '[[:space:]-]+', '_', 'g'), length(c.channel)+1) = c.channel || '_'
  )
);

alter table public.businesses add constraint automation_plan_channel_opt_outs_valid
  check (automation_plan_channel_opt_outs <@ array['instagram','tiktok','youtube','linkedin']::text[]);

-- Existing Settings/Brand clients can still edit preferred_channels. Treat a
-- deliberate removal as an opt-out and a deliberate addition as an opt-in.
create function public.sync_plan_channel_opt_outs() returns trigger
language plpgsql set search_path = '' as $$
declare old_selected text[]; new_selected text[];
begin
  if new.preferred_channels is not distinct from old.preferred_channels then return new; end if;
  select coalesce(array_agg(c), '{}') into old_selected from unnest(array['instagram','tiktok','youtube','linkedin']) c
    where exists (select 1 from unnest(old.preferred_channels) v where lower(btrim(v))=c or left(regexp_replace(lower(btrim(v)),'[[:space:]-]+','_','g'),length(c)+1)=c||'_');
  select coalesce(array_agg(c), '{}') into new_selected from unnest(array['instagram','tiktok','youtube','linkedin']) c
    where exists (select 1 from unnest(new.preferred_channels) v where lower(btrim(v))=c or left(regexp_replace(lower(btrim(v)),'[[:space:]-]+','_','g'),length(c)+1)=c||'_');
  select coalesce(array_agg(distinct c), '{}') into new.automation_plan_channel_opt_outs
    from unnest(coalesce(new.automation_plan_channel_opt_outs,'{}') ||
      array(select x from unnest(old_selected) x where not (x = any(new_selected)))) c
    where not (c = any(new_selected) and not (c = any(old_selected)));
  return new;
end $$;
create trigger sync_plan_channel_opt_outs before update of preferred_channels on public.businesses
  for each row execute function public.sync_plan_channel_opt_outs();
revoke all on function public.sync_plan_channel_opt_outs() from public,anon,authenticated;

-- Compare both fields so a stale Settings tab cannot silently undo another
-- tab's explicit preference. RLS and auth.uid() keep this owner-scoped.
create function public.save_plan_channel_preferences(p_expected_preferred text[], p_expected_opt_outs text[], p_preferred text[], p_opt_outs text[])
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if auth.uid() is null or p_expected_preferred is null or p_expected_opt_outs is null or p_preferred is null or p_opt_outs is null
    or cardinality(p_preferred) > 100 or cardinality(p_opt_outs) > 4
    or not (p_opt_outs <@ array['instagram','tiktok','youtube','linkedin']::text[]) then
    raise exception 'invalid_plan_channel_preferences';
  end if;
  update public.businesses set preferred_channels=p_preferred, automation_plan_channel_opt_outs=p_opt_outs
    where owner_user_id=auth.uid() and preferred_channels=p_expected_preferred and automation_plan_channel_opt_outs=p_expected_opt_outs;
  return found;
end $$;
revoke all on function public.save_plan_channel_preferences(text[],text[],text[],text[]) from public,anon;
grant execute on function public.save_plan_channel_preferences(text[],text[],text[],text[]) to authenticated;

-- The media-arrival path must not approve after the owner opts out.
create or replace function public.approve_autopilot_media_post(p_owner uuid, p_draft uuid, p_version bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d public.mara_drafts%rowtype;
begin
  -- Lock the current channel preference through the approval transaction.
  perform 1 from public.businesses where owner_user_id=p_owner
    and not ('instagram'=any(automation_plan_channel_opt_outs)) for share;
  if not found then raise exception 'plan_channel_opted_out'; end if;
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

commit;
