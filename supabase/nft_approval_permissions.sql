-- Update NFT access and mint concurrency on existing membership deployments.
begin;

create or replace function public.check_email_can_manage_nft_requests(check_email text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.members_main m
    where nullif(btrim(check_email), '') is not null
      and lower(m."TBC Email") = lower(check_email)
      and btrim(m."Status") = 'Active'
      and btrim(m."Role") = 'Board Member'
      and btrim(m."Department") in ('President', 'Vice President', 'IT & Development')
  )
$$;

revoke all on function public.check_email_can_manage_nft_requests(text) from public, anon, authenticated;
grant execute on function public.check_email_can_manage_nft_requests(text) to service_role;

create unique index if not exists nft_chain_operations_active_mint_idx
  on public.nft_chain_operations (request_id)
  where state = 'started' and operation = 'mint';

-- Remove the draft designations after replacing their only reader.
drop table if exists public.nft_it_leads;

commit;
