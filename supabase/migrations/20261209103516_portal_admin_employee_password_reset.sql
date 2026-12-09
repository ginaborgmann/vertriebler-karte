create function public.portal_reset_employee_password(
  portal_token text, person_id uuid, new_password text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  account_login text;
  password_hash text;
begin
  if public.academy_portal_role(portal_token) is distinct from 'admin' then
    return null;
  end if;
  if new_password is null or char_length(new_password)<6 or octet_length(new_password)>72 then
    return jsonb_build_object('error','Das Passwort braucht mindestens sechs Zeichen und darf höchstens 72 Byte lang sein.');
  end if;
  select e.login into account_login from public.pausemanager_employees e
    where e.id=person_id and e.deleted_at is null;
  if not found then
    return jsonb_build_object('error','Das aktive Mitarbeiterkonto wurde nicht gefunden.');
  end if;

  password_hash:=extensions.crypt(new_password,extensions.gen_salt('bf',12));
  -- Sign-in also locks the attempts row before the account row.
  delete from employee_portal.attempts where scope='login:' || account_login;
  update public.pausemanager_employees set pin_hash=password_hash
    where id=person_id and deleted_at is null;
  if not found then
    return jsonb_build_object('error','Das aktive Mitarbeiterkonto wurde nicht gefunden.');
  end if;
  delete from employee_portal.credentials where employee_id=person_id;
  return jsonb_build_object('updated',true);
end;
$$;
revoke all on function public.portal_reset_employee_password(text,uuid,text) from public, anon, authenticated;
grant execute on function public.portal_reset_employee_password(text,uuid,text) to service_role;
