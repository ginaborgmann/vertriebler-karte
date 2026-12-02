create table public.academy_video_titles (
  video_key text primary key check (char_length(video_key) between 1 and 480),
  title text not null check (char_length(btrim(title)) between 1 and 80)
);
alter table public.academy_video_titles enable row level security;
revoke all on public.academy_video_titles from public, anon, authenticated;
grant select, insert, update on public.academy_video_titles to service_role;