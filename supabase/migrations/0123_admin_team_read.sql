-- 0123: Read-only Admin Team page.
--
-- The app may write the audit log but cannot read it, and that stays true for
-- the table itself. These two functions are the only way in: both read only,
-- both check for themselves that the caller is an active operator with a
-- linked authenticator, and both return a fixed shape. Never returned:
-- invitation codes or their hashes, authenticator ids or secrets, session ids,
-- request ids, full email addresses, and free text typed by the owner.
--
-- Additive. No table, policy, grant or existing function is changed, and
-- nothing here can grant, invite, revoke or edit.
begin;

create function public.admin_team_report(p_actor_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_members jsonb; v_invitations jsonb;
begin
  if not exists (select 1 from public.admin_memberships m
    where m.user_id = p_actor_user_id and m.active and m.role = 'operator' and m.mfa_factor_id is not null) then
    raise exception using errcode = '42501', message = 'admin_team_forbidden';
  end if;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.active desc, r.granted_at desc), '[]'::jsonb) into v_members from (
    select m.user_id, m.role, m.active, m.granted_at, m.revoked_at, m.mfa_bound_at,
      regexp_replace(case when u.email ~ '^[^@\s]+@[^@\s.][^@\s]*\.[A-Za-z]{2,24}$' then u.email end,
        '^([^@\s])[^@\s]*@([^@\s.])[^@\s]*(\.[A-Za-z]{2,24})$', '\1•••@\2•••\3') as masked_email,
      -- Same rules the sign-in check applies (lib/admin/authorization.ts).
      case
        when not m.active then 'closed'
        when u.banned_until > now() then 'suspended'
        when m.mfa_factor_id is null and now() > m.granted_at + interval '72 hours' then 'window_closed'
        when m.mfa_factor_id is null then 'not_set_up'
        when exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status = 'verified' and f.id <> m.mfa_factor_id) then 'extra_authenticator'
        when exists (select 1 from auth.mfa_factors f where f.user_id = m.user_id and f.status = 'verified' and f.id = m.mfa_factor_id
          and f.created_at <= m.granted_at + interval '72 hours') then 'ready'
        else 'authenticator_missing'
      end as mfa_state,
      (select max(e.occurred_at) from public.admin_audit_events e
        where e.actor_user_id = m.user_id and e.action = 'admin.console.view' and e.result = 'granted'
          and e.occurred_at >= m.granted_at and e.occurred_at <= coalesce(m.revoked_at, now())) as last_opened_at
    from public.admin_memberships m left join auth.users u on u.id = m.user_id
    order by m.active desc, m.granted_at desc limit 50) r;

  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc), '[]'::jsonb) into v_invitations from (
    select i.user_id, m.role, i.created_at, i.expires_at, i.failed_attempts,
      case
        when i.failed_attempts >= 5 then 'locked'
        when i.claimed_at + interval '15 minutes' > now() then 'in_progress'
        when i.expires_at <= now() then 'expired'
        else 'waiting'
      end as state
    from public.admin_invitations i join public.admin_memberships m on m.id = i.membership_id
    where i.redeemed_at is null and i.revoked_at is null and m.active
    order by i.created_at desc limit 50) r;

  return jsonb_build_object('members', v_members, 'invitations', v_invitations);
end $$;

create function public.admin_audit_history(p_actor_user_id uuid, p_show text default 'all', p_before_id bigint default null, p_limit integer default 25)
returns table (id bigint, occurred_at timestamptz, actor_user_id uuid, actor_is_admin boolean, action text, result text, reason text,
  target_type text, target_ref text, details jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.admin_memberships m
    where m.user_id = p_actor_user_id and m.active and m.role = 'operator' and m.mfa_factor_id is not null) then
    raise exception using errcode = '42501', message = 'admin_team_forbidden';
  end if;
  if p_show is null or p_show not in ('all', 'refused', 'changes') or p_limit is null or p_limit not between 1 and 51 then
    raise exception 'invalid_audit_history_request';
  end if;
  return query
    select e.id, e.occurred_at, e.actor_user_id,
      exists (select 1 from public.admin_memberships m where m.user_id = e.actor_user_id),
      e.action, e.result, e.reason, e.target_type, left(e.target_id, 8),
      jsonb_strip_nulls(jsonb_build_object('plan_before', e.metadata -> 'plan_before', 'plan_after', e.metadata -> 'plan_after',
        'credits', e.metadata -> 'credits', 'recovery', e.metadata -> 'recovery', 'stage', e.metadata -> 'stage'))
    from public.admin_audit_events e
    where (p_before_id is null or e.id < p_before_id)
      and case p_show
        when 'refused' then e.result <> 'granted'
        when 'changes' then e.action ~ '^admin\.(invitation|membership)\.' or e.action = 'admin.audit.purge'
          or e.action in ('admin.account.billing', 'admin.account.recover', 'admin.mfa.enroll_outcome')
        else true end
    order by e.id desc limit p_limit;
end $$;

revoke all on function public.admin_team_report(uuid) from public, anon, authenticated, service_role;
revoke all on function public.admin_audit_history(uuid, text, bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.admin_team_report(uuid) to service_role;
grant execute on function public.admin_audit_history(uuid, text, bigint, integer) to service_role;

commit;
