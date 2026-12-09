create table public.portal_commission_profiles (
  employee_id uuid primary key references public.pausemanager_employees(id),
  name text not null check (char_length(btrim(name)) between 1 and 120)
);
create table public.portal_commission_bookings (
  event_id text primary key default replace(gen_random_uuid()::text,'-','') check (event_id ~ '^[a-f0-9]{32}$'),
  employee_id uuid not null references public.pausemanager_employees(id),
  scheduler_name text not null,
  calendar_id text not null check (char_length(calendar_id) between 1 and 400),
  reserved_at timestamptz not null default now(),
  booked_at timestamptz
);
create index portal_commission_bookings_booked on public.portal_commission_bookings(booked_at,employee_id) where booked_at is not null;
create index portal_commission_bookings_employee on public.portal_commission_bookings(employee_id,booked_at);
alter table public.portal_commission_profiles enable row level security;
alter table public.portal_commission_bookings enable row level security;
revoke all on public.portal_commission_profiles,public.portal_commission_bookings from public, anon, authenticated;
grant select,insert,update on public.portal_commission_profiles,public.portal_commission_bookings to service_role;

create function public.portal_commission(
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
    select e.id,left(coalesce(p.name,nullif(btrim(e.display_name),''),e.login),120)
      into person,scheduler
    from employee_portal.credentials c join public.pausemanager_employees e on e.id=c.employee_id and e.deleted_at is null
    left join public.portal_commission_profiles p on p.employee_id=e.id
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
    if person is null then return null; end if;
  elsif role_name is distinct from 'admin' or operation<>'list' then
    return null;
  end if;

  if operation='profile' then
    if profile_name is not null then
      insert into public.portal_commission_profiles(employee_id,name) values(person,btrim(profile_name))
      on conflict(employee_id) do update set name=excluded.name;
      scheduler:=btrim(profile_name);
    end if;
    return jsonb_build_object('name',scheduler);
  elsif operation='reserve' then
    insert into public.portal_commission_bookings as b(employee_id,scheduler_name,calendar_id)
      values(person,scheduler,booking_calendar_id)
      returning jsonb_build_object('id',b.event_id,'name',b.scheduler_name) into result;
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
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'name',coalesce(p.name,nullif(btrim(e.display_name),''),e.login),'count',coalesce(c.total,0)
      ) order by coalesce(c.total,0) desc,coalesce(p.name,e.display_name,e.login),e.id),'[]'::jsonb)
      from public.pausemanager_employees e
      left join public.portal_commission_profiles p on p.employee_id=e.id
      left join counts c on c.employee_id=e.id
      where (role_name='admin' or e.id=person) and (e.deleted_at is null or c.total>0)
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
    'self',(select jsonb_build_object('name',coalesce(p.name,e.display_name,e.login),'signature',s.signature)
      from public.pausemanager_employees e left join public.portal_email_signatures s on s.employee_id=e.id
      left join public.portal_commission_profiles p on p.employee_id=e.id where e.id=person),
    'signatures',(select coalesce(jsonb_agg(jsonb_build_object('name',coalesce(p.name,e.display_name,e.login),'signature',s.signature)
      order by lower(coalesce(p.name,e.display_name,e.login)),e.id),'[]'::jsonb)
      from public.portal_email_signatures s join public.pausemanager_employees e on e.id=s.employee_id and e.deleted_at is null
      left join public.portal_commission_profiles p on p.employee_id=e.id)
  );
end;
$$;
revoke all on function public.portal_confirmation_signatures(text,text) from public, anon, authenticated;
grant execute on function public.portal_confirmation_signatures(text,text) to service_role;
