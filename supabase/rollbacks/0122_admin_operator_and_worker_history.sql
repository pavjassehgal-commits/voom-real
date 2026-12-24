-- Undo 0122. Refuses while an operator membership exists: revoke it first and
-- keep the row as history (the role check cannot hold an unknown role).
begin;
do $$ begin
  if exists (select 1 from public.admin_memberships where role = 'operator') then raise exception 'operator_memberships_exist'; end if;
end $$;
drop function if exists public.admin_worker_history(integer);
alter table public.admin_memberships drop constraint admin_memberships_role_check;
alter table public.admin_memberships add constraint admin_memberships_role_check check (role in ('viewer'));
commit;
