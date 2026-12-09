create table public.portal_planner_account_links (
  planner_employee_id uuid primary key references public.portal_planning_people(id),
  employee_id uuid not null unique references public.pausemanager_employees(id)
);
alter table public.portal_planner_account_links enable row level security;
revoke all on public.portal_planner_account_links from public, anon, authenticated;
grant select,insert on public.portal_planner_account_links to service_role;

create function public.portal_canonical_employee_login(entered_name text)
returns text language sql stable security invoker set search_path=''
as $$
  select e.login
  from public.pausemanager_employees e
  where e.deleted_at is null and (
    lower(btrim(e.login))=lower(btrim(entered_name))
    or lower(btrim(e.display_name))=lower(btrim(entered_name))
  )
  order by (lower(btrim(e.login))=lower(btrim(entered_name))) desc,e.id
  limit 1
$$;
revoke all on function public.portal_canonical_employee_login(text) from public, anon, authenticated;
grant execute on function public.portal_canonical_employee_login(text) to service_role;

create function public.portal_workforce(
  portal_token text, operation text, person_id uuid default null,
  full_name text default null, new_password text default null, planner_id uuid default null
) returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  role_name text;
  clean_name text;
  result jsonb;
  moved integer;
begin
  role_name:=public.academy_portal_role(portal_token);
  if operation='directory' and role_name in ('employee','admin') then
    return jsonb_build_object('staff',(
      select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',coalesce(display_name,login)) order by coalesce(display_name,login)),'[]'::jsonb)
      from public.pausemanager_employees where deleted_at is null
    ));
  end if;
  if role_name is distinct from 'admin' then return null; end if;
  if operation in ('create','rename') then
    clean_name:=btrim(regexp_replace(coalesce(full_name,''),'[[:space:]]+',' ','g'));
    if char_length(clean_name)>120 or clean_name !~ '[[:alpha:]].* [[:alpha:]]' then
      return jsonb_build_object('error','Gib Vor- und Nachnamen an.');
    end if;
    lock table public.pausemanager_employees in share row exclusive mode;
    if exists(select 1 from public.pausemanager_employees e where e.deleted_at is null
       and (person_id is null or e.id<>person_id)
       and lower(clean_name) in (lower(btrim(e.login)),lower(btrim(e.display_name)))) then
      return jsonb_build_object('error','Dieser Name ist bereits einem anderen Konto zugeordnet.');
    end if;
    if operation='create' then
      result:=public.employee_portal_request(jsonb_build_object('action','admin_create','token',portal_token,'name',clean_name,'password',new_password));
      return result;
    end if;
    update public.pausemanager_employees set display_name=clean_name where id=person_id and deleted_at is null
      returning jsonb_build_object('name',display_name) into result;
    return coalesce(result,jsonb_build_object('error','Das Mitarbeiterkonto wurde nicht gefunden.'));
  elsif operation='link' then
    lock table public.portal_work_shifts in share row exclusive mode;
    if not exists(select 1 from public.pausemanager_employees where id=person_id and deleted_at is null)
      or not exists(select 1 from public.portal_planning_people where id=planner_id) then
      return jsonb_build_object('error','Wähle ein aktives Mitarbeiterkonto und eine Planungsperson.');
    end if;
    if exists(select 1 from public.portal_planner_account_links where employee_id=person_id or planner_employee_id=planner_id) then
      return jsonb_build_object('error','Eine der Personen ist bereits verknüpft.');
    end if;
    if exists(select 1 from public.portal_work_shifts p join public.portal_work_shifts e on e.work_day=p.work_day and e.employee_id=person_id
      where p.planner_employee_id=planner_id) then
      return jsonb_build_object('error','Beide Personen haben am selben Tag einen Eintrag. Gleiche die Einträge zuerst im Arbeitsplan ab.');
    end if;
    update public.portal_work_shifts set employee_id=person_id,planner_employee_id=null,revision=revision+1
      where planner_employee_id=planner_id;
    get diagnostics moved=row_count;
    insert into public.portal_planner_account_links(planner_employee_id,employee_id) values(planner_id,person_id);
    return jsonb_build_object('linked',true,'count',moved);
  elsif operation='list' then
    return jsonb_build_object(
      'staff',(select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',coalesce(e.display_name,e.login),
        'login',e.login,'linked',l.employee_id is not null) order by coalesce(e.display_name,e.login)),'[]'::jsonb)
        from public.pausemanager_employees e left join public.portal_planner_account_links l on l.employee_id=e.id
        where e.deleted_at is null),
      'planners',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name) order by p.name),'[]'::jsonb)
        from public.portal_planning_people p where not exists(
          select 1 from public.portal_planner_account_links l where l.planner_employee_id=p.id))
    );
  end if;
  return null;
