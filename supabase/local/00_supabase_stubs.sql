-- LOCAL DEVELOPMENT ONLY. Never apply to a real Supabase project.
--
-- Minimal stand-ins for the parts of a Supabase database that the repo's
-- migrations and the app rely on: the API roles, the `auth`, `storage` and
-- `extensions` schemas, `auth.uid()`/`auth.jwt()` reading PostgREST's
-- `request.jwt.claims`, and the storage tables with RLS. Shapes follow the
-- hosted Supabase schema closely enough for the app and storage-js; columns
-- the app never touches (versions, user_metadata, ...) are left out.
--
-- Idempotent: `node scripts/local-stack/stack.mjs apply` runs it every time.

-- Roles ----------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login noinherit;
  end if;
  -- Some migrations compare current_user against this name; the role itself is never used.
  if not exists (select 1 from pg_roles where rolname = 'supabase_admin') then
    create role supabase_admin nologin;
  end if;
end $$;

grant anon, authenticated, service_role to authenticator;

-- Schemas and extensions -------------------------------------------------------

create schema if not exists extensions;
create schema if not exists auth;
create schema if not exists storage;

grant usage on schema extensions to anon, authenticated, service_role;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;

alter database postgres set search_path to "$user", public, extensions;

-- Supabase default grants: API roles use the public schema; RLS and explicit
-- revokes in the migrations narrow it down.
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all functions in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;

-- auth -------------------------------------------------------------------------

create table if not exists auth.users (
  instance_id uuid,
  id uuid primary key default gen_random_uuid(),
  aud text default 'authenticated',
  role text default 'authenticated',
  email text,
  email_confirmed_at timestamptz,
  last_sign_in_at timestamptz,
  raw_app_meta_data jsonb not null default '{"provider":"email","providers":["email"]}'::jsonb,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  is_anonymous boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists users_email_partial_key on auth.users (lower(email)) where email is not null;

-- Same semantics as Supabase: PostgREST stores the verified JWT payload in
-- `request.jwt.claims`; older PostgREST versions used one setting per claim.
create or replace function auth.jwt() returns jsonb
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), ''),
    '{}'
  )::jsonb
$$;

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    auth.jwt() ->> 'sub'
  ), '')::uuid
$$;

create or replace function auth.role() returns text
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    auth.jwt() ->> 'role'
  )::text
$$;

create or replace function auth.email() returns text
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    auth.jwt() ->> 'email'
  )::text
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.jwt(), auth.uid(), auth.role(), auth.email() to anon, authenticated, service_role;
grant select on auth.users to service_role;

-- storage ----------------------------------------------------------------------

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  owner uuid,
  owner_id text,
  public boolean default false,
  avif_autodetection boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create unique index if not exists bname on storage.buckets (name);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  owner_id text,
  metadata jsonb,
  user_metadata jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz default now(),
  path_tokens text[] generated always as (string_to_array(name, '/')) stored,
  version text
);
create unique index if not exists bucketid_objname on storage.objects (bucket_id, name);
create index if not exists name_prefix_search on storage.objects (name text_pattern_ops);

alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;

create or replace function storage.foldername(name text) returns text[]
language plpgsql immutable as $$
declare _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1:array_length(_parts, 1) - 1];
end $$;

create or replace function storage.filename(name text) returns text
language plpgsql immutable as $$
declare _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[array_length(_parts, 1)];
end $$;

create or replace function storage.extension(name text) returns text
language plpgsql immutable as $$
declare _parts text[]; _filename text;
begin
  select string_to_array(name, '/') into _parts;
  select _parts[array_length(_parts, 1)] into _filename;
  return reverse(split_part(reverse(_filename), '.', 1));
end $$;

grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.buckets, storage.objects to anon, authenticated, service_role;
grant execute on function storage.foldername(text), storage.filename(text), storage.extension(text)
  to anon, authenticated, service_role;

-- Gateway helpers (schema local_api) --------------------------------------------------
--
-- The local gateway (scripts/local-stack/gateway.mjs) implements the Storage
-- API. It calls these functions through PostgREST with the caller's own JWT,
-- so PostgREST switches to anon/authenticated/service_role, sets
-- `request.jwt.claims`, and the real storage.objects RLS policies from the
-- migrations decide every read and write. All helpers are SECURITY INVOKER;
-- only `bucket_config` is SECURITY DEFINER (bucket limits are not secret, and
-- the hosted storage server also reads them with elevated rights).
-- The gateway refuses REST requests that target this schema directly.

create schema if not exists local_api;
grant usage on schema local_api to anon, authenticated, service_role;

create or replace function local_api.bucket_config(p_bucket text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(b) from (
    select id, name, public, file_size_limit, allowed_mime_types, created_at, updated_at, owner
    from storage.buckets where id = p_bucket
  ) b
$$;

create or replace function local_api.object_row(o storage.objects)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', o.id, 'bucket_id', o.bucket_id, 'name', o.name, 'owner', o.owner,
    'owner_id', o.owner_id, 'metadata', o.metadata, 'created_at', o.created_at,
    'updated_at', o.updated_at, 'last_accessed_at', o.last_accessed_at, 'version', o.version
  )
