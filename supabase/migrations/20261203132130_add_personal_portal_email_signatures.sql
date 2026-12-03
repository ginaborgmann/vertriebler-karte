create table public.portal_email_signatures (
  employee_id uuid primary key references public.pausemanager_employees(id),
  signature text not null check (char_length(btrim(signature)) between 1 and 1500)
);
alter table public.portal_email_signatures enable row level security;
revoke all on public.portal_email_signatures from public, anon, authenticated;
grant select,insert,update on public.portal_email_signatures to service_role;
create function public.portal_confirmation_signatures(portal_token text, new_signature text default null)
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
