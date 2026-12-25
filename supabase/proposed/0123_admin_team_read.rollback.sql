-- Undo 0123. The Team page then says its data is not deployed; nothing else uses these functions.
begin;
drop function if exists public.admin_audit_history(uuid, text, bigint, integer);
drop function if exists public.admin_team_report(uuid);
commit;
