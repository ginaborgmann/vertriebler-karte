create table public.portal_work_shifts (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.pausemanager_employees(id),
  work_day date not null,
  starts_at time not null,
  ends_at time not null,
  label text not null check (char_length(btrim(label)) between 1 and 60),
  revision integer not null default 1,
  check (starts_at <> ends_at),
  unique (employee_id,work_day,starts_at)
);
create index portal_work_shifts_day on public.portal_work_shifts(work_day,starts_at);
alter table public.portal_work_shifts enable row level security;
revoke all on public.portal_work_shifts from public, anon, authenticated;
grant select,insert,update on public.portal_work_shifts to service_role;