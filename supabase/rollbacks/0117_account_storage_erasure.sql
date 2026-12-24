-- Rollback for 0117. Refuses while a deleted account still has files to remove:
-- dropping the job would leave them with nothing to find them by.
begin;
do $$ begin
  if exists (select 1 from public.account_storage_erasures where status <> 'done') then
    raise exception '0117 rollback refused: unfinished account storage erasures';
  end if;
end $$;
drop trigger if exists account_storage_erasure_enqueue on auth.users;
drop function if exists public.finish_account_storage_erasure(uuid, uuid, integer, text);
drop function if exists public.account_storage_erasure_objects(uuid, uuid, integer);
drop function if exists public.claim_account_storage_erasures(integer);
drop function if exists public.account_storage_object_shared(uuid, text);
drop function if exists public.account_storage_erasure_enqueue();
drop table if exists public.account_storage_erasures;
do $$
declare v_def text; f text;
begin
  foreach f in array array['public.tiktok_publish_queue_guard()', 'public.postonce_tiktok_queue_guard()'] loop
    v_def := pg_get_functiondef(f::regprocedure);
    execute replace(v_def, $a$ and exists (select 1 from auth.users u where u.id = old.owner_user_id)$a$, '');
  end loop;
  v_def := pg_get_functiondef('public.postonce_send_authorizations_guard()'::regprocedure);
  execute replace(v_def, $a$if tg_op = 'DELETE' then
    if exists (select 1 from auth.users u where u.id = old.owner_user_id) then raise exception 'postonce_send_authorization_immutable'; end if;
    return old;
  end if;$a$, $b$if tg_op = 'DELETE' then raise exception 'postonce_send_authorization_immutable'; end if;$b$);
end $$;
notify pgrst, 'reload schema';
commit;
