create table employee_portal.team_gate (
  employee_id uuid primary key references public.pausemanager_employees(id),
  password_hash text
);
revoke all on employee_portal.team_gate from public, anon, authenticated;
insert into public.pausemanager_employees(login,display_name,pin_hash)
  values('mse-shared-team','Gina Portal',extensions.crypt(encode(extensions.gen_random_bytes(24),'hex'),extensions.gen_salt('bf',12)))
  on conflict(login) do nothing;
insert into employee_portal.team_gate(employee_id)
  select id from public.pausemanager_employees where login='mse-shared-team' and deleted_at is null
  on conflict(employee_id) do nothing;

create function public.portal_is_team_session(portal_token text)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select 1 from employee_portal.credentials c join employee_portal.team_gate g on g.employee_id=c.employee_id
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now())
$$;
revoke all on function public.portal_is_team_session(text) from public,anon,authenticated;
grant execute on function public.portal_is_team_session(text) to service_role;

create function public.portal_team_login(team_name text, attempt text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  tries int;
  gate employee_portal.team_gate%rowtype;
  stamp timestamptz:=now();
  morning timestamp;
  next_token text;
begin
  if lower(btrim(team_name)) is distinct from 'gina portal' or octet_length(coalesce(attempt,'')) not between 1 and 72 then
    return jsonb_build_object('error','Name oder Passwort stimmt nicht.');
  end if;
  insert into employee_portal.attempts as a(scope,used,expires_at) values('shared-team-access',1,stamp+interval '15 minutes')
    on conflict(scope) do update set used=case when a.expires_at<=stamp then 1 else a.used+1 end,
      expires_at=case when a.expires_at<=stamp then excluded.expires_at else a.expires_at end
    returning used into tries;
  if tries>8 then return jsonb_build_object('error','Zu viele Versuche. Bitte warte 15 Minuten.'); end if;
  select g.* into gate from employee_portal.team_gate g join public.pausemanager_employees e on e.id=g.employee_id
    where e.deleted_at is null and e.login='mse-shared-team';
  if gate.password_hash is null or extensions.crypt(attempt,gate.password_hash) is distinct from gate.password_hash then
    return jsonb_build_object('error','Name oder Passwort stimmt nicht.');
  end if;
  delete from employee_portal.attempts where scope='shared-team-access';
  morning:=date_trunc('day',stamp at time zone 'Europe/Berlin')+interval '4 hours';
  if (stamp at time zone 'Europe/Berlin')>=morning then morning:=morning+interval '1 day'; end if;
  next_token:=encode(extensions.gen_random_bytes(32),'hex');
  insert into employee_portal.credentials(token_hash,employee_id,expires_at)
    values(extensions.digest(next_token,'sha256'),gate.employee_id,morning at time zone 'Europe/Berlin');
  return jsonb_build_object('token',next_token);
end;
$$;
revoke all on function public.portal_team_login(text,text) from public,anon,authenticated;
grant execute on function public.portal_team_login(text,text) to service_role;

do $patch$
declare source text:=pg_get_functiondef('public.employee_portal_request(jsonb)'::regprocedure);
begin
  if position('  if action=''logout'' then' in source)=0 then raise exception 'Portal scope guard insertion failed'; end if;
  source:=replace(source,'from public.pausemanager_employees e where e.deleted_at is null','from public.pausemanager_employees e where e.deleted_at is null and e.login<>''mse-shared-team''');
  execute replace(source,'  if action=''logout'' then',
$guard$  if action <> 'logout' and public.portal_is_team_session(session_token) then
    return jsonb_build_object('error','Melde dich für das Pausentool mit deinem persönlichen Mitarbeiterkonto an.','unauthorized',true);
  end if;
  if action='logout' then$guard$);
end;
$patch$;

create function public.portal_shared_commission(portal_token text,op text,employee uuid,
  calendar_id text default null, event_id text default null, verified_at timestamptz default null)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  full_name text;
  result jsonb;
begin
  if not public.portal_is_team_session(portal_token) then return null; end if;
  select e.display_name into full_name from public.pausemanager_employees e
    where e.id=employee and e.deleted_at is null and e.login<>'mse-shared-team';
  if full_name is null then return null; end if;
  if op='profile' then return jsonb_build_object('employeeId',employee,'name',full_name); end if;
  if op='reserve' then
    insert into public.portal_commission_bookings as b(employee_id,scheduler_name,calendar_id)
      values(employee,full_name,portal_shared_commission.calendar_id)
      returning jsonb_build_object('id',b.event_id,'employeeId',b.employee_id,'name',b.scheduler_name) into result;
    return result;
  end if;
  if op='lookup' then
    select jsonb_build_object('calendarId',b.calendar_id,'name',b.scheduler_name,'recorded',b.booked_at is not null)
    into result from public.portal_commission_bookings b where b.event_id=portal_shared_commission.event_id and b.employee_id=employee;
    return coalesce(result,jsonb_build_object('missing',true));
  end if;
  if op='record' then
    update public.portal_commission_bookings b set booked_at=coalesce(b.booked_at,verified_at)
      where b.event_id=portal_shared_commission.event_id and b.employee_id=employee
      and (b.booked_at is not null or verified_at between b.reserved_at-interval '1 minute' and now()+interval '1 minute')
      returning jsonb_build_object('recorded',true) into result;
    return coalesce(result,jsonb_build_object('recorded',false));
  end if;
  return null;
end;
$$;
revoke all on function public.portal_shared_commission(text,text,uuid,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.portal_shared_commission(text,text,uuid,text,text,timestamptz) to service_role;

create or replace function public.portal_appointment_list(
  portal_token text, op text, arguments jsonb default '{}'::jsonb
) returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  credential employee_portal.credentials%rowtype;
  admin boolean;
  shared boolean;
  search_text text:=coalesce(btrim(arguments->>'search'),'');
  status_filter text:=coalesce(arguments->>'status','');
  lead_filter text:=coalesce(arguments->>'lead','');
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
  shared:=public.portal_is_team_session(portal_token);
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
        where sheet_revision<revision and (admin or shared or employee_id=credential.employee_id)
        order by booked_day,id limit 20) a
    ));
  end if;
  if op='list' then
    month_start:=nullif(body->>'month','')::date;
    page_offset:=coalesce((body->>'offset')::integer,0);
    return (
      with scoped as materialized (
        select a.* from public.portal_appointments a
        where (month_start is null or a.booked_day>=month_start and a.booked_day<(month_start+interval '1 month')::date)
          and (admin or shared or a.employee_id=credential.employee_id)
          and (status_filter='' or a.status=status_filter)
          and (lead_filter='' or a.lead_source=lead_filter)
          and (search_text='' or position(lower(search_text) in lower(concat_ws(' ',a.customer,a.postal,a.email,a.phone,a.adviser,a.scheduler)))>0
            or (regexp_replace(search_text,'[^0-9]','','g')<>'' and search_text ~ '^[+()0-9 ./-]+$'
            and position(regexp_replace(search_text,'[^0-9]','','g') in regexp_replace(a.phone,'[^0-9]','','g'))>0))
      )
      select jsonb_build_object('admin',admin,'shared',shared,
        'total',(select count(*) from scoped),
        'completed',(select count(*) from scoped where status='Stattgefunden'),
        'open',(select count(*) from scoped where status in ('Offen','Bestätigt','Verschoben')),
        'staff',case when admin or shared then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',display_name) order by display_name),'[]')
          from public.pausemanager_employees where deleted_at is null and login<>'mse-shared-team') else '[]'::jsonb end,
        'rows',(select coalesce(jsonb_agg(to_jsonb(a) order by a.booked_day desc,a.id),'[]')
          from (select * from scoped order by booked_day desc,id limit 100 offset page_offset) a))
    );
  end if;
  if coalesce(item,'') !~ '^[0-9a-f]{32}$' then return jsonb_build_object('error','Ungültiger Termin.'); end if;
  select a.* into row_data from public.portal_appointments a where a.id=item for update;
  if op='save' then
    if kind not in ('calendar','confirmation','manual') or kind is null or (admin and kind<>'manual') then return null; end if;
    person:=credential.employee_id;
    if admin or shared then person:=(body->>'employeeId')::uuid; end if;
    -- The calendar reservation already has the authenticated booker's stable ID.
    if kind='calendar' then
      if shared then select b.employee_id into person from public.portal_commission_bookings b where b.event_id=item; end if;
      if not exists(select 1 from public.portal_commission_bookings b where b.event_id=item and b.employee_id=person) then return null; end if;
    elsif kind='confirmation' and row_data.id is null then
      select b.employee_id into person from public.portal_commission_bookings b where b.event_id=item;
      person:=coalesce(person,case when shared then (body->>'employeeId')::uuid else credential.employee_id end);
    end if;
    if row_data.id is not null then
      if row_data.employee_id<>person and not admin and kind<>'confirmation' and not shared then return null; end if;
      if kind='confirmation' and row_data.employee_id<>credential.employee_id and not shared and not exists(
        select 1 from public.portal_commission_bookings b where b.event_id=item and b.employee_id=row_data.employee_id
      ) then return null; end if;
      return jsonb_build_object('saved',true);
    end if;
    select coalesce(nullif(btrim(e.display_name),''),e.login) into person_name
      from public.pausemanager_employees e where e.id=person and e.deleted_at is null and e.login<>'mse-shared-team';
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
    if admin or (row_data.employee_id<>credential.employee_id and not shared and not exists(
      select 1 from public.portal_commission_bookings b where b.event_id=item and b.employee_id=row_data.employee_id
    )) then return null; end if;
    if char_length(coalesce(body->>'email','')) not between 3 and 400 then return jsonb_build_object('error','Ungültige Kunden-E-Mail.'); end if;
    if row_data.confirmed_at is not null and row_data.email=body->>'email' then return jsonb_build_object('saved',true); end if;
    update public.portal_appointments set confirmed_at=coalesce(confirmed_at,now()),
      email=body->>'email', revision=revision+1 where id=item;
    return jsonb_build_object('saved',true);
  end if;
  if not admin and not shared and row_data.employee_id<>credential.employee_id then return null; end if;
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

