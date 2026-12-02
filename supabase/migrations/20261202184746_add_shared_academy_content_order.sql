create table public.academy_folder_orders (
  category text not null check (category in ('crm','gespraech','photovoltaik')),
  content_type text not null check (content_type in ('video','material')),
  item_keys text[] not null check (cardinality(item_keys) between 2 and 200),
  primary key(category,content_type)
);
alter table public.academy_folder_orders enable row level security;
revoke all on public.academy_folder_orders from public, anon, authenticated;
grant select,insert,update on public.academy_folder_orders to service_role;