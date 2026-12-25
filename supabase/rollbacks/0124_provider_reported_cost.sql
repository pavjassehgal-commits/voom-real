-- Undo 0124. Amounts already recorded stay. The app keeps working without it:
-- a finished video's charge is then simply not recorded.
drop function if exists public.record_ai_provider_reported_cost(uuid, text, integer, numeric, text);