create or replace function public.portal_appointment_tracker(portal_token text, visibility jsonb default null)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  credential employee_portal.credentials%rowtype;
  admin boolean;
  shared boolean;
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
  shared := public.portal_is_team_session(portal_token);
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
        and (admin or shared or a.employee_id=credential.employee_id)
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
        where (admin or shared or e.id=credential.employee_id) and e.login<>'mse-shared-team'
          and (e.deleted_at is null or r.key is not null)
          and (not (admin or shared) or coalesce(v.visible,true))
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
        where e.deleted_at is null and e.login<>'mse-shared-team'
      ) else '[]'::jsonb end
    )
  );
exception when invalid_text_representation then
  return jsonb_build_object('error','Ungültiges Mitarbeiterkonto.');
end;
$$;
revoke all on function public.portal_appointment_tracker(text,jsonb) from public, anon, authenticated;
grant execute on function public.portal_appointment_tracker(text,jsonb) to service_role;

create table public.portal_feedback_links (
  id uuid primary key default gen_random_uuid(),
  adviser text not null,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create table public.portal_feedback_reports (
  id uuid primary key default gen_random_uuid(),
  link_id uuid not null references public.portal_feedback_links(id),
  adviser text not null,
  customer text not null,
  postal text not null default '',
  appointment_day date,
  reason text not null,
  note text not null default '',
  received_at timestamptz not null default now(),
  reviewed_at timestamptz,
  appointment_id text references public.portal_appointments(id),
  outcome text
);
create index portal_feedback_inbox on public.portal_feedback_reports(received_at desc) where reviewed_at is null;
create index portal_feedback_by_link on public.portal_feedback_reports(link_id,received_at);
create table public.portal_feedback_reviewers (
  employee_id uuid primary key references public.pausemanager_employees(id)
);
insert into public.portal_feedback_reviewers(employee_id)
  select id from public.pausemanager_employees where deleted_at is null and lower(btrim(display_name))='olga baun'
  on conflict do nothing;
alter table public.portal_feedback_links enable row level security;
alter table public.portal_feedback_reports enable row level security;
alter table public.portal_feedback_reviewers enable row level security;
revoke all on public.portal_feedback_links,public.portal_feedback_reports,public.portal_feedback_reviewers from public,anon,authenticated;
grant select,insert,update on public.portal_feedback_links,public.portal_feedback_reports to service_role;
grant select on public.portal_feedback_reviewers to service_role;

create function public.portal_feedback_submit(link_token text, payload jsonb)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  link public.portal_feedback_links%rowtype;
  who text:=btrim(coalesce(payload->>'customer',''));
  postal text:=btrim(coalesce(payload->>'postal',''));
  reason text:=payload->>'reason';
  note text:=btrim(coalesce(payload->>'note',''));
  requested uuid:=(payload->>'id')::uuid;
begin
  if coalesce(link_token,'') !~ '^[a-f0-9]{64}$' or requested is null then return null; end if;
  select l.* into link from public.portal_feedback_links l where l.token_hash=extensions.digest(link_token,'sha256')
    and l.revoked_at is null for update;
  if link.id is null then return null; end if;
  if exists(select 1 from public.portal_feedback_reports r where r.id=requested and r.link_id=link.id) then
    return jsonb_build_object('submitted',true);
  end if;
  if char_length(who) not between 2 and 120 or coalesce(reason,'') not in ('Abgesagt','Nicht erschienen','Verschoben','Sonstiges')
    or (postal<>'' and postal !~ '^[0-9]{5}$') or char_length(note)>1000 then
    return jsonb_build_object('error','Prüfe bitte Kundenname, PLZ, Grund und Notiz.');
  end if;
  if (select count(*) from public.portal_feedback_reports r where r.link_id=link.id and r.received_at>now()-interval '1 day')>=80 then
    return jsonb_build_object('error','Für diesen Link ist das Tageslimit erreicht.');
  end if;
  insert into public.portal_feedback_reports(id,link_id,adviser,customer,postal,appointment_day,reason,note)
    values(requested,link.id,link.adviser,who,postal,nullif(payload->>'day','')::date,reason,note)
    on conflict(id) do nothing;
  if not found then return null; end if;
  return jsonb_build_object('submitted',true);
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  return jsonb_build_object('error','Prüfe die eingegebenen Angaben.');
end;
$$;
revoke all on function public.portal_feedback_submit(text,jsonb) from public,anon,authenticated;
grant execute on function public.portal_feedback_submit(text,jsonb) to service_role;

create function public.portal_feedback_inbox(portal_token text, op text, payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path=''
as $$
declare
  credential employee_portal.credentials%rowtype;
  is_admin boolean;
  can_review boolean;
  report public.portal_feedback_reports%rowtype;
  item public.portal_appointments%rowtype;
  new_token text;
  label text:=btrim(coalesce(payload->>'adviser',''));
  report_id uuid;
  requested text:=payload->>'appointmentId';
  new_status text:=payload->>'status';
  name_key text;
  page_offset integer:=coalesce((payload->>'offset')::integer,0);
begin
  select * into credential from employee_portal.credentials c
    where c.token_hash=extensions.digest(portal_token,'sha256') and c.expires_at>now();
  if not found then return null; end if;
  is_admin:=credential.employee_id is null;
  can_review:=is_admin or exists(select 1 from public.portal_feedback_reviewers r join public.pausemanager_employees e on e.id=r.employee_id
    where e.id=credential.employee_id and e.deleted_at is null);
  if op='access' then return jsonb_build_object('canReview',can_review,'admin',is_admin); end if;
  if not can_review then return null; end if;
  if op='list' then
    return jsonb_build_object('admin',is_admin,
      'total',(select count(*) from public.portal_feedback_reports where reviewed_at is null),
      'reports',(select coalesce(jsonb_agg(to_jsonb(r)-'link_id' order by r.received_at desc,r.id),'[]')
        from (select * from public.portal_feedback_reports where reviewed_at is null
          order by received_at desc,id limit 40 offset page_offset) r),
      'links',case when is_admin then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'adviser',adviser)
        order by adviser,created_at desc),'[]') from public.portal_feedback_links where revoked_at is null) else '[]'::jsonb end);
  end if;
  if op='create_link' then
    if not is_admin then return null; end if;
    if char_length(label) not between 2 and 120 then return jsonb_build_object('error','Gib den Namen des Vertrieblers ein.'); end if;
    new_token:=encode(extensions.gen_random_bytes(32),'hex');
    insert into public.portal_feedback_links(adviser,token_hash) values(label,extensions.digest(new_token,'sha256'));
    return jsonb_build_object('linkToken',new_token);
  elsif op='revoke_link' then
    if not is_admin then return null; end if;
    update public.portal_feedback_links set revoked_at=now() where id=(payload->>'id')::uuid and revoked_at is null;
    return jsonb_build_object('saved',true);
  end if;
  report_id:=(payload->>'id')::uuid;
  select r.* into report from public.portal_feedback_reports r where r.id=report_id for update;
  if report.id is null then return null; end if;
  if report.reviewed_at is not null then return jsonb_build_object('error','Diese Meldung wurde bereits bearbeitet.'); end if;
  if op='suggest' then
    name_key:=btrim(regexp_replace(lower(coalesce(nullif(payload->>'search',''),report.customer)),'[^[:alnum:]]+',' ','g'));
    if char_length(name_key)<2 then return jsonb_build_object('matches','[]'::jsonb); end if;
    return jsonb_build_object('matches',(
      with candidates as (
        select a.id,a.customer,a.postal,a.adviser,a.appointment_day,a.appointment_time,a.status,a.revision,
          btrim(regexp_replace(lower(a.customer),'[^[:alnum:]]+',' ','g')) as normalized
        from public.portal_appointments a where a.appointment_day>=(now() at time zone 'Europe/Berlin')::date-interval '2 years'
      ), ranked as (
        select c.*,
          (case when c.normalized=name_key then 10 when position(name_key in c.normalized)>0 then 7
          else 4 end) +
          case when lower(c.adviser)=lower(report.adviser) then 3 else 0 end +
          case when c.postal=report.postal then 4 else 0 end +
          case when c.appointment_day=report.appointment_day then 5 else 0 end as score
        from candidates c
        where position(name_key in c.normalized)>0 or
          exists(select 1 from unnest(string_to_array(name_key,' ')) p(term) where char_length(p.term)>=3
            and position(p.term in c.normalized)>0)
      )
      select coalesce(jsonb_agg(to_jsonb(a)-'normalized' order by a.score desc,a.appointment_day desc,a.id),'[]')
      from (select * from ranked order by score desc,appointment_day desc,id limit 10) a
    ));
  elsif op='review' then
    if requested is not null then
      if coalesce(new_status,'') not in ('Abgesagt','Nicht erschienen','Verschoben')
        then return jsonb_build_object('error','Wähle ein Terminergebnis.'); end if;
      select a.* into item from public.portal_appointments a where a.id=requested for update;
      if item.id is null or item.revision is distinct from (payload->>'revision')::int then
        return jsonb_build_object('error','Der Termin wurde inzwischen geändert. Lade die Vorschläge neu.');
      end if;
      update public.portal_appointments set status=new_status,revision=revision+1 where id=requested;
    end if;
    update public.portal_feedback_reports set reviewed_at=now(),appointment_id=requested,outcome=case when requested is null then 'Ohne Zuordnung' else new_status end
      where id=report.id;
    return jsonb_build_object('saved',true);
  end if;
  return null;
exception when invalid_text_representation then
  return jsonb_build_object('error','Ungültige Eingabe.');
end;
$$;
revoke all on function public.portal_feedback_inbox(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.portal_feedback_inbox(text,text,jsonb) to service_role;
