-- LOCAL DEVELOPMENT ONLY. Synthetic seed data; every person here is invented.
--
-- Re-runnable: rows use fixed ids and are upserted. Applied last by
-- `node scripts/local-stack/stack.mjs apply`, after all migrations.
--
-- Member ids (use with DEV_AUTH_BYPASS_MEMBER_ID):
--   1 President, 2 Vice President, 3-9 Board Members heading one department each,
--   10-11 active Core Members, 12 Passive member (becomes Ex-Core Member).
-- Auth users: 00000000-0000-4000-a000-0000000000<id> with the member's TBC email.

insert into public.members_main
  (id, "Name", "Role", "Status", "Department", "TBC Email", "Private Email", "Uni", "Degree",
   "Semester Joined", "Project/Task", "Area of Expertise", "Linkedin", "GitHub", "Telegram", "Size Merch")
values
  (1,  'Alex Example',     'Board Member', 'Active',  'President',        'alex.example@tum-blockchain.example',     'alex.example@mail.example',     'TUM', 'Informatics',              'WiSe 2023/24', 'Club leadership',          'Governance',          'alex-example-local',  'alex-example-local',  '@alex_example_local',  'M'),
  (2,  'Bianca Beispiel',  'Board Member', 'Active',  'Vice President',   'bianca.beispiel@tum-blockchain.example',  'bianca.beispiel@mail.example',  'LMU', 'Economics',                'SoSe 2024',    'Partnerships',             'Strategy',            'bianca-beispiel-local', null,                '@bianca_local',        'S'),
  (3,  'Chris Muster',     'Board Member', 'Active',  'Marketing',        'chris.muster@tum-blockchain.example',     'chris.muster@mail.example',     'TUM', 'Management',               'WiSe 2023/24', 'Social media',             'Design',              'chris-muster-local',  null,                  null,                   'L'),
  (4,  'Dana Probe',       'Board Member', 'Active',  'Legal & Finance',  'dana.probe@tum-blockchain.example',       'dana.probe@mail.example',       'LMU', 'Law',                      'SoSe 2024',    'Budget',                   'Regulation',          'dana-probe-local',    null,                  null,                   'S'),
  (5,  'Eli Testmann',     'Board Member', 'Active',  'Industry',         'eli.testmann@tum-blockchain.example',     'eli.testmann@mail.example',     'TUM', 'Mechanical Engineering',   'WiSe 2024/25', 'Industry projects',        'Consulting',          'eli-testmann-local',  null,                  null,                   'M'),
  (6,  'Fran Platzhalter', 'Board Member', 'Active',  'IT & Development', 'fran.platzhalter@tum-blockchain.example', 'fran.platzhalter@mail.example', 'TUM', 'Informatics',              'WiSe 2023/24', 'Membership platform',      'Full-stack',          'fran-platzhalter-local', 'fran-platzhalter-local', null,           'M'),
  (7,  'Gabi Dummy',       'Board Member', 'Active',  'Web3 Talents',     'gabi.dummy@tum-blockchain.example',       'gabi.dummy@mail.example',       'HM',  'Business Informatics',     'SoSe 2024',    'Workshops',                'Education',           'gabi-dummy-local',    null,                  null,                   'XS'),
  (8,  'Hanna Fiktiv',     'Board Member', 'Active',  'External Relations', 'hanna.fiktiv@tum-blockchain.example',     'hanna.fiktiv@mail.example',     'TUM', 'Finance & Information Management', 'WiSe 2024/25', 'Partner outreach', 'Fundraising',         'hanna-fiktiv-local',  null,                  null,                   'M'),
  (9,  'Ivo Sample',       'Board Member', 'Active',  'Research',         'ivo.sample@tum-blockchain.example',       'ivo.sample@mail.example',       'TUM', 'Mathematics',              'SoSe 2024',    'Research papers',          'Cryptography',        'ivo-sample-local',    'ivo-sample-local',    null,                   'L'),
  (10, 'Jule Exempel',     'Core Member',  'Active',  'IT & Development', 'jule.exempel@tum-blockchain.example',     'jule.exempel@mail.example',     'TUM', 'Informatics',              'WiSe 2025/26', 'Recruiting tooling',       'Backend',             'jule-exempel-local',  'jule-exempel-local',  null,                   'S'),
  (11, 'Kai Mockup',       'Core Member',  'Active',  'Marketing',        'kai.mockup@tum-blockchain.example',       'kai.mockup@mail.example',       'LMU', 'Media Studies',            'WiSe 2025/26', 'Event photos',             'Photography',         null,                  null,                  null,                   'M'),
  (12, 'Lia Ruhend',       'Core Member',  'Passive', 'Research',         'lia.ruhend@tum-blockchain.example',       'lia.ruhend@mail.example',       'TUM', 'Physics',                  'SoSe 2023',    null,                       'Zero-knowledge proofs', null,                null,                  null,                   'M')
