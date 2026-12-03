-- One service-only transaction: owned row lock, stale-note check, bounded history.
-- Additive only. No changes to 0085 or to post/approval/media/credit/queue writers.
begin;

create function public.save_plan_weekly_note(
  p_owner_user_id uuid, p_plan_id uuid, p_week date,
  p_note text, p_previous_note text
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  -- ECMAScript trim whitespace, matching normalizeWeeklyNote. Limits below
  -- count supplementary characters as two UTF-16 units, just like JS length.
  v_ws constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  v_business_id uuid;
  v_zone text;
  v_week date;
  v_key text;
  v_previous_key text;
  v_summary jsonb;
  v_notes jsonb;
  v_kept jsonb;
  v_next jsonb;
  v_current text;
  v_note text;
  v_previous_note text;
begin
  if p_owner_user_id is null or p_plan_id is null or p_week is null
    or p_note is null or p_previous_note is null then
    return jsonb_build_object('state', 'invalid_note');
  end if;
  if exists (
    select 1 from (values (p_note), (p_previous_note)) as inputs(value)
    where char_length(value) > 800 or (
      select coalesce(sum(case when ascii(ch) > 65535 then 2 else 1 end), 0)
      from regexp_split_to_table(value, '') as chars(ch)
    ) > 800
  ) then
    return jsonb_build_object('state', 'invalid_note');
  end if;
  v_note := btrim(p_note, v_ws);
  v_previous_note := btrim(p_previous_note, v_ws);

  -- Consistent lock order. Shared business lock pins ownership/timezone while
  -- independent note saves serialize only on this owner's active Plan row.
  select b.id, b.timezone into v_business_id, v_zone
  from public.businesses b where b.owner_user_id = p_owner_user_id for share;
  if not found then return jsonb_build_object('state', 'not_found'); end if;

  select p.source_summary into v_summary from public.marketing_plans p
  where p.id = p_plan_id and p.owner_user_id = p_owner_user_id
    and p.business_id = v_business_id and p.status = 'active'
  for update;
  if not found then return jsonb_build_object('state', 'not_found'); end if;

  v_zone := btrim(coalesce(v_zone, ''), v_ws);
  if v_zone = '' or char_length(v_zone) > 100 or v_zone ~ E'[\r\n]' then
    v_zone := 'Asia/Dubai';
  else
    select name into v_zone from pg_catalog.pg_timezone_names
    where lower(name) = lower(v_zone) limit 1;
    v_zone := coalesce(v_zone, 'Asia/Dubai');
  end if;
  -- Re-evaluate the clock AFTER row-lock waits, including a Monday boundary.
  v_week := date_trunc('week', (clock_timestamp() at time zone v_zone))::date;
  if p_week <> v_week then return jsonb_build_object('state', 'week_changed'); end if;
  v_key := to_char(v_week, 'YYYY-MM-DD');
  v_previous_key := to_char(v_week - 7, 'YYYY-MM-DD');

  if jsonb_typeof(v_summary) is distinct from 'object' then
    return jsonb_build_object('state', 'invalid_state');
  end if;
  v_notes := coalesce(v_summary->'weeklyNotes', '{}'::jsonb);
  if jsonb_typeof(v_notes) is distinct from 'object' then
    return jsonb_build_object('state', 'invalid_state');
  end if;
  if exists (
    select 1 from jsonb_each(v_notes) as entry(key, value)
    where key in (v_key, v_previous_key) and (
      jsonb_typeof(value) is distinct from 'string'
      or char_length(value #>> '{}') > 800
      or (select coalesce(sum(case when ascii(ch) > 65535 then 2 else 1 end), 0)
        from regexp_split_to_table(value #>> '{}', '') as chars(ch)) > 800
    )
  ) then return jsonb_build_object('state', 'invalid_state'); end if;

  v_current := btrim(coalesce(v_notes->>v_key, ''), v_ws);
  -- Same desired value is an idempotent retry. Different stale writes conflict.
  if v_current <> v_note and v_current <> v_previous_note then
    return jsonb_build_object('state', 'conflict');
  end if;
  v_kept := jsonb_build_object(v_key, v_note);
  if v_notes ? v_previous_key then
    v_kept := v_kept || jsonb_build_object(v_previous_key, v_notes->v_previous_key);
  end if;
  v_next := jsonb_set(v_summary, '{weeklyNotes}', v_kept, true);
  -- Even idempotent saves prune legacy history. All unrelated JSON is preserved.
  if v_next is distinct from v_summary then
    update public.marketing_plans set source_summary = v_next
    where id = p_plan_id and owner_user_id = p_owner_user_id
      and business_id = v_business_id and status = 'active';
  end if;
  return jsonb_build_object('state', 'saved', 'ownerId', p_owner_user_id,
    'week', v_key, 'note', v_note);
end;
$$;

revoke all on function public.save_plan_weekly_note(uuid, uuid, date, text, text) from public, anon, authenticated;
grant execute on function public.save_plan_weekly_note(uuid, uuid, date, text, text) to service_role;

commit;
