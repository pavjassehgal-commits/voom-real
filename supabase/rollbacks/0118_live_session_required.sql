-- Rollback for 0118. The setting goes first: a missing function would stop every request.
begin;
alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';
commit;
-- The function is left in place on purpose; it does nothing unless configured, and a
-- PostgREST instance that has not reloaded yet still needs it. Drop it later if wanted:
--   drop schema if exists api_guard cascade;
