-- Limit the public member-pictures bucket to web image formats under 5 MB.
-- The app crops uploads to an 800px JPEG; the bucket had no limits and holds
-- a 24 MB camera RAW file and application/octet-stream uploads.
-- Mirrors the client check in lib/members.ts (uploadProfilePicture).
-- Existing objects are not touched. Idempotent.

update storage.buckets
set
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'member-pictures';

-- Read-only: objects no member row references (candidates for cleanup).
-- Review before deleting anything: recent photo rollouts keep previous
-- versions as undo copies, and other systems may link to these files.
-- select o.name, o.created_at, (o.metadata->>'size')::bigint as bytes, o.metadata->>'mimetype' as type
-- from storage.objects o
-- where o.bucket_id = 'member-pictures'
--   and o.name not in (
--     select split_part(split_part(convert_from("Picture", 'UTF8'), '/member-pictures/', 2), '?', 1)
--     from public.members_main where "Picture" is not null
--   )
-- order by bytes desc;
