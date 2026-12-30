-- Undo 0131. Customers' films that weren't delivered are ended first, which gives their credits back.
-- Delivered films stay: they are ordinary drafts. Uploaded clips stay in private storage until the account is deleted.
begin;
update public.creative_studio_productions set stage = 'failed', error_code = 'could_not_finish', claimed_at = null, making_at = null
  where owner_user_id is not null and delivered_at is null and stage in ('direct', 'plan', 'film', 'review', 'ready');
drop function public.deliver_customer_film(uuid, uuid, uuid, text, text, text, text, bigint, numeric, jsonb);
drop function public.approve_customer_film(uuid, uuid, integer, text);
drop trigger creative_studio_give_back on public.creative_studio_productions;
drop function public.creative_studio_give_back();
create or replace function public.creative_studio_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.mode = 'paid' and not exists (select 1 from public.creative_lab_budgets b where b.closed_at is null and b.expires_at > now() and new.brief_key = any (b.brief_keys)) then
      raise exception 'creative_studio_no_budget';
    end if;
    if new.stage <> 'direct' or new.reserved_usd <> 0 or new.filming_approved_by is not null then raise exception 'creative_studio_invalid_start'; end if;
    return new;
  end if;
  if (new.created_by, new.brief_key, new.mode, new.wish, new.created_at) is distinct from (old.created_by, old.brief_key, old.mode, old.wish, old.created_at) then
    raise exception 'creative_studio_is_fixed';
  end if;
  if old.stage in ('ready', 'failed', 'uncertain') then raise exception 'creative_studio_is_finished'; end if;
  if old.filming_approved_at is not null and (new.filming_approved_by, new.filming_approved_at, new.video_choice, new.direction) is distinct from (old.filming_approved_by, old.filming_approved_at, old.video_choice, old.direction) then
    raise exception 'creative_studio_plan_is_approved';
  end if;
  return new;
end $$;
delete from public.creative_studio_productions where owner_user_id is not null;
alter table public.creative_studio_productions
  drop constraint creative_studio_customer_whole, drop constraint creative_studio_customer_credits, drop constraint creative_studio_delivered_whole,
  drop column owner_user_id, drop column brief, drop column credits, drop column film, drop column making_at, drop column delivered_at, drop column draft_id;
drop table public.studio_footage;
commit;
