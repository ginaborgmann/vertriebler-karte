create table public.portal_appointment_tracker_visibility (
  employee_id uuid primary key references public.pausemanager_employees(id),
  visible boolean not null default true
);
alter table public.portal_appointment_tracker_visibility enable row level security;
revoke all on public.portal_appointment_tracker_visibility from public, anon, authenticated;
grant select,insert,update on public.portal_appointment_tracker_visibility to service_role;
insert into public.portal_appointment_tracker_visibility(employee_id,visible)
  select e.id,false from public.pausemanager_employees e
  where e.deleted_at is null and lower(btrim(coalesce(e.display_name,e.login))) in ('dummy','dummi','olga baun')
  on conflict(employee_id) do nothing;

create function public.portal_appointment_tracker(portal_token text, visibility jsonb default null)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  credential employee_portal.credentials%rowtype;
  admin boolean;
  booked date := (now() at time zone 'Europe/Berlin')::date;
  monday date := date_trunc('week',booked)::date;
  first_month date := date_trunc('month',booked)::date;
  first_year date := date_trunc('year',booked)::date;
  changed_employee uuid;
begin
  select * into credential from employee_portal.credentials c
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if not found then return null; end if;
  admin := credential.employee_id is null;
  if not admin and not exists(select 1 from public.pausemanager_employees where id=credential.employee_id and deleted_at is null)
  then return null; end if;

  if visibility is not null then
    if not admin then return null; end if;
    changed_employee := (visibility->>'id')::uuid;
    if jsonb_typeof(visibility->'visible') is distinct from 'boolean' or
      not exists(select 1 from public.pausemanager_employees where id=changed_employee and deleted_at is null)
    then return jsonb_build_object('error','Dieses aktive Mitarbeiterkonto wurde nicht gefunden.'); end if;
    insert into public.portal_appointment_tracker_visibility(employee_id,visible)
      values(changed_employee,(visibility->>'visible')::boolean)
      on conflict(employee_id) do update set visible=excluded.visible;
    return jsonb_build_object('saved',true);
  end if;

  return (
    with scoped as materialized (
      select a.employee_id, btrim(regexp_replace(a.adviser,'[[:space:]]+',' ','g')) as adviser,
        a.booked_day,a.status
      from public.portal_appointments a
      where a.booked_day between least(monday,first_year) and booked
        and (admin or a.employee_id=credential.employee_id)
    ), periods as (
      select grouped.kind,grouped.key,max(grouped.name) as name,period.key as period,
        jsonb_build_object(
          'all',count(*),
          'held',count(*) filter(where a.status='Stattgefunden'),
          'missed',count(*) filter(where a.status in ('Abgesagt','Nicht erschienen'))
        ) as counts
      from scoped a
      cross join lateral (values
        ('total','',''),
        ('scheduler',a.employee_id::text,''),
        ('adviser',lower(a.adviser),a.adviser)
      ) grouped(kind,key,name)
      cross join lateral (values ('day',booked),('week',monday),('month',first_month),('year',first_year)) period(key,start_day)
      where a.booked_day>=period.start_day
      group by grouped.kind,grouped.key,period.key
    ), rollup as (
      select kind,key,max(name) as name,jsonb_object_agg(period,counts) as stats
      from periods group by kind,key
    )
    select jsonb_build_object(
      'day',booked,
      'showYear',booked>=date '2027-01-01',
      'totals',coalesce((select stats from rollup where kind='total'),'{}'::jsonb),
      'staff',(
        select coalesce(jsonb_agg(jsonb_build_object(
          'name',coalesce(nullif(btrim(e.display_name),''),e.login),'stats',coalesce(r.stats,'{}'::jsonb)
        ) order by coalesce((r.stats->'day'->>'all')::int,0) desc,e.display_name,e.id),'[]'::jsonb)
        from public.pausemanager_employees e
        left join rollup r on r.kind='scheduler' and r.key=e.id::text
        left join public.portal_appointment_tracker_visibility v on v.employee_id=e.id
        where (admin or e.id=credential.employee_id)
          and (e.deleted_at is null or r.key is not null)
          and (not admin or coalesce(v.visible,true))
      ),
      'advisers',(
        select coalesce(jsonb_agg(jsonb_build_object('name',name,'stats',stats)
          order by coalesce((stats->'day'->>'all')::int,0) desc,name),'[]'::jsonb)
        from rollup where kind='adviser' and key<>''
      ),
      'settings',case when admin then (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id',e.id,'name',coalesce(nullif(btrim(e.display_name),''),e.login),'visible',coalesce(v.visible,true)
        ) order by e.display_name,e.id),'[]'::jsonb)
        from public.pausemanager_employees e left join public.portal_appointment_tracker_visibility v on v.employee_id=e.id
        where e.deleted_at is null
      ) else '[]'::jsonb end
    )
  );
exception when invalid_text_representation then
  return jsonb_build_object('error','Ungültiges Mitarbeiterkonto.');
end;
$$;
revoke all on function public.portal_appointment_tracker(text,jsonb) from public, anon, authenticated;
grant execute on function public.portal_appointment_tracker(text,jsonb) to service_role;
