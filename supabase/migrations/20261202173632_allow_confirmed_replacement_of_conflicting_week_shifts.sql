drop function public.portal_copy_work_week(date,date,uuid,text);
create function public.portal_copy_work_week(
  source_monday date, target_monday date, person_id uuid default null,
  person_source text default null, replace_planned boolean default false
) returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  candidate record;
  existing jsonb;
  protected boolean;
  added integer;
  copied integer:=0;
  skipped integer:=0;
  conflicts integer:=0;
begin
  if source_monday=target_monday or extract(isodow from source_monday)<>1 or extract(isodow from target_monday)<>1 then
    return jsonb_build_object('count',0,'skipped',0,'conflicts',0);
  end if;
  for candidate in
    select s.employee_id,s.planner_employee_id,target_monday+(s.work_day-source_monday) as work_day,
           jsonb_agg(jsonb_build_array(s.starts_at,s.ends_at,s.label) order by s.starts_at) as slots
    from public.portal_work_shifts s
    where s.work_day between source_monday and source_monday+6 and s.kind='shift'
      and (s.employee_id is null or exists(select 1 from public.pausemanager_employees e where e.id=s.employee_id and e.deleted_at is null))
      and (person_id is null or (person_source='account' and s.employee_id=person_id)
                             or (person_source='planner' and s.planner_employee_id=person_id))
    group by s.employee_id,s.planner_employee_id,s.work_day
    order by s.work_day,s.employee_id,s.planner_employee_id
  loop
    select jsonb_agg(jsonb_build_array(t.starts_at,t.ends_at,t.label) order by t.starts_at),
           coalesce(bool_or(t.kind<>'shift' or t.actual_start is not null),false)
      into existing,protected
      from (
        select id,starts_at,ends_at,label,kind,actual_start from public.portal_work_shifts
        where work_day=candidate.work_day and
          (employee_id=candidate.employee_id or planner_employee_id=candidate.planner_employee_id)
        order by id for update
      ) t;
    if protected or existing=candidate.slots then
      skipped:=skipped+jsonb_array_length(candidate.slots);
      continue;
    end if;
    if existing is not null then
      if not replace_planned then
        conflicts:=conflicts+1;
        continue;
      end if;
      delete from public.portal_work_shifts where work_day=candidate.work_day and
        (employee_id=candidate.employee_id or planner_employee_id=candidate.planner_employee_id)
        and kind='shift' and actual_start is null;
    end if;
    insert into public.portal_work_shifts(employee_id,planner_employee_id,work_day,starts_at,ends_at,kind,label)
      select candidate.employee_id,candidate.planner_employee_id,candidate.work_day,
             (slot->>0)::time,(slot->>1)::time,'shift',slot->>2
      from jsonb_array_elements(candidate.slots) as slot
      on conflict do nothing;
    get diagnostics added=row_count;
    copied:=copied+added;
    skipped:=skipped+jsonb_array_length(candidate.slots)-added;
  end loop;
  return jsonb_build_object('count',copied,'skipped',skipped,'conflicts',conflicts);
end;
$$;
revoke all on function public.portal_copy_work_week(date,date,uuid,text,boolean) from public, anon, authenticated;
grant execute on function public.portal_copy_work_week(date,date,uuid,text,boolean) to service_role;