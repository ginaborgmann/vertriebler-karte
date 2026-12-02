create table public.portal_planning_people (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120)
);
create unique index portal_planning_people_unique_name on public.portal_planning_people(lower(name));
alter table public.portal_planning_people enable row level security;
revoke all on public.portal_planning_people from public, anon, authenticated;
grant select,insert on public.portal_planning_people to service_role;

alter table public.portal_work_shifts
  add column planner_employee_id uuid references public.portal_planning_people(id),
  add column kind text not null default 'shift',
  alter column employee_id drop not null,
  alter column starts_at drop not null,
  alter column ends_at drop not null,
  drop constraint portal_work_shifts_check,
  add constraint portal_work_shifts_person check (num_nonnulls(employee_id,planner_employee_id)=1),
  add constraint portal_work_shifts_kind_times check (
    (kind='shift' and starts_at is not null and ends_at is not null and starts_at<>ends_at)
    or (kind in ('sick','vacation') and starts_at is null and ends_at is null)
  ),
  add constraint portal_work_shifts_planner_start_key unique(planner_employee_id,work_day,starts_at);
create unique index portal_work_shifts_account_absence on public.portal_work_shifts(employee_id,work_day) where kind<>'shift' and employee_id is not null;
create unique index portal_work_shifts_planner_absence on public.portal_work_shifts(planner_employee_id,work_day) where kind<>'shift' and planner_employee_id is not null;