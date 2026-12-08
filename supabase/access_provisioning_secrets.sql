-- Central Access Provisioning Engine: standalone Supabase Vault key-management setup.
-- Apply to the dedicated, isolated Access Provisioning Vault Supabase project
-- (configured via ACCESS_VAULT_SUPABASE_URL / ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY).
-- Has no dependency on the main membership database or admin_access.sql.
-- Zero browser/end-user access: all Vault RPCs and audit reads are service_role-only
-- behind Next.js server routes that verify Board/IT authorization against the main DB.
begin;

create extension if not exists supabase_vault with schema vault;

create table if not exists public.access_provisioning_secret_audit (
  id bigint generated always as identity primary key,
  secret_name text not null,
  action text not null check (action in ('upserted', 'deleted')),
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists access_provisioning_secret_audit_created_idx
  on public.access_provisioning_secret_audit(created_at desc);
create index if not exists access_provisioning_secret_audit_name_created_idx
  on public.access_provisioning_secret_audit(secret_name, created_at desc);

alter table public.access_provisioning_secret_audit enable row level security;
revoke all on public.access_provisioning_secret_audit from public, anon, authenticated, service_role;
grant select on public.access_provisioning_secret_audit to service_role;

create or replace function public.get_provisioning_secret(p_name text)
returns text
language plpgsql
security definer
set search_path = '' as $$
declare
  secret_value text;
begin
  if p_name is null or p_name !~ '^[a-z0-9][a-z0-9._-]{1,127}$' then
    raise exception 'Invalid provisioning secret name' using errcode = '22023';
  end if;

  select ds.decrypted_secret
    into secret_value
  from vault.decrypted_secrets ds
  where ds.name = p_name
  limit 1;

  return secret_value;
end $$;
revoke all on function public.get_provisioning_secret(text) from public, anon, authenticated;
grant execute on function public.get_provisioning_secret(text) to service_role;

create or replace function public.upsert_provisioning_secret(
  p_name text,
  p_secret text,
  p_description text default null
)
returns uuid
language plpgsql
security definer
set search_path = '' as $$
declare
  existing_id uuid;
  existing_desc text;
  secret_id uuid;
begin
  if p_name is null or p_name !~ '^[a-z0-9][a-z0-9._-]{1,127}$' then
    raise exception 'Invalid provisioning secret name' using errcode = '22023';
  end if;

  if p_secret is null or btrim(p_secret) = '' then
    raise exception 'Provisioning secret value must not be empty' using errcode = '22023';
  end if;

  -- Serialize concurrent upserts per secret name without requiring UPDATE
  -- privilege on vault.secrets (owned by supabase_admin on Supabase Postgres).
  perform pg_advisory_xact_lock(hashtext('access_provisioning_secret:' || p_name));

  select s.id, s.description
    into existing_id, existing_desc
  from vault.secrets s
  where s.name = p_name
  limit 1;

  if existing_id is not null then
    perform vault.update_secret(existing_id, p_secret, p_name, coalesce(p_description, existing_desc));
    secret_id := existing_id;
  else
    secret_id := vault.create_secret(p_secret, p_name, coalesce(p_description, ''));
  end if;

  insert into public.access_provisioning_secret_audit(secret_name, action)
  values (p_name, 'upserted');

  return secret_id;
end $$;
revoke all on function public.upsert_provisioning_secret(text, text, text) from public, anon, authenticated;
grant execute on function public.upsert_provisioning_secret(text, text, text) to service_role;

create or replace function public.list_provisioning_secret_names()
returns table(name text, description text, updated_at timestamptz)
language sql
stable
security definer
set search_path = '' as $$
  select s.name, s.description, s.updated_at
  from vault.secrets s
  where s.name is not null
    and s.name ~ '^[a-z0-9][a-z0-9._-]{1,127}$'
  order by s.name asc
$$;
revoke all on function public.list_provisioning_secret_names() from public, anon, authenticated;
grant execute on function public.list_provisioning_secret_names() to service_role;

create or replace function public.delete_provisioning_secret(p_name text)
returns boolean
language plpgsql
security definer
set search_path = '' as $$
declare
  affected integer;
begin
  if p_name is null or p_name !~ '^[a-z0-9][a-z0-9._-]{1,127}$' then
    raise exception 'Invalid provisioning secret name' using errcode = '22023';
  end if;

  delete from vault.secrets where name = p_name;
  get diagnostics affected = row_count;

  if affected > 0 then
    insert into public.access_provisioning_secret_audit(secret_name, action)
    values (p_name, 'deleted');
    return true;
  end if;

  return false;
end $$;
revoke all on function public.delete_provisioning_secret(text) from public, anon, authenticated;
grant execute on function public.delete_provisioning_secret(text) to service_role;

commit;
