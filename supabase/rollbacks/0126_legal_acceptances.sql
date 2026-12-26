-- Undo 0126. This deletes the stored acceptance records: export them first.
drop function if exists public.record_legal_acceptance(uuid, text, text, text);
drop table if exists public.legal_acceptances;
