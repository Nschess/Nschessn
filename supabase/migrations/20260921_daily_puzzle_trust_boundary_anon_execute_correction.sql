-- Correct a pre-existing direct anon EXECUTE ACL retained by CREATE OR REPLACE
-- during the Slice 1 rollout. This is intentionally limited to the exact
-- public issuance RPC; it changes no Daily implementation or data contract.
revoke all on function public.get_daily_puzzle() from public;
revoke all on function public.get_daily_puzzle() from anon;
grant execute on function public.get_daily_puzzle() to authenticated;
