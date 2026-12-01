-- Restore the preceding application before removing this capability.
begin;
drop function if exists public.sync_approved_tiktok_draft(uuid,uuid,bigint,timestamptz,text,jsonb);
commit;
