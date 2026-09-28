-- CREATE OR REPLACE can retain pre-existing direct role ACLs. Normalize both
-- browser-facing Daily RPCs after the Slice 1/2 function definitions.
revoke all on function public.get_daily_puzzle() from public;
revoke all on function public.get_daily_puzzle() from anon;
grant execute on function public.get_daily_puzzle() to authenticated;

revoke all on function public.submit_daily_puzzle_move(uuid, text, bigint) from public;
revoke all on function public.submit_daily_puzzle_move(uuid, text, bigint) from anon;
grant execute on function public.submit_daily_puzzle_move(uuid, text, bigint) to authenticated;
