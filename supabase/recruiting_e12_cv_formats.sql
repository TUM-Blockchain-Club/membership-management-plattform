-- Apply after recruiting.sql. Storage accepts only the two source formats.
-- The mail worker publishes PDF only. Immutable historical form definitions stay intact.
begin;

-- Checks a CV object uploaded by the website under recruiting-cvs/incoming/.
-- Returns null when fine, otherwise an error object (cv_missing or invalid_field for `cv`).
create or replace function public.recruiting_check_cv(p_path text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_found boolean; v_metadata jsonb;
begin
  if p_path is null or public.recruiting_trim(p_path) = '' then
    return public.recruiting_error('cv_missing', 'cv', 'missing');
  end if;
  if p_path !~ '^incoming/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(pdf|docx)$' then
    return public.recruiting_error('invalid_field', 'cv', 'format');
  end if;
  if to_regclass('storage.objects') is null then
    return public.recruiting_error('cv_missing', 'cv', 'not_found');
  end if;
  execute 'select true, to_jsonb(o)->''metadata'' from storage.objects o where o.bucket_id = $1 and o.name = $2'
    into v_found, v_metadata using 'recruiting-cvs', p_path;
  if v_found is null then return public.recruiting_error('cv_missing', 'cv', 'not_found'); end if;
  if coalesce(v_metadata->>'size', '') !~ '^[0-9]+$'
     or v_metadata->>'mimetype' is distinct from
       (case when p_path like '%.docx' then 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
             else 'application/pdf' end) then
    return public.recruiting_error('invalid_field', 'cv', 'format');
  end if;
  if (v_metadata->>'size')::numeric not between 1 and 5242880 then
    return public.recruiting_error('invalid_field', 'cv', 'too_large');
  end if;
  if exists (select 1 from public.recruiting_applications a where a.cv_path = p_path) then
    return public.recruiting_error('cv_missing', 'cv', 'already_used');
  end if;
  return null;
end $$;

update storage.buckets
set public = false, file_size_limit = 5242880,
    allowed_mime_types = array['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
where id = 'recruiting-cvs';

drop policy if exists "recruiting cvs anon upload to incoming" on storage.objects;
create policy "recruiting cvs anon upload to incoming" on storage.objects for insert to anon
  with check (bucket_id = 'recruiting-cvs' and name ~ '^incoming/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(pdf|docx)$');

commit;