end;
$$;
revoke all on function public.portal_workforce(text,text,uuid,text,text,uuid) from public, anon, authenticated;
grant execute on function public.portal_workforce(text,text,uuid,text,text,uuid) to service_role;

create function public.portal_check_planner_link()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
  if new.planner_employee_id is not null and exists(
    select 1 from public.portal_planner_account_links where planner_employee_id=new.planner_employee_id
  ) then
    raise exception 'Dieses Planungsprofil ist mit einem Mitarbeiterkonto verknüpft.' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger portal_check_planner_link before insert or update of planner_employee_id on public.portal_work_shifts
for each row execute function public.portal_check_planner_link();
revoke all on function public.portal_check_planner_link() from public, anon, authenticated;
grant execute on function public.portal_check_planner_link() to service_role;

create or replace function public.portal_commission(
  portal_token text, operation text, profile_name text default null,
  month_start date default null, booking_event_id text default null,
  booking_calendar_id text default null, verified_booked_at timestamptz default null
) returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  person uuid;
  scheduler text;
  role_name text;
  result jsonb;
  from_time timestamptz;
  until_time timestamptz;
begin
  role_name := public.academy_portal_role(portal_token);
  if role_name='employee' then
    select e.id,left(coalesce(nullif(btrim(e.display_name),''),e.login),120)
      into person,scheduler
    from employee_portal.credentials c join public.pausemanager_employees e on e.id=c.employee_id and e.deleted_at is null
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
    if person is null then return null; end if;
  elsif role_name is distinct from 'admin' or operation<>'list' then
    return null;
  end if;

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
        select b.employee_id,count(*)::int as total
        from public.portal_commission_bookings b
        where b.booked_at>=from_time and b.booked_at<until_time
          and (role_name='admin' or b.employee_id=person)
        group by b.employee_id
      ), hours as (
        select s.employee_id,
          sum(case when s.actual_start is not null and s.actual_end is not null then
            extract(epoch from (s.actual_end-s.actual_start))/60 +
            case when s.actual_end<s.actual_start then 1440 else 0 end else 0 end) as minutes,
          count(*) filter(where s.work_day<=(now() at time zone 'Europe/Berlin')::date
            and (s.actual_start is null or s.actual_end is null)) as incomplete
        from public.portal_work_shifts s
        where s.kind='shift' and s.employee_id is not null
          and s.work_day>=month_start and s.work_day<(month_start+interval '1 month')::date
          and (role_name='admin' or s.employee_id=person)
        group by s.employee_id
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'name',coalesce(nullif(btrim(e.display_name),''),e.login),'count',coalesce(c.total,0),
        'workedMinutes',coalesce(h.minutes,0),'missingActual',coalesce(h.incomplete,0)
      ) order by coalesce(c.total,0) desc,coalesce(e.display_name,e.login),e.id),'[]'::jsonb)
      from public.pausemanager_employees e
      left join counts c on c.employee_id=e.id
      left join hours h on h.employee_id=e.id
      where (role_name='admin' or e.id=person) and (e.deleted_at is null or c.total>0 or h.minutes>0)
    ));
  end if;
  return null;
end;
$$;
revoke all on function public.portal_commission(text,text,text,date,text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.portal_commission(text,text,text,date,text,text,timestamptz) to service_role;

create or replace function public.portal_confirmation_signatures(portal_token text, new_signature text default null)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare person uuid;
begin
  select e.id into person from employee_portal.credentials c
    join public.pausemanager_employees e on e.id=c.employee_id and e.deleted_at is null
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if person is null then return null; end if;
  if new_signature is not null then
    insert into public.portal_email_signatures(employee_id,signature) values(person,btrim(new_signature))
    on conflict(employee_id) do update set signature=excluded.signature;
  end if;
  return jsonb_build_object(
    'self',(select jsonb_build_object('name',coalesce(e.display_name,e.login),'signature',s.signature)
      from public.pausemanager_employees e left join public.portal_email_signatures s on s.employee_id=e.id where e.id=person),
    'signatures',(select coalesce(jsonb_agg(jsonb_build_object('name',coalesce(e.display_name,e.login),'signature',s.signature)
      order by lower(coalesce(e.display_name,e.login)),e.id),'[]'::jsonb)
      from public.portal_email_signatures s join public.pausemanager_employees e on e.id=s.employee_id and e.deleted_at is null)
  );
end;
$$;
revoke all on function public.portal_confirmation_signatures(text,text) from public, anon, authenticated;
grant execute on function public.portal_confirmation_signatures(text,text) to service_role;
