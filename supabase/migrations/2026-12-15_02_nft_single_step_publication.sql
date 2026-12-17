-- Apply after nft_approval_permissions.sql and nft_publication_consent.sql.
begin;

create or replace function public.start_nft_publication(
  p_request_id uuid,
  p_receipt_id uuid,
  p_metadata_version integer
)
returns uuid
language plpgsql set search_path = ''
as $$
declare
  submission public.nft_requests;
  operation_id uuid;
begin
  select * into submission from public.nft_requests
  where id = p_request_id for update;

  if not found or submission.consent_receipt_id is distinct from p_receipt_id
    or submission.metadata_version is distinct from p_metadata_version
    or submission.status not in ('pending', 'approved') or submission.asset_state = 'burned'
    or (submission.status = 'approved' and submission.asset_address is not null
      and submission.display_name is not distinct from submission.approved_display_name
      and submission.fun_facts is not distinct from submission.approved_fun_facts
      and submission.image_path is not distinct from submission.approved_image_path)
    or exists (
      select 1 from public.nft_chain_operations
      where request_id = p_request_id and operation in ('mint', 'update') and state = 'started'
    )
  then
    return null;
  end if;

  insert into public.nft_chain_operations (request_id, operation, state)
  values (p_request_id, case when submission.asset_address is null then 'mint' else 'update' end, 'started')
  returning id into operation_id;
  return operation_id;
end $$;

revoke all on function public.start_nft_publication(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.start_nft_publication(uuid, uuid, integer) to service_role;

create or replace function public.protect_nft_submission_during_publication()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.status = 'approved'
    and new.consent_receipt_id is not distinct from old.consent_receipt_id then
    return new;
  end if;

  if (tg_op = 'DELETE' and old.asset_address is not null) or exists (
    select 1 from public.nft_chain_operations
    where request_id = old.id and operation in ('mint', 'update') and state = 'started'
  ) then
    raise exception using errcode = '55P03', message = 'This NFT cannot be changed while publication is in progress or after minting.';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

revoke all on function public.protect_nft_submission_during_publication() from public, anon, authenticated;

drop trigger if exists protect_nft_submission_during_publication on public.nft_requests;
create trigger protect_nft_submission_during_publication
before update of status, consent_receipt_id or delete on public.nft_requests
for each row execute function public.protect_nft_submission_during_publication();

commit;
