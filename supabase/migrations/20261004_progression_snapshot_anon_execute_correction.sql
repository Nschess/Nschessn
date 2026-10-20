-- Correct the direct anon EXECUTE ACL inherited by the progression snapshot
-- function when it was created under the production default privileges.
-- This forward-only correction leaves the accepted 20260919/20260920 SQL and
-- the canonical progression contract unchanged.

begin;

revoke all on function public.get_player_progression() from public, anon;
grant execute on function public.get_player_progression() to authenticated;

-- This is an AFTER UPDATE trigger function, not a browser RPC. Its owner and
-- trigger execution remain intact; browser roles do not need direct EXECUTE.
revoke all on function public.capture_competitive_xp_progression() from public, anon, authenticated;

commit;