$$;

-- Insert (or, with p_upsert, replace) an object row as the calling role.
-- On conflict without upsert raises 23505; RLS violations raise 42501.
-- As in hosted Storage, upsert also needs SELECT and UPDATE policies.
create or replace function local_api.put_object(
  p_bucket text, p_name text, p_metadata jsonb, p_upsert boolean default false
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  existing storage.objects;
  result storage.objects;
  v_owner uuid := auth.uid();
  v_id uuid := gen_random_uuid();
  v_now timestamptz := now();
begin
  if p_upsert then
    select * into existing from storage.objects where bucket_id = p_bucket and name = p_name;
    if existing.id is not null then
      update storage.objects
        set metadata = p_metadata, owner = coalesce(v_owner, owner), owner_id = coalesce(v_owner::text, owner_id),
            updated_at = now(), last_accessed_at = now()
        where id = existing.id
        returning * into result;
      if result.id is null then
        raise exception 'new row violates row-level security policy for table "objects"' using errcode = '42501';
      end if;
      return local_api.object_row(result);
    end if;
  end if;
  -- No RETURNING: like hosted Storage, a plain upload needs only an INSERT policy
  -- (RETURNING would also require the row to pass the SELECT policies).
  insert into storage.objects (id, bucket_id, name, owner, owner_id, metadata, created_at, updated_at, last_accessed_at)
    values (v_id, p_bucket, p_name, v_owner, v_owner::text, p_metadata, v_now, v_now, v_now);
  return jsonb_build_object(
    'id', v_id, 'bucket_id', p_bucket, 'name', p_name, 'owner', v_owner, 'owner_id', v_owner::text,
    'metadata', p_metadata, 'created_at', v_now, 'updated_at', v_now, 'last_accessed_at', v_now, 'version', null
  );
end $$;

-- Replace an existing object's metadata (storage-js `update`).
create or replace function local_api.update_object(p_bucket text, p_name text, p_metadata jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare result storage.objects;
begin
  update storage.objects
    set metadata = p_metadata, updated_at = now(), last_accessed_at = now()
    where bucket_id = p_bucket and name = p_name
    returning * into result;
  if result.id is null then
    raise exception 'Object not found' using errcode = 'P0002';
  end if;
  return local_api.object_row(result);
end $$;

-- Dry-run an insert (used before handing out a signed upload URL): the insert
-- happens in a subtransaction that is always rolled back.
create or replace function local_api.can_insert_object(p_bucket text, p_name text, p_upsert boolean default false)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  begin
    perform local_api.put_object(p_bucket, p_name, '{}'::jsonb, p_upsert);
    raise exception using errcode = 'LSRB0', message = 'local-stack dry run';
  exception
    when sqlstate 'LSRB0' then return true;
  end;
end $$;

create or replace function local_api.get_object(p_bucket text, p_name text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select local_api.object_row(o) from storage.objects o where o.bucket_id = p_bucket and o.name = p_name
$$;

create or replace function local_api.get_objects(p_bucket text, p_names text[])
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(local_api.object_row(o)), '[]'::jsonb)
  from storage.objects o where o.bucket_id = p_bucket and o.name = any (p_names)
$$;

create or replace function local_api.delete_objects(p_bucket text, p_names text[])
returns jsonb language sql volatile security invoker set search_path = '' as $$
  with deleted as (
    delete from storage.objects o where o.bucket_id = p_bucket and o.name = any (p_names) returning o.*
  )
  select coalesce(jsonb_agg(local_api.object_row(d)), '[]'::jsonb) from deleted d
$$;

create or replace function local_api.move_object(
  p_bucket text, p_source text, p_dest_bucket text, p_dest text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare result storage.objects;
begin
  if not exists (select 1 from storage.objects where bucket_id = p_bucket and name = p_source) then
    raise exception 'Object not found' using errcode = 'P0002';
  end if;
  update storage.objects
    set bucket_id = p_dest_bucket, name = p_dest, updated_at = now(), last_accessed_at = now()
    where bucket_id = p_bucket and name = p_source
    returning * into result;
  if result.id is null then
    raise exception 'new row violates row-level security policy for table "objects"' using errcode = '42501';
  end if;
  return local_api.object_row(result);
end $$;

create or replace function local_api.copy_object(
  p_bucket text, p_source text, p_dest_bucket text, p_dest text, p_upsert boolean default false
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare source storage.objects;
begin
  select * into source from storage.objects where bucket_id = p_bucket and name = p_source;
  if source.id is null then
    raise exception 'Object not found' using errcode = 'P0002';
  end if;
  return local_api.put_object(p_dest_bucket, p_dest, source.metadata, p_upsert);
end $$;

-- Mirrors storage.search(): folders (id null) first-level below the prefix, then files.
create or replace function local_api.list_objects(
  p_bucket text, p_prefix text, p_limit integer default 100, p_offset integer default 0,
  p_search text default '', p_sort_column text default 'name', p_sort_order text default 'asc'
) returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_prefix text := coalesce(p_prefix, '');
  v_depth integer;
  v_result jsonb;
  v_order text := case when lower(coalesce(p_sort_order, 'asc')) = 'desc' then 'desc' else 'asc' end;
  v_column text := case when p_sort_column in ('name', 'updated_at', 'created_at', 'last_accessed_at') then p_sort_column else 'name' end;
begin
  if v_prefix <> '' and right(v_prefix, 1) <> '/' then v_prefix := v_prefix || '/'; end if;
  v_depth := coalesce(array_length(string_to_array(nullif(rtrim(v_prefix, '/'), ''), '/'), 1), 0) + 1;
  execute format($q$
    with matching as (
      select o.*, (string_to_array(o.name, '/'))[%1$s] as entry,
             array_length(string_to_array(o.name, '/'), 1) > %1$s as is_folder
      from storage.objects o
      where o.bucket_id = $1 and o.name like $2 || '%%'
        and (string_to_array(o.name, '/'))[%1$s] ilike $3 || '%%'
    ), entries as (
      select distinct on (entry) entry as name,
        case when is_folder then null else id end as id,
        case when is_folder then null else updated_at end as updated_at,
        case when is_folder then null else created_at end as created_at,
        case when is_folder then null else last_accessed_at end as last_accessed_at,
        case when is_folder then null else metadata end as metadata,
        is_folder
      from matching order by entry, is_folder desc
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'name', name, 'id', id, 'updated_at', updated_at, 'created_at', created_at,
      'last_accessed_at', last_accessed_at, 'metadata', metadata)), '[]'::jsonb)
    from (select * from entries order by is_folder desc, %2$I %3$s nulls last, name limit $4 offset $5) e
  $q$, v_depth, v_column, v_order)
  into v_result
  using p_bucket, v_prefix, coalesce(p_search, ''), coalesce(p_limit, 100), coalesce(p_offset, 0);
  return v_result;
end $$;

create or replace function local_api.list_buckets()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(b) order by b.name), '[]'::jsonb) from (
    select id, name, owner, public, file_size_limit, allowed_mime_types, created_at, updated_at from storage.buckets
  ) b
