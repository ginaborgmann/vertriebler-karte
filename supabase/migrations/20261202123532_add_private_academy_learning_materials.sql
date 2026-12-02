create table public.academy_materials (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('article','image','pdf','slides')),
  title text not null check (char_length(btrim(title)) between 1 and 100),
  body text not null default '' check (char_length(body) <= 12000),
  file_path text unique,
  file_name text check (char_length(file_name) between 1 and 180),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  check ((kind = 'article' and length(btrim(body)) > 0 and file_path is null and file_name is null)
      or (kind <> 'article' and file_path is not null and file_name is not null))
);
create index academy_materials_recent on public.academy_materials (created_at desc, id) where removed_at is null;
alter table public.academy_materials enable row level security;
revoke all on public.academy_materials from public, anon, authenticated;
grant select, insert, update on public.academy_materials to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('akademie-material','akademie-material',false,26214400,array[
  'image/jpeg','image/png','image/webp','image/gif','application/pdf','application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation','application/vnd.oasis.opendocument.presentation'
]);