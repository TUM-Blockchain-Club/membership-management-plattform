-- Use the full External Relations name on the public website, including member cards.
update public.cms_departments
set name = 'External Relations',
    short_name = 'External Relations',
    description = replace(description, 'External Affairs', 'External Relations')
where name in ('External Relations', 'External Affairs')
  and (
    name <> 'External Relations'
    or short_name is distinct from 'External Relations'
    or description like '%External Affairs%'
  );