$$;

create or replace function local_api.create_bucket(
  p_id text, p_name text, p_public boolean, p_file_size_limit bigint, p_allowed_mime_types text[]
) returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types, owner)
    values (p_id, coalesce(p_name, p_id), coalesce(p_public, false), p_file_size_limit, p_allowed_mime_types, auth.uid());
  return jsonb_build_object('name', p_id);
end $$;

create or replace function local_api.update_bucket(
  p_id text, p_public boolean, p_file_size_limit bigint, p_allowed_mime_types text[]
) returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  update storage.buckets set public = coalesce(p_public, public), file_size_limit = p_file_size_limit,
    allowed_mime_types = p_allowed_mime_types, updated_at = now() where id = p_id;
  if not found then raise exception 'Bucket not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('message', 'Successfully updated');
end $$;

create or replace function local_api.delete_bucket(p_id text, p_only_empty boolean)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare names text[];
begin
  select coalesce(array_agg(name), '{}') into names from storage.objects where bucket_id = p_id;
  if p_only_empty and cardinality(names) > 0 then
    raise exception 'The bucket you tried to delete is not empty' using errcode = '23503';
  end if;
  delete from storage.objects where bucket_id = p_id;
  if not p_only_empty then return jsonb_build_object('message', 'Successfully emptied', 'names', to_jsonb(names)); end if;
  delete from storage.buckets where id = p_id;
  if not found then raise exception 'Bucket not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('message', 'Successfully deleted', 'names', '[]'::jsonb);
end $$;

-- Local password sign-in (auth stub): find or create the auth user for a member's
-- TBC email. Service role only; the gateway calls it with the service key.
create or replace function local_api.ensure_auth_user(p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m record;
  u record;
begin
  select * into u from auth.users where lower(email) = lower(btrim(p_email));
  if u.id is null then
    select * into m from public.members_main where lower(btrim("TBC Email")) = lower(btrim(p_email)) limit 1;
    if m.id is null then return null; end if;
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
      values (coalesce(m."UUID", gen_random_uuid()), lower(btrim(m."TBC Email")), now(),
              jsonb_build_object('full_name', m."Name"))
      returning * into u;
  end if;
  update auth.users set last_sign_in_at = now() where id = u.id returning * into u;
  update public.members_main set "UUID" = u.id
    where lower(btrim("TBC Email")) = lower(u.email) and "UUID" is distinct from u.id;
  return jsonb_build_object('id', u.id, 'email', u.email, 'created_at', u.created_at,
    'updated_at', u.updated_at, 'last_sign_in_at', u.last_sign_in_at,
    'email_confirmed_at', u.email_confirmed_at, 'user_metadata', u.raw_user_meta_data,
    'app_metadata', u.raw_app_meta_data);
end $$;

revoke all on all functions in schema local_api from public;
grant execute on all functions in schema local_api to anon, authenticated, service_role;
revoke execute on function local_api.ensure_auth_user(text) from anon, authenticated;
