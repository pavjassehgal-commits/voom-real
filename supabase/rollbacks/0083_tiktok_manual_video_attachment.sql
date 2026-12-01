-- Deploy the previous app first, then remove this new capability. No data is deleted.
begin;
drop function if exists public.attach_tiktok_uploaded_video(uuid,uuid,bigint,text,text,bigint);
commit;
