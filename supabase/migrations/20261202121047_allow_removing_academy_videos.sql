alter table public.academy_video_titles
  alter column title drop not null,
  add column removed boolean not null default false;
alter table public.academy_video_titles
  add constraint academy_video_titles_has_state check (title is not null or removed);