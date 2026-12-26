-- Undo 0125. Refunds already made stay. The app keeps working without it:
-- failures are still refunded at once, only missed ones are no longer swept up.
drop function if exists public.list_unrefunded_failed_videos(integer);
