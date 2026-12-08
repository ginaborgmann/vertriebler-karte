create function public.portal_change_selected_work_entries(
  selected_entries jsonb, target_monday date
) returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  expected integer;
  matched integer;
  source_monday date;
  last_day date;
  has_absence boolean;
  inactive_account boolean;
  affected integer;
begin
  if jsonb_typeof(selected_entries) is distinct from 'array' then
    return jsonb_build_object('error','Wähle die Einträge erneut aus.');
  end if;
  expected := jsonb_array_length(selected_entries);
  if expected not between 1 and 100 then
    return jsonb_build_object('error','Wähle zwischen 1 und 100 Einträge aus.');
  end if;

  -- Serialize edits while validating the selected revisions and the destination.
  lock table public.portal_work_shifts in share row exclusive mode;
  select count(*), date_trunc('week', min(s.work_day)::timestamp)::date,
         max(s.work_day), bool_or(s.kind <> 'shift'),
         bool_or(a.deleted_at is not null)
    into matched, source_monday, last_day, has_absence, inactive_account
  from public.portal_work_shifts s
  left join public.pausemanager_employees a on a.id=s.employee_id
  join (select distinct id,revision from jsonb_to_recordset(selected_entries) as x(id uuid,revision integer)) x
    on x.id=s.id and x.revision=s.revision;

  if matched <> expected then
    return jsonb_build_object('error','Mindestens ein Eintrag wurde inzwischen geändert oder gelöscht. Lade den Monat neu und wähle erneut.');
  end if;

  if target_monday is null then
    delete from public.portal_work_shifts s
    using jsonb_to_recordset(selected_entries) as x(id uuid,revision integer)
    where s.id=x.id and s.revision=x.revision;
  else
    if extract(isodow from target_monday) <> 1 or target_monday=source_monday or last_day>source_monday+6 then
      return jsonb_build_object('error','Markiere Schichten aus einer Woche und wähle eine andere Zielwoche.');
    end if;
    if has_absence or inactive_account then
      return jsonb_build_object('error','Nur geplante Schichten aktiver Teammitglieder können kopiert werden.');
    end if;
    if exists (
      select 1
      from public.portal_work_shifts s
      join jsonb_to_recordset(selected_entries) as x(id uuid,revision integer) on x.id=s.id
      join public.portal_work_shifts t on t.work_day=target_monday+(s.work_day-source_monday)
        and (t.employee_id=s.employee_id or t.planner_employee_id=s.planner_employee_id)
    ) then
      return jsonb_build_object('error','In der Zielwoche ist mindestens ein ausgewählter Personentag bereits belegt. Es wurde nichts kopiert.');
    end if;
    insert into public.portal_work_shifts(employee_id,planner_employee_id,work_day,starts_at,ends_at,kind,label)
    select s.employee_id,s.planner_employee_id,target_monday+(s.work_day-source_monday),
           s.starts_at,s.ends_at,s.kind,s.label
    from public.portal_work_shifts s
    join jsonb_to_recordset(selected_entries) as x(id uuid,revision integer) on x.id=s.id;
  end if;
  get diagnostics affected=row_count;
  return jsonb_build_object('count',affected);
end;
$$;
revoke all on function public.portal_change_selected_work_entries(jsonb,date) from public, anon, authenticated;
grant execute on function public.portal_change_selected_work_entries(jsonb,date) to service_role;
