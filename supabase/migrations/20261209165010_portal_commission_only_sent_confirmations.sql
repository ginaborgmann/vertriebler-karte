CREATE OR REPLACE FUNCTION public.portal_commission(portal_token text, operation text, profile_name text DEFAULT NULL::text, month_start date DEFAULT NULL::date, booking_event_id text DEFAULT NULL::text, booking_calendar_id text DEFAULT NULL::text, verified_booked_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  person uuid;
  scheduler text;
  result jsonb;
begin
  if public.portal_is_team_session(portal_token) then return null; end if;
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
    return jsonb_build_object('name',scheduler,'rows',(
      with counts as (
        select person as employee_id,
          count(*)::int as total,
          count(*) filter(where completed)::int as completed
        from (
          select a.status='Stattgefunden' as completed from public.portal_appointments a
            where a.employee_id=person and a.confirmed_at is not null
              and a.booked_day>=month_start and a.booked_day<(month_start+interval '1 month')::date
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
