-- Normalize the retained direct anon ACL on the Slice 1 generic settlement
-- endpoint. The function remains available only to authenticated lesson flows.
revoke all on function public.settle_player_progression(text, text, text, boolean, integer) from public;
revoke all on function public.settle_player_progression(text, text, text, boolean, integer) from anon;
grant execute on function public.settle_player_progression(text, text, text, boolean, integer) to authenticated;