on conflict (id) do update set
  "Name" = excluded."Name", "Role" = excluded."Role", "Status" = excluded."Status",
  "Department" = excluded."Department", "TBC Email" = excluded."TBC Email",
  "Private Email" = excluded."Private Email", "Uni" = excluded."Uni", "Degree" = excluded."Degree",
  "Semester Joined" = excluded."Semester Joined", "Project/Task" = excluded."Project/Task",
  "Area of Expertise" = excluded."Area of Expertise", "Linkedin" = excluded."Linkedin",
  "GitHub" = excluded."GitHub", "Telegram" = excluded."Telegram", "Size Merch" = excluded."Size Merch";

select setval(pg_get_serial_sequence('public.members_main', 'id'),
  greatest((select max(id) from public.members_main), 1));

-- Matching auth users so a local password sign-in (see docs) resolves to these members.
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
select ('00000000-0000-4000-a000-' || lpad(m.id::text, 12, '0'))::uuid, m."TBC Email", now(),
       jsonb_build_object('full_name', m."Name")
from public.members_main m where m.id between 1 and 12
on conflict (id) do update set email = excluded.email;

update public.members_main m set "UUID" = ('00000000-0000-4000-a000-' || lpad(m.id::text, 12, '0'))::uuid
where m.id between 1 and 12;

-- Departments as the website reads them.
insert into public.cms_departments (name, short_name, description, published) values
  ('Marketing',        'Marketing',    'Synthetic local description: brand, social media and events communication.', true),
  ('Legal & Finance',  'L&F',          'Synthetic local description: budget, contracts and compliance.', true),
  ('Industry',         'Industry',     'Synthetic local description: projects with industry partners.', true),
  ('IT & Development', 'IT & Dev',     'Synthetic local description: club platforms and infrastructure.', true),
  ('Web3 Talents',     'Web3 Talents', 'Synthetic local description: education and workshops.', true),
  ('External Relations', 'External Relations', 'Synthetic local description: partnerships and outreach.', true),
  ('Research',         'Research',     'Synthetic local description: research projects and papers.', true)
on conflict (name) do update set short_name = excluded.short_name,
  description = excluded.description, published = excluded.published;

-- A few events relative to "now" so /home and /events have content.
insert into public.events (id, title, description, start_at, end_at, location, organizer_department,
  capacity_total, event_kind, event_type, priority, external_status, city, format, all_day)
values
  (1, 'Local Stack Onboarding Evening', 'Synthetic internal event.', now() + interval '7 days',
   now() + interval '7 days 3 hours', 'Garching (synthetic)', 'IT & Development', 40, 'internal', null, 'P1', null, null, null, false),
  (2, 'Example Blockchain Summit', 'Synthetic external event.', date_trunc('day', now()) + interval '21 days',
   date_trunc('day', now()) + interval '23 days', 'Berlin', 'Conference', null, 'external', 'Conference', 'P2', 'Registration Open', 'Berlin', 'In-Person', true),
  (3, 'Sample Hackathon', 'Synthetic external event.', date_trunc('day', now()) + interval '40 days',
   date_trunc('day', now()) + interval '42 days', 'Munich', 'Hackathon', null, 'external', 'Hackathon', 'P3', null, 'Munich', 'In-Person', true)
on conflict (id) do update set title = excluded.title, description = excluded.description,
  start_at = excluded.start_at, end_at = excluded.end_at, location = excluded.location,
  organizer_department = excluded.organizer_department, capacity_total = excluded.capacity_total,
  event_kind = excluded.event_kind, event_type = excluded.event_type, priority = excluded.priority,
  external_status = excluded.external_status, city = excluded.city, format = excluded.format, all_day = excluded.all_day;

select setval(pg_get_serial_sequence('public.events', 'id'), greatest((select max(id) from public.events), 1));
