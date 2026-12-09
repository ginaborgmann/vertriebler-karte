create or replace function public.portal_appointment_list(
  portal_token text, op text, arguments jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  credential employee_portal.credentials%rowtype;
  admin boolean;
  person uuid;
  person_name text;
  row_data public.portal_appointments%rowtype;
  body jsonb:=coalesce(arguments,'{}'::jsonb);
  item text:=body->>'id';
  kind text:=body->>'source';
  month_start date;
  start_day date;
  appointment_start time;
  booked date:=(now() at time zone 'Europe/Berlin')::date;
  next_status text;
  page_offset integer;
  week_start date:=date_trunc('week',booked)::date;
  month_tracker date:=date_trunc('month',booked)::date;
  year_start date:=date_trunc('year',booked)::date;
  show_year boolean:=booked>=date '2027-01-01';
begin
  select * into credential from employee_portal.credentials c
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if not found then return null; end if;
  admin:=credential.employee_id is null;
  if not admin and not exists(select 1 from public.pausemanager_employees where id=credential.employee_id and deleted_at is null) then return null; end if;
  if op='tracker' then
    return (
      with tallies as (
        select a.employee_id, max(a.scheduler) as historical_name,
          count(*) filter(where a.booked_day=booked) as day,
          count(*) filter(where a.booked_day>=week_start and a.booked_day<week_start+7) as week,
          count(*) filter(where a.booked_day>=month_tracker and a.booked_day<(month_tracker+interval '1 month')::date) as month,
          count(*) filter(where show_year and a.booked_day>=year_start and a.booked_day<(year_start+interval '1 year')::date) as year
        from public.portal_appointments a
        where a.booked_day between least(week_start,month_tracker,case when show_year then year_start else booked end) and booked
          and (admin or a.employee_id=credential.employee_id)
        group by a.employee_id
      )
      select jsonb_build_object(
        'day',booked,
        'showYear',show_year,
        'rows',coalesce(jsonb_agg(jsonb_build_object(
          'name',coalesce(nullif(btrim(e.display_name),''),t.historical_name,e.login),
          'day',coalesce(t.day,0),'week',coalesce(t.week,0),'month',coalesce(t.month,0),
          'year',case when show_year then coalesce(t.year,0) end
        ) order by coalesce(t.day,0) desc,coalesce(e.display_name,t.historical_name,e.login),e.id),'[]'::jsonb),
        'totals',jsonb_build_object(
          'day',coalesce(sum(t.day),0),'week',coalesce(sum(t.week),0),'month',coalesce(sum(t.month),0),
          'year',case when show_year then coalesce(sum(t.year),0) end
        )
      )
      from public.pausemanager_employees e left join tallies t on t.employee_id=e.id
      where (admin or e.id=credential.employee_id) and (e.deleted_at is null or t.employee_id is not null)
    );
  end if;
  if op='backup_queue' then
    return jsonb_build_object('rows',(
      select coalesce(jsonb_agg(to_jsonb(a) order by a.booked_day,a.id),'[]')
      from (select * from public.portal_appointments
        where sheet_revision<revision and (admin or employee_id=credential.employee_id)
        order by booked_day,id limit 20) a
    ));
  end if;
  if op='list' then
    month_start:=(body->>'month')::date;
    page_offset:=coalesce((body->>'offset')::integer,0);
    return (
      with scoped as materialized (
        select a.* from public.portal_appointments a
        where a.booked_day>=month_start and a.booked_day<(month_start+interval '1 month')::date
          and (admin or a.employee_id=credential.employee_id)
      )
      select jsonb_build_object('admin',admin,
        'total',(select count(*) from scoped),
        'completed',(select count(*) from scoped where status='Stattgefunden'),
        'open',(select count(*) from scoped where status in ('Offen','Bestätigt','Verschoben')),
        'staff',case when admin then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',display_name) order by display_name),'[]')
          from public.pausemanager_employees where deleted_at is null) else '[]'::jsonb end,
        'rows',(select coalesce(jsonb_agg(to_jsonb(a) order by a.booked_day desc,a.id),'[]')
          from (select * from scoped order by booked_day desc,id limit 100 offset page_offset) a))
    );
  end if;
  if coalesce(item,'') !~ '^[0-9a-f]{32}$' then return jsonb_build_object('error','Ungültiger Termin.'); end if;
  select a.* into row_data from public.portal_appointments a where a.id=item for update;
  if op='save' then
    if kind not in ('calendar','confirmation','manual') or kind is null or (admin and kind<>'manual') then return null; end if;
    person:=credential.employee_id;
    if admin then person:=(body->>'employeeId')::uuid; end if;
    -- The calendar reservation already has the authenticated booker's stable ID.
    if kind='calendar' then
      if not exists(select 1 from public.portal_commission_bookings b where b.event_id=item and b.employee_id=person) then return null; end if;
    elsif kind='confirmation' and row_data.id is null then
      select b.employee_id into person from public.portal_commission_bookings b where b.event_id=item;
      person:=coalesce(person,credential.employee_id);
    end if;
    if row_data.id is not null then
      if row_data.employee_id<>person and not admin and kind<>'confirmation' then return null; end if;
      if kind='confirmation' and row_data.employee_id<>credential.employee_id and not exists(
        select 1 from public.portal_commission_bookings b where b.event_id=item and b.employee_id=row_data.employee_id
      ) then return null; end if;
      return jsonb_build_object('saved',true);
    end if;
    select coalesce(nullif(btrim(e.display_name),''),e.login) into person_name
      from public.pausemanager_employees e where e.id=person and e.deleted_at is null;
    if person_name is null then return jsonb_build_object('error','Wähle ein aktives Mitarbeiterkonto.'); end if;
    start_day:=(body->>'day')::date;
    appointment_start:=(body->>'time')::time;
    if start_day is null or start_day<date '2000-01-01' or start_day>date '2100-12-31' or appointment_start is null
       or char_length(coalesce(btrim(body->>'customer'),'')) not between 2 and 120
       or char_length(coalesce(btrim(body->>'adviser'),'')) not between 2 and 120
       or coalesce(body->>'postal','') !~ '^[0-9]{5}$'
       or coalesce(body->>'lead','') not in ('Website','DAA','Wattfox','Betterbusiness','Interlead','Leadnodes','Aroundhome','Sonstige')
       or char_length(coalesce(body->>'email',''))>400 or char_length(coalesce(body->>'phone',''))>60
       or char_length(coalesce(body->>'note',''))>1000
    then return jsonb_build_object('error','Prüfe Name, Berater, PLZ, Leadquelle, Datum und Uhrzeit.'); end if;
    insert into public.portal_appointments(id,employee_id,scheduler,adviser,customer,postal,email,phone,lead_source,booked_day,appointment_day,appointment_time,note,source)
      values(item,person,person_name,btrim(body->>'adviser'),btrim(body->>'customer'),body->>'postal',coalesce(body->>'email',''),
        coalesce(body->>'phone',''),body->>'lead',booked,start_day,appointment_start,coalesce(body->>'note',''),kind)
      on conflict(id) do nothing;
    if not found then
      if not exists(select 1 from public.portal_appointments a where a.id=item and a.employee_id=person) then return null; end if;
    end if;
    return jsonb_build_object('saved',true);
  end if;
  if row_data.id is null then return null; end if;
  if op='confirm' then
    if admin or (row_data.employee_id<>credential.employee_id and not exists(
      select 1 from public.portal_commission_bookings b where b.event_id=item and b.employee_id=row_data.employee_id
    )) then return null; end if;
    if char_length(coalesce(body->>'email','')) not between 3 and 400 then return jsonb_build_object('error','Ungültige Kunden-E-Mail.'); end if;
    if row_data.confirmed_at is not null and row_data.email=body->>'email' then return jsonb_build_object('saved',true); end if;
    update public.portal_appointments set confirmed_at=coalesce(confirmed_at,now()),
      email=body->>'email', revision=revision+1 where id=item;
    return jsonb_build_object('saved',true);
  end if;
  if not admin and row_data.employee_id<>credential.employee_id then return null; end if;
  if op='get' then return to_jsonb(row_data); end if;
  if op='status' then
    if not admin then return null; end if;
    next_status:=body->>'status';
    if next_status is null or next_status not in ('Offen','Bestätigt','Stattgefunden','Abgesagt','Verschoben','Nicht erschienen') then
      return jsonb_build_object('error','Ungültiger Status.');
    end if;
    if row_data.revision is distinct from (body->>'revision')::integer then
      return jsonb_build_object('error','Dieser Termin wurde inzwischen aktualisiert. Lade die Liste neu.');
    end if;
    update public.portal_appointments a set status=next_status,revision=revision+1 where a.id=item returning * into row_data;
    return to_jsonb(row_data);
  elsif op='sheet' then
    if (body->>'revision')::integer not between 1 and row_data.revision then return jsonb_build_object('error','Ungültige Tabellenrevision.'); end if;
    update public.portal_appointments set sheet_revision=greatest(sheet_revision,(body->>'revision')::integer) where id=item;
    return jsonb_build_object('saved',true);
  end if;
  return null;
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
  return jsonb_build_object('error','Prüfe die eingegebenen Termindaten.');
end;
$$;
revoke all on function public.portal_appointment_list(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.portal_appointment_list(text,text,jsonb) to service_role;
