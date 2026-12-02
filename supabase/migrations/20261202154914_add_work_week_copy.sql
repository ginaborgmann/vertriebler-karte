create function public.portal_copy_work_week(
  source_monday date, target_monday date, person_id uuid default null, person_source text default null
) returns jsonb language sql security invoker set search_path = ''
as $$
  with candidates as (
    select s.employee_id,s.planner_employee_id,
           target_monday+(s.work_day-source_monday) as work_day,s.starts_at,s.ends_at,s.label
    from public.portal_work_shifts s
    where source_monday<>target_monday
      and extract(isodow from source_monday)=1 and extract(isodow from target_monday)=1
      and s.work_day between source_monday and source_monday+6 and s.kind='shift'
      and (s.employee_id is null or exists (
        select 1 from public.pausemanager_employees e where e.id=s.employee_id and e.deleted_at is null
      ))
      and (person_id is null or
        (person_source='account' and s.employee_id=person_id) or
        (person_source='planner' and s.planner_employee_id=person_id))
  ), inserted as (
    insert into public.portal_work_shifts
      (employee_id,planner_employee_id,work_day,starts_at,ends_at,kind,label)
    select c.employee_id,c.planner_employee_id,c.work_day,c.starts_at,c.ends_at,'shift',c.label
    from candidates c
    where not exists (
      select 1 from public.portal_work_shifts x where x.work_day=c.work_day
        and (x.employee_id=c.employee_id or x.planner_employee_id=c.planner_employee_id)
    )
    on conflict do nothing
    returning id
  )
  select jsonb_build_object('count',(select count(*) from inserted),
    'skipped',(select count(*) from candidates)-(select count(*) from inserted));
$$;
revoke all on function public.portal_copy_work_week(date,date,uuid,text) from public, anon, authenticated;
grant execute on function public.portal_copy_work_week(date,date,uuid,text) to service_role;