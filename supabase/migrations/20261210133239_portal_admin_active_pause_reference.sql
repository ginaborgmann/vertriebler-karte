CREATE OR REPLACE FUNCTION public.employee_portal_request(request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  action text := request->>'action';
  stamp timestamptz := statement_timestamp();
  today date := (stamp at time zone 'Europe/Berlin')::date;
  account public.pausemanager_employees%rowtype;
  shift public.pausemanager_sessions%rowtype;
  credential employee_portal.credentials%rowtype;
  login_name text := regexp_replace(btrim(coalesce(request->>'name','')), '\s+', ' ', 'g');
  password_text text := request->>'password';
  session_token text := request->>'token';
  new_token text;
  target_status text := request->>'status';
  scope_key text;
  tries integer;
  seconds bigint;
  result jsonb;
begin
  if action='register' then
    return jsonb_build_object('error','Neue Konten werden von der Administration vergeben.');
  end if;
  if action in ('login','admin_login') then
    if password_text is null or octet_length(password_text)>72
      or (action<>'admin_login' and (char_length(password_text)<6 or char_length(login_name) not between 1 and 120)) then
      return jsonb_build_object('error','Bitte prüfe Name und Passwort. Das Mitarbeiterpasswort braucht mindestens sechs Zeichen und darf höchstens 72 UTF-8-Bytes lang sein.');
    end if;

    if action='admin_login' then
      scope_key := 'admin';
    else
      scope_key := 'login:' || lower(login_name);
    end if;
    delete from employee_portal.attempts where expires_at<=stamp and scope<>scope_key;
    insert into employee_portal.attempts as a(scope,used,expires_at)
      values (scope_key,1,stamp + interval '15 minutes')
      on conflict(scope) do update set
        used=case when a.expires_at<=stamp then 1 else least(a.used+1,31) end,
        expires_at=case when a.expires_at<=stamp then excluded.expires_at else a.expires_at end
      returning used into tries;
    if tries > 5 then
      return jsonb_build_object('error','Zu viele Versuche. Bitte warte bis zu 15 Minuten.');
    end if;

    if action='admin_login' then
      if not exists(select 1 from employee_portal.admin_password p where p.hash=extensions.crypt(password_text,p.hash)) then
        return jsonb_build_object('error','Admin-Passwort falsch.');
      end if;
    else
      select * into account from public.pausemanager_employees e where e.login=lower(login_name) and e.deleted_at is null for update;
      if account.id is null or account.pin_hash<>extensions.crypt(password_text,account.pin_hash) then
        return jsonb_build_object('error','Name oder Passwort falsch.');
      end if;
    end if;

    delete from employee_portal.attempts where scope=scope_key;
    delete from employee_portal.credentials where expires_at<=stamp;
    new_token := encode(extensions.gen_random_bytes(32),'hex');
    insert into employee_portal.credentials values(
      extensions.digest(new_token,'sha256'), account.id,
      stamp + case when action='admin_login' then interval '8 hours' else interval '90 days' end
    );
    if action='admin_login' then
      return jsonb_build_object('token',new_token);
    end if;
    session_token := new_token;
  end if;

  select * into credential from employee_portal.credentials c
    where c.token_hash=extensions.digest(session_token,'sha256') and c.expires_at>stamp;
  if not found then
    return jsonb_build_object('error','Bitte melde dich an.','unauthorized',true);
  end if;
  if action <> 'logout' and public.portal_is_team_session(session_token) then
    return jsonb_build_object('error','Melde dich für das Pausentool mit deinem persönlichen Mitarbeiterkonto an.','unauthorized',true);
  end if;
  if action='logout' then
    delete from employee_portal.credentials where token_hash=credential.token_hash;
    return '{}'::jsonb;
  end if;
  if action='admin_create' and credential.employee_id is null then
    if password_text is null or char_length(password_text)<6 or octet_length(password_text)>72
      or char_length(login_name) not between 1 and 120 then
      return jsonb_build_object('error','Bitte gib einen Namen und ein Passwort mit mindestens sechs Zeichen und höchstens 72 UTF-8-Bytes ein.');
    end if;
    insert into public.pausemanager_employees(login,display_name,pin_hash)
      values(lower(login_name),login_name,extensions.crypt(password_text,extensions.gen_salt('bf',12)))
      on conflict(login) do nothing returning * into account;
    if not found then
      return jsonb_build_object('error','Dieser Anmeldename wurde bereits vergeben. Wähle bitte einen anderen Namen.');
    end if;
    return jsonb_build_object('name',coalesce(account.display_name,account.login));
  end if;
  if action='admin_delete' and credential.employee_id is null then
    if coalesce(request->>'employeeId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      return jsonb_build_object('error','Ungültiges Nutzerkonto.');
    end if;
    select * into account from public.pausemanager_employees where id=(request->>'employeeId')::uuid for update;
    if account.id is null or account.deleted_at is not null then return '{}'::jsonb; end if;
    stamp := clock_timestamp();
    update public.pausemanager_employees set deleted_at=stamp, pin_hash='deleted' where id=account.id;
    delete from employee_portal.credentials where employee_id=account.id;
    update public.pausemanager_sessions
      set pause_seconds=pause_seconds+case when status='pause' then greatest(0,floor(extract(epoch from (stamp-since))))::bigint else 0 end,
          interrupt_seconds=interrupt_seconds+case when status='interrupt' then greatest(0,floor(extract(epoch from (stamp-since))))::bigint else 0 end,
          status='ready', since=stamp
      where employee_id=account.id and status in ('pause','interrupt');
    return '{}'::jsonb;
  end if;
  if action='admin_stop_pause' then
    if credential.employee_id is not null then
      return jsonb_build_object('error','Nur Admins können Pausen beenden.','unauthorized',true);
    end if;
    if coalesce(request->>'shiftId','') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or coalesce(request->>'since','')='' then
      return jsonb_build_object('error','Diese Pause konnte nicht eindeutig zugeordnet werden.');
    end if;

    -- Serialize with the employee's own timer changes and account deletion.
    select e.* into account from public.pausemanager_employees e
      join public.pausemanager_sessions s on s.employee_id=e.id
      where s.id=(request->>'shiftId')::uuid and e.deleted_at is null and e.login<>'mse-shared-team'
      for update of e;
    if not found then return jsonb_build_object('stopped',false); end if;

    stamp := clock_timestamp();
    update public.pausemanager_sessions as s
      set status='ready',since=stamp,
          pause_seconds=s.pause_seconds+greatest(0,floor(extract(epoch from (stamp-s.since))))::bigint
      where s.id=(request->>'shiftId')::uuid and s.employee_id=account.id
        and s.status='pause' and (to_jsonb(s.since)#>>'{}')=request->>'since';
    return jsonb_build_object('stopped',found);
  end if;
  if action='admin' and credential.employee_id is null then
    select coalesce(jsonb_agg((to_jsonb(s)-'token'-'employee_id') || jsonb_build_object('periods',(
      select coalesce(jsonb_agg(jsonb_build_object('kind',p.kind,'started_at',p.started_at,'ended_at',p.ended_at) order by p.started_at),'[]'::jsonb)
      from employee_portal.activity_periods p where p.shift_id=s.id
    )) order by s.name,s.day), '[]'::jsonb)
      into result from public.pausemanager_sessions s where case when nullif(request->>'day','') is not null
      then s.day=(request->>'day')::date
      else s.day=today or (s.status<>'ready' and s.employee_id is not null) end;
    return jsonb_build_object('rows',result,'now',stamp,
    'pause_roster',(
      select coalesce(jsonb_agg(jsonb_build_object('name',coalesce(e.display_name,e.login),
        'in_pause',active.id is not null,'pause_id',active.id,'pause_since',active.since)
        order by lower(coalesce(e.display_name,e.login)),e.id),'[]'::jsonb)
      from public.pausemanager_employees e
      left join lateral (
        select s.id,s.since from public.pausemanager_sessions s
        where s.employee_id=e.id and s.status='pause'
        order by s.since desc,s.id limit 1
      ) active on true
      where e.deleted_at is null and e.login<>'mse-shared-team'
    ),
    'accounts',(
      select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',coalesce(e.display_name,e.login))
        order by coalesce(e.display_name,e.login),e.id),'[]'::jsonb)
      from public.pausemanager_employees e where e.deleted_at is null and e.login<>'mse-shared-team'
    ));
  end if;
  if credential.employee_id is null or action in ('admin','admin_delete','admin_create') then
    return jsonb_build_object('error','Zugriff verweigert.','unauthorized',true);
  end if;
  select * into account from public.pausemanager_employees where id=credential.employee_id for update;
  if account.id is null or account.deleted_at is not null then
    return jsonb_build_object('error','Bitte melde dich an.','unauthorized',true);
  end if;
  if credential.expires_at<stamp+interval '89 days' then
    update employee_portal.credentials set expires_at=stamp+interval '90 days' where token_hash=credential.token_hash;
  end if;
  select * into shift from public.pausemanager_sessions s where s.employee_id=account.id
    and (s.day=today or s.status<>'ready')
    order by (s.status<>'ready') desc, s.day desc limit 1;
  if action='shift' then
    if coalesce(request->>'start','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or coalesce(request->>'end','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      or request->>'start'=request->>'end'
      or coalesce(request->>'budget','') !~ '^[0-9]{1,3}$'
      or (request->>'budget')::integer > 600 then
      return jsonb_build_object('error','Bitte prüfe Schichtzeiten und Pausenbudget.');
    end if;
    if shift.id is not null and shift.status<>'ready' then
      return jsonb_build_object('error','Bitte beende zuerst die laufende Pause oder Unterbrechung.');
    end if;
    insert into public.pausemanager_sessions(employee_id,name,day,shift_start,shift_end,budget)
      values(account.id,coalesce(account.display_name,account.login),today,(request->>'start')::time,(request->>'end')::time,(request->>'budget')::int)
      on conflict(employee_id,day) do update
      set shift_start=excluded.shift_start,shift_end=excluded.shift_end,budget=excluded.budget returning * into shift;
  elsif action='change' then
    if shift.id is null or target_status is null or target_status not in ('ready','pause','interrupt') then
      return jsonb_build_object('error','Bitte speichere zuerst die Schicht und wähle eine gültige Aktion.');
    end if;
    if request->>'shiftId' is distinct from shift.id::text or request->>'since' is distinct from (case when shift.status='interrupt' then encode(extensions.hmac(shift.since::text, shift.token::text, 'sha256'),'hex') else to_jsonb(shift)->>'since' end) then
      return jsonb_build_object('error','Der Status hat sich geändert. Bitte lade die Ansicht neu.');
    end if;
    if shift.status<>target_status then
      if shift.status<>'ready' and target_status<>'ready' then
        return jsonb_build_object('error','Bitte beende zuerst den laufenden Timer.');
      end if;
      stamp := clock_timestamp();
      seconds := greatest(0,floor(extract(epoch from (stamp-shift.since))))::bigint;
      update public.pausemanager_sessions set status=target_status,since=stamp,
        pause_seconds=pause_seconds+case when shift.status='pause' then seconds else 0 end,
        interrupt_seconds=interrupt_seconds+case when shift.status='interrupt' then seconds else 0 end
        where id=shift.id returning * into shift;
    end if;
  elsif action is null or action not in ('get','login') then
    return jsonb_build_object('error','Unbekannte Aktion.');
  end if;
  return jsonb_strip_nulls(jsonb_build_object('token',new_token,'name',coalesce(account.display_name,account.login),'day',today,
    'shift',case when shift.id is not null then (to_jsonb(shift)-'token'-'employee_id'-'interrupt_seconds') || case when shift.status='interrupt' then jsonb_build_object('since',encode(extensions.hmac(shift.since::text, shift.token::text, 'sha256'),'hex')) else '{}'::jsonb end end,'now',clock_timestamp()));
end;
$function$;
