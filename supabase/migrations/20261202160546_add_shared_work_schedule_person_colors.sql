create table public.portal_person_colors (
  person_id uuid not null,
  person_source text not null check (person_source in ('account','planner')),
  color text not null check (color ~ '^#[0-9a-f]{6}$'),
  primary key (person_source,person_id)
);
alter table public.portal_person_colors enable row level security;
revoke all on public.portal_person_colors from public, anon, authenticated;
grant select,insert,update on public.portal_person_colors to service_role;