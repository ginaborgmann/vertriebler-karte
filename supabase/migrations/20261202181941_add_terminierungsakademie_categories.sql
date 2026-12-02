alter table public.academy_materials add column category text not null default 'gespraech'
  check (category in ('gespraech','photovoltaik','crm'));
alter table public.academy_video_titles add column category text
  check (category in ('gespraech','photovoltaik','crm'));