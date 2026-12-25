-- 0124: Record what a provider says it charged, once a job finishes.
--
-- A video's usage row is written when the job is submitted, and the provider
-- states its price only when the job completes. 0061's recorder never changes an
-- attempt it already holds, so this adds the one narrow write that is missing.
--
--   * fills observed_cost_usd only while it is empty: the first figure stays;
--   * never touches estimates, tokens, status, checked bills, credits or refunds;
--   * returns false when there is no such attempt, so nothing is made up.
--
-- service_role only. No table, policy or existing function changes.
-- Undo: supabase/rollbacks/0124_provider_reported_cost.sql

create function public.record_ai_provider_reported_cost(
  p_owner_user_id uuid, p_operation_key text, p_attempt_number integer,
  p_cost_usd numeric, p_provider_request_id text default null
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_operation uuid;
begin
  if p_owner_user_id is null or p_operation_key is null or p_attempt_number is null or p_attempt_number < 1
    or p_cost_usd is null or p_cost_usd = 'NaN'::numeric or p_cost_usd < 0 then
    raise exception 'invalid_reported_cost' using errcode = '22023';
  end if;

  select id into v_operation from public.ai_usage_operations
    where owner_user_id = p_owner_user_id and operation_key = p_operation_key for update;
  if v_operation is null then return false; end if;

  update public.ai_provider_attempts set
    observed_cost_usd = p_cost_usd,
    provider_request_id = coalesce(provider_request_id, left(p_provider_request_id, 200))
  where operation_id = v_operation and attempt_number = p_attempt_number and observed_cost_usd is null;
  if not found then
    return exists (select 1 from public.ai_provider_attempts
      where operation_id = v_operation and attempt_number = p_attempt_number);
  end if;

  update public.ai_usage_operations set
    observed_cost_usd = (select sum(observed_cost_usd) from public.ai_provider_attempts where operation_id = v_operation),
    updated_at = now()
  where id = v_operation;
  return true;
end;
$$;

revoke all on function public.record_ai_provider_reported_cost(uuid, text, integer, numeric, text) from public, anon, authenticated;
grant execute on function public.record_ai_provider_reported_cost(uuid, text, integer, numeric, text) to service_role;
