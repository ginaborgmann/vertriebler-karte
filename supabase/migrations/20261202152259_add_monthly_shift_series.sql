create function public.portal_add_shift_series(
  person_id uuid, person_source text, first_day date, last_day date,
  weekdays integer[], begins time, finishes time, shift_label text
) returns jsonb language sql security invoker set search_path = ''
as $$
  with candidates as (
    select first_day + offset_days as work_day
    from generate_series(0, least(last_day-first_day,365)) as offset_days
    where person_source in ('account','planner')
      and last_day-first_day between 0 and 365
      and extract(isodow from first_day + offset_days)::integer = any(weekdays)
  ), inserted as (
    insert into public.portal_work_shifts
      (employee_id,planner_employee_id,work_day,starts_at,ends_at,kind,label)
    select case when person_source='account' then person_id end,
           case when person_source='planner' then person_id end,
           d.work_day,begins,finishes,'shift',shift_label
    from candidates d
    where not exists (
      select 1 from public.portal_work_shifts s
      where s.work_day=d.work_day
        and ((person_source='account' and s.employee_id=person_id)
          or (person_source='planner' and s.planner_employee_id=person_id))
    )
    on conflict do nothing
    returning id
  )
  select jsonb_build_object('count',(select count(*) from inserted),
    'skipped',(select count(*) from candidates)-(select count(*) from inserted));
$$;
revoke all on function public.portal_add_shift_series(uuid,text,date,date,integer[],time,time,text) from public, anon, authenticated;
grant execute on function public.portal_add_shift_series(uuid,text,date,date,integer[],time,time,text) to service_role;