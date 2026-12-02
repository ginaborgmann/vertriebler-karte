create function public.portal_move_work_shift(
  shift_id uuid, shift_revision integer, destination date,
  target_shift_id uuid default null, target_revision integer default null
) returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  original public.portal_work_shifts%rowtype;
  other public.portal_work_shifts%rowtype;
begin
  perform 1 from public.portal_work_shifts where id in (shift_id,target_shift_id) order by id for update;
  select * into original from public.portal_work_shifts where id=shift_id;
  if original.id is null or original.revision<>shift_revision then
    return jsonb_build_object('error','Die Schicht wurde inzwischen geändert. Lade den Plan neu.');
  end if;
  if original.kind<>'shift' or original.actual_start is not null then
    return jsonb_build_object('error','Nur geplante Schichten ohne erfasste Ist-Zeit lassen sich ziehen.');
  end if;
  if target_shift_id is not null then
    select * into other from public.portal_work_shifts where id=target_shift_id;
    if other.id is null or other.revision is distinct from target_revision or other.work_day<>destination then
      return jsonb_build_object('error','Die Zielschicht wurde inzwischen geändert. Lade den Plan neu.');
    end if;
    if other.kind<>'shift' or other.actual_start is not null then
      return jsonb_build_object('error','Die Zielschicht hat bereits eine Ist-Zeit oder ist eine Abwesenheit.');
    end if;
    if (original.employee_id is not null and original.employee_id=other.employee_id)
      or (original.planner_employee_id is not null and original.planner_employee_id=other.planner_employee_id) then
      return jsonb_build_object('error','Für einen Tausch ziehe die Schicht auf die Schicht einer anderen Person.');
    end if;
  elsif original.work_day=destination then
    return jsonb_build_object('changed',0);
  end if;
  if exists (
    select 1 from public.portal_work_shifts e where e.kind<>'shift' and
      ((e.work_day=destination and (e.employee_id=original.employee_id or e.planner_employee_id=original.planner_employee_id))
       or (other.id is not null and e.work_day=original.work_day and
          (e.employee_id=other.employee_id or e.planner_employee_id=other.planner_employee_id)))
  ) then
    return jsonb_build_object('error','Für die Person ist am Zieltag eine Abwesenheit eingetragen.');
  end if;
  if other.id is null then
    update public.portal_work_shifts set work_day=destination,revision=revision+1 where id=original.id;
    return jsonb_build_object('changed',1);
  end if;
  update public.portal_work_shifts set work_day=other.work_day,starts_at=other.starts_at,
    ends_at=other.ends_at,label=other.label,revision=revision+1 where id=original.id;
  update public.portal_work_shifts set work_day=original.work_day,starts_at=original.starts_at,
    ends_at=original.ends_at,label=original.label,revision=revision+1 where id=other.id;
  return jsonb_build_object('changed',2);
exception when unique_violation then
  return jsonb_build_object('error','Eine der Schichten ist am Ziel bereits eingetragen.');
end;
$$;
revoke all on function public.portal_move_work_shift(uuid,integer,date,uuid,integer) from public, anon, authenticated;
grant execute on function public.portal_move_work_shift(uuid,integer,date,uuid,integer) to service_role;