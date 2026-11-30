-- 0081: E1 cutover step A1 — legacy campaign-email dispatch gate.
--
-- PREPARED FOR REVIEW. Do not apply to any hosted database without explicit
-- owner authorization and the E1 cutover runbook.
--
-- Purpose: stop every application version (including old, still-reachable
-- deployments) from starting a NEW legacy campaign-email claim or granting a
-- legacy (unversioned) approval, while letting a send that already holds a
-- claim finish and record its provider result.
--
--   * claim_campaign_send            → refuses (no provider call can follow).
--   * set_voom_campaign_approval     → approve refuses; reject unchanged.
--   * set_campaign_action_email_approval → approve refuses; reject unchanged.
--   * record_campaign_send_provider_result → UNCHANGED (grandfathered results).
--   * email_e1_cutover.gate_at       → recorded once; re-running keeps it.
--
-- Lifecycle email flows, transactional email and non-email campaign actions
-- are untouched. Idempotent: safe to re-run, including after 0082 (the A2
-- wrappers are kept; only the gate row and grants are re-asserted).

begin;

create table if not exists public.email_e1_cutover (
  id boolean primary key default true check (id),
  gate_at timestamptz not null,
  enforced_at timestamptz
);

revoke all on table public.email_e1_cutover from public, anon, authenticated, service_role;
grant select on table public.email_e1_cutover to service_role;
alter table public.email_e1_cutover enable row level security;

insert into public.email_e1_cutover (id, gate_at) values (true, now())
on conflict (id) do nothing;

create or replace function public.claim_campaign_send(
  p_owner_user_id uuid,
  p_campaign_id uuid,
  p_recipient_id uuid,
  p_idempotency_key text
) returns public.campaign_sends
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- E1: legacy claims are permanently closed. Campaign email is sent only
  -- through claim_campaign_send_v2 and an immutable, version-bound envelope.
  raise exception 'campaign_send_requires_envelope' using errcode = 'P0001';
end;
$$;

-- Re-application safety: once 0082 (A2) has enforced, its ordered reject
-- wrappers own these names. Re-running A1 must NOT restore the A1 bodies (which
-- take the legacy lock order), so they are only installed before enforcement.
do $e1_a1$
begin
  if exists (select 1 from public.email_e1_cutover where id and enforced_at is not null) then
    raise notice 'e1 A1: enforcement already applied; keeping the A2 approval wrappers';
    return;
  end if;
  execute $fn$
create or replace function public.set_voom_campaign_approval(
  p_owner_user_id uuid,
  p_campaign_id uuid,
  p_action text
) returns public.voom_campaigns
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text := lower(trim(coalesce(p_action, '')));
  v_campaign public.voom_campaigns;
begin
  if v_action not in ('approve', 'reject') then
    raise exception 'invalid_campaign_action';
  end if;
  if v_action = 'approve' then
    -- E1: approval must name the exact reviewed version (approve_campaign_email_v2).
    raise exception 'campaign_approval_requires_version' using errcode = 'P0001';
  end if;

  update public.voom_campaigns
  set status = 'rejected',
      approved_at = null
  where id = p_campaign_id
    and owner_user_id = p_owner_user_id
  returning * into v_campaign;

  if not found then
    raise exception 'campaign_not_found';
  end if;
  return v_campaign;
end;
$$;
  $fn$;
  execute $fn$
create or replace function public.set_campaign_action_email_approval(
  p_owner_user_id uuid,
  p_action_id uuid,
  p_action text
) returns public.voom_campaign_actions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action public.voom_campaign_actions;
  v_decision text := lower(trim(coalesce(p_action, '')));
begin
  if v_decision not in ('approve', 'reject') then
    raise exception 'invalid_action_decision';
  end if;
  if v_decision = 'approve' then
    raise exception 'campaign_approval_requires_version' using errcode = 'P0001';
  end if;

  select * into v_action
  from public.voom_campaign_actions
  where id = p_action_id and owner_user_id = p_owner_user_id and channel = 'email'
  for update;
  if not found then
    raise exception 'campaign_action_not_found';
  end if;

  update public.voom_campaigns
  set status = 'rejected', approved_at = null
  where id = v_action.email_campaign_id
    and owner_user_id = p_owner_user_id;

  update public.voom_campaign_actions
  set status = 'skipped'
  where id = v_action.id and owner_user_id = p_owner_user_id
  returning * into v_action;

  return v_action;
end;
$$;
  $fn$;
end
$e1_a1$;

revoke all on function public.claim_campaign_send(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.set_voom_campaign_approval(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.set_campaign_action_email_approval(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_campaign_send(uuid, uuid, uuid, text) to service_role;
grant execute on function public.set_voom_campaign_approval(uuid, uuid, text) to service_role;
grant execute on function public.set_campaign_action_email_approval(uuid, uuid, text) to service_role;

commit;
