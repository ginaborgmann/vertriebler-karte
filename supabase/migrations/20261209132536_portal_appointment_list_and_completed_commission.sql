create table public.portal_appointments (
  id text primary key check(id ~ '^[0-9a-f]{32}$'),
  employee_id uuid not null references public.pausemanager_employees(id),
  scheduler text not null,
  adviser text not null,
  customer text not null,
  postal text not null check(postal ~ '^[0-9]{5}$'),
  email text not null default '',
  phone text not null default '',
  lead_source text not null check(lead_source in ('Website','DAA','Wattfox','Betterbusiness','Interlead','Leadnodes','Aroundhome','Sonstige')),
  booked_day date not null,
  appointment_day date not null,
  appointment_time time not null,
  note text not null default '',
  status text not null default 'Offen' check(status in ('Offen','Bestätigt','Stattgefunden','Abgesagt','Verschoben','Nicht erschienen')),
  source text not null check(source in ('calendar','confirmation','manual')),
  confirmed_at timestamptz,
  revision integer not null default 1,
  sheet_revision integer not null default 0
);
create index portal_appointments_employee_booked on public.portal_appointments(employee_id,booked_day desc,id);
create index portal_appointments_booked on public.portal_appointments(booked_day desc,id);
alter table public.portal_appointments enable row level security;
revoke all on public.portal_appointments from public, anon, authenticated;
grant select,insert,update on public.portal_appointments to service_role;

create function public.portal_appointment_list(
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
begin
  select * into credential from employee_portal.credentials c
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if not found then return null; end if;
  admin:=credential.employee_id is null;
  if not admin and not exists(select 1 from public.pausemanager_employees where id=credential.employee_id and deleted_at is null) then return null; end if;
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

CREATE OR REPLACE FUNCTION public.portal_commission(portal_token text, operation text, profile_name text DEFAULT NULL::text, month_start date DEFAULT NULL::date, booking_event_id text DEFAULT NULL::text, booking_calendar_id text DEFAULT NULL::text, verified_booked_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  person uuid;
  scheduler text;
  result jsonb;
  from_time timestamptz;
  until_time timestamptz;
begin
  select e.id,left(coalesce(nullif(btrim(e.display_name),''),e.login),120)
    into person,scheduler
    from employee_portal.credentials c join public.pausemanager_employees e on e.id=c.employee_id and e.deleted_at is null
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if person is null then return null; end if;

  if operation='profile' then
    return jsonb_build_object('name',scheduler,'employeeId',person);
  elsif operation='reserve' then
    insert into public.portal_commission_bookings as b(employee_id,scheduler_name,calendar_id)
      values(person,scheduler,booking_calendar_id)
      returning jsonb_build_object('id',b.event_id,'name',b.scheduler_name,'employeeId',person) into result;
    return result;
  elsif operation='lookup' then
    select jsonb_build_object('calendarId',b.calendar_id,'name',b.scheduler_name,'recorded',b.booked_at is not null)
      into result from public.portal_commission_bookings b
      where b.event_id=booking_event_id and b.employee_id=person;
    return coalesce(result,jsonb_build_object('missing',true));
  elsif operation='record' then
    update public.portal_commission_bookings b set booked_at=coalesce(b.booked_at,verified_booked_at)
      where b.event_id=booking_event_id and b.employee_id=person
      and (b.booked_at is not null or verified_booked_at between b.reserved_at-interval '1 minute' and now()+interval '1 minute')
      returning jsonb_build_object('recorded',true) into result;
    return coalesce(result,jsonb_build_object('recorded',false));
  elsif operation='list' then
    from_time:=month_start::timestamp at time zone 'Europe/Berlin';
    until_time:=(month_start+interval '1 month') at time zone 'Europe/Berlin';
    return jsonb_build_object('name',scheduler,'rows',(
      with counts as (
        select person as employee_id,
          count(*)::int as total,
          count(*) filter(where completed)::int as completed
        from (
          select a.status='Stattgefunden' as completed from public.portal_appointments a
            where a.employee_id=person and a.booked_day>=month_start and a.booked_day<(month_start+interval '1 month')::date
          union all
          select false from public.portal_commission_bookings b
            where b.employee_id=person and b.booked_at>=from_time and b.booked_at<until_time
              and not exists(select 1 from public.portal_appointments a where a.id=b.event_id)
        ) bookings
      ), hours as (
        select s.employee_id,
          sum(case when s.actual_start is not null and s.actual_end is not null then
            extract(epoch from (s.actual_end-s.actual_start))/60 +
            case when s.actual_end<s.actual_start then 1440 else 0 end else 0 end) as minutes,
          count(*) filter(where s.work_day<=(now() at time zone 'Europe/Berlin')::date
            and (s.actual_start is null or s.actual_end is null)) as incomplete
        from public.portal_work_shifts s
        where s.kind='shift'
          and s.work_day>=month_start and s.work_day<(month_start+interval '1 month')::date
          and s.employee_id=person
        group by s.employee_id
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'name',coalesce(nullif(btrim(e.display_name),''),e.login),'count',coalesce(c.total,0),
        'completed',coalesce(c.completed,0),'workedMinutes',coalesce(h.minutes,0),'missingActual',coalesce(h.incomplete,0)
      ) order by coalesce(c.total,0) desc,coalesce(e.display_name,e.login),e.id),'[]'::jsonb)
      from public.pausemanager_employees e
      left join counts c on c.employee_id=e.id
      left join hours h on h.employee_id=e.id
      where e.id=person and e.deleted_at is null
    ));
  end if;
  return null;
end;
$function$;
